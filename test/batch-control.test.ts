import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {Problem} from '../src/common.ts'
import {sample,actor,op,masterFixture,offlineText} from './task-fixture.ts'
import {setupControl} from './control-fixture.ts'
import {accounting} from './ledger-fixture.ts'
import {newOperation,setPaused} from '../src/operations.ts'
import {planItems,fillItems,batchSummary,capacity} from '../src/batch-control.ts'
import {worker,queue,promptRequests,planLocalizedVideos,populateBatch,previewBatch} from '../src/jobs.ts'
import {put} from '../src/workflow.ts'
import {openStore} from '../src/store.ts'

test('7.2 E19 十项清点守恒，暂停不领取，只修两项且待核未动',()=>{
  const {p}=sample()
  const parent=newOperation(p,actor,actor,'prepare_prompts','v',['reference'],'text')
  const requests=Array.from({length:10},(_,i)=>({task:'reference',character_id:String(i)}))
  planItems(parent,'v',[...requests,requests[1]])
  const create=(r:any)=>{
    const i=Number(r.character_id)
    if([3,4].includes(i))throw new Problem(409,'bad_input','输入有误')
    const state=['succeeded','succeeded','succeeded','','','queued','running','awaiting_query','succeeded','succeeded'][i]
    const job=p.jobs[i]={id:String(i),state}
    return {job,reused:i<3}
  }
  setPaused(p,actor,parent.id,true)
  assert.deepEqual(fillItems(parent,requests,create),[])
  setPaused(p,actor,parent.id,false)
  assert.equal(fillItems(parent,requests,create).length,5)
  const before=batchSummary(p,parent)
  assert.deepEqual(before.counts,{reused:3,creation_failed:2,queued:1,running:1,awaiting_query:1,succeeded:2})
  assert.equal(before.total,10)
  assert.deepEqual(fillItems(parent,requests,r=>({job:p.jobs[r.character_id]={id:r.character_id,state:'queued'}}),true),['3','4'])
  assert.equal(batchSummary(p,parent).total,10)
  assert.equal(p.jobs['7'].state,'awaiting_query')
  assert.deepEqual(fillItems(parent,requests,create,true),[])
  const src=readFileSync('public/app.js','utf8')
  const panel=runInNewContext(src.slice(src.indexOf('function accountingPanel'),src.indexOf('function jobsPage()'))+';accountingPanel',{x:String,project:null})
  const html=panel({id:'other',ops:{batches:[before]}})
  assert.match(html,/共 10 项.*复用 3.*创建失败 2.*待核 1/)
  assert.doesNotMatch(html,/仅重建/)
  assert.equal(panel({}),'')
})
test('7.2 批次按入画角色和场景组去重，过期后禁止继续',t=>{
  const {p,board,shots,portrait}=sample()
  for(const shot of shots){shot.character_ids=[portrait.character_id];shot.scene=shots[0].scene}
  const requests=promptRequests(p)
  assert.deepEqual(requests.map(r=>r.task),['reference','location_reference'])
  const parent=newOperation(p,actor,actor,'prepare_prompts',board.ref,['reference','location_reference'],'text')
  parent.batch={version:board.ref}
  planItems(parent,board.ref,requests)
  const db=openStore(':memory:');t.after(()=>db.close())
  db.save(p)
  db.update(p.id,q=>{q.current.storyboard='gone'})
  const bg=worker(db)
  assert.deepEqual(bg.fillBatch(p.id,parent.id),[])
  const q=db.get(p.id)
  assert.deepEqual(batchSummary(q,q.operations![parent.id]).counts,{creation_failed:2})
  assert.throws(()=>populateBatch(q,op,parent.id,true),{code:'forbidden'})
  assert.equal(Object.keys(q.jobs).length,0)
})
test('7.2 多语种先保存计划，重复填充不重复排队，原待核只关联',t=>{
  offlineText(t)
  const {p,board,shots}=sample()
  p.languages=['zh-CN','en']
  const {shot_id}=shots[0]
  const item=put(p,actor,'cut',{cut:[{shot_id,dialogue:[]}]},null)
  for(const [slot,ref] of [['3',board.ref],['4',item.ref]]){
    const id='check'+slot
    p.active[slot]=id;p.confirmations[id]={ref:id,artifact_ref:ref}
  }
  masterFixture(p)
  const frame='room@v1'
  p.assets[frame]={kind:'image',ref:frame,placeholder:true}
  board.data.keyframes[shot_id]=frame
  put(p,actor,'language',{reviewed:true,lines:[]},p.active['4'],'en')
  const body={task:'video',localized_batch:true,language:'en',models:{video:'wan2.7-i2v'}}
  const plan=()=>planLocalizedVideos(p,actor,'en',body.models,previewBatch(p,actor,body).preview_token)
  const blocked=plan()
  assert.deepEqual(populateBatch(p,actor,blocked),[])
  assert.match(p.operations![blocked].items![0].reason!,/text_only/)
  process.env.MODEL_MODE='mock'
  process.env.WORKBENCH_TEXT_ONLY='0'
  const id=plan()
  assert.equal(Object.keys(p.jobs).length,0)
  const [job]=populateBatch(p,actor,id)
  assert.ok(job,JSON.stringify(p.operations![id].items))
  assert.deepEqual(populateBatch(p,actor,id),[])
  p.jobs[job].state='awaiting_query'
  const next=plan()
  assert.deepEqual(populateBatch(p,actor,next),[])
  assert.deepEqual(batchSummary(p,p.operations![next]).counts,{awaiting_query:1})
})
for(const scope of ['operation','project'])test('7.2 E19 额度 10 核销 4 预留 2+3，释放差额后再申请 '+scope,t=>{
  const {reserve,receipt,report}=accounting(t)
  const options={limits:{project:null,operation:null,[scope]:10}}
  reserve('a',4,options);receipt('a',4)
  reserve('b',2,options);reserve('c',3,options)
  assert.throws(()=>reserve('d',2,options),{code:'budget_exhausted'})
  receipt('b',1)
  reserve('d',2,options)
  assert.equal(report().money.CNY.reserved,5)
  assert.equal(report().money.CNY.settled,5)
})
test('7.2 两项同时申请剩余额度，只有一项成功，超额阻断新增',async t=>{
  const {reserve,receipt,report}=accounting(t)
  const results=await Promise.allSettled(['a','b'].map(async id=>reserve(id,2,{limits:{project:2,operation:3}})))
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  receipt('a',3)
  assert.equal(report().money.CNY.overrun,1)
  assert.throws(()=>reserve('c',2),{code:'budget_overrun'})
})
test('7.2 有预算未配置上界或单价，在物理请求前停下',async t=>{
  const {store,p,calls,reply}=setupControl(t)
  process.env.INREEL_PROJECT_MAX_CNY='10'
  const j=queue(p,actor,{task:'producer'})
  store.save(p)
  await worker(store,undefined,async(_,opts)=>reply(opts!)).start(p.id,j.id)
  assert.equal(store.get(p.id).jobs[j.id].error.code,'budget_unknown')
  assert.equal(store.get(p.id).jobs[j.id].state,'queued')
  assert.equal(store.get(p.id).operations![j.operation_id].paused,true)
  assert.equal(calls.length,0)
  assert.equal(store.book.calls(p.id).length,0)
})
test('7.2 双重并发限制覆盖交叉项目和多提供方，异常释放名额',async()=>{
  const limit=capacity(2,3)
  const current=new Map<string,number>(),max=new Map<string,number>()
  const work=Array.from({length:18},(_,i)=>{
    const project='p'+i%3,provider='m'+i%2
    return limit(project,[provider],async()=>{
      for(const k of [project,provider]){
        current.set(k,(current.get(k)??0)+1)
        max.set(k,Math.max(max.get(k)??0,current.get(k)!))
      }
      await new Promise(r=>setImmediate(r))
      for(const k of [project,provider])current.set(k,current.get(k)!-1)
      if(i===1)throw Error('fake')
    })
  })
  assert.equal((await Promise.allSettled(work)).filter(r=>r.status==='rejected').length,1)
  assert.deepEqual([...max.values()].sort(),[2,2,2,3,3])
})
test('7.2 已计划未创建时中断，暂停跨恢复生效，重复唤醒不增项',async t=>{
  const {p}=sample()
  const store=openStore(':memory:');t.after(()=>store.close())
  store.save(p)
  const bg=worker(store)
  const id=store.update(p.id,q=>bg.planPrompts(q)).result
  store.update(p.id,q=>setPaused(q,actor,id,true))
  bg.recover();await bg.idle()
  assert.equal(Object.keys(store.get(p.id).jobs).length,0)
  store.update(p.id,q=>setPaused(q,actor,id,false))
  bg.wake(p.id,id);bg.wake(p.id,id)
  await bg.idle()
  const q=store.get(p.id)
  const view=batchSummary(q,q.operations![id])
  assert.ok(view.total>0)
  assert.equal(view.total,Object.keys(q.jobs).length)
  assert.equal(view.counts.succeeded,view.total)
  assert.equal(Object.keys(q.assets).length,0)
})
test('7.2 额度阻断后继续，原发起人重新核对，一次制作一次审核',async t=>{
  const {p,store,calls,reply}=setupControl(t)
  process.env.INREEL_OPERATION_MAX_CNY='0'
  const j=queue(p,actor,{task:'producer'})
  store.save(p)
  const bg=worker(store,undefined,async(_,opts)=>reply(opts!))
  await bg.start(p.id,j.id)
  assert.equal(calls.length,0)
  assert.equal(store.get(p.id).operations![j.operation_id].paused,true)
  delete process.env.INREEL_OPERATION_MAX_CNY
  store.update(p.id,q=>setPaused(q,actor,j.operation_id,false))
  bg.wake(p.id,j.operation_id)
  await bg.idle()
  assert.equal(store.get(p.id).jobs[j.id].state,'succeeded')
  assert.equal(calls.length,2)
  assert.equal(store.book.report(store.get(p.id)).calls.length,2)
})
