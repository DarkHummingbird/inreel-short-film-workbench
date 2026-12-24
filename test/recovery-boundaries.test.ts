import assert from 'node:assert/strict'
import test from 'node:test'
import {actor,offlineText,sample,op} from './task-fixture.ts'
import {openStore,usage} from '../src/store.ts'
import {queue,worker,canQueryOriginal} from '../src/jobs.ts'
import {setupControl,cutStore} from './control-fixture.ts'
import {setPaused} from '../src/operations.ts'
import {apply} from '../src/workflow.ts'
import {priorTextUsage} from '../src/text-recovery.ts'
import {recoveryAction} from '../src/execution.ts'

test('E18 未知请求风险确认不能套用到另一个输入',async t=>{
  offlineText(t)
  const {p}=sample()
  const j=queue(p,actor,{task:'producer'})
  j.state='awaiting_query'
  assert.throws(()=>queue(p,actor,{task:'producer',task_request:'重写全部人物',confirm_unknown:true,retry_of:j.id}),{code:'unknown_request_changed'})
  assert.equal(Object.keys(p.jobs).length,1)
})
test('E18 恢复两次不会把过期首帧写回当前版',async t=>{
  const {p,board}=sample()
  const store=openStore(':memory:')
  t.after(()=>store.close())
  p.jobs.old={state:'superseded',updated_at:new Date().toISOString(),plan:{task:'keyframe',shot_id:'S01'},result:{asset_ref:'expired'}}
  p.assets.expired={kind:'image'}
  store.save(p)
  const bg=worker(store)
  bg.recover()
  bg.recover()
  await bg.idle()
  assert.equal(store.get(p.id).current.storyboard,board.ref)
})

test('E18 同一执行在五个持久化边界分别中断，两次恢复只消费未完成步骤',async t=>{
  const {store,p,calls,reply}=setupControl(t)
  const job=queue(p,actor,{task:'producer'})
  store.save(p)
  await worker(store,undefined,async(_,opts)=>reply(opts!)).start(p.id,job.id)
  const cut=(target:string)=>cutStore(t,p,job,target,reply)
  assert.deepEqual(calls,['producer','review:brief_preparation'])
  const final=store.get(p.id).jobs[job.id]
  assert.equal(final.state,'succeeded')
  assert.equal(final.call_history.length,2)
  assert.equal(new Set(final.call_history.map(c=>c.call_id)).size,2)
  assert.ok(final.call_history.every(c=>c.operation_id===job.operation_id&&c.received_at&&c.request_id))
  for(const [phase,count] of Object.entries({claimed:2,pending:0,answered:1,before_decision:0,decided:0,succeeded:0})){
    const store=await cut(phase)
    calls.length=0
    const reboot=worker(store,undefined,async(_,opts)=>reply(opts!))
    reboot.recover()
    reboot.recover()
    await reboot.idle()
    const q=store.get(p.id),entry=q.jobs[job.id]
    assert.equal(calls.length,count,phase)
    assert.equal(entry.state,phase==='pending'?'awaiting_query':'succeeded',phase+JSON.stringify(entry.error))
    if(phase==='pending'){
      assert.throws(()=>queue(q,actor,{task:'producer',resume_review:job.id}),{code:'unknown_confirmation_required'})
      assert.throws(()=>queue(q,op,{task:'producer',resume_review:job.id,confirm_unknown:true}))
    }else{
      assert.equal(usage(q).totals.input_tokens,14,phase)
      assert.equal(store.book.report(q).totals.input_tokens,14,phase)
      assert.equal(entry.call_history.length,2,phase)
      assert.equal(entry.pending_result,undefined)
    }
  }
  const previous=await cut('decided')
  const stale=previous.get(p.id)
  apply(stale,op,'brief.submit',{data:{raw:'替换需求'}})
  previous.save(stale)
  const late=worker(previous,undefined,async()=>assert.fail())
  late.recover();late.recover()
  await late.idle()
  assert.equal(previous.get(p.id).jobs[job.id].state,'superseded')
  assert.equal(previous.get(p.id).artifacts[previous.get(p.id).current.brief].data.raw,'替换需求')
})

test('暂停不领取新任务，允许原回执落库，继续时不重复生成和计量',async t=>{
  const {p,store,calls,reply}=setupControl(t)
  const job=queue(p,actor,{task:'producer'})
  assert.throws(()=>setPaused(p,op,job.operation_id,true),{code:'forbidden'})
  setPaused(p,actor,job.operation_id,true)
  store.save(p)
  const pause=(flag:boolean)=>store.update(p.id,q=>setPaused(q,actor,job.operation_id,flag))
  const bg=worker(store,undefined,async(_,opts)=>{
    if(!calls.length)pause(true)
    return reply(opts!)
  })
  bg.recover()
  await bg.start(p.id,job.id)
  assert.equal(store.get(p.id).jobs[job.id].state,'queued')
  assert.equal(calls.length,0)
  pause(false)
  bg.wake(p.id,job.operation_id)
  await bg.idle()
  const paused=store.get(p.id).jobs[job.id]
  assert.equal(paused.state,'queued',JSON.stringify(paused.error))
  assert.equal(paused.provider_receipts.agent.request_id,'offline-1')
  assert.deepEqual(calls,['producer'])
  pause(false)
  bg.wake(p.id,job.operation_id)
  bg.wake(p.id,job.operation_id)
  await bg.idle()
  const q=store.get(p.id)
  assert.equal(q.jobs[job.id].state,'succeeded')
  assert.deepEqual(calls,['producer','review:brief_preparation'])
  assert.equal(priorTextUsage(q.jobs[job.id],q.jobs).calls,2)
  assert.equal(usage(q).totals.input_tokens,14)
})

test('角色变化或任务超出操作范围时不允许发送',async t=>{
  const {store,p}=setupControl(t)
  const j=queue(p,actor,{task:'producer'})
  const q=structuredClone(p)
  q.members.director='other'
  p.operations![j.operation_id].tasks=['creative']
  for(const state of [p,q]){
    store.save(state)
    let calls=0
    await worker(store,undefined,async()=>{calls++;throw Error('unexpected')}).start(p.id,j.id)
    assert.equal(calls,0)
    assert.equal(store.get(p.id).jobs[j.id].error.code,'operation_scope')
  }
})

test('E18 查询只面向有回执的原任务，缺少编号不能推断未发送',()=>{
  const unknown={state:'awaiting_query',config:{adapter:'remote'},plan:{task:'video'}}
  assert.equal(recoveryAction(unknown,canQueryOriginal(unknown)),'reconcile')
  const receipt={...unknown,provider_job_id:'existing-id'}
  assert.equal(recoveryAction(receipt,canQueryOriginal(receipt)),'query')
  const resume={...unknown,plan:{task:'text_revision'},auto_review:{can_resume:true},review_checkpoint:{progress:{steps:[{}]}}}
  assert.equal(recoveryAction(resume,canQueryOriginal(resume)),'reconcile')
  assert.equal(recoveryAction({...unknown,state:'failed'},false),'new_request')
})

test('E18 预算缺价停止在请求意图之前，保留原因和操作记录',async t=>{
  const {p,store,calls,reply}=setupControl(t)
  process.env.INREEL_TEXT_JOB_MAX_CNY='1'
  const j=queue(p,actor,{task:'producer'})
  j.price_snapshot.by_model={}
  store.save(p)
  await worker(store,undefined,async(_,opts)=>reply(opts!)).start(p.id,j.id)
  const q=store.get(p.id)
  assert.equal(calls.length,0)
  assert.equal(q.jobs[j.id].error.code,'text_budget_limit')
  assert.equal(q.jobs[j.id].call_history,undefined)
  assert.equal(q.operations![j.operation_id].decisions.at(-1)?.stop_reason,'budget')
})
