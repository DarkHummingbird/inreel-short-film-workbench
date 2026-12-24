import {firstViewing,ratings} from './promo-fixtures.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clone,fixture} from '../src/common.ts'
import {contracts} from '../src/contracts.ts'
import {createProject,openStore} from '../src/store.ts'
import {apply,put} from '../src/workflow.ts'
import {queue,worker} from '../src/jobs.ts'
import {writerFaults,patchWriterBatch,markProposedDates} from '../src/writer-repair.ts'

test('辅助日期可拟写，限制按对象判断，原作事实仍保留',()=>{
  const script=clone(fixture.script),beat=script.beats[3]
  beat.dialogue[0].text='咱们约在3月8号见。'
  const input={brief:{premise:'不加新人物。'}}
  assert.equal(writerFaults(input,[beat]).length,0)
  const result=markProposedDates(input,{status:'ok',result:script}).result
  assert.match(result.new_elements.at(-1),/B04.*3月8号/)
  assert.deepEqual(result.preserved_facts,script.preserved_facts)
  input.brief.premise='不加新事件、新人物或新证据。'
  const fault=writerFaults(input,[beat])[0]
  assert.equal(fault.offending,'3月8号')
  assert.throws(()=>patchWriterBatch({result},[fault],{patches:[{beat_id:'B05',key:fault.key,replacement:'明天见'}]}),/批量修改/)
  beat.dialogue[0].text='1月8号见。'
  input.brief.premise+='约定11月8号见。'
  assert.equal(writerFaults(input,[beat])[0].offending,'1月8号')
  input.brief.premise+='约定1月8号见。'
  assert.equal(writerFaults(input,[beat]).length,0)
})

for(const mode of ['budget','mixed','combined','shift','malformed','repair','escalate','upstream','limit']) test('宣推编剧局部返工 '+mode,async t=>{
  const env={MODEL_MODE:'dashscope',DASHSCOPE_API_KEY:'test',DASHSCOPE_WORKSPACE_ID:'test',
    DASHSCOPE_TEXT_STREAM:'0',WORKBENCH_SCRIPT_ONLY:'1',WORKBENCH_TEXT_ONLY:'1'}
  const saved={...process.env}
  Object.assign(process.env,env)
  t.after(()=>{for(const k of Object.keys(env)) if(saved[k]===undefined) delete process.env[k];else process.env[k]=saved[k]})
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('编剧返工','op_lin'),actor='dir_zhou'
  const brief=apply(p,'op_lin','brief.submit',{data:{goal:'series_promotion',raw:'小林离开，阿哲记得三次分别的日子。禁止新增证据。',theme:'BG',target_duration_ms:15000}})
  put(p,actor,'characters',clone(fixture.script.characters),brief.ref)
  const ideas=clone(contracts.creative.examples[0].output.result)
  const idea=put(p,actor,'concept',ideas,brief.ref)
  p.active['1']='check1@v1'
  p.confirmations['check1@v1']={ref:'check1@v1',artifact_ref:idea.ref,candidate:ideas.concepts[0].concept_key}
  const job=queue(p,actor,{task:'writer',models:{text:'qwen3.8-flash'}})
  store.save(p)
  const script=clone(fixture.script)
  for(const beat of script.beats){
    Object.assign(beat,{audience_arc:{dramatic_function:'告别',audience_question:'谁走',emotional_shift:'紧张',transition_intent:'看车票'},budget_ms:3000,source_event:brief.data.raw,sound:'脚步',reveal:'离开'})
    for(const line of beat.dialogue)line.audio_source='live'
  }
  const original='3月8号，4月6号，我全记得。'
  const fixed='那三次，我都记得。'
  script.beats[3].dialogue[0].text=original
  const expected=clone(script)
  expected.beats[3].dialogue[0].text=fixed
  if(mode==='budget'){
    for(const beat of script.beats)beat.budget_ms=4000
    script.beats[3].dialogue[0].text=fixed
  }
  if(mode==='mixed'){
    script.beats[0].budget_ms=4000
    delete script.beats[3].dialogue[0].audio_source
  }
  if(mode==='combined'){
    script.beats[1].action='特写：'+script.beats[1].action
    for(const i of [1,2,4]) script.beats[i].scene+='，全景'
  }
  if(mode==='shift'){
    script.beats[3].dialogue[0].text=fixed
    script.beats[3].action='特写：'+script.beats[3].action
  }
  const calls:string[]=[]
  const bg=worker(store,undefined,async(_,options)=>{
    const {messages}=JSON.parse(String(options.body))
    const input=JSON.parse(messages[1].content)
    const answer=(body:any)=>Response.json({id:'local',choices:[{message:{content:JSON.stringify(body)}}]})
    if(input.task==='first_view'){return answer(firstViewing)}
    if(input.review_type){
      calls.push('review')
      return answer({status:'ok',result:{target_key:input.target_key,coverage:{production:'checked',compliance:'checked'},
        fact_checks:input.fact_targets.map(target_id=>({target_id,speaker_id:input.dialogue_speakers?.[target_id]?.speaker_id,source_id:input.fact_passages[0].source_id,finding:'阿哲记得分别的日子',verdict:'consistent'}))},issues:[],missing:[]})
    }
    if(input.review_material){
      const repair=input.review_material.repair_context
      calls.push(repair?'escalation':'director')
      return answer({status:'ok',issues:[],result:{...ratings(input.review_material.beats[0].beat_id),stage:2,next_actor:'operations',deliverable:'局部核对',required_refs:input.artifact_refs,
        actions:['说出次数'],revision_ids:repair && mode!=='upstream'?['B04']:[],human_decision:'需要核对创意',target_language:null}})
    }
    if(input.targets){
      const second=calls.includes('patch')
      calls.push('patch')
      assert.equal(input.targets.length,mode==='combined'?5:1)
      if(mode==='malformed' && !second)return answer({patches:[]})
      if(mode==='malformed')assert.match(input.format_error,/批量修改/)
      const patches=input.targets.map(({beat_id,key,text,director_instruction})=>{
        if(second) assert.equal(director_instruction,'说出次数')
        const beat=expected.beats.find(b=>b.beat_id===beat_id)
        let replacement=beat[key]??fixed
        if(mode==='shift' && !second)replacement+='3月8号。'
        if(mode==='limit'||mode==='upstream'||(mode==='escalate'&&!second))replacement=text
        return {beat_id,key,replacement}
      })
      return answer({patches:patches.reverse()})
    }
    if(mode==='mixed' && calls.length){
      const prompt=messages[0].content
      assert.doesNotMatch(prompt,/实际合计 16000/)
      assert.match(prompt,/缺少声音来源/)
      assert.match(prompt,/3月8号、4月6号/)
      calls.push('rewrite')
      return answer({status:'ok',result:expected,issues:[]})
    }
    calls.push('writer')
    return answer({status:'ok',result:script,issues:[]})
  })
  await bg.start(p.id,job.id)
  const q=store.get(p.id),record=q.jobs[job.id]
  if(['upstream','limit'].includes(mode)){
    assert.equal(record.error?.code,mode==='upstream'?'writer_upstream_review':'writer_repair_limit',JSON.stringify(record.error))
    assert.equal(q.current.script,undefined)
    return
  }
  assert.equal(record.state,'succeeded',JSON.stringify(record.error))
  if(mode==='budget'){
    assert.deepEqual(calls,['writer','review','director'])
    assert.equal(record.provider_receipts.writer_budget_1,undefined)
    assert.deepEqual(q.artifacts[q.current.script].data,script)
    return
  }
  assert.deepEqual(calls,['writer',mode==='mixed'?'rewrite':'patch',...(['shift','malformed','escalate'].includes(mode)?['escalation','patch']:[]),'review','director'])
  assert.deepEqual(q.artifacts[q.current.script].data,expected)
})

test('同一字段合并拍法与日期，缺项和重复项均不能覆盖原稿',()=>{
  const base={result:{beats:[{beat_id:'B01',scene:'全景',action:'镜头特写：3月8号',dialogue:[]}]}}
  const targets=writerFaults({brief:{premise:'禁止新增日期'}},base.result.beats)
  assert.equal(targets.length,2)
  assert.match(targets[1].offending,/3月8号、镜头、特写/)
  const one={beat_id:'B01',key:'scene',replacement:'店内'}
  for(const patches of [[one],[one,one]])assert.throws(()=>patchWriterBatch(base,targets,{patches}),/批量修改/)
  assert.equal(base.result.beats[0].scene,'全景')
})
