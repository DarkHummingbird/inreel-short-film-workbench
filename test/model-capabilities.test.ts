import {masterFixture} from './task-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {checkCapability,modelStages} from '../src/model-capabilities.ts'
import {dashscopeConfig} from '../src/dashscope.ts'
import {sample,actor,op,offlineText,memory} from './task-fixture.ts'
import {previewJob,queue,worker,confirmedDispatch,previewBatch,queueLocalizedVideos} from '../src/jobs.ts'

import {setupControl} from './control-fixture.ts'
import {apply,put} from '../src/workflow.ts'
import {hash} from '../src/common.ts'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const config={...dashscopeConfig(),video:'wan2.7-i2v',workspace:'offline',apiKey:'fake'}
test('声明、账号配置和任务实测分开，模态、参考、时长和分辨率逐一过滤',()=>{
  const video={kind:'video',mode:'first_frame',references:1,duration_ms:6000,resolution:'720P'}
  assert.doesNotThrow(()=>checkCapability(config,video))
  for(const patch of [{duration_ms:16000},{mode:'references'},{references:2},{resolution:'1440P'},{mode:'unknown'}])
    assert.throws(()=>checkCapability(config,{...video,...patch}))
  for(const references of [0,11])assert.throws(()=>checkCapability({...config,video:'happywan'},{...video,mode:'references',references}))
  assert.doesNotThrow(()=>checkCapability({...config,video:'happywan'},{...video,mode:'references',references:10,duration_ms:45000}))
  assert.throws(()=>checkCapability(config,{kind:'speech',language:'xx'}))
  assert.throws(()=>checkCapability(config,{kind:'text',model:'happywan'}))
  assert.throws(()=>checkCapability(config,{kind:'speech',language:'en',model:'sambert-waan-v1'}))
  assert.doesNotThrow(()=>checkCapability(config,{kind:'speech',language:'th',model:'sambert-waan-v1'}))
  assert.equal(modelStages({task:'video'}, {...config,video:'unknown'}, {}, {}, 'video').at(-1).declared,false)
  assert.throws(()=>checkCapability(config,{kind:'vision',model:'qwen-plus',references:1}))
  assert.throws(()=>checkCapability(config,{kind:'image',references:11}))
  assert.throws(()=>checkCapability({...config,text:'qwen-plus'},{kind:'text',format:'json_schema'}))
  const stages=modelStages({task:'writer',agent:'writer',input:{}},config,{},{} )
  assert.ok(stages.every(s=>s.declared&&s.configured&&s.verified===null))
  assert.ok(stages.some(s=>s.missing_price))
})
test('单次覆盖不改变审核岗位，改模型、改分组和项目输入后预览失效',t=>{
  offlineText(t)
  const {p}=sample()
  const request={task:'storyboard',models:{text:'qwen-plus',video:'happywan'},segment_seconds:8}
  const preview=previewJob(p,actor,request)
  assert.equal(preview.stages.find(s=>s.stage==='main').source,'override')
  assert.notEqual(preview.stages.find(s=>s.stage==='review').model,'qwen-plus')
  assert.ok(preview.stages.some(s=>s.stage==='repair'&&s.conditional))
  const approved={...request,preview_token:preview.preview_token}
  assert.equal(typeof approved.preview_token,'string')
  for(const change of [{segment_seconds:9},{models:{...request.models,text:'qwen4-max'}}])
    assert.throws(()=>queue(p,actor,{...approved,...change}),{code:'preview_changed'})
  const job=queue(p,actor,approved)
  assert.equal(job.preview_token,preview.preview_token)
  assert.doesNotMatch(JSON.stringify(job.stages),/apiKey|endpoint|workspace/)
})

function scenario(t:import('node:test').TestContext,env={}){
  const {p,store,reply}=setupControl(t)
  Object.assign(process.env,env)
  const request={task:'producer'}
  const preview=previewJob(p,actor,request)
  const job=queue(p,actor,{...request,preview_token:preview.preview_token})
  store.save(p)
  const sent:any[]=[]
  async function execute(transform:(out:any)=>Response=Response.json){
    await worker(store,undefined,async(_,opts)=>{
      sent.push(JSON.parse(String(opts!.body)))
      return transform(await reply(opts!).json())
    }).start(p.id,job.id)
    return store.get(p.id).jobs[job.id]
  }
  return {preview,execute,sent}
}

test('E17 主任务与独立审核逐次核对最终系统词指纹、请求模型、实返别名与缺值',async t=>{
  const {preview,execute,sent}=scenario(t)
  const job=await execute(out=>Response.json(sent.length===1?{...out,model:'actual-2026'}:out))
  assert.equal(job.state,'succeeded',JSON.stringify(job.error))
  const {agent,text_reviewer_1:review}=job.provider_receipts
  for(const [i,receipt] of [agent,review].entries()){
    assert.equal(receipt.requested_model,sent[i].model)
    assert.equal(receipt.wire_prompt_hash,hash(sent[i].messages[0].content))
    assert.ok(receipt.wire_format_hash)
  }
  assert.equal(agent.actual_model,'actual-2026')
  assert.equal(review.actual_model,null)
  assert.ok(review.task_spec.fragments.some(f=>f.id==='review-facts'))
  const app=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const [summary,receipts]=runInNewContext(app+';[stageSummary(rows),modelReceipts(testReceiptJob)]',
    {rows:preview.stages,testReceiptJob:job,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.match(summary,/文字审核/)
  assert.match(receipts,/返回 未知/)
  assert.match(receipts,/actual-2026/)
  assert.doesNotMatch(receipts,/apiKey|workspace|末班车/)
})
for(const [code,owner,message] of [['provider_schema','adapter','response_format unsupported'],['model_paused','model_config','unavailable']]){
  test('E18 '+code+' 转交责任方，禁止更换模型重投',async t=>{
    const {execute,sent}=scenario(t)
    const job=await execute(()=>Response.json({error:{code:code==='model_paused'?'ModelSuspended':'InvalidParameter',message}},{status:400}))
    assert.equal(job.error?.code,code)
    assert.equal(job.error.owner,owner)
    assert.equal(sent.length,1)
  })
}
test('E18 答复中断按未知停下，不自动重试',async t=>{
  const {execute,sent}=scenario(t)
  const job=await execute(()=>{throw Object.assign(new Error('interrupted'),{code:'ECONNRESET'})})
  assert.equal(job.error?.code,'provider_unknown')
  assert.equal(job.state,'awaiting_query')
  assert.equal(sent.length,1)
})
test('E18 已启用费用上限，用量未报不可按零元继续审核',async t=>{
  const {execute,sent}=scenario(t,{INREEL_TEXT_PRICES:'{"qwen3.8-flash":[1,1]}',INREEL_TEXT_JOB_MAX_CNY:'2'})
  const job=await execute(out=>{delete out.usage;return Response.json(out)})
  assert.equal(job.error?.code,'text_budget_limit')
  assert.equal(sent.length,1)
  assert.equal(job.provider_receipts.agent.usage_status,'unknown')
  assert.equal(job.provider_receipts.agent.text_cost,null)
})
for(const [key,value,code] of [['INREEL_PAUSED_MODELS','qwen3.8-flash','model_paused'],
  ['DASHSCOPE_WORKSPACE_ID','changed','provider_changed'],['INREEL_TEXT_PRICES','{"qwen3.8-flash":[1,1]}','preview_changed']]){
  test('E18 排队后变化 '+key+' 在传输前拦截',async t=>{
    const {execute,sent}=scenario(t)
    process.env[key]=value
    const job=await execute()
    assert.equal(job.error?.code,code)
    assert.equal(sent.length,0)
  })
}


test('E18 派工在确认和生成子任务时均核对路由，价格变化停止发出',async t=>{
  const {p,store,reply,calls}=setupControl(t)
  const body={task:'dispatch',auto_dispatch:true,dispatch_policy:'fixed',models:{text:'qwen-plus'}}
  const preview=previewBatch(p,actor,body)
  assert.deepEqual([...new Set(preview.stages.map(s=>s.group))],['producer','creative'])
  const approved={...body,preview_token:preview.preview_token}
  assert.throws(()=>confirmedDispatch(p,actor,{...approved,dispatch_policy:'director'}),{code:'preview_changed'})
  assert.equal(p.brief_dispatch,undefined)
  const flow=confirmedDispatch(p,actor,approved)
  assert.ok(flow.route_snapshot)
  store.save(p)
  process.env.INREEL_TEXT_PRICES='{"qwen-plus":[1,1]}'
  await worker(store,undefined,async(_,opts)=>reply(opts!)).startBriefDispatch(p.id)
  const after=store.get(p.id).brief_dispatch!
  assert.equal(after.status,'failed')
  assert.match(after.error,/预览/)
  assert.deepEqual(calls,[])
})

test('E16 多语批量预览绑定每镜的实际模式与译稿，过期时零入队',t=>{
  offlineText(t)
  const {p,board,shots}=sample()
  p.languages=['zh-CN','en']
  const {shot_id}=shots[0]
  const item=put(p,actor,'cut',{cut:[{shot_id,dialogue:[]}]},null)
  for(const [slot,ref] of [['3',board.ref],['4',item.ref]]){
    const id='check'+slot
    p.active[slot]=id
    p.confirmations[id]={ref:id,artifact_ref:ref}
  }
  masterFixture(p)
  const frame='room@v1'
  p.assets[frame]={kind:'image',ref:frame,placeholder:true}
  board.data.keyframes[shot_id]=frame
  const body={task:'video',localized_batch:true,language:'en',models:{video:'wan2.7-i2v'}}
  const newLanguage=()=>put(p,actor,'language',{reviewed:true,lines:[]},p.active['4'],'en')
  newLanguage()
  const preview=previewBatch(p,actor,body)
  assert.ok(preview.stages.some(s=>s.stage==='media'&&s.group===shot_id))
  newLanguage()
  assert.throws(()=>queueLocalizedVideos(p,actor,body.language,body.models,preview.preview_token),{code:'preview_changed'})
  assert.equal(Object.keys(p.jobs).length,0)
})
test('E10 多参考提示词预览绑定参考用途，不调用视频模型',t=>{
  offlineText(t)
  const {p,shots}=sample()
  const ref='room@v1'
  p.assets[ref]={kind:'image',ref,placeholder:true}
  const request={task:'video',prompt_only:true,shot_id:shots[0].shot_id,models:{video:'happywan'},
    video_mode:'references',reference_images:[{ref,role:'影院'}]}
  const preview=previewJob(p,actor,request)
  assert.equal(preview.stages.some(s=>s.kind==='video'),false)
  assert.throws(()=>queue(p,actor,{...request,reference_images:[{ref,role:'车站'}],
    preview_token:preview.preview_token}),{code:'preview_changed'})
  const job=queue(p,actor,{...request,preview_token:preview.preview_token})
  assert.equal(job.task_spec.skill.id,'happywan-video')
})

test('E01 提交新需求前可核对自动派工，确认后沿用同一份模型选择',async t=>{
  const {p,store,reply,calls}=setupControl(t)
  const body={task:'dispatch',auto_dispatch:true,dispatch_policy:'fixed',models:{text:'qwen-plus'},
    data:{theme:'BG',goal:'original_validation',raw:'新需求，阿哲和小林在车站分别。',target_languages:['zh-CN']}}
  const preview=previewBatch(p,op,body)
  apply(p,op,'brief.submit',body)
  const approved={...body,preview_token:preview.preview_token}
  assert.throws(()=>confirmedDispatch(p,op,{...approved,data:{raw:'改动'}},true),{code:'preview_changed'})
  confirmedDispatch(p,op,approved,true)
  store.save(p)
  await worker(store,undefined,async(_,opts)=>reply(opts!)).startBriefDispatch(p.id)
  const state=store.get(p.id),flow=state.brief_dispatch!
  assert.equal(flow.status,'completed',flow.error)
  assert.deepEqual(calls,['producer','review:brief_preparation','creative','review:creative'])
  for(const key of ['producer','creative']){
    const rows=state.jobs[flow.jobs[key]].stages
    assert.deepEqual(rows,preview.stages.filter(s=>s.group===key).map(({group,...row})=>row))
  }
})
test('E07 勾选分镜后准备人物和场景提示词，附加美术使用自身配置',t=>{
  offlineText(t)
  const {p}=sample()
  const body={task:'storyboard',models:{text:'qwen-plus'},prepare_initial_prompts:true}
  const preview=previewJob(p,actor,body)
  const child=preview.stages.filter(s=>s.group==='art')
  assert.ok(child.length>1&&child.every(s=>s.kind==='text'&&s.conditional&&s.model!=='qwen-plus'))
  assert.throws(()=>queue(p,actor,{...body,prepare_initial_prompts:false,preview_token:preview.preview_token}),{code:'preview_changed'})
  const record=queue(p,actor,{...body,preview_token:preview.preview_token})
  assert.ok(record.prompt_routes)
})
test('E18 主任务已答复后改价，保留回执，审核发送前停止',async t=>{
  const {execute,sent}=scenario(t)
  const job=await execute(out=>{
    process.env.INREEL_TEXT_PRICES='{"qwen3.8-flash":[1,1]}'
    return Response.json(out)
  })
  assert.equal(job.error?.code,'preview_changed')
  assert.equal(job.provider_receipts.agent.request_id,'offline-1')
  assert.equal(sent.length,1)
})

test('E18 原媒体回执只允许在原连接查询，暂停后可查，绝无重新投递',async t=>{
  offlineText(t)
  const {p}=sample()
  const {apiKey,...safe}=dashscopeConfig()
  const id='history'
  p.jobs[id]={id,actor,state:'awaiting_query',provider_job_id:'prior-task',plan:{task:'video',agent:'vfx'},
    config:{...safe,adapter:'remote',text:'ark:retired'},provider_receipts:{agent:{plan:{result:{}}},video:{requested_model:safe.video}}}
  const calls:any[]=[]
  const bg=worker(memory(p),undefined,async(url,opts)=>{
    calls.push([String(url),opts?.method])
    return Response.json({output:{task_status:'PENDING'}})
  })
  process.env.DASHSCOPE_WORKSPACE_ID='changed'
  await bg.start(p.id,id,true)
  assert.equal(p.jobs[id].state,'awaiting_query')
  assert.equal(p.jobs[id].error.code,'provider_changed')
  assert.deepEqual(calls,[])
  process.env.DASHSCOPE_WORKSPACE_ID=safe.workspace
  process.env.INREEL_PAUSED_MODELS=safe.video
  await bg.start(p.id,id,true)
  assert.deepEqual(calls,[['https://'+safe.workspace+'.'+safe.region+'.maas.aliyuncs.com/api/v1/tasks/prior-task','GET']])
  assert.equal(p.jobs[id].state,'awaiting_query')
  assert.equal(p.jobs[id].provider_job_id,'prior-task')
})

test('审核补证沿用审核模型，争议复查才使用单列的岗位模型',()=>{
  const reviewText='qwen3.7-plus'
  const configWithRoles={...config,reviewText,agentModels:{text_review:reviewText,review_recheck:'qwen4-max'}}
  const rows=modelStages({task:'writer',agent:'writer',automatic_review_fingerprint:'rules'},configWithRoles)
  assert.equal(rows.find(s=>s.stage==='recheck').model,reviewText)
  assert.equal(rows.find(s=>s.stage==='appeal').model,'qwen4-max')
  assert.ok(rows.filter(s=>['recheck','appeal'].includes(s.stage)).every(s=>s.source==='role'&&s.conditional))
})
