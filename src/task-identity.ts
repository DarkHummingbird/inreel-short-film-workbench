import {evidenceStamp} from './evidence-index.ts'
import {canonical,hash,check} from './common.ts'
import {contracts} from './contracts.ts'
import {contractVersion,remoteJob} from './model-router.ts'
import {unresolvedSubmissions,type Project} from './store.ts'

// The persisted representation must survive the same JSON round trip as a job.
const digest=(value:unknown)=>hash(canonical(JSON.parse(JSON.stringify(value))))

// Include image order, not file paths or signed URLs. Imported media may have no hash.
export function mediaDigest(p:Project,plan:any) {
  const refs=new Set<string>()
  function visit(value:any) {
    if (typeof value==='string' && Object.hasOwn(p.assets,value)) refs.add(value)
    else if(value && typeof value==='object') Object.values(value).forEach(visit)
  }
  visit([plan.input,plan.production,plan.video_references,plan.delivery_manifest,plan.crop])
  return digest([...refs].map(ref=>{
    const a=p.assets[ref]
    return [ref,a.sha256??a.file??null,a.bytes??null,a.kind,a.reference_kind,a.scene_group_id,a.scene_view_role,
      a.project_id,a.board_ref,a.job_id,a.source_location,a.calibration_mode]
  }))
}

export function contractDigest(agent:string) {
  const c=contracts[agent]
  return c?digest([c.fingerprint,c.inputSchema,c.outputSchema]):null
}

export function ruleManifest(p:Project,plan:any,skill:any,prompt:string|null,spec?:any) {
  return {
    ...(plan.input_snapshot?.evidence?{evidence:evidenceStamp(p,plan)?.digest??null}:{}),
    version:1, compiler:contractVersion, policy:'task-input-v1',
    ...(spec?{task_spec:digest(spec)}:{}),
    prompt:prompt?hash(prompt):null,
    contract:contractDigest(plan.agent),
    skill:skill?digest([skill.id,skill.version,skill.fingerprint]):null,
    media:mediaDigest(p,plan),
  }
}

export function resultIdentity(parts:any,plan:any,rules:any) {
  return digest({...parts,...(plan.task==='prop_plan'?{shot:undefined}:{}),rules,prop_source:plan.prop_source,basis:plan.basis,purpose:plan.purpose,revision:plan.revision,director:plan.director_fingerprint,
    review:plan.review_fingerprint,automatic_review:plan.automatic_review_fingerprint,
    video_mode:plan.video_mode,video_references:plan.video_references})
}

// Independent of the selected provider, prompt and review policy. Preserve the
// actual user action, including edited prompts and the order of references.
export function operationKey(plan:any,prepared:string|null,resolution?:string) {
  const {task,context,language,shot_id,character_id,line,input,delivery_manifest,crop,layout}=plan
  // Video capabilities and extra guidance vary by model, while the board
  // version, user text, selected references and shot remain authoritative.
  const {capabilities,speaker_names,scene_context,...videoInput}=task==='video'?input??{}:{}
  if (task==='video' && Object.hasOwn(plan,'user_request')) videoInput.task_request=plan.user_request
  // Scope derived excerpts to the immutable brief in context. This keeps
  // pre-migration requests discoverable when the excerpt format changes.
  const material=task==='video'?videoInput:input
  const {story_facts,...artInput}=plan.agent==='art' && context?.brief?material??{}:{}
  return digest({task,prop_source:plan.prop_source,context,language,shot_id:task==='prop_plan'?undefined:shot_id,character_id,line:line?.line_id,
    input:plan.agent==='art' && context?.brief?artInput:material,music:plan.music,source_location:plan.source_location,
    references:plan.production?.extra_references,
    layout_plan_job_id:plan.layout_plan_job_id,calibration_mode:plan.calibration_mode,
    delivery_manifest,crop,layout,resolution,revision:plan.revision,prepared,prompt_only:!!plan.prompt_only,
    mode:task==='video'?plan.video_mode??'first_frame':undefined,refs:plan.video_references})
}

export function pendingJob(p:Project,actor:string,body:any,plan:any,key:string,identity:string,external:boolean) {
  const jobs=Object.values(p.jobs)
  const unresolved=external?unresolvedSubmissions(p):new Set()
  // An explicitly authorised continuation owns the operation from then on.
  // Keep the original unknown receipt for reconciliation and audit.
  const continued=new Set(jobs.filter(j=>j.retry_of && j.operation_key===key &&
    j.state!=='superseded' && remoteJob(j.config)===external && (!plan.revision||actor===j.actor)).map(j=>j.retry_of))
  const pending=jobs.findLast(j=>{
    if ((j.state==='awaiting_query'||unresolved.has(j.id)) && continued.has(j.id)) return false
    if ((!['running','queued','awaiting_query'].includes(j.state)&&!unresolved.has(j.id)) || j.plan.task!==plan.task ||
        remoteJob(j.config)!==external || (plan.revision && actor!==j.actor)) return false
    if (j.operation_key && plan.task!=='prop_plan') return j.operation_key===key
    if(plan.task==='prop_plan')return j.operation_key===key||operationKey(j.plan,null)===key
    // Legacy jobs without manifests may block a duplicate, never vouch for a result.
    const edited=j.saved_agent_plan?.source==='edited'?hash(canonical(j.saved_agent_plan.response)):null
    const media=!j.plan.prompt_only && ['art','vfx'].includes(j.plan.agent) && !['prop_plan','layout_plan'].includes(j.plan.task)
    return operationKey(j.plan,edited,media ? j.config?.resolution??'720P':undefined)===key
  })
  if (!pending) return
  check(!unresolved.has(pending.id)||['running','queued','awaiting_query'].includes(pending.state),
    '账本仍有未决请求，请先核对原单','retry_of',409,'unknown_confirmation_required')
  if (pending.state!=='awaiting_query') {
    if (!body.retry_of || body.retry_of===pending.retry_of && pending.identity===identity) return pending
    check(false,'已有任务正在执行，请查看最新进度','retry_of',409,'text_review_superseded')
  }
  if (body.retry_of===pending.id) return // explicit confirmation and retry checks in queue
  if (!body.retry_of && identity===pending.identity) return pending
  if(external) check(false,'同一内容有结果未知的任务，请先查看原任务再确认是否重试。','retry_of',409,'unknown_confirmation_required')
}
