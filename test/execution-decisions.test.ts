import test from 'node:test'
import assert from 'node:assert/strict'
import {setupControl} from './control-fixture.ts'
import {worker,queue,previewJob,enqueueOperation,previewBatch,confirmedDispatch,checkDataPolicy} from '../src/jobs.ts'
import {actor,op,sample} from './task-fixture.ts'
import {releaseImpact,releaseId} from '../src/agent-ops.ts'
import {contracts} from '../src/contracts.ts'
import {recoveryAction} from '../src/execution.ts'
import {apply} from '../src/workflow.ts'
import {fixture,clone} from '../src/common.ts'
import {setPaused} from '../src/operations.ts'
import {disposition} from '../src/recovery-policy.ts'
import {accounting} from './ledger-fixture.ts'

for(const mode of ['noPro','unchanged','post','producer','beforePreview','afterPreview','afterQueue','duringCreative','duringReview'])
test('2.8 3.4 来源冻结 '+mode,async t=>{
const postBefore=contracts.post.fingerprint,prodBefore=contracts.producer.fingerprint
t.after(()=>{delete process.env.INREEL_FROZEN_RELEASES;contracts.post.fingerprint=postBefore;contracts.producer.fingerprint=prodBefore})
const {p,store,calls,reply}=setupControl(t,false,'series_promotion');
apply(p,actor,'characters',{data:structuredClone(fixture.script.characters)})
const j=mode==='noPro'?null:queue(p,actor,{task:'producer'});store.save(p)
let read=[],old=null;let afterFreeze=null;const freeze=()=>{if(!old)throw Error("no source");process.env.INREEL_FROZEN_RELEASES=old;afterFreeze=calls.length}
const bg=worker(store,undefined,async(_,o)=>{const input=JSON.parse(JSON.parse(o.body).messages[1].content);read.push(input.promotion_analysis?.core_promise??null);const result=reply(o);if((mode==="duringCreative"&&calls.at(-1)==="creative")||(mode==="duringReview"&&calls.at(-1)==="review:creative"))freeze();return result})
if(j){await bg.start(p.id,j.id);await bg.idle()}
const z=store.get(p.id);old=releaseId()
if(!['noPro','unchanged','producer'].includes(mode)) contracts.post.fingerprint='other'
if(mode==='producer')contracts.producer.fingerprint='updated'
if(mode==='beforePreview')freeze()
let rejected=false;try{
 const b={task:'creative'}
 const preview=previewJob(z,actor,b)
 if(mode==="afterPreview")freeze();const {job}=enqueueOperation(z,actor,{...b,preview_token:preview.preview_token});store.save(z)
 if(mode==="afterQueue")freeze();await bg.start(z.id,job.id);await bg.idle()

}catch(e){assert.ok(['source_changed','release_frozen','preview_changed'].includes(e.code),String(e));rejected=true}
const success=['noPro','unchanged','post'].includes(mode)
assert.equal(!!store.get(p.id).current.concept,success)
if(afterFreeze!=null)assert.deepEqual(calls.slice(afterFreeze),[])
if(rejected)assert.equal(success,false)
const final=store.get(p.id)
const ledger=store.book.report(final)
t.diagnostic('evidence '+JSON.stringify({test:'T03',mode,read,calls,after:afterFreeze===null?null:calls.slice(afterFreeze),
  concept:final.current.concept??null,rejected,unknown:ledger.unknown,money:ledger.money,
  jobs:Object.values(final.jobs).map(j=>({task:j.plan.task,state:j.state,receipt:!!j.provider_receipts?.agent,reason:j.error?.code}))}))
})
for(const change of ['normal','freeze','producer','post'])test('3.4 3.7 暂停后移交 '+change,async t=>{
const {p,store,calls,reply}=setupControl(t);
 const b={task:'dispatch',dispatch_policy:'fixed',auto_dispatch:true};
 const f=confirmedDispatch(p,actor,{...b,preview_token:previewBatch(p,actor,b).preview_token});store.save(p);
 const old=releaseId(), c=contracts[change], prev=c?.fingerprint
 const bg=worker(store,undefined,async(_,o)=>{const r=reply(o);if(calls.length===2)store.update(p.id,z=>setPaused(z,actor,f.operation_id,true));return r});
 await bg.startBriefDispatch(p.id);await bg.idle()
 let q=store.get(p.id);assert.equal(store.get(p.id).current.characters,undefined)
 t.after(()=>{delete process.env.INREEL_FROZEN_RELEASES;if(c)c.fingerprint=prev})
 if(change!=='normal')process.env.INREEL_FROZEN_RELEASES=old
 if(c)c.fingerprint='synthetic-'+change
 const reboot=worker(store,undefined,async(_,o)=>reply(o))
 reboot.recover();await reboot.idle();assert.equal(store.get(p.id).current.characters,undefined)
 store.update(p.id,z=>setPaused(z,actor,f.operation_id,false))
 reboot.wake(p.id,f.operation_id);await reboot.idle();reboot.recover();await reboot.idle()
 q=store.get(p.id);
assert.equal(!!q.current.characters,change==='normal')
assert.equal(!!q.current.concept,change==='normal')
assert.equal(calls.length,change==='normal'?4:2)
})

test('3.1 3.5 T06 未决优先于断点，回退动作一致',()=>{
 const {p}=sample()
 const j=p.jobs.J={id:'J',release_id:'old',state:'awaiting_query',plan:{task:'creative'},
   auto_review:{can_resume:true},review_checkpoint:{progress:{steps:[1]}}}
 assert.equal(recoveryAction(j,false),'reconcile')
 assert.equal(recoveryAction(j,true),'query')
 assert.equal(disposition(j,true),'reconcile')
 assert.equal(releaseImpact(p,'old')[0].status,'sent')
 assert.equal(disposition(j,true,true),'replay')
})
test('3.2 T05 显式重试不可复用冻结成功稿',async t=>{
 const fp=contracts.post.fingerprint
 t.after(()=>{delete process.env.INREEL_FROZEN_RELEASES;contracts.post.fingerprint=fp})
 const {p,store,calls,reply}=setupControl(t);
const body={task:'producer'};const j=queue(p,actor,body);j.state='failed';const b={...body,retry_of:j.id},r=queue(p,actor,b);store.save(p);
const bg=worker(store,undefined,async(_,o)=>reply(o));await bg.start(p.id,r.id);await bg.idle()
const orig=store.get(p.id);const old=orig.jobs[r.id].release_id;
 assert.equal(orig.jobs[r.id].state,'succeeded')
 assert.equal(queue(clone(orig),actor,b).id,r.id)
 process.env.INREEL_FROZEN_RELEASES=old
 contracts.post.fingerprint='other'
 assert.throws(()=>queue(clone(orig),actor,b),{code:'release_frozen'})
 assert.notEqual(queue(clone(orig),actor,body).id,r.id)
 assert.equal(calls.length,2)
})
test('3.3 T07 原文和参考用途分区',()=>{
 const {p}=sample()
 p.provider_policy={'fake@cn':['text','source']}
 const plan=queue(p,actor,{task:'producer'}).plan
 checkDataPolicy(p,plan,'fake','cn')
 assert.throws(()=>checkDataPolicy(p,plan,'fake','us'))
 plan.input_snapshot.categories.push('reference')
 assert.throws(()=>checkDataPolicy(p,plan,'fake','cn'))
})
test('3.6 T07 超预留独立核实保留原费用',t=>{
 const {store,get,update,report,reserve,receipt,operation}=accounting(t)
 reserve('a',2)
 receipt('a',3)
 assert.equal(report().money.CNY.overrun,1)
 assert.throws(()=>reserve('b',1,{limits:{operation:1000}}),{code:'budget_overrun'})
 const verify=who=>update(p=>store.book.reconcile(p,who,'a','凭证001'))
 assert.throws(()=>verify(actor))
 const prior=process.env.INREEL_LEDGER_REVIEWER
 t.after(()=>{if(prior)process.env.INREEL_LEDGER_REVIEWER=prior;else delete process.env.INREEL_LEDGER_REVIEWER})
 process.env.INREEL_LEDGER_REVIEWER=op
 verify(op)
 assert.deepEqual(report().unverified,[])
 assert.equal(report().money.CNY.overrun,1)
 reserve('c')
 assert.equal(report().money.CNY.reserved,1)
 update(p=>{
   const x=p.operations[operation.id]
   x.holds={budget_unknown:{at:'now',owner:op,reason:'缺价'}}
   process.env.INREEL_OPERATION_MAX_CNY='4'
   try{
     setPaused(p,actor,x.id,true)
     assert.ok(setPaused(p,actor,x.id,false).paused)
     assert.ok(x.holds.budget_unknown)
   }finally{delete process.env.INREEL_OPERATION_MAX_CNY}
 })
})

test('3.2 3.5 解冻后两次恢复不重发，明确预检后另建单',async t=>{
 const {p,store,calls,reply}=setupControl(t)
 const body={task:'producer'}
 const prepare=q=>enqueueOperation(q,actor,{...body,preview_token:previewJob(q,actor,body).preview_token}).job
 const j=prepare(p)
 store.save(p)
 t.after(()=>{delete process.env.INREEL_FROZEN_RELEASES})
 process.env.INREEL_FROZEN_RELEASES=j.release_id
 const bg=worker(store,undefined,async(_,opts)=>reply(opts))
 await bg.start(p.id,j.id)
 assert.equal(store.get(p.id).jobs[j.id].error.code,'release_frozen')
 delete process.env.INREEL_FROZEN_RELEASES
 for(let i=0;i<2;i++){await bg.recover();await bg.idle()}
 assert.deepEqual(calls,[])
 const q=store.get(p.id)
 const next=prepare(q)
 assert.notEqual(next.id,j.id)
 assert.equal(q.jobs[j.id].state,'superseded')
 store.save(q)
 await bg.start(p.id,next.id);await bg.idle()
 assert.deepEqual(calls,['producer','review:brief_preparation'])
})
