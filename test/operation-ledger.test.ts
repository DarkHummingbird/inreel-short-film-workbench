import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {id,dataDir,hash,canonical} from '../src/common.ts'
import {worker,queue} from '../src/jobs.ts'
import {quote} from '../src/operation-ledger.ts'
import {createProject,openStore} from '../src/store.ts'
import {setupControl} from './control-fixture.ts'
import {rehearse} from '../scripts/ledger-rehearsal.ts'
import {accounting} from './ledger-fixture.ts'
import {actor,op} from './task-fixture.ts'
import {modelRequest,UnknownProviderResult} from '../src/model-client.ts'

test('7.1 重复、乱序和累积回执只结算最新版本，事件顺序可复查',t=>{
  const {store,get,reserve,receipt,report}=accounting(t)
  reserve('a',9)
  receipt('a',2)
  receipt('a',4,3)
  const events=()=>store.book.history(get().id)
  const n=events().length
  receipt('a',4,3);receipt('a',9,2)
  assert.equal(events().length,n)
  assert.deepEqual(events().map(e=>e.seq),Array.from({length:n},(_,i)=>i+1))
  assert.equal(report().totals.input_tokens,4)
  assert.equal(report().money.CNY.settled,4)
  assert.equal(report().money.CNY.reserved,0)
  assert.equal(report().inconsistent,false)
})
test('7.1 E18 视频原提交多次查询，未终态保持预留，重复终态只结算一次',t=>{
  const {reserve,receipt,report}=accounting(t)
  const options={stage:'video',job:'j'}
  reserve('a',6,options)
  receipt('a',0,1,{task_id:'external'})
  assert.equal(report().money.CNY.reserved,6)
  for(const name of ['q1','q2']){
    reserve(name,null,{...options,query:true})
    receipt(name,5,2,{task_id:'external',terminal:true})
  }
  assert.deepEqual(report().calls.map(c=>c.parent),[null,'a','a'])
  assert.equal(report().totals.input_tokens,5)
  assert.equal(report().money.CNY.settled,5)
  assert.equal(report().unknown,0)
  assert.throws(()=>receipt('q1',10,3,{task_id:'wrong'}),/不符/)
})
test('7.1 物理重连逐次登记，只有证实未送达才重试',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const events:any[]=[]
  let attempts=0
  const send=async()=>{
    if(++attempts===1)throw Object.assign(Error('offline'),{code:'UND_ERR_CONNECT_TIMEOUT'})
    throw Error('unknown')
  }
  const request=modelRequest({apiKey:'fake'} as any,(_,r)=>events.push(r.transport_phase),send,'',w=>events.push(w.attempt))
  const pending=assert.rejects(request('fake',{model:'fake'},false,'agent'),UnknownProviderResult)
  await Promise.resolve()
  t.mock.timers.tick(701)
  await pending
  assert.deepEqual(events,[0,'reconnecting',1,'before_headers'])
})
for(const step of ['reserve','receive'])test('7.1 注入写失败 '+step+'，发前阻止，发后待核且重启不重发',async t=>{
  const {store,p,calls,reply}=setupControl(t)
  const j=queue(p,actor,{task:'producer'})
  store.save(p)
  const bg=worker({...store,book:{...store.book,[step]:()=>{throw Error('disk fault')}}},undefined,async(_,opts)=>reply(opts!))
  await bg.start(p.id,j.id)
  bg.recover();await bg.idle()
  const expected=step==='reserve'?0:1
  assert.equal(calls.length,expected)
  assert.equal(store.book.report(store.get(p.id)).unknown,expected)
  assert.equal(store.get(p.id).jobs[j.id].state,expected?'awaiting_query':'failed')
})
test('7.1 真实 worker 走假传输，提交前已提交事务，审核单列，成功复用不增账',async t=>{
  const {p,reply,calls}=setupControl(t)
  const file=join(dataDir,id()+'.sqlite')
  const db=openStore(file),observer=openStore(file)
  t.after(()=>{observer.close();db.close()})
  const j=queue(p,actor,{task:'producer'})
  db.save(p)
  const bg=worker(db,undefined,async(_,opts)=>{
    assert.equal(observer.book.calls(p.id).length,calls.length+1)
    observer.update(p.id,()=>{})
    return reply(opts!)
  })
  await bg.start(p.id,j.id)
  const q=db.get(p.id)
  assert.equal(q.jobs[j.id].state,'succeeded')
  assert.equal(queue(q,actor,{task:'producer'}).id,j.id)
  db.save(q)
  const r=db.book.report(q)
  assert.equal(r.calls.length,2)
  assert.equal(r.totals.input_tokens,14)
  assert.equal(r.inconsistent,false)
  assert.doesNotMatch(JSON.stringify(r),/apiKey|raw_content|https:|原作人物/)
})
test('7.1 旧数据库两次迁移和再打开不改原正文，旧汇总与回执不叠加',t=>{
  const file=join(dataDir,id()+'.sqlite')
  const old=new DatabaseSync(file)
  const p=createProject('legacy',op)
  const usage=[{unit:'images',quantity:2}]
  p.jobs.old={id:'old',state:'failed',config:{adapter:'dashscope'},usage,provider_receipts:{image:{usage}}}
  old.exec('CREATE TABLE project(id TEXT PRIMARY KEY,state TEXT NOT NULL)')
  old.prepare('INSERT INTO project VALUES(?,?)').run(p.id,JSON.stringify(p))
  old.close()
  for(let i=0;i<2;i++){
    const db=openStore(file)
    assert.equal(db.migrateLedger(),0)
    assert.deepEqual(db.get(p.id),p)
    const r=db.book.report(p)
    assert.equal(r.totals.images,2)
    assert.equal(r.legacy.length,1)
    assert.equal(r.legacy[0].review,true)
    db.close()
  }
})
test('7.2 价格快照按图、秒、字、Token 核算，缺上界不作为免费',()=>{
  const job={price_snapshot:{image_each:1,video_second:2,speech_character:.1,by_model:{m:[1,2]}}}
  const wire={provider:'mock',model:'m',quantity:3,attempt:0,query:false,bytes:100}
  assert.deepEqual(['image','video','speech','agent'].map(stage=>quote(job,{...wire,stage}).bound),[1,6,.3,null])
  assert.equal(quote(job,{...wire,stage:'agent',maxTokens:10}).bound,1.144)
})
test('7.1 适配器只发原任务查询，模拟两次查单与一次原提交关联',async t=>{
  const {dashscope}=await import('../src/dashscope.ts')
  const {reserve,receipt,report,store,update}=accounting(t)
  reserve('origin',8,{job:'j',stage:'video'})
  receipt('origin',0,1,{task_id:'original'})
  const requests:string[]=[]
  let cursor=0
  const api=dashscope({workspace:'mock',region:'test',video:'mock'} as any,(_,data)=>update(p=>{
    store.book.receive(p.id,'poll'+cursor,data)
    p.jobs.j.usage=store.book.jobUsage(p.id,'j')
  }),async(url,opts)=>{
    requests.push(opts!.method+' '+new URL(String(url)).pathname)
    return Response.json({output:{task_status:'RUNNING'},usage:{duration:3}})
  },undefined,w=>{
    assert.equal(w.query,true)
    reserve('poll'+(++cursor),null,{job:'j',stage:w.stage,query:true})
  })
  for(let i=0;i<2;i++)await assert.rejects(api.queryMedia('video','original'),UnknownProviderResult)
  assert.deepEqual(requests,Array(2).fill('GET /api/v1/tasks/original'))
  assert.equal(report().totals.video_seconds,3)
  assert.equal(report().money.CNY.reserved,8)
  assert.equal(report().unknown,1)
  assert.equal(report().inconsistent,false)
})
test('7.1 实际模型与快照不同，保留数量，暂停沿用原价估算',t=>{
  const {reserve,receipt,report}=accounting(t)
  reserve('a',5);receipt('a',4,1,{actual_model:'other'})
  assert.equal(report().money.CNY.priced,0)
  assert.equal(report().missing,1)
  assert.equal(report().totals.input_tokens,4)
  assert.throws(()=>reserve('b',1,{limits:{operation:7,project:null}}),{code:'budget_unknown'})
})
test('7.1 已清理任务的用量层损坏，独立来源检查阻断新增',async t=>{
  const {cleanupJobs,cleanupPreview}=await import('../src/usage-cleanup.ts')
  const filename=join(dataDir,id()+'.sqlite')
  const {reserve,receipt,update,store,report}=accounting(t,filename)
  reserve('a',1);receipt('a',1,1,{state:'failed'})
  assert.equal(update(p=>cleanupJobs(p,op,store.book,undefined,cleanupPreview(p,op,store.book).token)).count,1)
  const db=new DatabaseSync(filename)
  db.exec('DELETE FROM usage_entry');db.close()
  assert.equal(report().inconsistent,true)
  assert.throws(()=>reserve('b',1),{code:'ledger_mismatch'})
})
test('7.1 旧项目同一任务从已收答复继续，旧用量和新审核分别只计一次',t=>{
  const {store,update,report,reserve,operation}=accounting(t)
  update(p=>p.jobs.old={id:'old',operation_id:operation.id,config:{adapter:'remote'},actor,
    plan:{task:'producer'},state:'running',usage:[{unit:'input_tokens',quantity:8}],call_history:[],recovery_source:'old'})
  reserve('new-review',3,{job:'old',stage:'review'})
  update(p=>{
    store.book.receive(p.id,'new-review',{usage:[{unit:'input_tokens',quantity:2}]})
    p.jobs.old.usage=store.book.jobUsage(p.id,'old')
  })
  const r=report()
  assert.equal(r.inconsistent,false)
  assert.equal(r.totals.input_tokens,10)
  assert.equal(r.job_only.input_tokens,10)
  assert.equal(r.legacy.length,1)
  assert.equal(r.calls.length,1)
})

test('R24 旧账升级须有独立凭证，失败回滚，重复不补写',async t=>{
 const file=join(dataDir,id()+'.sqlite')
 const {store,get,report,reserve}=accounting(t,file)
 const db=new DatabaseSync(file),project=get().id
 t.after(()=>db.close())
 const baseline={tokens:3}
 const rows=[{job:'a',body:JSON.stringify({job:'a',units:baseline,unknown:true,remote:true})}]
 const proof={project,batch:'test',baseline_digest:hash(canonical(baseline)),archive_digest:hash(canonical(rows)),receipts:{a:baseline},note:'独立测试回执'}
 db.prepare('DELETE FROM migration_anchor WHERE project=?').run(project)
 db.prepare('UPDATE ledger_migration SET baseline=? WHERE project=?').run(JSON.stringify(baseline),project)
 const upgrade=(evidence=proof,interrupt=false)=>store.atomic(()=>{
   const result=store.book.upgradeLegacy(get(),op,evidence)
   if(interrupt)throw Error('interrupted')
   return result
 })
 const prior=process.env.INREEL_LEDGER_REVIEWER
 t.after(()=>{if(prior)process.env.INREEL_LEDGER_REVIEWER=prior;else delete process.env.INREEL_LEDGER_REVIEWER})
 delete process.env.INREEL_LEDGER_REVIEWER
 assert.throws(()=>upgrade(),{code:'forbidden'})
 process.env.INREEL_LEDGER_REVIEWER=op
 assert.equal(report().migration_state,'legacy_requires_proof')
 assert.throws(()=>reserve('denied'),{code:'ledger_mismatch'})
 assert.throws(()=>upgrade(),{code:'ledger_mismatch'})
 db.prepare('INSERT INTO job_archive VALUES(?,?,?)').run(project,'a',rows[0].body)
 assert.throws(()=>upgrade({...proof,receipts:{b:baseline}} as any),{code:'ledger_mismatch'})
 const rehearsal=await rehearse(file,op,proof,dataDir)
 assert.deepEqual(rehearsal,{copy_only:true,before:'legacy_requires_proof',after:'verified',changed:true,repeated:false,unknown:1,batch:'test'})
 const preflight=store.book.preflightLegacy(get(),op,proof)
 assert.equal(preflight.ready,true)
 assert.equal(preflight.jobs,1)
 assert.equal(report().migration_state,'legacy_requires_proof')
 assert.throws(()=>store.book.preflightLegacy(get(),op,{...proof,archive_digest:'other'}),{code:'ledger_mismatch'})
 assert.throws(()=>upgrade(proof,true),/interrupted/)
 assert.equal(report().migration_state,'legacy_requires_proof')
 assert.equal(upgrade().changed,true)
 assert.equal(upgrade().changed,false)
 assert.equal(report().migration_state,'verified')
 assert.equal(report().unknown,1)
 assert.deepEqual(report().totals,baseline)
 db.prepare('UPDATE job_archive SET body=? WHERE project=?').run(rows[0].body.replace('true','false'),project)
 assert.equal(report().inconsistent,true)
 assert.throws(()=>upgrade(),{code:'ledger_mismatch'})
})
