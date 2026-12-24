import test from 'node:test'
import assert from 'node:assert/strict'
import {createProject,openStore} from '../src/store.ts'
import {apply} from '../src/workflow.ts'
import {queue,worker} from '../src/jobs.ts'
import {chatClient} from '../src/model-client.ts'
import {dashscopeConfig,textStatus} from '../src/dashscope.ts'
import {contracts} from '../src/contracts.ts'
import {realEnabled,routeFor,modelPrices,textCharge} from '../src/model-router.ts'
import {reviewDelivery,decodeObject,messageText,wireFormat,firstViewDelivery,arbitrationDelivery,boardPatchDelivery,writerPatchDelivery} from '../src/text-contract.ts'
import {groupedSchema} from '../src/promo-continuity.ts'
import {promotionSchema} from '../src/promotion-contract.ts'
import {fixture} from '../src/common.ts'

function setup(t:any,model='qwen4-max'){
  const old=process.env
  process.env={...old,MODEL_MODE:'remote',WORKBENCH_TEXT_ONLY:'1',WORKBENCH_SCRIPT_ONLY:'1',
    INREEL_TEXT_MODEL:model,DASHSCOPE_API_KEY:'test-qwen',DASHSCOPE_WORKSPACE_ID:'test',DASHSCOPE_TEXT_STREAM:'0',
    INREEL_CHAT_MODELS:'{"ark:ep-demo":"json_schema","deepseek:deepseek-flash":"json_object"}',
    DEEPSEEK_API_KEY:'test-ds',ARK_API_KEY:'test-ark',
    INREEL_TEXT_PRICES:JSON.stringify({[model]:[1,3]})}
  const store=openStore(':memory:')
  t.after(()=>{store.close();process.env=old})
  const p=createProject('独立测试','op_lin')
  const raw='阿哲和小林在电影院等着最后一场放映。'
  apply(p,'op_lin','brief.submit',{data:{raw,goal:'series_promotion',theme:'BG',target_languages:['zh-CN']}})
  const draft=structuredClone(contracts.producer.examples[0].output.result)
  Object.assign(draft,{promotion_analysis:{core_promise:'放映',difference:'空场',audience:'观众',emotional_path:'等待',watch_reason:'等谁',withhold:'结局',highlights:[{quote:raw,purpose:'悬念'}]},proposed_characters:fixture.script.characters,facts:[],missing_fields:[]})
  Object.assign(draft.normalized_brief,{theme:'BG',premise:raw,must_keep:[]})
  async function run(replies:any[],text=model){
    const j=queue(p,'dir_zhou',{task:'producer',models:{text}})
    store.save(p)
    const sent:any[]=[]
    const bg=worker(store,undefined,async(url,opts)=>{
      const body=JSON.parse(String(opts.body))
      const input=JSON.parse(body.messages[1].content)
      sent.push({url:String(url),auth:new Headers(opts.headers).get('Authorization'),body})
      const next=input.review_type?{status:'ok',result:{target_key:input.target_key,
        fact_checks:input.fact_targets?.map(target_id=>({target_id,source_id:input.fact_passages[0].source_id,verdict:'consistent',finding:'来自影院场景'})),coverage:{production:'checked',compliance:'checked'}},issues:[],missing:[]}
        :replies.length?replies.shift():{status:'ok',result:draft,issues:[]}
      return Response.json({id:'local-'+sent.length,model:body.model,usage:{prompt_tokens:10,completion_tokens:5},
        choices:[{finish_reason:'stop',message:{content:typeof next==='string'?next:JSON.stringify(next)}}]})
    })
    await bg.start(p.id,j.id)
    return {sent,job:store.get(p.id).jobs[j.id]}
  }
  return {run}
}

test('运行模式与服务商分离，未知模式拒绝派工，旧配置仍可用',t=>{
  setup(t)
  for(const mode of ['deepseek','ark','typo']){
    process.env.MODEL_MODE=mode
    assert.throws(realEnabled,{code:'provider_config'})
  }
  process.env.MODEL_MODE='dashscope'
  assert.equal(realEnabled(),true)
  process.env.MODEL_MODE='mock'
  assert.equal(realEnabled(),false)
})

for(const model of ['qwen4-max','qwen3.8-flash'])test(model+' 制片与审核按阶段使用不同的严格格式，数组只补格式',async t=>{
  const {run}=setup(t,model)
  const {sent,job}=await run([Array(9).fill({text:'字段'})])
  assert.equal(job.state,'succeeded',JSON.stringify(job.error))
  assert.equal(sent.length,3)
  const [first,second,last]=sent.map(r=>r.body)
  assert.equal(first.response_format.type,'json_schema')
  assert.equal(first.response_format.json_schema.strict,true)
  assert.equal(first.response_format.json_schema.name,'producer')
  assert.ok(first.response_format.json_schema.schema.properties.result.anyOf[0].required.includes('promotion_analysis'))
  assert.doesNotMatch(JSON.stringify(first.response_format),/uniqueItems/)
  assert.match(JSON.stringify(contracts.producer.outputSchema),/uniqueItems/)
  assert.equal(second.messages[1].content,first.messages[1].content)
  assert.match(second.messages[0].content,/共 9 项.*status、result、issues/)
  assert.equal(last.response_format.json_schema.name,'text_review')
  assert.equal(job.auto_review.attempt,1)
  assert.equal(job.provider_receipts.agent.invalid_json_shape,'array[9]')
  assert.equal(job.provider_receipts.agent_format_1.text_cost,0.025)
  assert.equal(job.usage.find(u=>u.unit==='input_tokens').quantity,30)
  assert.ok(!JSON.stringify(job).includes('test-qwen'))
})
test('第九轮同类异常有上限，不按第四次原样重发，不发布无效稿',async t=>{
  const {run}=setup(t)
  const {sent,job}=await run(['{"status":',Array(9).fill({}),Array(4).fill({}),Array(4).fill({})])
  assert.equal(sent.length,3)
  assert.equal(job.error.code,'text_format_exhausted')
  assert.match(job.error.message,/4 项/)
  assert.equal(job.result,null)
  assert.equal(new Set(sent.map(r=>r.body.messages[0].content)).size,3)
})
test('连续无进展第二次即停',async t=>{
  const {run}=setup(t)
  const {sent,job}=await run([[],[]])
  assert.equal(sent.length,2)
  assert.equal(job.error.code,'text_format_exhausted')
})
test('混合服务各用本服务凭证，制片模型覆盖不改变审核岗位',async t=>{
  const {run}=setup(t,'ark:ep-demo')
  delete process.env.DASHSCOPE_API_KEY
  delete process.env.DASHSCOPE_WORKSPACE_ID
  const {sent,job}=await run([],'deepseek:deepseek-flash')
  assert.equal(job.state,'succeeded',JSON.stringify(job.error))
  assert.equal(sent[0].url,'https://api.deepseek.com/chat/completions')
  assert.equal(sent[0].auth,'Bearer test-ds')
  assert.equal(sent[0].body.model,'deepseek-flash')
  assert.equal(sent[0].body.response_format.type,'json_object')
  assert.equal(sent[0].body.enable_thinking,undefined)
  assert.match(sent[0].body.messages[0].content,/仅示意 JSON 外层结构/)
  assert.equal(sent[1].auth,'Bearer test-ark')
  assert.equal(sent[1].url,'https://ark.cn-beijing.volces.com/api/v3/chat/completions')
  assert.equal(sent[1].body.model,'ep-demo')
  assert.equal(sent[1].body.response_format.type,'json_schema')
  assert.equal(job.provider_receipts.agent.text_cost,null)
  assert.equal(job.provider_receipts.text_reviewer_1.text_cost,0.025)
  assert.doesNotMatch(JSON.stringify(job),/test-ds|test-ark/)
})
test('空回复、截断和多项数组不进入业务校验，仅解包确定的传输包装',()=>{
  const d={name:'producer',schema:contracts.producer.outputSchema}
  assert.throws(()=>decodeObject('   ',d),{shape:'empty'})
  assert.throws(()=>decodeObject('{}',d,'length'),{shape:'truncated'})
  assert.throws(()=>decodeObject('[{"text":"{"},{"text":"}"}]',d),{shape:'array[2]'})
  assert.deepEqual(decodeObject(messageText([{text:'{'},{text:'}'}]),d),{})
  assert.deepEqual(decodeObject('[{"ok":true}]',d),{ok:true})
  assert.equal(textCharge([1,2],[]),null)
  assert.deepEqual(modelPrices(['a'],'b',{}).a,[null,null])
})
test('临时子任务独立交付，保留本地分镜精度、字段名与唯一性约束',()=>{
  const route=routeFor('qwen4-max',{region:'cn-beijing',workspace:'demo'})
  const base=groupedSchema(contracts.storyboard.outputSchema)
  const cases=[boardPatchDelivery(base,[{shot_id:'S1',editable:['segments']}]),
    writerPatchDelivery({targets:[{beat_id:'B1',key:'action'}]}),
    firstViewDelivery({opening_ids:['B1'],rows:[{cues:{'B1.1':'画面'}}]}),
    arbitrationDelivery({disputes:[{id:'R1'}]}),
    {name:'producer',schema:promotionSchema(contracts.producer.outputSchema,'promotion-producer',{})}]
  assert.ok(!cases[2].schema.required.includes('opening_ids'))
  for(const c of cases){
    const {format}=wireFormat(route,c)
    assert.equal(format.json_schema?.name,c.name)
    assert.doesNotMatch(JSON.stringify(format),/multipleOf|uniqueItems/)
  }
  assert.match(JSON.stringify(base),/multipleOf/)
  assert.ok(wireFormat(route,{name:'x',schema:{properties:{uniqueItems:{type:'string'}}}}).format.json_schema?.schema.properties.uniqueItems)
})


test('事实审核的实际格式要求目标齐全，补证只收未完成目标，无目标时不编造事实',()=>{
  const base=contracts.text_review.outputSchema
  const audit=(targets:string[])=>reviewDelivery(base,{target_key:'producer:x',fact_targets:targets,
    fact_sources:['E10P1'],dialogue_speakers:{E2:{speaker_id:'C2'}}}).schema.properties.result.anyOf[0]
  const full=audit(['E1','E2']),patch=audit(['E2'])
  assert.ok(full.required.includes('fact_checks'))
  assert.equal(full.properties.fact_checks.minItems,2)
  assert.equal(patch.properties.fact_checks.maxItems,1)
  assert.deepEqual(patch.properties.fact_checks.items.properties.target_id.enum,['E2'])
  assert.deepEqual(patch.properties.fact_checks.items.properties.source_id.enum,['E10P1'])
  assert.ok(patch.properties.fact_checks.items.required.includes('speaker_id'))
  assert.equal(audit([]).properties.fact_checks,undefined)
  assert.ok(!base.properties.result.anyOf[0].required.includes('fact_checks'))
})

test('一次列齐缺失顶层字段，创作返工次数与格式补正分开',async t=>{
  const {run}=setup(t)
  const {sent,job}=await run([{status:'ok'}])
  assert.equal(job.state,'succeeded',JSON.stringify(job.error))
  assert.match(sent[1].body.messages[0].content,/缺少顶层字段 result、issues/)
  assert.equal(job.auto_review.attempt,1)
})
test('格式补正也受单任务费用约束，不能把未知价格当免费',async t=>{
  const {run}=setup(t)
  process.env.INREEL_TEXT_JOB_MAX_CNY='0.01'
  const {sent,job}=await run([[]])
  assert.equal(sent.length,1)
  assert.equal(job.error.code,'text_budget_limit')
  assert.equal(job.result,null)
})
test('明确的流式错误保留请求号和错误分类，不记录含敏感信息的错误原文',async t=>{
  setup(t)
  const receipt:any={}
  const config={...dashscopeConfig(),textStream:true}
  const client=chatClient(config,(_,r)=>Object.assign(receipt,r),async()=>new Response(
    'data: '+JSON.stringify({id:'request-10',error:{code:'InvalidParameter',message:'response_format JSON Schema test-qwen'}})+'\n\n',
    {headers:{'content-type':'text/event-stream'}}))
  await assert.rejects(()=>client.json('JSON',{},'agent',[],{name:'producer',schema:contracts.producer.outputSchema}),{code:'provider_schema'})
  assert.equal(receipt.transport_phase,'stream_error')
  assert.equal(receipt.request_id,'request-10')
  assert.equal(receipt.provider_error_code,'InvalidParameter')
  assert.doesNotMatch(JSON.stringify(receipt),/test-qwen/)
})
test('凭证缺失不跨服务发送，收到响应头之前连接重置不补交',async t=>{
  setup(t)
  const config={...dashscopeConfig(),text:'deepseek:deepseek-flash'}
  const receipt:any={}
  let calls=0
  const client=chatClient(config,(_,r)=>Object.assign(receipt,r),async()=>{
    calls++
    throw Object.assign(new Error('socket'),{code:'ECONNRESET'})
  })
  delete process.env.DEEPSEEK_API_KEY
  await assert.rejects(()=>client.json('JSON',{}),{code:'provider_config'})
  assert.equal(calls,0)
  process.env.DEEPSEEK_API_KEY='test'
  await assert.rejects(()=>client.json('JSON',{}),{name:'UnknownProviderResult'})
  assert.equal(calls,1)
  assert.equal(receipt.transport_phase,'before_headers')
  assert.equal(receipt.transport_error,'ECONNRESET')
})

test('服务移除后保持原标识可读，发送前拒绝，不后退至百炼',t=>{
  setup(t,'ark:ep-demo')
  const config=dashscopeConfig()
  process.env.INREEL_CHAT_MODELS='{}'
  assert.equal(textStatus(config).configured,false)
  assert.equal(textStatus(config).provider,'连接已移除')
  assert.throws(()=>routeFor(config.text,config),{code:'provider_config'})
})
test('普通返回的参数拒绝和鉴权失败不当成模型格式返工',async t=>{
  setup(t)
  const receipt:any={}
  let count=0
  const client=chatClient(dashscopeConfig(),(_,r)=>Object.assign(receipt,r),async()=>{
    count++
    return Response.json({request_id:'http-rejected',error:{code:'InvalidParameter',message:'response_format test-qwen'}},{status:count===1?400:403})
  })
  await assert.rejects(()=>client.json('JSON',{}),{code:'provider_schema'})
  assert.equal(receipt.request_id,'http-rejected')
  assert.equal(receipt.transport_phase,'response_error')
  await assert.rejects(()=>client.json('JSON',{}),{code:'provider_auth'})
  assert.doesNotMatch(JSON.stringify(receipt),/test-qwen/)
  assert.equal(count,2)
})
