import {unlinkSync} from 'node:fs'
import {saveProviderConfig,providerConfigPath} from '../src/dashscope.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clone,fixture} from '../src/common.ts'
import {contracts} from '../src/contracts.ts'
import {createProject,openStore} from '../src/store.ts'
import {apply,put} from '../src/workflow.ts'
import {queue,worker} from '../src/jobs.ts'
import {sourceQuote,passages,factSupplement} from '../src/fact-evidence.ts'
import {indexReviewEvidence,reviewReport} from '../src/text-review.ts'

test('引文回填原文，不能改钱数、流向、语气或否定',()=>{
  const raw='沈禾说：“不是我，\n是他还20万元？”'
  assert.equal(sourceQuote(raw,'沈禾说:"不是我, 是他还20万元?"'),raw)
  for(const change of ['不是我，是他还2万元？','是我，不是他还20万元？','不是我，是他还20万元！','不是我，是他还2 0万元？'])
    assert.equal(sourceQuote(raw,change),null)
  assert.equal(sourceQuote('转账120万元','20万元'),null)
  assert.equal(sourceQuote('甲付2，乙付0','甲付2乙付0'),null)
  const parts=passages('E1','第一集\n'+'竹'.repeat(249)+'🌱后续')
  assert.equal(parts.length,3)
  assert.equal(parts[2].text,'🌱后续')
})

test('错误分项记录，已确认的原作冲突不能因补审无问题而丢失',()=>{
  const input={target_key:'demo',review_type:'creative',documents:{brief:{goal:'series_promotion',premise:'阿宁放下钥匙。'},
    target:{concepts:[{hook:'小江放下钥匙。',conflict:'他们各执一词。'}]}},contract:{state:'checked'},rules:[{id:'baseline'}]}
  const {fact_targets:[a,b],fact_passages:[segment]}=indexReviewEvidence(input).input
  const row={target_id:b,source_id:segment.source_id,verdict:'consistent',finding:'两人争执'}
  const run=(rows:any[])=>reviewReport(input,{status:'ok',result:{target_key:'demo',coverage:{production:'checked',compliance:'checked'},
    fact_checks:[{...row,target_id:a,verdict:'conflict',finding:'放钥匙的是阿宁'},...rows]},issues:[],missing:[]},true,true)
  const ambiguous=run([{...row,verdict:'ambiguous',finding:'若按字面理解，双方也可能在争钥匙归谁'}])
  assert.equal(ambiguous.issues.find(i=>i.interpretation==='ambiguous').severity,'suggestion')
  assert.equal(ambiguous.coverage.production,'checked')
  for(const [rows,why] of [[[],/未找到/],[[row,row],/重复/],[[{...row,source_id:'E999'}],/编号无效/],
    [[{...row,quote:'小江放下钥匙'}],/不匹配/],[[{...row,finding:''}],/结论/],[[{...row,verdict:'pass'}],/verdict/]] as const){
    const report=run([...rows])
    assert.equal(report.coverage.production,'missing')
    assert.match(report.fact_errors[0].reason,why)
    assert.equal(report.fact_errors[0].received.length,rows.length)
  }
  assert.match(run([{...row,target_id:'E999'}]).fact_errors[0].reason,/无效编号 E999/)
  const initial=run([])
  const supplement=factSupplement(indexReviewEvidence(input).input,initial)!
  const repaired=supplement.merge({status:'ok',result:{fact_checks:[row]}})
  const merged=reviewReport(input,{status:'ok',result:{...repaired.result,target_key:'demo',
    coverage:{production:'checked',compliance:'checked'}},issues:[],missing:[]},true,true)
  assert.equal(merged.coverage.production,'checked')
  assert.equal(merged.issues[0].severity,'review')
  assert.equal(merged.issues[0].evidence[0].path,'/concepts/0/hook')
  assert.equal(factSupplement(indexReviewEvidence(input).input,{...initial,onlyFactsPending:false}),null)
})

for(const mode of ['fixed','missing','contradiction','appeal']) test('创意审核只补第二案的开场与冲突 '+mode,async t=>{
  const env={MODEL_MODE:'dashscope',DASHSCOPE_API_KEY:'test',DASHSCOPE_WORKSPACE_ID:'test',
    DASHSCOPE_TEXT_STREAM:'0',WORKBENCH_SCRIPT_ONLY:'1',WORKBENCH_TEXT_ONLY:'1'}
  const saved={...process.env}
  Object.assign(process.env,env)
  t.after(()=>{for(const k of Object.keys(env)) if(saved[k]===undefined) delete process.env[k];else process.env[k]=saved[k]})
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('核对证据','op_lin')
  const raw='小林拖着行李离开。\n阿哲请求她再等一次。'
  const brief=apply(p,'op_lin','brief.submit',{data:{raw,theme:'BG',goal:'series_promotion'}})
  put(p,'dir_zhou','characters',clone(fixture.script.characters),brief.ref)
  const appeal=mode==='appeal'
  if(appeal){
    saveProviderConfig({region:'cn-beijing',workspace:'test',text:'qwen3.8-flash',
      agent_models:{text_review:'qwen-plus',director:'qwen4-max',review_recheck:'qwen3.7-plus'}},p.id)
    t.after(()=>unlinkSync(providerConfigPath(p.id)))
  }
  const job=queue(p,'dir_zhou',{task:'creative',models:{text:'qwen3.8-flash'}})
  store.save(p)
  const draft=clone(contracts.creative.examples[0].output)
  draft.result.concepts.forEach((c,i)=>c.strategy={angle:'角度'+i,viewer_expectation:'告别',reveal_order:'顺序'+i,emotional_turn:'紧张',next_question:'谁走'})
  for(const c of draft.result.concepts)c.alternate_hook='阿哲请求她再等一次。'
  let generations=0
  const requests:any[]=[]
  const bg=worker(store,undefined,async(_url,opts)=>{
    const {messages,model}=JSON.parse(String(opts.body)),input=JSON.parse(messages[1].content)
    const answer=(body:any)=>Response.json({id:'local',choices:[{message:{content:JSON.stringify(body)}}]})
    if(input.task==='review_arbitration'){
      assert.equal(model,'qwen4-max')
      const [d]=input.disputes
      if(!input.previous_recheck)assert.equal(d.interpretation,'conflict')
      return answer({decisions:[{id:d.id,decision:input.previous_recheck?'dismiss':'recheck',
        evidence_ids:[d.target_ids[0],d.source_ids[0]],reason:'原文确实写了阿哲请求她再等一次'}]})
    }
    if(!input.review_type){generations++;return answer(draft)}
    if(appeal)assert.equal(model,input.director_questions?'qwen3.7-plus':'qwen-plus')
    requests.push(input)
    const second=input.documents.target.concepts[1]
    const row=(target_id:string)=>({target_id,source_id:input.fact_passages[0].source_id,finding:'小林拖着行李离开',verdict:'consistent'})
    let rows=input.fact_targets.map(row)
    if(appeal){
      if(!input.director_questions)rows.find(r=>r.target_id===second.alternate_hook.evidence_id).verdict='conflict'
    }else if(!input.fact_repairs){
      rows=rows.filter(r=>r.target_id!==second.hook.evidence_id)
      rows.find(r=>r.target_id===second.conflict.evidence_id).quote='不存在的原文'
    }else if(mode==='missing') rows=rows.slice(0,1)
    else if(mode==='contradiction') rows.push({...row(input.documents.target.concepts[0].hook.evidence_id),verdict:'conflict'})
    return answer({status:'ok',result:{target_key:input.target_key,coverage:{production:'checked',compliance:'checked'},fact_checks:rows},issues:[],missing:[]})
  })
  await bg.start(p.id,job.id)
  const record=store.get(p.id).jobs[job.id]
  assert.equal(generations,1,JSON.stringify(record.error))
  if(appeal){
    assert.equal(record.state,'succeeded',JSON.stringify(record.error))
    assert.equal(requests.length,2)
    assert.equal(record.provider_receipts.director_arbitration_1_2.rulings[0].decision,'dismiss')
    assert.deepEqual(record.result.response,draft)
    return
  }
  assert.deepEqual(requests.map(r=>r.fact_targets.length),[14,2])
  assert.deepEqual(requests[1].fact_repairs.map(f=>f.path),['/concepts/1/hook','/concepts/1/conflict'])
  const receipts=record.provider_receipts
  assert.equal(receipts.text_check_1.report.fact_checks.length,12)
  const final=receipts.text_check_1_recheck.report
  assert.equal(final.fact_checks.length,mode==='fixed'?14:13)
  assert.equal(final.fact_checks[0].quote,'小林拖着行李离开。')
  assert.equal(record.state,mode==='fixed'?'succeeded':'failed')
  if(mode!=='fixed') assert.equal(record.error.code,'text_review_unverified')
  if(mode==='contradiction') assert.match(record.error.message,/相互矛盾/)
})

test('逐个核对人物目标，拦下备选钩子中明确写反的责任，保留反问',()=>{
  const input={target_key:'demo',review_type:'creative',documents:{
    brief:{goal:'series_promotion',premise:'周砚写的是钱归沈禾，债归周砚。沈禾想学面点。周砚想唱歌。'},
    target:{concepts:[{alternate_hook:'周砚冷笑：“行，那这店里的债你也得替我还清。”',
      character_goals:[{character_id:'he',goal:'让周砚去学面点'},{character_id:'yan',goal:'自己还债'}]}]}},
    contract:{state:'checked'},rules:[{id:'baseline'}]}
  const {fact_targets,fact_passages}=indexReviewEvidence(input).input
  assert.equal(fact_targets.length,3)
  const run=(findings:string[])=>reviewReport(input,{status:'ok',result:{target_key:'demo',
    coverage:{production:'checked',compliance:'checked'},fact_checks:findings.map((finding,i)=>({
      target_id:fact_targets[i],source_id:fact_passages[0].source_id,finding,verdict:i===1?'conflict':'consistent'}))},issues:[],missing:[]},true,true)
  const report=run(['周砚提议承担债务','沈禾想学面点，候选换成周砚','周砚愿承担债务'])
  assert.deepEqual(report.issues.map(i=>i.evidence[0].path),['/concepts/0/alternate_hook','/concepts/0/character_goals/0/goal'])
  input.documents.target.concepts[0].alternate_hook='周砚问：“你要替我还债？”'
  assert.equal(run(['周砚反问沈禾','沈禾想学面点，候选换成周砚','周砚愿承担债务']).issues.length,1)
  assert.equal(run(['周砚反问沈禾','一致']).fact_errors.length,2)
})

test('原文明示的进修愿望与受益人对照，即使审核模型漏报也能退回',()=>{
  const input={target_key:'demo',review_type:'creative',documents:{
    brief:{goal:'series_promotion',premise:'沈禾从围裙兜里取出一张已经磨毛的面点进修班招生单，那是她一直想去的学校。'},
    upstream:[{name:'沈禾'},{name:'周砚'}],
    target:{concepts:[{character_goals:[{character_id:'he',goal:'迫使周砚接受转让费以追求面点梦想，自己独自承担店债。'},
      {character_id:'yan',goal:'支持沈禾去学面点。'}]}]}},contract:{state:'checked'},rules:[{id:'baseline'}]}
  const {fact_targets,fact_passages}=indexReviewEvidence(input).input
  const result=reviewReport(input,{status:'ok',result:{target_key:'demo',
    coverage:{production:'checked',compliance:'checked'},fact_checks:fact_targets.map(target_id=>({
      target_id,source_id:fact_passages[0].source_id,finding:'沈禾想学面点',verdict:'consistent'}))},issues:[],missing:[]},true,true)
  assert.deepEqual(result.issues.map(i=>i.evidence[0].path),['/concepts/0/character_goals/0/goal'])
})

test('宣推制片卖点与编剧梗概也需回查原始证据',()=>{
  for(const review_type of ['brief_preparation','script']){
    const target=review_type==='script'?{logline:'上面有名字'}:{promotion_analysis:{core_promise:'上面有名字'}}
    const {input,evidence}=indexReviewEvidence({review_type,documents:{brief:{goal:'series_promotion'},brief_text:'她只说是你买的。',target}})
    assert.equal(input.fact_targets.length,1)
    assert.equal(evidence.get(input.fact_targets[0]).text,'上面有名字')
    assert.equal(input.fact_passages[0].text,'她只说是你买的。')
  }
})
test('E02 审核指定重复原句的第二段，回执定位到原字段的 UTF-16 区间',()=>{
  const premise='🌱 车票，交给我。\r\n  车票，交给我。'
  const input={target_key:'demo',review_type:'creative',documents:{brief:{goal:'series_promotion',premise},
    target:{concepts:[{hook:'交给我。'}]}},contract:{state:'checked'},rules:[{id:'baseline'}]}
  const {fact_targets:[target_id],fact_passages:[,part]}=indexReviewEvidence(input).input
  const row={target_id,source_id:part.source_id,quote:'车票,交给我。',verdict:'consistent',finding:'人物索要车票'}
  const report=reviewReport(input,{status:'ok',result:{target_key:'demo',coverage:{production:'checked',compliance:'checked'},
    fact_checks:[row]},issues:[],missing:[]},true,true)
  const [fact]=report.fact_checks
  assert.equal(fact.start,premise.lastIndexOf('车票'))
  assert.equal(fact.end,premise.length)
  assert.equal(fact.match,'typography')
  assert.equal(fact.quote,premise.slice(fact.start,fact.end))
})
