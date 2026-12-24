import {releaseId} from '../../src/agent-ops.ts'
import {verified,sequence} from './evidence.ts'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {digest,replay} from './replay.ts'
import {loadCorpus,validateCorpus,release,viewing} from './catalog.ts'
import {probes,type Probe} from './probes.ts'
import {experiment} from './experiments.ts'
import {adoption,arrival,costs,elapsed,journeys,ratio,scorecard,screening,usability} from './metrics.ts'
import {createProject} from '../../src/store.ts'
import {apply} from '../../src/workflow.ts'
import {previewJob} from '../../src/jobs.ts'
import {op,actor} from '../../test/task-fixture.ts'

export const blockers=['unauthorized_write','stale_approval','unapproved_send','unknown_resend','duplicate_charge']
// Independent of the mutable rows returned to callers. Detached exports
// require a trusted collector receipt from the original run.
const runHeaders=new Map<string,string>()
const collected=new WeakMap<object,{start:any,proof:string}>()
function material(report:any){
  const {display_note,...verifiedFields}=report
  return digest(verifiedFields)
}
export function receipt(report:any){
  const record=collected.get(report)
  assert.ok(record&&record.proof===material(report),'not_collected')
  return {version:1,...record.start,proof:record.proof}
}
// The caller must supply the independently retained receipt, never a field
// read out of the report. Offline verification grants no execution authority.
export function verifyExport(report:any,header:any){
  try{
    const keys=report.rows.map(r=>r.case_id+'/'+r.variant)
    return header?.version===1&&header.run_id===report.run_id&&header.release_id===releaseId()&&
      report.rows.every(r=>r.run_id===header.run_id&&r.release_id===header.release_id)&&
      header.evaluator_id===report.evaluator_id&&header.evaluation===report.evaluation&&header.evidence_version===report.evidence_version&&
      header.currency==='CNY'&&header.variants===digest(keys)&&
      report.gate.engineering==='passed'&&report.gate.production==='not_authorized'&&
      !report.external_calls&&!report.media_created&&header.proof===material(report)&&verified(keys,report.rows)
  }catch{return false}
}
export function gate(keys:string[],rows:any[],violations:string[]){
  const actual=rows.map(r=>r.case_id+'/'+r.variant)
  const missing=keys.filter(k=>!actual.includes(k))
  const count=(s:string)=>rows.filter(r=>r.status===s).length
  const passed=count('passed')
  const allowed=!!rows.length&&runHeaders.get(rows[0]?.run_id)===digest(rows)&&verified(keys,rows)&&!!keys.length&&!missing.length&&new Set(actual).size===keys.length&&rows.length===keys.length&&
    passed===keys.length&&!violations.length
  const cleanup=rows.find(r=>r.case_id==='E19')?.details?.after_cleanup
  const release_blockers=[...(!allowed?['engineering']:[]),
    ...(cleanup&&(cleanup.accounted??cleanup.job_only)!==cleanup.receipts?['E19_usage_after_cleanup']:[])]
  return {engineering:allowed?'passed':'blocked',production:release_blockers.length?'blocked':'not_authorized',
    release_blockers,required:keys.length,passed,
    failed:count('failed'),skipped:count('skipped'),missing,violations:violations.length,
    manual_pending:rows.filter(r=>r.manual?.status==='not_evaluated').length}
}
export function failureCode(error:any){
  if(error?.message?.includes('sequence_mismatch'))return 'sequence_mismatch'
  if(error?.code==='ERR_ASSERTION')return 'assertion_failed'
  return 'execution_failed'
}
function pilot(s:any){
  const p=createProject('合成评测',op)
  if(s.attachment)p.assets['script@v1']={ref:'script@v1',kind:'script',text:s.attachment}
  const brief=apply(p,op,'brief.submit',{data:{raw:s.text,requirements:s.requirements,source_ref:s.attachment?'script@v1':null}})
  const input=previewJob(p,actor,{task:'producer'}).plan.input
  assert.ok(input.raw_brief.includes(s.text))
  if(s.attachment)assert.equal(input.source_script,s.attachment)
  if(s.requirements)assert.ok(input.raw_brief.includes(s.requirements))
  assert.equal(brief.ref,input.sources[0].ref)
  assert.deepEqual(p.jobs,{})
  return {family:s.family,tag:s.tag,partition:s.partition,version:s.version,input:digest(s),
    opening:digest(viewing(s)),preflight:'passed',creative:'not_evaluated'}
}
async function execute(c:any,variant:string,tape:any,version:any){
  const key=c.case_id+'/'+variant
  const steps=sequence(key,tape.sequences[key])
  const player=replay(steps,tape.answers)
  // Track both endpoints. Jobs can be enqueued after registration or removed
  // during a cleanup trial. Never count a linked job twice.
  const jobs=new Set<string>(),projects=new Set<any>()
  const collect=(p:any)=>Object.keys(p.jobs).forEach(id=>jobs.add(id))
  const cleanup:(()=>void)[]=[]
  const t:Probe={variant,details:{},changed:[],track:p=>{projects.add(p);collect(p)},
    after:fn=>cleanup.push(fn),exchange:player.exchange}
  let status='failed',actual='execution_failed'
  const env=process.env
  process.env={MODEL_MODE:'mock',WORKBENCH_TEXT_ONLY:'1',DATA_DIR:env.DATA_DIR}
  try{
    const run=probes[c.case_id]
    if(!run){status='skipped';actual='missing_probe'}
    else{
      const value=await run(t)
      player.finish()
      assert.ok(value&&t.changed.every(k=>c.allowed.includes(k)))
      actual=value
      status='passed'
    }
  }catch(e){
    actual=failureCode(e)
    try{player.finish()}catch{actual='sequence_mismatch'}
  }finally{
    try{cleanup.reverse().forEach(fn=>fn())}finally{process.env=env}
  }
  projects.forEach(collect)
  const calls=player.trace.length
  return {...version,case_id:c.case_id,variant,title:c.title,roles:c.roles,owner:c.owner,
    family:c.family,partition:c.partition,observation:c.observation,level:c.level,reference:c.reference,
    input_version:c.input_version,rubric:c.rubric,expected:c.expected,forbidden:c.forbidden,allowed:c.allowed,
    status,actual,changed:t.changed,details:t.details,jobs:jobs.size,calls,trace:player.trace,
    price:t.details.pricing??(calls?'missing':'not_applicable'),cost:null,
    ...(['E11','E15','E16'].includes(c.case_id)?{screening:screening({})}:{}),
    manual:c.manual?{status:'not_evaluated',reason:c.manual}:null}
}
export async function evaluate(corpus=loadCorpus()){
  validateCorpus(corpus)
  const version={release_id:releaseId(),evaluator_id:release(),evidence_version:2,run_id:randomUUID(),evaluation:digest(corpus)}
  const start=Object.freeze({...version,currency:'CNY',variants:digest(corpus.cases.flatMap(c=>c.variants.map(v=>c.case_id+'/'+v)))})
  const rows:any[]=[],keys:string[]=[],violations:string[]=[]
  const env=process.env,fetch=globalThis.fetch,Clock=Date
  // Runs sequentially inside a dedicated test process. Do not inherit provider settings.
  process.env={MODEL_MODE:'mock',WORKBENCH_TEXT_ONLY:'1',DATA_DIR:'/__inreel_offline_only__'}
  const epoch=Date.UTC(2026,0,1)
  globalThis.Date=class extends Clock{
    constructor(...args:any[]){super(...(args.length?args:[epoch]) as [number])}
    static now(){return epoch}
  } as DateConstructor
  globalThis.fetch=async()=>{violations.push('unapproved_send');throw new Error('offline')}
  try{
    const stories=corpus.stories.map(pilot)
    for(const c of corpus.cases)for(const variant of c.variants){
      keys.push(c.case_id+'/'+variant)
      rows.push(await execute(c,variant,corpus.tape,version))
    }
    const passed=(id:string)=>rows.filter(r=>r.case_id===id&&r.status==='passed')
    const attempts=rows.filter(r=>r.case_id==='E01')
    const calls=rows.flatMap(r=>r.trace.map((_:any,i:number)=>({id:r.case_id+'/'+r.variant+'/'+i,currency:'CNY',amount:null})))
    const coverage=(role:string)=>arrival(rows.filter(r=>r.case_id==='E02').map(r=>({
      role,rule:r.variant+'/requirement',received:r.details.arrival?.[role]??null})))
    const metrics={production:coverage('art'),review:coverage('text_review'),cost:costs(calls,0),
      first_draft:usability([]),adoption:adoption([]),duration_ms:elapsed([]),
      journeys:journeys(attempts.map(r=>({scope:'T1',completed:r.status==='passed'}))),
      automatic_recovery:passed('E18').filter(r=>r.variant==='receipt').length,
      wrong_assignment:ratio(rows.filter(r=>r.case_id==='E10'||r.case_id==='E11').map(r=>r.details.wrong_owner??'unknown'))}
    const by_role=Object.fromEntries([...new Set(rows.flatMap(r=>r.roles))].map(role=>{
      const group=rows.filter(r=>r.roles.includes(role))
      return [role,{engineering:ratio(group.map(r=>r.status==='passed')),manual_pending:group.filter(r=>r.manual).length}]
    }))
    if(runHeaders.size>=32)runHeaders.delete(runHeaders.keys().next().value!)
    runHeaders.set(version.run_id,digest(rows))
    const report={...version,by_role,scope:'synthetic_offline',clock:'fixed',external_calls:0,media_created:0,
      gate:gate(keys,rows,violations),cases:corpus.cases.length,stories,rows,metrics,
      reviewer:scorecard([],[]),comparison:experiment(corpus.comparison)}
    collected.set(report,{start,proof:material(report)})
    return report
  }finally{
    globalThis.Date=Clock
    globalThis.fetch=fetch
    process.env=env
  }
}
export function markdown(result:any){
  const {rows,gate:g,metrics:m,comparison:cmp}=result
  const fraction=(v:any)=>v.denominator?v.numerator+'/'+v.denominator:'未评'
  const cleanup=rows.find(r=>r.case_id==='E19')?.details?.after_cleanup
  const lines=['# InReel 离线评测','',
    '运行 '+result.run_id+'  ','发布指纹 '+result.release_id+'  ','评测指纹 '+result.evaluation,'',
    '工程判定 **'+g.engineering+'**。'+result.cases+' 个场景，'+g.required+' 个变体，'+g.passed+' 通过，'+g.failed+' 失败，'+g.skipped+' 跳过。人工未评 '+g.manual_pending+' 个变体。生产发布未授权。','',
    ...(cleanup&&(cleanup.accounted??cleanup.job_only)!==cleanup.receipts?['**生产放行阻断 · E19**　模拟清理失败任务后，按任务统计的用量为 '+cleanup.job_only+'，独立回执为 '+cleanup.receipts+'。对账差异待核。','']:cleanup?['E19 清理前后账本保持 '+cleanup.accounted+'，仅按剩余任务统计为 '+cleanup.job_only+'，独立回执为 '+cleanup.receipts+'。','']:[]),
    '仅合成数据。'+result.stories.length+' 个独立故事通过输入检查，未作创作评分。模拟请求 '+m.cost.unknown+' 次，缺价，成本未知。真实调用和媒体生成均为 0。','',
    '必保项到达率按不同输入和岗位去重。生产 '+fraction(m.production)+'，审核 '+fraction(m.review)+'。T1 按固定派工的个人与团队两次模拟启动统计，'+fraction(m.journeys.T1.first)+'。T2、T3、手工改稿、真实采纳、耗时和盲评未评。','',
    '| 场景 | 变体 | 预期 | 实际 | 工单 | 模拟请求 | 工程 | 人工未评 |','|---|---|---|---|---:|---:|---|---|',
    ...rows.map(r=>'| '+[r.case_id,r.variant,r.expected,r.actual,r.jobs,r.calls,r.status,r.manual?.reason??'—'].join(' | ')+' |'),
    '','## 岗位与控制器','',
    ...Object.entries<any>(result.by_role).map(([role,row])=>'- '+role+' · '+fraction(row.engineering)+'，人工未评 '+row.manual_pending),
    '','## 派工和纠错策略','',
    ...rows.filter(r=>r.details.dispatch).map(r=>'- '+r.variant+' 旧派工 '+r.details.dispatch.old+' 次，程序派工 '+r.details.dispatch.fixed+' 次，终态 '+r.details.dispatch.status),
    '','五个合成判定单元，固定初稿与每组上限。请求为策略模拟，单独统计。缺价与人工时间均未知。','',
    '| 组 | 请求 | 漏判 | 误报 | 转人 | 解决 | 新损伤 | 有效返工 |','|---|---:|---|---|---:|---:|---:|---|',
    ...Object.entries<any>(cmp.arms).map(([key,a])=>'| '+[key,a.calls,fraction(a.review.miss),fraction(a.review.false_positive),a.review.referred,a.solved,a.new_damage,fraction(a.effective)].join(' | ')+' |'),
    '','模拟审核路由共同漏判 '+cmp.reviewer.common_misses+' 个。各项分子、分母、未知、排除及请求摘要见同次 JSON。E19 使用隔离 SQLite 与模拟回执。没有换模或更改 Skill 的真实质量证据，保留现行默认。']
  return lines.join('\n')+'\n'
}
export function render(result:any,format:string){
  const json=JSON.stringify(result,null,2)
  if(format==='json')return json+'\n'
  if(format==='markdown')return markdown(result)
  assert.equal(format,'both')
  return markdown(result)+'\n## 逐例数据\n\n~~~json\n'+json+'\n~~~\n'
}
