import {cutStore} from './control-fixture.ts'
import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {clone,fixture} from '../src/common.ts'
import {contracts} from '../src/contracts.ts'
import {createProject,openStore,usage} from '../src/store.ts'
import {apply,put} from '../src/workflow.ts'
import {initialTextRecovery,queue,worker,previewBatch,confirmedDispatch} from '../src/jobs.ts'
import {providerConfigStatus} from '../src/dashscope.ts'
import {priorTextUsage} from '../src/text-recovery.ts'

const flash='qwen3.8-flash',actor='dir_zhou'
function setup(t:TestContext){
  const env={...process.env}
  t.after(()=>{process.env=env})
  Object.assign(process.env,{MODEL_MODE:'dashscope',DASHSCOPE_API_KEY:'fake-local',DASHSCOPE_WORKSPACE_ID:'local',
    DASHSCOPE_TEXT_STREAM:'0',DASHSCOPE_TEXT_THINKING:'0',WORKBENCH_TEXT_ONLY:'1'})
  delete process.env.INREEL_TEXT_MODEL
  delete process.env.DASHSCOPE_TEXT_MODEL
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('网络恢复','op_lin')
  const raw='阿哲和小林在末班车上寻找车票。'
  const brief=apply(p,'op_lin','brief.submit',{data:{raw,theme:'BG',target_languages:['zh-CN']}})
  const draft=clone(contracts.producer.examples[0].output.result)
  Object.assign(draft,{promotion_analysis:{core_promise:'寻找',difference:'末班车',audience:'旅客',emotional_path:'期待',watch_reason:'谁上车',withhold:'结果',highlights:[{quote:raw,purpose:'悬念'}]},proposed_characters:fixture.script.characters,facts:[],missing_fields:[]})
  Object.assign(draft.normalized_brief,{theme:'BG',premise:raw,must_keep:[]})
  const calls:string[]=[]
  function answer(options:RequestInit){
    const {messages,model}=JSON.parse(String(options.body))
    assert.equal(model,flash)
    const input=JSON.parse(messages[1].content)
    calls.push(input.review_type?'review':'draft')
    const content=input.review_type?
      {status:'ok',result:{target_key:input.target_key,fact_checks:input.fact_targets.map(target_id=>({target_id,source_id:input.fact_passages[0].source_id,verdict:'consistent',finding:'原作人物一致'})),
        coverage:{production:'checked',compliance:'checked'}},issues:[],missing:[]}:
      {status:'ok',result:draft,issues:[]}
    return Response.json({id:'local-'+calls.length,usage:{prompt_tokens:10,completion_tokens:5},
      choices:[{message:{content:JSON.stringify(content)}}]})
  }
  return {store,p,brief,calls,answer}
}
const reset=()=>{throw new TypeError('offline',{cause:{code:'ECONNRESET'}})}

test('首笔文字中断保留输入，只能由原账号确认一次，断线和重复点击都不自动再扣费',async t=>{
  const {store,p,calls,answer}=setup(t)
  const job=queue(p,actor,{task:'producer'})
  store.save(p)
  let attempts=0
  const bg=worker(store,undefined,async(_,opts)=>++attempts===1?reset():answer(opts!))
  await bg.start(p.id,job.id)
  const state=store.get(p.id)
  const paused=state.jobs[job.id]
  assert.equal(paused.state,'awaiting_query')
  assert.deepEqual(paused.auto_review.recovery,{label:'制片分析',completed:0,stage:'agent'})
  assert.ok(paused.review_checkpoint.progress.pending.key)
  assert.equal(attempts,1)
  const args={task:'producer',resume_review:job.id}
  assert.throws(()=>queue(state,actor,args),{code:'unknown_confirmation_required'})
  assert.throws(()=>queue(state,actor,{task:'producer',retry_of:job.id}),{code:'unknown_confirmation_required'})
  assert.throws(()=>queue(state,'op_lin',{...args,confirm_unknown:true}))
  const next=store.update(p.id,q=>queue(q,actor,{...args,confirm_unknown:true})).result
  assert.equal(queue(store.get(p.id),actor,{...args,confirm_unknown:true}).id,next.id)
  assert.throws(()=>queue(store.get(p.id),actor,{task:'producer',retry_of:job.id,confirm_unknown:true,models:{text:'qwen4-max'}}),{code:'text_review_superseded'})
  await Promise.all([bg.start(p.id,next.id),bg.start(p.id,next.id)])
  const done=store.get(p.id).jobs[next.id]
  assert.equal(done.state,'succeeded',JSON.stringify(done.error))
  assert.deepEqual(calls,['draft','review'])
  assert.equal(attempts,3)
  assert.equal(done.auto_review.attempt,1)
})

test('后台在两个调用之间退出，重启复用已落库的完整答复和费用，已发未回则暂停',async t=>{
  const {store,p,calls,answer}=setup(t)
  const job=queue(p,actor,{task:'producer'})
  store.save(p)
  await worker(store,undefined,async(_,opts)=>answer(opts!)).start(p.id,job.id)
  assert.deepEqual(calls,['draft','review'])
  for(const phase of ['review_pending','changed','answered']){
    calls.length=0
    const store=await cutStore(t,p,job,phase==='review_pending'?phase:'answered',answer)
    if(phase==='changed')store.update(p.id,q=>q.text_review_rules=[{id:'changed'} as any])
    calls.length=0
    const reboot=worker(store,undefined,async(_,opts)=>answer(opts!))
    reboot.recover()
    reboot.recover()
    await reboot.idle()
    const current=store.get(p.id)
    const entry=current.jobs[job.id]
    if(phase!=='answered'){
      assert.equal(entry.state,'awaiting_query')
      assert.ok(entry.auto_review.can_resume)
      assert.deepEqual(calls,[])
    }else{
      assert.equal(entry.state,'succeeded',JSON.stringify(entry.error))
      assert.deepEqual(calls,['review'])
      assert.equal(entry.provider_receipts.agent.request_id,'local-1')
      assert.equal(entry.provider_receipts.agent.reused_from,undefined)
      assert.equal(usage(current).totals.input_tokens,20)
      assert.equal(usage(current,store.book).totals.input_tokens,20)
      assert.equal(priorTextUsage(entry,current.jobs).calls,2)
    }
  }
})

test('分镜首稿中断和旧记录可恢复，仅保留已确认剧本，模型选择和批量提示词不暗中继承',async t=>{
  const {store,p,brief}=setup(t)
  const script=put(p,actor,'script',clone(fixture.script),brief.ref)
  p.active['2']='check2@v1'
  p.confirmations[p.active['2']]={ref:p.active['2'],artifact_ref:script.ref}
  const job=queue(p,actor,{task:'storyboard',models:{video:'happywan',text:'qwen4-max'}})
  store.save(p)
  let calls=0
  await worker(store,undefined,async()=>{calls++;return reset()}).start(p.id,job.id)
  const state=store.get(p.id)
  const entry=state.jobs[job.id]
  assert.equal(calls,1)
  assert.equal(entry.auto_review.recovery.label,'分镜生成')
  const args={task:'storyboard',resume_review:entry.id,confirm_unknown:true}
  const next=queue(clone(state),actor,args)
  assert.deepEqual(next.plan.input.approved_script,script.data)
  assert.equal(next.plan.context.check2,p.active['2'])
  assert.equal(next.prepare_initial_prompts,undefined)
  const stale=clone(state)
  delete stale.active['2']
  assert.throws(()=>queue(stale,actor,args),{code:'text_review_superseded'})
  const view=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const [html,chooser]=runInNewContext(view+`
    project=p;session={account:'dir_zhou',role:'director'};
    ;[reviewStatus({...entry,project_id:p.id}),generationChoices('storyboard',{retry_of:entry.id},info)]
  `,{entry,p:state,info:providerConfigStatus(p.id),setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.match(html,/从分镜继续生成/)
  assert.match(html,/已保留确认过的剧本/)
  assert.match(html,/qwen4-max/)
  assert.match(html,/重复计费/)
  assert.equal(chooser.selected.text,flash)
  assert.equal(chooser.selected.video,'happywan')
  assert.match(chooser.html,/data-prepare-prompts>/)
  assert.throws(()=>queue(clone(state),actor,{task:'storyboard',models:chooser.selected}),{code:'unknown_confirmation_required'})
  const restart={task:'storyboard',models:chooser.selected,retry_of:entry.id,restart_step:true,confirm_unknown:true}
  const switched=queue(clone(state),actor,restart)
  assert.equal(switched.model,flash)
  assert.equal(switched.config.directorText,flash)
  assert.equal(switched.config.reviewText,flash)
  assert.equal(switched.prepare_initial_prompts,undefined)
  assert.equal(switched.cost_parent,entry.id)
  assert.equal(priorTextUsage(switched,state.jobs).cost,Infinity)
  assert.equal(queue(clone(state),actor,{...restart,prepare_initial_prompts:true}).prepare_initial_prompts,true)
  delete entry.review_checkpoint.progress
  delete entry.auto_review.recovery
  entry.auto_review.can_resume=false
  assert.equal(initialTextRecovery(entry)?.label,'分镜生成')
  assert.throws(()=>queue(state,actor,{...args,confirm_unknown:false}),{code:'unknown_confirmation_required'})
  assert.deepEqual(queue(state,actor,args).plan.input,job.plan.input)
})

test('Brief 派工首笔断线可继续，重复向同一任务确认不会新开一条派工',async t=>{
  const {store,p}=setup(t)
  const dispatch={task:'dispatch',auto_dispatch:true,models:{text:flash}}
  confirmedDispatch(p,actor,{...dispatch,preview_token:previewBatch(p,actor,dispatch).preview_token})
  store.save(p)
  let calls=0
  const bg=worker(store,undefined,async()=>{calls++;return reset()})
  await bg.startBriefDispatch(p.id)
  const paused=store.get(p.id)
  const flow=paused.brief_dispatch!
  assert.equal(flow.status,'awaiting_query')
  const first=paused.jobs[flow.jobs.director]
  assert.equal(initialTextRecovery(first)?.label,'导演派工')
  assert.equal(calls,1)
  const args={task:'director',resume_review:first.id}
  assert.throws(()=>queue(paused,actor,args),{code:'unknown_confirmation_required'})
  const resumed=queue(paused,actor,{...args,confirm_unknown:true})
  flow.jobs.director=resumed.id
  flow.status='running'
  assert.equal(queue(paused,actor,{...args,confirm_unknown:true}).id,resumed.id)
  store.save(paused)
  await bg.startBriefDispatch(p.id)
  assert.equal(calls,2)
  assert.equal(initialTextRecovery(store.get(p.id).jobs[resumed.id])?.label,'导演派工')
})
