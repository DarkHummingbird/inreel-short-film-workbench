import {memberPasswords} from './login-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {createApp} from '../src/server.ts'
import {previewJob,previewBatch,queue,worker,confirmedDispatch,populateBatch,planLocalizedVideos} from '../src/jobs.ts'
import {setupControl} from './control-fixture.ts'
import {actor,op,sample,masterFixture} from './task-fixture.ts'
import {put} from '../src/workflow.ts'
import {batchSummary} from '../src/batch-control.ts'
import {modelStages} from '../src/model-capabilities.ts'
import {requestConfig} from '../src/dashscope.ts'

const fixed={task:'dispatch',dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty',auto_dispatch:true}
const producer={task:'producer'}
function routes(t:any){
  const c=setupControl(t)
  const {store,p,reply}=c
  store.save(p)
  const {app,background}=createApp(store,memberPasswords(),undefined,async(_,opts)=>reply(opts!))
  assert.equal(app.listening,false)
  const route=app.listeners('request')[0] as any
  let key=0
  async function post(path:string,body:any,account=actor){
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({expected_version:store.get(p.id).version,...body}))]),
      {method:'POST',url:'/api/projects/'+p.id+'/'+path,headers:{cookie:'workbench='+store.login(account),'idempotency-key':'offline-'+(++key)}})
    let status=0,result:any
    await route(req,{setHeader(){},writeHead(code:number){status=code},end(s:string){result=JSON.parse(s)}})
    return {status,...result}
  }
  return {...c,post,background}
}
test('F01 E20 模拟页面旧请求不能授权真实派工，拒绝时整个提交回滚',async t=>{
  const {p,post,store,calls,background}=routes(t)
  const body={...fixed,data:{raw:'阿哲在车站与小林分别，车开走了。',goal:'original_validation'}}
  const old=await post('brief/submit',body,op)
  await background.idle()
  assert.equal(old.status,409)
  assert.equal(store.get(p.id).current.brief,p.current.brief)
  assert.equal((await post('brief-dispatch',fixed)).status,409)
  assert.equal((await post('jobs',producer)).status,409)
  assert.deepEqual(calls,[])
  assert.deepEqual(store.book.calls(p.id),[])
  const pre=await post('jobs/preview',body,op)
  assert.equal((await post('brief/submit',{...body,preview_token:pre.preview_token},op)).status,200)
  await background.idle()
  assert.equal(calls.length,4)
})
for(const personal of [true,false])for(const token of [true,false]){
  test('F01 E18/E20 模拟派工两次恢复均不外发，重新确认才可继续 '+[personal,token],async t=>{
    const {p,store,reply,calls}=setupControl(t,personal)
    const who=p.members.director
    process.env.MODEL_MODE='mock'
    const flow=confirmedDispatch(p,op,{...fixed,...(token?{preview_token:previewBatch(p,op,{...fixed,data:{x:1}}).preview_token,data:{x:1}}:{})},true)
    store.save(p)
    process.env.MODEL_MODE='remote'
    const bg=worker(store,undefined,async(_,opts)=>reply(opts!))
    for(let i=0;i<2;i++){bg.recover();await bg.idle()}
    const state=store.get(p.id)
    assert.deepEqual(calls,[])
    assert.deepEqual(store.book.calls(p.id),[])
    assert.equal(Object.keys(state.jobs).length,0)
    assert.equal(state.brief_dispatch!.status,'failed')
    const retry={...fixed,retry:true}
    const preview=previewBatch(state,who,retry)
    store.update(p.id,q=>confirmedDispatch(q,who,{...retry,preview_token:preview.preview_token}))
    for(let i=0;i<2;i++){bg.recover();await bg.idle()}
    assert.equal(store.get(p.id).brief_dispatch!.operation_id,flow.operation_id)
    assert.equal(store.get(p.id).brief_dispatch!.status,'completed')
    assert.equal(calls.length,4)
  })
}
test('F01 单任务与派工预览区分模式',t=>{
  const {p}=setupControl(t)
  process.env.MODEL_MODE='mock'
  const single=previewJob(p,actor,producer),dispatch=previewBatch(p,actor,fixed)
  process.env.MODEL_MODE='remote'
  assert.throws(()=>queue(p,actor,{...producer,preview_token:single.preview_token}),{code:'preview_changed'})
  assert.throws(()=>confirmedDispatch(p,actor,{...fixed,preview_token:dispatch.preview_token}),{code:'preview_changed'})
  assert.deepEqual(p.jobs,{})
})
test('F02 E19 手工提示词计划换模式，填充和重建不能扩大授权',t=>{
  const {store}=setupControl(t)
  process.env.MODEL_MODE='mock'
  const {p}=sample(),bg=worker(store)
  const id=bg.planPrompts(p)!
  const parent=p.operations![id]
  process.env.MODEL_MODE='remote'
  assert.deepEqual(populateBatch(p,actor,id),[])
  assert.deepEqual(populateBatch(p,actor,id,true),[])
  assert.deepEqual(p.jobs,{})
  assert.equal(batchSummary(p,parent).counts.needs_confirmation,3)
})
test('F02 多语种计划在模式切换时拒绝建单，只检查内存元数据',t=>{
  setupControl(t)
  process.env.MODEL_MODE='mock'
  const {p,board,shots}=sample()
  p.languages=['zh-CN','en']
  const {shot_id}=shots[0],cut=put(p,actor,'cut',{cut:[{shot_id,dialogue:[]}]},null)
  for(const [slot,ref] of [['3',board.ref],['4',cut.ref]]){
    const id='check'+slot
    p.active[slot]=id;p.confirmations[id]={ref:id,artifact_ref:ref}
  }
  masterFixture(p)
  const frame='room@v1'
  p.assets[frame]={kind:'image',ref:frame,placeholder:true}
  board.data.keyframes[shot_id]=frame
  put(p,actor,'language',{reviewed:true,lines:[]},p.active['4'],'en')
  const id=planLocalizedVideos(p,actor,'en',{video:'wan2.7-i2v'})
  process.env.MODEL_MODE='remote'
  assert.deepEqual(populateBatch(p,actor,id),[])
  assert.equal(batchSummary(p,p.operations![id]).counts.needs_confirmation,1)
  assert.deepEqual(p.jobs,{})
})
for(const next of [800,200,null])test('F04 已确认 400，改为 '+next+' 后旧凭证和已排任务均不外发',async t=>{
  const {p,store,reply,calls}=setupControl(t)
  const model=previewJob(p,actor,producer).models.text
  process.env.INREEL_TEXT_OUTPUT_LIMITS=JSON.stringify({[model]:400})
  const preview=previewJob(p,actor,producer)
  const body={...producer,preview_token:preview.preview_token}
  const j=queue(p,actor,body)
  store.save(p)
  process.env.INREEL_TEXT_OUTPUT_LIMITS=JSON.stringify(next?{[model]:next}:{})
  assert.throws(()=>queue(p,actor,body),{code:'preview_changed'})
  await worker(store,undefined,async(_,opts)=>reply(opts!)).start(p.id,j.id)
  assert.deepEqual(calls,[])
  assert.deepEqual(store.book.calls(p.id),[])
  assert.equal(store.get(p.id).jobs[j.id].error.code,'preview_changed')
})
test('F04 视觉与无图规划分开登记上限和缺价',t=>{
  const {p}=setupControl(t)
  const c=requestConfig(p.id,undefined,'image','art')
  const rows=(asset?:string)=>modelStages({task:'layout_plan',agent:'art',input:{layout_context:{primary_view:{asset_ref:asset}}}},c)
  assert.equal(rows()[0].kind,'text')
  assert.equal(rows('fake')[0].unbounded,true)
  process.env.INREEL_TEXT_OUTPUT_LIMITS=JSON.stringify({[c.vision]:700})
  const stage=rows('fake')[0]
  assert.equal(stage.kind,'vision')
  assert.equal(stage.output_limit,700)
  assert.equal(stage.missing_price,true)
})
test('F01 旧派工缺执行许可，重启不会按当前配置补写远端授权',async t=>{
  const {p,brief,store,calls,reply}=setupControl(t)
  p.brief_dispatch={brief_ref:brief.ref,status:'running',step:'director',jobs:{}}
  store.save(p)
  const bg=worker(store,undefined,async(_,o)=>reply(o!))
  for(let i=0;i<2;i++){bg.recover();await bg.idle()}
  const q=store.get(p.id)
  assert.equal(q.brief_dispatch!.status,'failed')
  assert.equal(q.operations![q.brief_dispatch!.operation_id!].execution_mode,undefined)
  assert.deepEqual(calls,[])
  assert.deepEqual(store.book.calls(p.id),[])
})
test('F01 旧远端工单缺授权摘要，不能自动产生首笔预留',async t=>{
  const {p,store,calls,reply}=setupControl(t)
  const j=queue(p,actor,producer)
  delete p.operations![j.operation_id].links[0].authorization
  store.save(p)
  const bg=worker(store,undefined,async(_,o)=>reply(o!))
  bg.recover();await bg.idle()
  assert.equal(store.get(p.id).jobs[j.id].error.code,'preview_changed')
  assert.deepEqual(calls,[])
  assert.deepEqual(store.book.calls(p.id),[])
})
test('F01 预览凭证绑定原项目、执行者与重试目标，不能改变计费动作',t=>{
  const {p}=setupControl(t)
  const preview=previewJob(p,actor,producer)
  const job=queue(p,actor,{...producer,preview_token:preview.preview_token})
  job.state='failed'
  for(const [who,body] of [[op,producer],[actor,{...producer,retry_of:job.id}]] as const)
    assert.throws(()=>queue(p,who,{...body,preview_token:preview.preview_token}),{code:'preview_changed'})
  const other=setupControl(t)
  assert.throws(()=>queue(other.p,actor,{...producer,preview_token:preview.preview_token}),{code:'preview_changed'})
})
test('F01/F04 生产后调整上限，旧请求保留，重新确认后只补审核',async t=>{
  const {p,store,reply,calls}=setupControl(t)
  const flash='qwen3.8-flash'
  process.env.INREEL_TEXT_OUTPUT_LIMITS=JSON.stringify({[flash]:400})
  const j=queue(p,actor,producer)
  store.save(p)
  const limits:number[]=[]
  const bg=worker(store,undefined,async(_,o)=>{
    limits.push(JSON.parse(String(o!.body)).max_tokens)
    process.env.INREEL_TEXT_OUTPUT_LIMITS=JSON.stringify({[flash]:800})
    return reply(o!)
  })
  await bg.start(p.id,j.id)
  const q=store.get(p.id)
  assert.deepEqual(calls,['producer'])
  assert.equal(q.jobs[j.id].error.code,'preview_changed')
  assert.equal(q.jobs[j.id].auto_review.can_resume,true)
  const body={task:'producer',resume_review:j.id}
  const {previewContinuation}=await import('../src/jobs.ts')
  const {preview_token}=previewContinuation(q,actor,body)
  assert.throws(()=>previewContinuation(q,op,body),{code:'forbidden'})
  assert.throws(()=>queue(q,actor,{...body,preview_token:'stale'}),{code:'preview_changed'})
  const resumed=store.update(p.id,s=>queue(s,actor,{...body,preview_token})).result
  await bg.start(p.id,resumed.id)
  assert.deepEqual(calls,['producer','review:brief_preparation'])
  assert.deepEqual(limits,[400,800])
  assert.equal(store.get(p.id).jobs[resumed.id].state,'succeeded')
  assert.equal(store.book.calls(p.id).length,2)
})
test('F02 分镜自动批次换模式，两次恢复不新增工单和预留，重新确认限未建目标',async t=>{
  const {store,calls,reply}=setupControl(t)
  process.env.MODEL_MODE='mock'
  const {p,board}=sample()
  const j=queue(p,actor,{task:'storyboard',prepare_initial_prompts:true})
  j.state='succeeded'
  j.result={artifact_ref:board.ref}
  const bg=worker(store,undefined,async(_,o)=>reply(o!))
  const id=bg.planPrompts(p,j.operation_id)!
  store.save(p)
  process.env.MODEL_MODE='remote'
  for(let i=0;i<2;i++){bg.recover();await bg.idle()}
  const q=store.get(p.id)
  assert.deepEqual(Object.keys(q.jobs),[j.id])
  assert.deepEqual(calls,[])
  assert.deepEqual(store.book.calls(p.id),[])
  const parent=q.operations![id]
  assert.equal(batchSummary(q,parent).counts.needs_confirmation,3)
  const retry={task:'batch_repair',operation_id:id}
  const stale=previewBatch(q,actor,retry)
  assert.throws(()=>previewBatch(q,op,retry),{code:'forbidden'})
  process.env.INREEL_TEXT_OUTPUT_LIMITS='{"qwen3.8-flash":512}'
  assert.throws(()=>populateBatch(q,actor,id,true,stale.preview_token),{code:'preview_changed'})
  const pre=previewBatch(q,actor,retry)
  const ids=populateBatch(q,actor,id,true,pre.preview_token)
  assert.equal(ids.length,3,JSON.stringify(parent.items))
  assert.ok(ids.every(k=>q.jobs[k].plan.prompt_only&&q.jobs[k].config.adapter==='remote'))
  assert.deepEqual(populateBatch(q,actor,id),[])
  assert.equal(batchSummary(q,parent).total,3)
})
test('F02 手工批次逐项绑定预览，授权变化不改动待核项',t=>{
  const {store}=setupControl(t)
  const {p}=sample(),bg=worker(store)
  const {preview_token}=previewBatch(p,actor,{task:'prepare_prompts'})
  const id=bg.planPrompts(p,undefined,preview_token)!
  const parent=p.operations![id]
  assert.ok(parent.items!.every(i=>i.preview))
  const [first]=parent.items!
  const prior=queue(p,actor,{task:'reference',character_id:first.target,portrait_layout:'four',prompt_only:true})
  prior.state='awaiting_query'
  first.state='linked';first.job=prior.id
  process.env.INREEL_TEXT_OUTPUT_LIMITS='{"qwen3.8-flash":512}'
  assert.deepEqual(populateBatch(p,actor,id),[])
  assert.deepEqual(batchSummary(p,parent).counts,{awaiting_query:1,needs_confirmation:2})
  const retry=previewBatch(p,actor,{task:'batch_repair',operation_id:id})
  assert.equal(populateBatch(p,actor,id,true,retry.preview_token).length,2)
  assert.equal(first.job,prior.id)
  assert.equal(p.jobs[prior.id].state,'awaiting_query')
})
test('F04 视觉有额度时区分缺上限和缺价，元数据进入假传输后按实际窗口预留',async t=>{
  const {p}=setupControl(t)
  const c=requestConfig(p.id,undefined,'image','art')
  process.env.INREEL_PROJECT_MAX_CNY='20'
  const inspect=(priced:boolean)=>modelStages({task:'layout_plan',agent:'art',input:{layout_context:{primary_view:{asset_ref:'metadata'}}}},
    c,{},priced?{by_model:{[c.vision]:[1,2]}}:{})[0]
  assert.match(inspect(true).budget_blocked,/上限/)
  process.env.INREEL_TEXT_OUTPUT_LIMITS=JSON.stringify({[c.vision]:700})
  assert.match(inspect(false).budget_blocked,/单价/)
  const stage=inspect(true)
  assert.equal(stage.budget_blocked,undefined)
  const {tokenParameter}=await import('../src/text-budget.ts')
  const {modelRequest}=await import('../src/model-client.ts')
  const {quote}=await import('../src/operation-ledger.ts')
  const {routeFor}=await import('../src/model-router.ts')
  const wires:any[]=[]
  const request=modelRequest(c,()=>{},async(_,opts)=>{
    assert.equal(JSON.parse(String(opts!.body)).max_tokens,700)
    return Response.json({id:'fake'})
  },'',w=>wires.push(w))
  await request('',{model:c.vision,...tokenParameter(c.vision),messages:[]},false,'agent',routeFor(c.vision,c,true))
  assert.equal(wires.length,1)
  const wire=wires[0]
  assert.equal(wire.maxTokens,700)
  const pricing={price_snapshot:{by_model:{[c.vision]:[1,2]}}}
  assert.equal(quote(pricing,wire).bound,(wire.bytes+1024+1400)/1000)
  assert.equal(quote(pricing,{...wire,maxTokens:undefined}).bound,null)
  assert.equal(quote({},wire).bound,null)
})
test('F01 发出首笔后撤销操作授权，审核不外发，已收回执保留',async t=>{
  const {p,store,reply,calls}=setupControl(t)
  const job=queue(p,actor,producer)
  store.save(p)
  await worker(store,undefined,async(_,o)=>{
    const response=reply(o!)
    store.update(p.id,q=>{delete q.operations![job.operation_id].links[0].authorization})
    return response
  }).start(p.id,job.id)
  const q=store.get(p.id)
  assert.deepEqual(calls,['producer'])
  assert.equal(q.jobs[job.id].error.code,'preview_changed')
  assert.equal(store.book.calls(p.id).length,1)
  assert.equal(store.book.report(q).totals.input_tokens,7)
})
test('F01 团队发起人已变更，原派工不能建立新的远端子工单',async t=>{
  const {p,store,reply,calls}=setupControl(t)
  const body={...fixed,data:p.artifacts[p.current.brief].data}
  confirmedDispatch(p,op,{...body,preview_token:previewBatch(p,op,body).preview_token},true)
  p.members.operations='replacement'
  store.save(p)
  await worker(store,undefined,async(_,o)=>reply(o!)).startBriefDispatch(p.id)
  assert.deepEqual(calls,[])
  assert.equal(store.get(p.id).brief_dispatch!.status,'failed')
  assert.deepEqual(store.get(p.id).jobs,{})
})
test('F02 手工预览服务端拒绝缺凭证和旧上限，失败事务不遗留空操作',async t=>{
  const {p,store,post,calls}=routes(t)
  const fixture=sample().p
  store.update(p.id,q=>Object.assign(q,{artifacts:fixture.artifacts,active:fixture.active,current:fixture.current,
    confirmations:fixture.confirmations,assets:fixture.assets}))
  const preview=await post('jobs/preview',{task:'prepare_prompts'})
  assert.equal(preview.targets.length,3)
  assert.equal((await post('prepare-initial-prompts',{})).status,409)
  process.env.INREEL_TEXT_OUTPUT_LIMITS='{"qwen3.8-flash":700}'
  assert.equal((await post('prepare-initial-prompts',{preview_token:preview.preview_token})).status,409)
  assert.deepEqual(calls,[])
  assert.deepEqual(Object.keys(store.get(p.id).operations??{}),[])
})
test('F02 页面在确认前列出本次模式、待创建目标、输出窗口并向后台传递新凭证',async()=>{
  const {readFileSync}=await import('node:fs')
  const {runInNewContext}=await import('node:vm')
  const src=readFileSync('public/app.js','utf8')
  const project={id:'p',operations:{b:{initiator:actor}}}
  const posted:any[]=[]
  let submit:any
  const panel=runInNewContext(src.slice(src.indexOf('function stageSummary'),src.indexOf('function modelReceipts'))+
    src.slice(src.indexOf('function accountingPanel'),src.indexOf('function jobsPage()'))+';accountingPanel',{
      x:String,project,session:{account:actor},base:()=>'/p',operationControl:()=>'',button:(s,f)=>{submit=f;return s},
      api:async()=>({execution_mode:'remote',items:[{target:'S02'}],stages:[{stage:'main',model:'fake',configured:true,output_limit:800}],preview_token:'new'}),
      confirmAction:async(message,options)=>{assert.match(message,/费用/);assert.match(options.detail,/S02.*800/);return true},
      write:async(...args)=>posted.push(args),refreshLists:async()=>{}})
  const html=panel({id:'p',ops:{batches:[{id:'b',total:1,counts:{needs_confirmation:1},items:[]}]}})
  assert.match(html,/待重新确认 1/)
  await submit()
  assert.equal(JSON.stringify(posted),JSON.stringify([['operations/b/repair',{preview_token:'new'}]]))
})
