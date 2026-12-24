import test from 'node:test'
import assert from 'node:assert/strict'
import {loadCorpus,validateCorpus,viewing,caseIDs} from '../scripts/agent-eval/catalog.ts'
import {replay,digest,normalizer} from '../scripts/agent-eval/replay.ts'
import {evaluate,render,gate,blockers,failureCode} from '../scripts/agent-eval/runner.ts'
import {adoption,arrival,axes,blindPair,comparePairs,costs,effective,elapsed,journeys,judgement,ratio,scorecard,screening,usability} from '../scripts/agent-eval/metrics.ts'
import {experiment} from '../scripts/agent-eval/experiments.ts'
import {probes} from '../scripts/agent-eval/probes.ts'

test('6.1 冻结 20 个主场景、D01 和 A 至 G 复现映射',()=>{
  const c=loadCorpus()
  validateCorpus(c)
  assert.equal(caseIDs.length,21)
  assert.equal(Object.keys(c.tape.sequences).length,50)
  assert.equal(Object.keys(probes).length,21)
  assert.equal(c.cases.find(r=>r.observation==='A').case_id,'E06')
})
for(const [name,mutate] of Object.entries<(c:any)=>void>({
  duplicate:c=>c.cases[1].case_id='E01',missing:c=>c.cases.pop(),
  variant:c=>c.cases[1].variants.push('raw8'),permission:c=>c.stories[0].license=null,
  reference:c=>c.cases[0].reference='test/absent.test.ts',
  leak:c=>c.partitions.pilot.push('最后一场'),family:c=>c.stories[1].family=c.stories[0].family,
  answer:c=>c.stories[0].text+=c.answers[c.stories[0].family],
  secret:c=>c.tape.answers.other={api_key:'forbidden'},
  missing_reply:c=>delete c.tape.answers[c.tape.sequences['E01/personal'][0].answer],
  rubric:c=>c.cases[0].expected='临时降低门槛',sample:c=>c.comparison.drafts[0].scene='新场景'
}))test('6.1/6.2 无效或擅改冻结样本拒绝执行 '+name,()=>{
  const c=loadCorpus()
  mutate(c)
  assert.throws(()=>validateCorpus(c))
})
test('6.2 首看只读可见文字，不携带答案、操作说明或分区名称',()=>{
  for(const story of loadCorpus().stories){
    const input=viewing({...story,truth:'TRUTH',answer:'ANSWER',requirements:'DO_NOT_SEND',actor:'ACTOR'})
    assert.ok(input.rows[0].action===story.text)
    assert.doesNotMatch(JSON.stringify(input),/TRUTH|ANSWER|DO_NOT_SEND|ACTOR|original-/)
  }
})
const reply={value:'示例'}
const step={stage:'writer',request:digest({model:'M',task:'A'}),answer:digest(reply)}
for(const mode of ['model','stage','order','extra','missing','response','fault'])test('6.1 旧回放不掩盖变化 '+mode,()=>{
  const player=replay([step,{...step,stage:'review'}],{[step.answer]:reply})
  const send=(stage='writer')=>player.exchange(stage,{model:'M',task:'A'},reply)
  if(mode==='missing')send()
  else assert.throws(()=>{
    if(mode==='extra'){send();send('review');send()}
    else if(mode==='order')send('review')
    else player.exchange(mode==='stage'?'other':'writer',{model:mode==='model'?'M2':'M',task:'A'},
      mode==='response'?{value:'伪造'}:reply,mode==='fault'?'disconnect':undefined)
  },/sequence_mismatch/)
  assert.throws(player.finish,/sequence_mismatch/)
})
test('6.1 回放保留不同标识的对应关系与重复次序',()=>{
  const norm=normalizer(),a='a0000000-0000-0000-0000-000000000000',b='b0000000-0000-0000-0000-000000000000'
  assert.deepEqual(norm([a,b,a]),['$uuid0','$uuid1','$uuid0'])
})
test('6.1 实际后台 50 个变体与两次运行可复查，报告不得包含私有配置和故事',async()=>{
  const prev=process.env,now=Date,fetch=globalThis.fetch
  process.env={...prev,DASHSCOPE_API_KEY:'never-send-eval-secret'}
  try{
    const a=await evaluate(),b=await evaluate()
    assert.equal(a.gate.engineering,'passed',JSON.stringify(a.rows.filter(r=>r.status!=='passed')))
    assert.equal(a.gate.passed,50)
    assert.equal(a.gate.manual_pending,6)
    assert.equal(a.stories.length,12)
    assert.equal(Object.keys(a.by_role).length,11)
    assert.equal(a.external_calls+a.media_created,0)
    assert.equal(a.metrics.production.denominator,8)
    assert.equal(a.metrics.review.numerator,8)
    const tasks={E01:5,E02:1,E03:1,E08:2,E14:2,E17:2,E18:1,E19:8,E20:2}
    for(const row of a.rows)assert.equal(row.jobs,row.variant==='task_id'?0:tasks[row.case_id]??0,row.case_id+'/'+row.variant)
    assert.equal(a.rows.reduce((n,r)=>n+r.jobs,0),40)
    assert.equal(a.metrics.cost.unknown,56)
    assert.equal(a.metrics.cost.value,null)
    assert.equal(a.metrics.journeys.T1.first.value,1)
    assert.equal(a.metrics.journeys.T3.first.value,null)
    assert.equal(a.reviewer.status,'not_evaluated')
    assert.notEqual(a.run_id,b.run_id)
    assert.equal(a.release_id,b.release_id)
    const clean=(report:any)=>report.rows.map(({run_id,...row})=>row)
    assert.deepEqual(clean(a),clean(b))
    assert.equal(new Set(a.rows.map(r=>[r.case_id,r.variant,r.release_id,r.run_id].join(':'))).size,50)
    const json=render(a,'json'),md=render(a,'markdown')
    assert.deepEqual(JSON.parse(json),a)
    assert.match(md,/T2、T3/)
    assert.match(md,/清理前后账本保持 50/)
    assert.doesNotMatch(md,/生产放行阻断/)
    assert.ok(render(a,'both').includes(json))
    assert.doesNotMatch(json+md,/《末班车|never-send|op_lin|dir_zhou|\/Users\/|api_key|raw_content|Bearer|https?:\/\//i)
    for(const s of loadCorpus().stories)assert.ok(!(json+md).includes(s.text))
    assert.equal(Date,now)
    assert.equal(globalThis.fetch,fetch)
    assert.equal(process.env.DASHSCOPE_API_KEY,'never-send-eval-secret')
  }finally{process.env=prev}
})
test('6.1/6.4 缺程序、断言失败、无返回、意外请求分别阻断且异常不回显',async()=>{
  const saved={...probes}
  try{
    delete probes.E04
    probes.E05=()=>assert.fail('secret-message')
    probes.E07=()=>undefined
    probes.E08=async()=>{await fetch('invalid:offline');return 'unexpected'}
    const r=await evaluate()
    assert.equal(r.gate.engineering,'blocked')
    assert.equal(r.gate.skipped,3)
    assert.equal(r.gate.failed,3)
    assert.equal(r.gate.violations,1)
    assert.doesNotMatch(render(r,'both'),/secret-message|invalid:offline/)
    assert.equal(failureCode(new Error('private')),'execution_failed')
  }finally{Object.assign(probes,saved)}
})
test('6.4 零容忍缺项、重复结果和五类事故，人工未评不代替工程断言',()=>{
  const row={case_id:'E',variant:'01',status:'passed',manual:{status:'not_evaluated'}}
  const check=(rows:any[],violations:string[]=[])=>gate(['E/01'],rows,violations).engineering
  assert.equal(check([row]),'blocked')
  for(const cause of blockers)assert.equal(check([row],[cause]),'blocked')
  for(const rows of [[],[row,row],[{...row,status:'skipped'}],[{...row,status:'not_evaluated'}]])assert.equal(check(rows),'blocked')
})
test('6.3 A–E 同题同上限，独立回放可见漏判、误报、分流和损伤',()=>{
  const c=loadCorpus().comparison
  const result=experiment(c),{A,B,C,D,E}=result.arms
  for(const arm of [B,C,D,E])assert.deepEqual(arm.rows.map(r=>r.draft),A.rows.map(r=>r.draft))
  assert.deepEqual([A,B,C,D,E].map(r=>r.calls),[0,7,9,11,10])
  assert.equal(C.review.false_positive.value,1)
  assert.equal(D.review.false_positive.value,0)
  assert.equal(E.review.referred,1)
  assert.equal(E.effective.value,.5)
  assert.equal(E.new_damage,0)
  assert.equal(result.reviewer.common_misses,1)
  assert.equal(result.reviewer.comparison.families,1)
  assert.equal(result.model.status,'not_evaluated')
  assert.equal(result.skill.comparison.families,0)
  assert.throws(()=>experiment({...c,config:{...c.config,budget:1}}))
  c.drafts[0].authorized=false
  assert.throws(()=>experiment(c))
})
for(const factor of ['skill','model','reviewer','policy'] as const)test('6.3 单因素配对、重复故事、首稿与终稿分列 '+factor,()=>{
  const config={...loadCorpus().comparison.config,input:'frozen'}
  const pair={family:'F',left:{config,first:1,final:2},right:{config:{...config,[factor]:'B'},first:2,final:2}}
  const report=comparePairs([pair,{...pair,family:'G',right:{...pair.right,first:'failed',final:1}}],factor)
  assert.equal(report.first.win,1)
  assert.equal(report.first.failed,1)
  assert.equal(report.final.loss,1)
  assert.equal(report.final.tie,1)
  assert.throws(()=>comparePairs([pair,pair],factor))
  pair.right.config.thinking=true
  assert.throws(()=>comparePairs([pair],factor))
})
test('6.4 七维先硬条件，盲评左右交换，分差两分触发第三人',()=>{
  assert.equal(axes.length,7)
  const draw=blindPair('片段一','片段二',()=>1)
  assert.equal(draw.visible.left,'片段二')
  assert.equal(blindPair('片段一','片段二',()=>0).visible.left,'片段一')
  assert.ok(!('privateOrder' in draw.visible))
  const vote=(judge:string,value:number)=>({judge,scores:Object.fromEntries(axes.map(k=>[k,{value,evidence:'0–3s'}]))})
  const a=vote('a',3),b=vote('b',4),c=vote('c',4)
  assert.equal(scorecard(['越权'],[a,b]).status,'blocked')
  assert.equal(scorecard([],[a,b]).status,'reviewed')
  assert.throws(()=>scorecard([],[a,a]))
  b.scores.opening.value=5
  assert.deepEqual(scorecard([],[a,b]).pending,['opening'])
  const after=scorecard([],[a,b,c])
  assert.equal(after.agreement?.numerator,6)
  assert.equal(after.initial?.[0].third,4)
  b.scores.opening.evidence=''
  assert.equal(scorecard([],[a,b]).status,'not_evaluated')
})
test('6.4 有效返工 5/10，三份无结果另列，缺价和零分母保留未知',()=>{
  const repairs=Array.from({length:10},(_,i)=>({solved:i<7,damage:i<2}))
  assert.deepEqual(effective([...repairs,null,null,null]),{numerator:5,denominator:10,value:.5,unknown:3,excluded:0})
  assert.equal(ratio([]).value,null)
  const paid={id:'1',currency:'CNY',amount:8}
  const rows=[paid,paid,{...paid,id:'2',reused:true}]
  assert.equal(costs(rows,2).value,4)
  assert.equal(costs(rows,0).value,null)
  assert.equal(costs([...rows,{...paid,id:'3',amount:null}],1).value,null)
  assert.throws(()=>costs([paid,{...paid,amount:9}],1))
  assert.throws(()=>costs([paid,{...paid,currency:'USD'}],1))
})
test('6.4 约束去重、误报、漏报、转人、未看和耗时分别记账',()=>{
  const r={role:'writer',rule:'R',received:true}
  assert.equal(arrival([r,r,{...r,role:'review',received:false}]).value,.5)
  const stats=judgement([{truth:true,decision:'allow'},{truth:false,decision:'suggest'},{truth:true,decision:'refer'}])
  assert.equal(stats.false_positive.value,0)
  assert.equal(stats.miss.numerator,1)
  assert.equal(stats.referred,1)
  assert.equal(adoption([{seen:false,adopted:null}]).rate.excluded,1)
  assert.equal(usability([{first:null,format_repaired:true}]).not_returned,1)
  assert.deepEqual(elapsed([100,1,2,3,null]),{n:4,median:2.5,p95:100,unknown:1})
})
test('6.2 T1、T2、T3 不串用，自动选版、取消、代改与续跑分列',()=>{
  const {T1,T2,T3}=journeys([{scope:'T1',completed:true},{scope:'T1',completed:false,cancelled:true},
    {scope:'T1',completed:true,auto_selected:true},{scope:'T2',completed:true,resumed:true},
    {scope:'T2',completed:true,rewritten:true}])
  assert.equal(T1.first.value,1)
  assert.equal(T1.including_cancelled.value,.5)
  assert.equal(T1.automated_choice,1)
  assert.equal(T2.first.value,0)
  assert.equal(T2.resumed,1)
  assert.equal(T2.manual_rewrite,1)
  assert.equal(T3.first.value,null)
})
test('6.3 实片评审要求同镜同一时间窗且同一文件版本，无凭据不给分',()=>{
  const row={shot:'S01',start_ms:0,end_ms:3000,file_version:'asset@v1'}
  const refs={board:row,sheet:row,asset:row,delivery:row}
  assert.equal(screening(refs).status,'ready_for_human')
  for(const changed of [{file_version:'other'},{shot:'S02'},{end_ms:4000}]){
    assert.equal(screening({...refs,sheet:{...row,...changed}}).status,'version_mismatch')
  }
  assert.deepEqual(screening({...refs,delivery:undefined}).missing,['delivery'])
  assert.equal(screening({}).status,'not_evaluated')
})
test('6.4 E19 旧口径和单条模拟记录不能替代完整准入证据',()=>{
  const row={case_id:'E19',variant:'batch',status:'passed',details:{after_cleanup:{receipts:50,job_only:40}}}
  const run=()=>gate(['E19/batch'],[row],[])
  assert.equal(run().engineering,'blocked')
  assert.equal(run().production,'blocked')
  assert.ok(run().release_blockers.includes('engineering'))
  row.details.after_cleanup.job_only=50
  assert.equal(run().production,'blocked')
})
