import {memberPasswords} from './login-fixture.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clone,fixture} from '../src/common.ts'
import {contracts} from '../src/contracts.ts'
import {createProject,openStore} from '../src/store.ts'
import {apply,put} from '../src/workflow.ts'
import {queue,worker} from '../src/jobs.ts'
import {createApp} from '../src/server.ts'
import {Readable} from 'node:stream'

for(const mode of ['array','bad-shape','twice','auth','standalone','invalid-evidence','persistent-evidence','dispatch']) test('制片审核格式恢复 '+mode,async t=>{
  const env={MODEL_MODE:'dashscope',DASHSCOPE_API_KEY:'test',DASHSCOPE_WORKSPACE_ID:'test',
    DASHSCOPE_TEXT_MODEL:'qwen3.8-flash',DASHSCOPE_TEXT_STREAM:'0',WORKBENCH_SCRIPT_ONLY:'1',WORKBENCH_TEXT_ONLY:'1'}
  const saved={...process.env}
  Object.assign(process.env,env)
  t.after(()=>{for(const k of Object.keys(env)) if(saved[k]===undefined) delete process.env[k];else process.env[k]=saved[k]})
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('格式恢复','op_lin')
  const raw='阿哲和小林在末班车上寻找车票。'
  apply(p,'op_lin','brief.submit',{data:{raw,theme:'BG',target_languages:['zh-CN']}})
  const job=mode==='standalone'
    ? queue(p,'dir_zhou',{task:'text_review',ref:put(p,'dir_zhou','script',clone(fixture.script),p.current.brief).ref,models:{text:'qwen4-max'}})
    : queue(p,'dir_zhou',{task:'producer',models:{text:'qwen4-max'}})
  store.save(p)
  const draft=clone(contracts.producer.examples[0].output.result)
  Object.assign(draft,{promotion_analysis:{core_promise:"寻找",difference:"末班车",audience:"旅客",emotional_path:"期待",watch_reason:"谁上车",withhold:"结果",highlights:[{quote:raw,purpose:"悬念"}]},proposed_characters:fixture.script.characters,facts:[],missing_fields:[]})
  Object.assign(draft.normalized_brief,{theme:'BG',premise:raw,must_keep:[]})
  const reviews:string[]=[]
  let generations=0
  const bg=worker(store,undefined,async(_url,opts)=>{
    const {messages,model}=JSON.parse(String(opts.body))
    assert.equal(model,mode!=='standalone' && JSON.parse(messages[1].content).review_type?'qwen3.8-flash':'qwen4-max')
    const text=messages[1].content,input=JSON.parse(text)
    const answer=(body:any)=>Response.json({id:'local-'+reviews.length,usage:{prompt_tokens:10,completion_tokens:5},
      choices:[{message:{content:JSON.stringify(body)}}]})
    if(!input.review_type){
      generations++
      return answer({status:'ok',result:draft,issues:[]})
    }
    reviews.push(text)
    if(mode==='dispatch')throw new TypeError('fetch failed',{cause:{code:'ECONNRESET'}})
    if(mode==='auth') return Response.json({code:'InvalidApiKey'},{status:401})
    const report={status:'ok',result:{target_key:input.target_key,fact_checks:input.fact_targets?.map(target_id=>({target_id,speaker_id:input.dialogue_speakers?.[target_id]?.speaker_id,source_id:input.fact_passages[0].source_id,verdict:'consistent',finding:'原作人物一致'})),coverage:{production:'checked',compliance:'checked'}},issues:[],missing:[]}
    if(mode==='twice'&&reviews.length===3)return answer(report)
    if(mode.endsWith('evidence')){
      if(reviews.length===2){
        assert.equal(input.review_repairs[0].reason,'证据编号不存在')
        assert.deepEqual(input.documents,JSON.parse(reviews[0]).documents)
        if(mode==='invalid-evidence')return answer(report)
      }
      return answer({...report,issues:[{severity:'review',category:'production',message:'疑似遗漏',
        impact:'无法核对',suggestion:'补说明',rule_ids:[],evidence:[{evidence_id:'E999999'}]}]})
    }
    if(reviews.length===1) return answer(mode==='bad-shape'?{...report,issues:null}:[report,report])
    assert.match(messages[0].content,/上次审核报告格式无效/)
    return answer(mode==='twice'?[]:report)
  })
  await bg.start(p.id,job.id)
  const record=store.get(p.id).jobs[job.id]
  if(mode==='standalone'){
    assert.equal(record.state,'succeeded',JSON.stringify(record.error))
    assert.equal(generations,0)
    assert.equal(reviews.length,2)
    assert.equal(reviews[0],reviews[1])
    assert.ok(record.provider_receipts.agent_format_retry)
    return
  }
  assert.equal(generations,1,JSON.stringify(record.error))
  assert.equal(record.auto_review.attempt,1)
  if(mode==='dispatch'){
    assert.equal(record.state,'awaiting_query')
    assert.equal(record.auto_review.recovery.label,'文字审核')
    store.update(p.id,q=>{
      q.brief_dispatch={brief_ref:q.current.brief,status:'awaiting_query',step:'producer',
        jobs:{producer:job.id},models:{text:'qwen4-max'}}
    })
    let auditCalls=0,creativeCalls=0
    const {app,background}=createApp(store,memberPasswords(),undefined,async(_,options)=>{
      const text=JSON.parse(String(options.body)).messages[1].content
      if(text!==reviews[0]){
        creativeCalls++
        return Response.json({code:'test_halt'},{status:403})
      }
      auditCalls++
      const input=JSON.parse(text)
      const report={status:'ok',result:{target_key:input.target_key,coverage:{production:'checked',compliance:'checked'},
        fact_checks:input.fact_targets.map(target_id=>({target_id,source_id:input.fact_passages[0].source_id,
          verdict:'consistent',finding:'原作人物一致'}))},issues:[],missing:[]}
      return Response.json({id:'local',choices:[{message:{content:JSON.stringify(report)}}]})
    })
    assert.equal(app.listening,false)
    const route=app.listeners('request')[0] as any
    const cookie='workbench='+store.login('dir_zhou')
    async function request(path:string,body?:any){
      const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
        method:body?'POST':'GET',url:'/api/projects/'+p.id+'/jobs'+path,
        headers:{cookie,'idempotency-key':'dispatch-'+body?.auto_dispatch}})
      let status=0,result:any
      await route(req,{setHeader(){},writeHead(code:number){status=code},end(s:string){result=JSON.parse(s)}})
      return {status,json:()=>result}
    }
    const tokens=new Map<boolean,string>()
    async function send(auto_dispatch:boolean){
      const body={task:'producer',resume_review:job.id,confirm_unknown:true,auto_dispatch}
      if(!tokens.has(auto_dispatch)){
        const preview=await request('/preview',body)
        assert.equal(preview.status,200)
        tokens.set(auto_dispatch,preview.json().preview_token)
      }
      return request('',{...body,expected_version:store.get(p.id).version,preview_token:tokens.get(auto_dispatch)})
    }
    const origin=(await request('/'+job.id)).json()
    assert.equal(origin.auto_review.can_resume,true)
    assert.ok(!('review_checkpoint' in origin))
    assert.equal((await send(false)).status,409)
    assert.equal(auditCalls,0)
    const started=await send(true)
    assert.equal(started.status,202)
    const resumed=(await started.json()).result
    assert.ok(!('review_checkpoint' in resumed))
    await background.idle()
    const repeated=await (await send(true)).json()
    assert.equal(repeated.result.id,resumed.id)
    assert.equal(repeated.disposition,'replay')
    assert.equal(repeated.reused_job,false)
    await background.idle()
    const done=store.get(p.id)
    assert.equal(done.jobs[resumed.id].state,'succeeded',JSON.stringify(done.jobs[resumed.id].error))
    assert.equal(done.brief_dispatch?.jobs.producer,resumed.id)
    assert.equal(done.brief_dispatch?.step,'creative',done.brief_dispatch?.error)
    assert.equal(done.jobs[done.brief_dispatch!.jobs.creative].error.code,'provider_auth')
    assert.ok(!JSON.stringify(done.requests).includes('review_checkpoint'))
    assert.equal(auditCalls,1)
    assert.equal(creativeCalls,1)
    return
  }
  if(mode==='auth'){
    assert.equal(record.error.code,'provider_auth')
    assert.equal(reviews.length,1)
    return
  }
  assert.equal(reviews.length,2)
  if(mode.endsWith('evidence')){
    if(mode==='invalid-evidence')assert.equal(record.state,'succeeded',JSON.stringify(record.error))
    else{
      assert.equal(record.error.code,'text_review_unverified')
      assert.match(record.error.message,/证据编号不存在/)
      assert(!record.result)
    }
    return
  }
  assert.equal(reviews[0],reviews[1])
  const receipts=record.provider_receipts
  assert.ok(receipts.text_reviewer_1.format_error)
  assert.equal(receipts.text_reviewer_1_format_retry.request_id,'local-2')
  assert.equal(record.usage.find(x=>x.unit==='input_tokens').quantity,30)
  if(mode==='twice'){
    assert.equal(record.error.code,'text_review_invalid_format')
    assert.equal(record.auto_review.phase,'blocked')
    assert.equal(receipts.text_reviewer_1.invalid_json_shape,'array[2]')
    assert.equal(receipts.text_reviewer_1_format_retry.invalid_json_shape,'array[0]')
    assert.equal(record.auto_review.can_resume,true)
    const snapshot=store.get(p.id)
    const args={task:'producer',resume_review:job.id}
    assert.throws(()=>queue(snapshot,'op_lin',args))
    const stale=clone(snapshot)
    stale.text_review_rules=[{id:'new'}]
    assert.throws(()=>queue(stale,'dir_zhou',args),{code:'text_review_superseded'})
    const resumed=queue(snapshot,'dir_zhou',args)
    assert.equal(queue(snapshot,'dir_zhou',args).id,resumed.id)
    store.save(snapshot)
    await bg.start(p.id,resumed.id)
    const done=store.get(p.id).jobs[resumed.id]
    assert.equal(done.state,'succeeded',JSON.stringify(done.error))
    assert.equal(done.review_checkpoint,undefined)
    assert.equal(generations,1)
    assert.equal(reviews.length,3)
    assert.ok(!record.result)
  } else {
    assert.equal(record.state,'succeeded',JSON.stringify(record.error))
    assert.deepEqual(record.result.response.result,draft)
  }
})
