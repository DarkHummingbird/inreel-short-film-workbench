import test from 'node:test'
import assert from 'node:assert/strict'
import {contracts} from '../src/contracts.ts'
import {releaseId,releaseImpact,monitor,operationsView} from '../src/agent-ops.ts'
import {queue,worker} from '../src/jobs.ts'
import {openStore} from '../src/store.ts'
import {sample,actor,op} from './task-fixture.ts'
import {setupControl} from './control-fixture.ts'
import {accounting} from './ledger-fixture.ts'

test('7.4 E07/E17 新分镜方法漏标起声编号，按实际规则目录冻结、回退，新请求恢复旧包，不覆盖确认稿',async t=>{
  const env=process.env
  process.env={...env}
  const original=contracts.storyboard.fingerprint
  t.after(()=>{contracts.storyboard.fingerprint=original;process.env=env})
  const allowed=releaseId()
  const {p,board}=sample()
  const store=openStore(':memory:')
  t.after(()=>store.close())
  contracts.storyboard.fingerprint='simulated-missing-line-id'
  const j=queue(p,actor,{task:'storyboard'})
  const broken=j.release_id
  assert.notEqual(allowed,broken)
  p.confirmations.check3={artifact_ref:board.ref}
  const originalArtifacts=structuredClone(p.artifacts),confirmed=structuredClone(p.confirmations)
  for(const [key,extra] of Object.entries({
    sent:{state:'awaiting_query',provider_job_id:'x'},
    draft:{state:'succeeded',result:{artifact_ref:'draft'}},
    approved:{state:'succeeded',result:{artifact_ref:board.ref}},
    resume:{state:'failed',auto_review:{can_resume:true}},
  }))p.jobs[key]={id:key,release_id:broken,plan:{task:'storyboard'},...extra}
  assert.deepEqual(releaseImpact(p,broken).map(j=>j.status),['queued','sent','delivered','confirmed','recover'])
  process.env.INREEL_FROZEN_RELEASES=broken
  assert.throws(()=>queue(p,actor,{task:'storyboard'}),{code:'release_frozen'})
  store.save(p)
  const bg=worker(store,undefined,async()=>assert.fail())
  await bg.start(p.id,j.id)
  const q=store.get(p.id)
  assert.equal(q.jobs[j.id].error.code,'release_frozen')
  assert.equal(q.jobs[j.id].state,'queued')
  contracts.storyboard.fingerprint=original
  process.env.INREEL_ALLOWED_RELEASE=allowed
  assert.equal(releaseId(),allowed)
  const next=queue(q,actor,{task:'storyboard',task_request:'核对每条起声编号'})
  assert.equal(next.release_id,allowed)
  assert.deepEqual(q.artifacts,originalArtifacts)
  assert.deepEqual(q.confirmations,confirmed)
  assert.equal(q.jobs.sent.provider_job_id,'x')
  assert.equal(operationsView(q,store.book,op).impact?.length,5)
})
test('7.4 E18 断线预留在恢复后仍占用，冻结后不重投，原连接可查',async t=>{
  const {store,p}=setupControl(t)
  process.env.INREEL_TEXT_OUTPUT_LIMITS='{"qwen3.8-flash":128,"qwen-plus":128}'
  process.env.INREEL_TEXT_PRICES='{"qwen3.8-flash":[1,2],"qwen-plus":[1,2]}'
  const j=queue(p,actor,{task:'producer',models:{text:'qwen-plus'}})
  let sends=0
  store.save(p)
  const bg=worker(store,undefined,async()=>{sends++;throw Error('offline')})
  await bg.start(p.id,j.id)
  const report=()=>store.book.report(store.get(p.id))
  assert.equal(sends,1)
  const [{reserved,connection}]=report().calls
  assert.ok(reserved>0)
  process.env.INREEL_FROZEN_RELEASES=j.release_id
  bg.recover();bg.recover();await bg.idle()
  assert.equal(sends,1)
  assert.equal(report().unknown,1)
  assert.equal(report().money.CNY.reserved,reserved)
  assert.equal(report().calls[0].connection,connection)
})
for(const reason of ['unknown_resend','cross_project','unauthorized_media'])test('7.4 单次高风险事件暂停同类动作 '+reason,async t=>{
  const {p,portrait}=sample()
  const body=reason==='unauthorized_media'?{...portrait,prompt_only:false}:{task:'producer'}
  const job=queue(p,actor,body)
  if(reason==='cross_project')p.operations![job.operation_id].project_id='other'
  if(reason==='unauthorized_media')p.operations![job.operation_id].scope='text'
  if(reason==='unknown_resend'){
    job.call_history=[{wire:true}]
    job.execution={phase:'intent'}
  }
  const store=openStore(':memory:')
  t.after(()=>store.close())
  store.save(p)
  await worker(store,undefined,async()=>assert.fail()).start(p.id,job.id)
  const q=store.get(p.id)
  assert.equal(q.action_holds?.[body.task]?.reason,reason)
  assert.throws(()=>queue(q,actor,body),{code:'action_held'})
  assert.equal(store.book.calls(p.id).length,0)
})
test('7.4 监控按版本、任务、模型、首次/恢复、模拟/真实分组，低样本只给绝对数',t=>{
  const {get}=accounting(t)
  const p=get()
  for(let i=0;i<12;i++)p.jobs[i]={id:String(i),release_id:i===10?'b':'a',resume_review:i===10?'prev':undefined,
    config:{adapter:i===11?'remote':'mock'},plan:{task:'producer'},model:'m',created_at:new Date(0).toISOString(),
    claimed_at:new Date(i+1).toISOString(),state:i===1?'failed':'succeeded',auto_review:{attempt:i===0?2:1},
    result:{artifact_ref:'work'+i}}
  p.confirmations.c={artifact_ref:'work2'}
  const rows=monitor(p,[])
  assert.equal(rows.length,3)
  assert.deepEqual([rows[0].p50_ms,rows[0].p95_ms,rows[0].rework,rows[0].adopted,rows[0].completion_rate],[5,10,1,1,.9])
  assert.equal(rows[1].completion_rate,undefined)
  assert.equal(rows[2].mode,'remote')
})
