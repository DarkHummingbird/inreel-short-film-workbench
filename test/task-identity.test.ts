import assert from 'node:assert/strict'
import test from 'node:test'
import {actor,sample,memory,offlineText} from './task-fixture.ts'
import {queue,worker,textReviewIsCurrent} from '../src/jobs.ts'
import {contracts} from '../src/contracts.ts'
import {hash} from '../src/common.ts'
import {openStore} from '../src/store.ts'
import {operationKey,ruleManifest,resultIdentity} from '../src/task-identity.ts'

for(const state of ['succeeded','failed','queued','running'])test('E17 修改生产系统词 '+state,async t=>{
 const env=process.env
 process.env={...env,MODEL_MODE:'mock',WORKBENCH_TEXT_ONLY:'1'}
 t.after(()=>{process.env=env})
 const {p}=sample()
 const run=()=>queue(p,actor,{task:'producer'})
 const old=run()
 if(state==='succeeded') {
   await worker(memory(p),undefined,async()=>assert.fail('不能外发')).start(p.id,old.id)
   assert.equal(old.state,state,JSON.stringify(old.error))
 } else old.state=state
 assert.equal(run().id,old.id)
 const c=contracts.producer,prompt=c.prompt+'\n保留原发言'
 try{
   contracts.producer={...c,prompt,fingerprint:hash(prompt)}
   assert.equal(run().id===old.id,['queued','running'].includes(state))
 }finally{contracts.producer=c}
})


test('E18 中断后换模型和换规则不能绕过未知确认，缺失证据不可恢复',async t=>{
 offlineText(t)
 const {p}=sample()
 const body={task:'producer'}
 const j=queue(p,actor,body)
 let calls=0
 await worker(memory(p),undefined,async()=>{
   calls++
   throw new TypeError('offline',{cause:{code:'ECONNRESET'}})
 }).start(p.id,j.id)
 assert.equal(j.state,'awaiting_query')
 const c=contracts.producer
 const send=()=>queue(p,actor,{...body,models:{text:'qwen4-max'}})
 const resume=()=>queue(p,actor,{...body,resume_review:j.id,confirm_unknown:true})
 assert.throws(send,{code:'unknown_confirmation_required'})
 try{
   contracts.producer={...c,inputSchema:{...c.inputSchema,description:'修订字段说明'}}
   assert.throws(()=>queue(p,actor,body),{code:'unknown_confirmation_required'})
   assert.throws(resume,{code:'rule_mismatch'})
 }finally{contracts.producer=c}
 delete j.rule_manifest
 delete j.operation_key
 assert.throws(send,{code:'unknown_confirmation_required'})
 assert.throws(resume,{code:'rule_mismatch'})
 assert.equal(calls,1)
 assert.equal(Object.keys(p.jobs).length,1)
})
test('E17 缺版本证据的旧成功稿只读，审核契约变更不继承通过',()=>{
 const {p,script}=sample()
 const body={task:'producer'}
 const old=queue(p,actor,body)
 old.state='succeeded'
 delete old.rule_manifest
 assert.notEqual(queue(p,actor,body).id,old.id)
 assert.equal(old.rule_manifest,undefined)
 const review=queue(p,actor,{task:'text_review',ref:script.ref})
 review.state='succeeded'
 assert.ok(textReviewIsCurrent(p,review))
 const c=contracts[review.plan.agent]
 try{
   contracts[review.plan.agent]={...c,outputSchema:{...c.outputSchema,description:'更新审核字段说明'}}
   assert.equal(textReviewIsCurrent(p,review),false)
 }finally{contracts[review.plan.agent]=c}
})

test('E18 已确认重试成功后默认显示成功子任务，不回到原中断',t=>{
   offlineText(t)
   const {p}=sample()
   const body={task:'producer'}
   const old=queue(p,actor,body)
   old.state='awaiting_query'
   const next=queue(p,actor,{...body,retry_of:old.id,confirm_unknown:true})
   next.state='succeeded'
   assert.equal(queue(p,actor,body).id,next.id)
})
test('E17 只改审核输出契约，生产原稿保留，旧审核不可复用',()=>{
 const {p,portrait}=sample()
 const old=queue(p,actor,portrait)
 old.state='succeeded'
 const c=contracts.text_review
 try{
   contracts.text_review={...c,outputSchema:{...c.outputSchema,description:'新增审核说明'}}
   const next=queue(p,actor,portrait)
   assert.notEqual(next.id,old.id)
   assert.equal(next.rule_manifest.prompt,old.rule_manifest.prompt)
   assert.equal(old.state,'succeeded')
 }finally{contracts.text_review=c}
})


test('E17 账号幂等回放保留原任务，换参冲突，越权拒绝',t=>{
 const store=openStore(':memory:')
 t.after(()=>store.close())
 const {p}=sample()
 store.save(p)
 const body={task:'producer',expected_version:p.version}
 let calls=0
 const apply=(account:string,extra={})=>store.mutate(p.id,account,'jobs',{...body,...extra},'same',project=>{
   calls++
   return queue(project,account,body).id
 })
 const first=apply(actor)
 const c=contracts.producer
 try{
   contracts.producer={...c,prompt:'另一版'}
   const again=apply(actor)
   assert.equal(again.replay,true)
   assert.equal(again.result,first.result)
   assert.throws(()=>apply(actor,{task_request:'另一请求'}))
   assert.throws(()=>apply('guest',{}))
   assert.equal(calls,1)
 }finally{contracts.producer=c}
})
test('E17 旧首帧模式、参考顺序、Skill 和模型能力单变量对照',()=>{
 const {p}=sample()
 const plan={task:'video',agent:'vfx',input:{keyframe_ref:'f',capabilities:{first_frame:true}}}
 const key=(extra:any)=>operationKey({...plan,...extra},null)
 assert.equal(key({}),key({video_mode:'first_frame'}))
 assert.equal(key({}),key({input:{...plan.input,capabilities:{first_frame:false},speaker_names:{a:'小林'}}}))
 const refs=[{ref:'a',role:'主图'},{ref:'b',role:'补图'}]
 const multi={video_mode:'references',video_references:refs}
 assert.notEqual(key(multi),key({...multi,video_references:[...refs].reverse()}))
 const result=(version:string)=>resultIdentity({},plan,ruleManifest(p,plan,{id:'vfx',version,fingerprint:'abc'},'相同系统消息'))
 assert.notEqual(result('1'),result('2'))
})
test('E17 已编辑提示词、原稿、仅准备三条路径分开，仅比对排队数据',async t=>{
 const {p}=sample()
 const env=process.env
 process.env={...env,MODEL_MODE:'mock',WORKBENCH_TEXT_ONLY:'1'}
 t.after(()=>{process.env=env})
 const body={task:'keyframe',shot_id:'S01'}
 const j=queue(p,actor,{...body,prompt_only:true})
 await worker(memory(p)).start(p.id,j.id)
 assert.equal(j.state,'succeeded',JSON.stringify(j.error))
 const original=j.result.response
 const edited=structuredClone(original)
 edited.result.image_prompt+=' 保留车窗。'
 process.env.WORKBENCH_TEXT_ONLY='0'
 const first=queue(p,actor,{...body,prepared_plan:original})
 const next=queue(p,actor,{...body,prepared_plan:edited})
 assert.notEqual(first.id,next.id)
 assert.notEqual(first.id,j.id)
 assert.equal(next.saved_agent_plan.source,'edited')
 assert.equal(queue(p,actor,{...body,prepared_plan:edited}).id,next.id)
 assert.equal(next.state,'queued')
 assert.deepEqual(p.assets,{})
})

test('E17 已排队的旧系统消息或旧审核规则不允许发送',async t=>{
 offlineText(t)
 for (const kind of ['production','review']){
   const {p,portrait}=sample()
   const job=queue(p,actor,portrait)
   if(kind==='production') job.agent_prompt+='旧版内容'
   else p.text_review_rules=[{id:'fresh',instruction:'更新自定义审核要求'}]
   let count=0
   await worker(memory(p),undefined,async()=>{count++;throw Error('禁止外部请求')}).start(p.id,job.id)
   assert.equal(count,0)
   assert.equal(job.state,'superseded')
   assert.equal(job.error.code,'rule_mismatch')
 }
})
