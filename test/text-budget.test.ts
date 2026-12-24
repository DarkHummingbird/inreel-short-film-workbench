import {test} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {OutputGuard,textBudget,tokenParameter} from '../src/text-budget.ts'
import {chatClient,UnknownProviderResult} from '../src/model-client.ts'
import {arbitrationDelivery,wireFormat} from '../src/text-contract.ts'
import {routeFor} from '../src/model-router.ts'
import {priorTextUsage} from '../src/text-recovery.ts'

const config={workspace:'test',region:'cn-beijing',text:'qwen4-max',vision:'qwen3-vl-plus',
  apiKey:'local-test',textThinking:false,textStream:true}
const dispute={task:'review_arbitration',disputes:[{id:'R1',target_ids:['E1'],source_ids:['E2'],choices:[]}]}
const delivery=arbitrationDelivery(dispute)
const small=textBudget('director_arbitration_1_1',dispute,delivery)
const script={brief:{target_duration_ms:90000},approved_script:{beats:Array.from({length:32},(_,i)=>({
  action:'第'+i+'段，听见脚步声，听众同时望向台阶。',dialogue:[{text:'哪位？'}]}))}}
const sse=(body:string)=>new Response(body,{headers:{'content-type':'text/event-stream'}})
const chunk=(content:string,finish?:string)=>'data: '+JSON.stringify({id:'local',choices:[{delta:{content},finish_reason:finish}]})+'\n\n'

test('输出预算随任务、时长和动作对白密度增长，裁决只按待决条数，拍摄单只算本组',()=>{
  const short=textBudget('agent',{brief:{target_duration_ms:30000}})
  const long=textBudget('agent',{brief:script.brief})
  const rich=textBudget('agent',script)
  assert.ok(rich.tokenBudget>long.tokenBudget&&long.tokenBudget>short.tokenBudget)
  assert.ok(rich.totalMs>long.totalMs&&long.totalMs>600000)
  assert.ok(rich.maxChars>long.maxChars&&rich.totalMs<=3600000)
  assert.equal(textBudget('agent',{brief:script.brief,approved_shot:{duration_ms:15000}}).tokenBudget,
    textBudget('agent',{brief:{target_duration_ms:15000}}).tokenBudget)
  assert.equal(textBudget('text_reviewer_1',{review_type:'script'}).kind,'analysis')
  assert.equal(textBudget('director_first_view',script).kind,'analysis')
  assert.deepEqual(textBudget('director_arbitration_1_1',{...dispute,...script},delivery),small)
  assert.ok(textBudget('director_arbitration_1_1',{...dispute,disputes:[{},{}]},delivery).tokenBudget>small.tokenBudget)
  assert.equal(small.totalMs,120000)
  assert.ok(small.tokenBudget<short.tokenBudget)
  const format=wireFormat(routeFor(config.text,config),delivery).format
  const [edit,noEdit]=format.json_schema!.schema.properties.decisions.items.anyOf
  assert.ok(edit.required.includes('change'))
  assert.equal(edit.properties.change.minLength,1)
  assert.deepEqual(edit.properties.decision.enum,['accept','partial'])
  assert.deepEqual(noEdit.properties.decision.enum,['dismiss','recheck'])
  assert.ok(!noEdit.required.includes('change'))
  const row=edit.properties
  assert.equal(row.reason.maxLength,180)
  assert.equal(row.change.maxLength,300)
  assert.equal(row.evidence_ids.maxItems,6)
  assert.deepEqual(row.evidence_ids.items.enum,['R1','E1','E2'])
})
test('只下发可核对的每模型上限，外部路由用完整标识，不静默吞掉配置错误',t=>{
  const key='INREEL_TEXT_OUTPUT_LIMITS',old=process.env[key]
  t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
  const long=textBudget('agent',script)
  process.env[key]='{}'
  assert.deepEqual(tokenParameter('demo',long),{})
  assert.deepEqual(tokenParameter('demo',small),{max_tokens:small.tokenBudget})
  process.env[key]='{"ark:demo":12000,"demo":80000}'
  assert.deepEqual(tokenParameter('ark:demo',long),{max_tokens:12000})
  assert.deepEqual(tokenParameter('demo',long),{max_tokens:long.tokenBudget})
  for(const bad of ['null','broken','{"demo":0}','{"demo":-1}']){
    process.env[key]=bad
    assert.throws(()=>tokenParameter('demo',long),{code:'provider_config'})
  }
})
test('空心跳不续期，有效内容延长等待，持续输出仍受总时限保护',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const guard=()=>new OutputGuard({...small,firstMs:50,idleMs:30,totalMs:100},Date.now(),true)
  const a=guard()
  t.mock.timers.tick(45)
  a.progress('  ','  ')
  t.mock.timers.tick(6)
  assert.equal(a.reason,'first')
  a.close()
  const b=guard()
  b.progress('a','a')
  t.mock.timers.tick(21)
  b.progress('ab','b')
  t.mock.timers.tick(24)
  assert.ok(!b.reason)
  b.progress('ab   ',' ')
  t.mock.timers.tick(7)
  assert.equal(b.reason,'idle')
  b.close()
  const c=guard()
  for(let i=0;i<5;i++){c.progress(String(i),String(i));t.mock.timers.tick(21)}
  assert.equal(c.reason,'total')
  c.close()
  const d=new OutputGuard(small,Date.now(),false)
  t.mock.timers.tick(small.firstMs+1)
  assert.ok(!d.reason)
  d.close()
})
test('裁决异常重复即时停止，只记长度与原因，无自动重发或半稿泄漏',async()=>{
  let calls=0
  const receipt:any={}
  const client=chatClient(config,(_,r)=>Object.assign(receipt,r),async(_,init)=>{
    calls++
    const request=JSON.parse(String(init!.body))
    assert.equal(request.max_tokens,small.tokenBudget)
    return sse(chunk('{"decisions":[{"reason":"')+chunk('不可写入回执的重复段落'.repeat(65))+chunk('"}]}','stop')+'data: [DONE]\n\n')
  })
  await assert.rejects(client.json('JSON',dispute,'director_arbitration_1_1',[],delivery),UnknownProviderResult)
  assert.equal(calls,1)
  assert.equal(receipt.request_id,'local')
  assert.equal(receipt.stop_reason,'repeat')
  assert.equal(receipt.transport_phase,'guard_stopped')
  assert.equal(receipt.output_budget.kind,'decision')
  assert.ok(receipt.first_content_ms>=0&&receipt.content_length<1000)
  assert.doesNotMatch(JSON.stringify(receipt),/不可写入回执/)
})
test('收到编号和心跳仍须等有效内容，停滞时主动关闭流并保留请求号',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const initial of ['','{"decisions":']){
    const receipt:any={}
    let cancelled=false
    const transport=async()=>new Response(new ReadableStream({
      start(controller){controller.enqueue(new TextEncoder().encode(chunk(initial)+': ping\n\n'))},
      cancel(){cancelled=true}
    }),{headers:{'content-type':'text/event-stream'}})
    const client=chatClient(config,(_,r)=>Object.assign(receipt,r),transport)
    const done=assert.rejects(client.json('JSON',dispute,'guard',[],delivery),UnknownProviderResult)
    await nextTurn()
    t.mock.timers.tick((initial?small.idleMs:small.firstMs)+1)
    await done
    await nextTurn()
    assert.equal(cancelled,true)
    assert.equal(receipt.request_id,'local')
    assert.equal(receipt.stop_reason,initial?'idle':'first')
  }
})
test('相同字符数按任务判断，复杂长稿不套用短裁决的长度限制',()=>{
  const rich=textBudget('agent',{...script,approved_script:{beats:[...script.approved_script.beats,...script.approved_script.beats]}})
  const long=new OutputGuard(rich,Date.now(),true)
  const brief=new OutputGuard(small,Date.now(),true)
  const synthetic=Array.from({length:8000},(_,i)=>'场次'+i+'，中景，固定机位，车窗外路人经过。').join('').slice(0,136095)
  assert.equal(synthetic.length,136095)
  long.progress(synthetic,synthetic)
  brief.progress(synthetic,synthetic)
  assert.equal(long.reason,undefined)
  assert.equal(brief.reason,'size')
  long.close()
  brief.close()
})
test('同一段超量裁决与已知服务端截断均不得作为有效决定，不做盲目重试',async()=>{
  const unique=Array.from({length:1910},(_,i)=>i).join('，')
  for(const stream of [false,true]){
    for(const finish of ['length','stop']){
      const reason=finish==='stop'?'size':'length'
      const text=JSON.stringify({decisions:[],extra:finish==='stop'?unique:''})
      const receipt:any={}
      const client=chatClient({...config,textStream:stream},(_,r)=>Object.assign(receipt,r),async()=>stream?
        sse(chunk(text,finish)+'data: [DONE]\n\n'):
        Response.json({choices:[{message:{content:text},finish_reason:finish}]}))
      const action=client.json('JSON',dispute,'director_arbitration_1_1',[],delivery)
      await assert.rejects(action,stream&&finish==='stop'?UnknownProviderResult:{code:'text_output_limit'})
      assert.equal(receipt.stop_reason,reason)
    }
  }
})
test('90 秒合成分镜跨过 600 秒，反复使用镜号和镜头术语且动作变化，完整收稿',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const shots=Array.from({length:30},(_,i)=>({shot_id:'S'+i,duration_ms:3000,
    action:'近景，平视，固定机位，浅景深。'+Array.from({length:28},(_,n)=>
      '方向'+i+'-'+n+'号观众抬头，窗边的人听见脚步。').join('')}))
  const text=JSON.stringify({shots})
  const receipt:any={}
  const client=chatClient(config,(_,r)=>Object.assign(receipt,r),async()=>{
    let at=0
    const body=new ReadableStream({
      pull(controller){
        if(at>=text.length){controller.close();return}
        t.mock.timers.tick(20000)
        const piece=text.slice(at,at+500)
        at+=piece.length
        const end=at===text.length
        controller.enqueue(new TextEncoder().encode(chunk(piece,end?'stop':undefined)+(end?'data: [DONE]\n\n':'')))
      }
    })
    return new Response(body,{headers:{'content-type':'text/event-stream'}})
  })
  assert.ok(20000*Math.ceil(text.length/500)>600000)
  const result=await client.json('JSON',script,'agent',[],{name:'storyboard',schema:{required:['shots']}})
  assert.deepEqual(result.shots,shots)
  assert.equal(receipt.stop_reason,undefined)
  assert.equal(receipt.transport_phase,'done')
  assert.equal(receipt.content_length,text.length)
})
test('从中断点继续时累计之前调用与已知费用，缓存不重复计费，未知费用不当成零',()=>{
  const a={contract_name:'writer',usage:[{unit:'output_tokens',quantity:100}],text_cost:0.3}
  const jobs:any={a:{provider_receipts:{agent:a}},b:{resume_review:'a',provider_receipts:{
    agent:{reused_from:'a'},director:{...a,text_cost:0.5}}}}
  const resume={resume_review:'b'}
  assert.deepEqual(priorTextUsage(resume,jobs),{calls:2,tokens:200,cost:0.8})
  jobs.b.provider_receipts.director={contract_name:'director_arbitration',transport_phase:'guard_stopped'}
  assert.equal(priorTextUsage(resume,jobs).cost,Infinity)
})

test('裁决线上格式按决定要求改法，原始缺字段答复不能通过',async()=>{
  const {default:Ajv}=await import('ajv/dist/2020.js')
  const validate=new Ajv({strict:false}).compile(wireFormat(routeFor(config.text,config),delivery).format.json_schema!.schema)
  for(const decision of ['accept','partial','dismiss','recheck']){
    const row={decision,id:'R1',reason:'起幅与动作位置冲突',evidence_ids:['R1']}
    const edit=['accept','partial'].includes(decision)
    assert.equal(validate({decisions:[row]}),!edit)
    assert.equal(validate({decisions:[{...row,change:''}]}),false)
    assert.equal(validate({decisions:[{...row,change:'统一为胸口'}]}),edit)
  }
})
