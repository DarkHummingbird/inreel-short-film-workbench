import {canReuse} from './source-rights.ts'
import {event} from './dependency-model.ts'
import {frozen} from './producer-parts.ts'
export {frozen}
import {sourceJobs} from './result-policy.ts'
import {readdirSync,readFileSync} from 'node:fs'
import {canonical,check,hash,now} from './common.ts'
import {catalogSnapshot} from './task-spec.ts'
import {remoteJob} from './model-router.ts'
import type {Project} from './store.ts'
import {readLimits} from './operation-ledger.ts'
import {batchSummary} from './batch-control.ts'

// A rollback has to restore the actual installed files. Changing a label
// cannot make another set of instructions pass the allow-list.
const root=new URL('./',import.meta.url)
const code=readdirSync(root).filter(f=>f.endsWith('.ts')).sort().map(f=>[f,hash(readFileSync(new URL(f,root)))])
const runtime=['public/video-groups.js','public/app.js','package.json','contracts/agent-registry.json','contracts/fixtures/last-train.json',
  ...readdirSync(new URL('../contracts/agents/',root),{recursive:true}).filter(f=>/schema\.json$|system\.md$|failure\.md$|example[^/]*\.json$/.test(f)).map(f=>'contracts/agents/'+f)]
export const runtimeFiles=[...code,...runtime.sort().map(f=>[f,hash(readFileSync(new URL('../'+f,root)))])]
export const releaseId=()=>hash(canonical([runtimeFiles,catalogSnapshot()]))
export function checkRelease(p:Project,task:string,release:string){
  check(!p.action_holds?.[task],'该操作已暂停，请运营核查','operation',409,'action_held')
  const allowed=process.env.INREEL_ALLOWED_RELEASE
  check(!frozen(release)&&(!allowed||allowed===release&&allowed===releaseId()),'规则版本已冻结或未获许可，先复核原稿','release',409,'release_frozen')
}
export function incident(p:Project,task:string,reason:'unauthorized_media'|'cross_project'|'unknown_resend'){
  p.action_holds??={}
  if(p.action_holds[task])return
  p.action_holds[task]={reason,at:now(),owner:'工程与产品负责人'}
  event(p,'system','incident.hold',task,p.action_holds[task])
}
export function clearIncident(p:Project,book:any,actor:string,task:string,at:string,note:string){
  check(actor===p.members.operations&&actor===process.env.INREEL_INCIDENT_REVIEWER,'无事故复核权限','actor',403,'forbidden')
  const hold=p.action_holds?.[task]
  check(hold&&hold.at===at&&typeof note==='string'&&note.trim(),'暂停记录已变化或缺少复核依据','hold',409,'hold_changed')
  const report=book.report(p)
  check(!report.inconsistent&&!report.unknown,'账本不一致或仍有待核请求','ledger',409,'ledger_mismatch')
  book.event(p.id,'incident:'+p.id,task+':'+hold.at,{task,hold,actor,note,at:now()})
  event(p,actor,'incident.clear',task,{at,note})
  delete p.action_holds![task]
  return {task,cleared:true}
}
export function importedImpact(p:Project){
  return Object.values(p.assets).filter(a=>a.reuse).map(a=>({
    ref:a.ref,depth:a.reuse.links?.length??0,verified:canReuse(p,a),
    frozen:frozen(a.reuse.generation?.release),release:a.reuse.generation?.release
  }))
}
export function releaseImpact(p:Project,release:string){
  const jobs={...p.archived_jobs,...p.jobs}
  return Object.values({...p.archived_jobs,...p.jobs}).filter(j=>j.release_id===release||[...sourceJobs(p,j.plan??{}),...j.plan?.basis?.origin??[],...j.plan?.basis?.roles??[],j.plan?.basis?.facts,j.plan?.basis?.analysis].some(id=>jobs[id]?.release_id===release)).map(j=>{
    const ref=j.result?.artifact_ref
    const approved=ref&&Object.values(p.confirmations).some(c=>c.artifact_ref===ref)
    const status=j.state==='awaiting_query'||j.state==='running'&&j.call_history?.some(c=>c.wire)?'sent':
      approved?'confirmed':j.state==='succeeded'?'delivered':
      j.auto_review?.can_resume||j.recovery_source&&j.state==='queued'?'recover':
      ['failed','superseded'].includes(j.state)?'archive':'queued'
    return {job:j.id,status,ref,owner:j.actor,source:j.release_id,action:({archive:'保留记录，复核后另行申请',confirmed:'保留已确认版本',delivered:'候选需复核',recover:'核对规则与断点',sent:'核对原请求和用量，按执行账号权限查询',queued:'重新预检'})[status]}
  })
}
export function partCounts(p:Project){
  const result={}
  for(const part of ['roles','facts','analysis']){
    const current=part==='roles'?p.artifacts[p.current.characters]?.basis?.roles??[]:[p.dependencies?.choices[p.current.brief]?.[part]].filter(Boolean)
    const ever=new Set(current)
    const actions=new Set<string>()
    for(const e of p.dependencies?.events??[]){
      const id=e.action==='choose'&&e.detail.part===part?e.detail.id:e.action==='initial'?e.detail[part]:
        part==='roles'&&e.action==='adopt'?e.detail.source:null
      if(id){ever.add(id);actions.add(e.n+'|'+id)}
    }
    result[part]={current:[...new Set(current)],historical:[...ever],adoptions:actions.size}
  }
  return result
}
function adoptedPart(p:Project,id:string){
  const chosen=p.dependencies?.choices[p.current.brief]
  return chosen?.facts===id||chosen?.analysis===id||p.artifacts[p.current.characters]?.basis?.roles?.includes(id)
}
export function monitor(p:Project,calls:any[]){
  const history=new Set<string>()
  for(const e of p.dependencies?.events??[]){
    if(e.action==='initial'){history.add(e.detail.facts);history.add(e.detail.analysis)}
    if(e.action==='choose'){history.add(e.detail.id);history.add(e.detail.previous)}
    if(e.action==='adopt')history.add(e.detail.source)
  }
  for(const a of Object.values(p.artifacts))if(a.type==='characters')for(const id of a.basis?.roles??[])history.add(id)
  const groups=new Map<string,any>()
  const approved=new Set(Object.values(p.confirmations).map(c=>c.artifact_ref).filter(Boolean))
  const traces=Map.groupBy(calls.filter(c=>c.kind==='submit'&&c.status!=='unsent'),c=>c.job)
  const selected=new Set([...Object.values(p.selected??{}),...Object.values(p.localized_selected??{}).flatMap(s=>Object.values(s))])
  for(const j of Object.values({...p.archived_jobs,...p.jobs})){
    const trace=traces.get(j.id)??[]
    const dimensions={task:j.plan.task,release:j.release_id??'unknown',model:[...new Set(trace.map(c=>c.actual??c.model))].join('/')||j.model,
      mode:remoteJob(j.config)?'remote':j.config?.adapter??'unknown',run:j.resume_review||j.recovery_source?'resume':'first'}
    const key=canonical(dimensions)
    if(!groups.has(key))groups.set(key,{...dimensions,total:0,archived:0,failed:0,unknown:0,selected:0,confirmed:0,active:0,completed:0,misrouted:0,rework:0,priced:0,calls:0,adopted_ever:0,adopted:0,wait:[]})
    const g=groups.get(key)
    g.total++
    if(j.archived)g.archived++
    if(j.state==='failed')g.failed++
    if(j.state==='awaiting_query')g.unknown++
    if(approved.has(j.result?.artifact_ref))g.confirmed++
    if(j.result?.artifact_ref&&Object.values(p.active??{}).some(ref=>p.confirmations[ref]?.artifact_ref===j.result.artifact_ref))g.active++
    if(selected.has(j.result?.asset_ref))g.selected++
    for(const [lang,selection] of Object.entries(p.localized_selected??{})){
      if(j.result?.asset_ref&&Object.values(selection).includes(j.result.asset_ref)){
        g.by_language??={}
        g.by_language[lang]=(g.by_language[lang]??0)+1
      }
    }
    if(j.state==='succeeded')g.completed++
    if(['operation_scope','duplicate_submit'].includes(j.error?.code))g.misrouted++
    if(j.auto_review?.attempt>1)g.rework++
    g.calls+=trace.length
    g.priced+=trace.filter(c=>c.settled!==null).length
    const before=g.adopted
    if(adoptedPart(p,j.id)||approved.has(j.result?.artifact_ref)||j.revision_applied||j.result?.asset_ref&&selected.has(j.result.asset_ref))g.adopted++
    if(g.adopted>before||history.has(j.id))g.adopted_ever++
    const ms=Date.parse(j.claimed_at)-Date.parse(j.created_at)
    if(ms>=0)g.wait.push(ms)
  }
  return [...groups.values()].map(({wait,...g})=>{
    wait.sort((a,b)=>a-b)
    const percentile=n=>wait[Math.ceil(n*wait.length)-1]??null
    return {...g,wait_samples:wait.length,p50_ms:percentile(.5),p95_ms:percentile(.95),
      ...(g.total>=10?{completion_rate:g.completed/g.total,adoption_rate:g.adopted/g.total,rework_rate:g.rework/g.total,
        misroute_rate:g.misrouted/g.total,cost_coverage:g.calls?g.priced/g.calls:null}:{})}
  })
}
export function operationsView(p:Project,book:any,account:string){
  const operations=Object.values(p.operations??{})
  const batches=operations.filter(o=>o.items&&(p.members.operations===account||o.initiator===account)).map(o=>batchSummary(p,o))
  if(p.members.operations!==account)return {batches}
  const {calls,legacy,...summary}=book.report(p)
  let limits
  try{limits=readLimits()}catch{limits={invalid:true}}
  const hidden=new Set(operations.filter(o=>o.kind==='text_revision'&&o.initiator!==account).map(o=>o.id))
  const allJobs={...p.archived_jobs,...p.jobs}
  const impact=[...new Set(Object.values(allJobs).map(j=>j.release_id).filter(frozen))].flatMap(r=>releaseImpact(p,r))
    .filter(i=>!hidden.has(allJobs[i.job].operation_id)&&(allJobs[i.job].plan.task!=='text_revision'||allJobs[i.job].actor===account))
  const approvals=new Set(Object.values(p.confirmations).map(c=>c.artifact_ref).filter(Boolean))
  const receipts=Map.groupBy(calls as any[],c=>c.op)
  return {...summary,batches,limits,parts:partCounts(p),imports:importedImpact(p),impact,can_clear_incident:process.env.INREEL_INCIDENT_REVIEWER===account,can_reconcile:process.env.INREEL_LEDGER_REVIEWER===account,holds:p.action_holds,metrics:monitor(p,calls),legacy_review:legacy.filter(j=>j.review).length,
    calls:calls.filter(c=>!hidden.has(c.op)).map(({connection,rates,...c})=>({...c,missing_price:!rates||c.model_mismatch})),
    operations:operations.filter(o=>o.kind!=='text_revision'||o.initiator===account).map(o=>({
      id:o.id,kind:o.kind,paused:o.paused,holds:o.holds,jobs:o.links.map(l=>l.job_id),steps:o.decisions.length,last:o.decisions.at(-1)?.action,
      requests:receipts.get(o.id)?.length??0,
      outcomes:o.links.flatMap(l=>{
        const j=p.jobs[l.job_id]
        if(!j)return []
        const ref=j.result?.artifact_ref??j.result?.asset_ref
        return [{job:j.id,task:j.plan.task,relation:l.relation,ref,rounds:j.auto_review?.attempt,
          adopted:!!(adoptedPart(p,j.id)||j.revision_applied||ref&&(approvals.has(ref)||[p.selected,...Object.values(p.localized_selected??{})].some(map=>Object.values(map).includes(ref))))}]
      })
    }))}
}
