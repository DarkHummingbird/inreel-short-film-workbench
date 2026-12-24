import {operationsView,clearIncident} from './agent-ops.ts'
import {cleanupJobs,cleanupPreview} from './usage-cleanup.ts'
import {setPaused,dispatchOperation,newOperation} from './operations.ts'
import {disposition} from './recovery-policy.ts'
import {validBasis,producerStatus} from './producer-parts.ts'
import {canReuse} from './source-rights.ts'
import {authorized,recoveryAction} from './execution.ts'
import {remoteJob} from './model-router.ts'
import {skillCatalog} from './skill-catalog.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { open,stat,type FileHandle } from 'node:fs/promises'
import { createHash,timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { check, clean, fixture, hash, id, object, Problem } from './common.ts'
import { active, createProject, current, episodePosition, openStore, role, usage, type Store } from './store.ts'
import { notify, verifyDownload,addAsset, apply, videoChanges, reviewFitsBoard, localizedDialogueMatches, productionLanguages } from './workflow.ts'
import { createSequel } from './episodes.ts'
import {localTask} from './task-spec.ts'
import {executionMode} from './execution-preview.ts'
import { sceneInventory,jobAvailability,previewContinuation,requireConfirmation,revisionPreferences, cancelPreference, applyTextRevision, canQueryOriginal, initialTextRecovery, needsDirectorRecheck, previewJob, previewBatch, confirmedDispatch, enqueueOperation, planLocalizedVideos,populateBatch, textReviewIsCurrent, worker, type PreparedAgentPlan } from './jobs.ts'
import { artifactReview, artifactReviewTypes, recordReviewDecision, reviewFingerprint, saveReviewRules } from './text-review.ts'
import { textStatus, dashscopeConfig, providerConfigStatus, realEnabled, saveProviderConfig, speechModelFor } from './dashscope.ts'
import { mediaPath, upload } from './media.ts'

import { loginPolicy, reservedAccount } from './login-policy.ts'
export { demoPasswords } from './login-policy.ts'
import { startupConfig } from './startup-config.ts'
import { voiceWarnings } from './local-voices.ts'

const web = fileURLToPath(new URL('../public/', import.meta.url))
const types: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  mp4: 'video/mp4', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac' }
const uploadTypes = ['script', 'reference', 'keyframe', 'music', 'dubbing']
const uploadLimit = 28 * 1024 * 1024
const demoProfiles: Record<string, { name: string; role: string }> = {
  op_lin: { name: '运营 · 林', role: 'operations' },
  dir_zhou: { name: '编导 · 周', role: 'director' },
  owner_chen: { name: '负责人 · 陈', role: 'owner' },
  reviewer_wu: { name: '历史审核账号 · 吴', role: 'reviewer' },
}

async function readBody(req: IncomingMessage, max: number) {
  let size = 0
  const parts: Buffer[] = []
  for await (const chunk of req) {
    size += chunk.length
    check(size <= max, '请求超过大小限制', 'body', 413)
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}
async function json(req: IncomingMessage) {
  const raw = await readBody(req, 1024 * 1024)
  let data
  try { data = JSON.parse(raw.toString('utf8') || '{}') } catch { throw new Problem(422, 'invalid_json', '请求 JSON 无效') }
  return object(data)
}
function send(res: ServerResponse, status: number, payload: any) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(payload))
}
// Keep the verified descriptor open through the response. Reopening by name
// could send a replacement file after the digest had already been checked.
export async function verifiedDownload(req:IncomingMessage,res:ServerResponse,path:string,contentType:string,
  name:string,evidence:{sha256:string,bytes?:number|null},recheck:()=>void){
  const handle=await open(path,'r').catch(()=>null)
  check(handle,'成片文件不可用','file',404)
  let streaming=false
  try{
    const info=await handle.stat()
    check(info.isFile()&&info.size>0&&(evidence.bytes==null||info.size===evidence.bytes),'成片大小与验收不符','file',409,'delivery_changed')
    const digest=createHash('sha256'),buffer=Buffer.alloc(128*1024)
    for(let offset=0;offset<info.size;){
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,info.size-offset),offset)
      check(bytesRead,'成片读取中断','file',409,'delivery_changed')
      digest.update(buffer.subarray(0,bytesRead))
      offset+=bytesRead
    }
    const after=await handle.stat()
    check(info.mtimeMs===after.mtimeMs&&info.size===after.size&&digest.digest('hex')===evidence.sha256,
      '成片文件摘要与验收不符','file',409,'delivery_changed')
    recheck()
    streaming=await file(req,res,path,contentType,name,{handle,size:info.size})===true
  }finally{
    if(!streaming)await handle.close()
  }
}
async function file(req: IncomingMessage, res: ServerResponse, path: string, contentType: string, downloadName?: string,verified?:{handle:FileHandle,size:number}) {
  const info = verified?{size:verified.size,isFile:()=>true}:await stat(path).catch(() => null)
  check(info?.isFile(), '文件不可用', undefined, 404)
  const headers: Record<string, string | number> = { 'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache' }
  if (downloadName) headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(downloadName).replace(/'/g, '%27')
  let start = 0
  let end = info.size - 1
  if (req.headers.range) {
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
    if (range?.[1]) start = Number(range[1])
    else if (range?.[2]) start = Math.max(0, info.size - Number(range[2]))
    if (range?.[1] && range[2]) end = Math.min(end, Number(range[2]))
    if (!range || (!range[1] && !range[2]) || start > end || start < 0) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + info.size }); return res.end()
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + info.size
  }
  headers['Content-Length'] = end - start + 1
  res.writeHead(req.headers.range ? 206 : 200, headers)
  if (req.method === 'HEAD') return res.end()
  const stream = verified?verified.handle.createReadStream({start,end,autoClose:true}):createReadStream(path, { start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
  return true
}
function cookie(req: IncomingMessage) {
  return req.headers.cookie?.match(/(?:^|;\s*)workbench=((?:remember-|mock-|remote-)?[a-f0-9-]+)(?:;|$)/)?.[1] ?? ''
}
function redact(value:any){
  return JSON.parse(JSON.stringify(value,(key,v)=>{
    if(/^(api[_-]?key|authorization|credential|password|secret|token_secret|raw_content|raw_response|result_url|review_checkpoint|archived_result|pending_result|reasoning_content|agent_prompt|saved_agent_plan)$/i.test(key))return
    if(typeof v==='string')return v.replace(/https?:\/\/[^\s"'<>]+\?[^\s"'<>]*(?:signature|token|credential|api_key|sign|sig|secret)=[^\s"'<>]+|Bearer\s+[^\s]+/gi,'[已隐藏]')
    return v
  }))
}
const pick=(v:any,keys:string)=>v&&Object.fromEntries(keys.split(' ').filter(k=>Object.hasOwn(v,k)).map(k=>[k,v[k]]))
export function publicPreview(v:any){
  const p=v.plan,i=p?.input,t=p?.production
  const assets=a=>a?.map(x=>pick(x,'asset_ref character_id'))
  return redact({...pick(v,'task agent real_call note preview_token'),
    targets:v.targets?.map(x=>/^[a-f0-9]{64}$/.test(x)?x:hash(JSON.stringify(x))),
    stages:v.stages?.map(s=>pick(s,'group stage model source conditional output_limit unbounded budget_blocked declared missing_price configured paused kind provider')),
    items:v.items?.map(i=>pick(i,'target task')),models:pick(v.models,'text image video resolution'),
    estimate:pick(v.estimate,'mode currency low high note'),skill:pick(v.skill,'id version adaptation'),
    plan:p&&{...pick(p,'task agent shot_id language character_id purpose'),
      context:pick(p.context,'brief brief_draft board script check1 check2 check3 check4 check5'),
      constraint_manifest:pick(p.constraint_manifest,'ids brief_ref omitted'),
      input:{keyframe_ref:i?.keyframe_ref,layout_context:{primary_view:pick(i?.layout_context?.primary_view,'asset_ref')},
        character_references:assets(i?.character_references),reference_assets:assets(i?.reference_assets)},
      production:t&&{...pick(t,'edit_base props first_frame_ref'),references:pick(t.references,'location prop layout top')},
      video_references:p.video_references?.map(r=>pick(r,'ref role'))}})
}
const briefScope=p=>JSON.stringify([p.id,p.current.brief,p.current.brief_draft])
const field=(scope,k)=>JSON.stringify([scope,k])
export function masked(value:any,scope:string):any{
  if(typeof value==='string')return redact(value).replaceAll('[已隐藏]','[已隐藏]〈'+hash(scope).slice(0,20)+'〉')
  if(Array.isArray(value))return value.map((v,i)=>masked(v,field(scope,i)))
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,masked(v,field(scope,k))]))
  return value
}
export function editableData(value:any,previous:any,scope:string):any{
  if(typeof value==='string'&&value.includes('[已隐藏]')){
    check(typeof previous==='string'&&masked(previous,scope)===value,'字段包含隐藏内容，请重新输入该字段','data',409,'hidden_value')
    return previous
  }
  if(Array.isArray(value))return value.map((v,i)=>editableData(v,previous?.[i],field(scope,i)))
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,editableData(v,previous?.[k],field(scope,k))]))
  return value
}
export function jobActions(project:any,job:any,account:string){
  const owns=job.actor===account&&authorized(project,job), unknown=job.state==='awaiting_query'
  const query=unknown&&owns&&canQueryOriginal(job)
  const a=jobAvailability(project,job)
  const resume=job.state==='failed'&&owns&&!!job.rule_manifest&&!!(a.can_resume||initialTextRecovery(job))
  return {job:job.id,target:a.artifact,current_ref:a.current_ref,readable:a.readable,current:a.available,
    owner:unknown&&!query?project.members.operations:job.actor,
    input:a.available&&owns,reasons:[...a.reasons,...(!owns?['authority_changed']:[]),...(unknown&&owns&&!query?['missing_receipt']:[])],query,resolve:unknown&&!query,resume,
    adopt:a.available&&account===project.members.director,
    preview:owns&&!unknown&&!['queued','running'].includes(job.state)&&!resume,
    next:unknown?recoveryAction(job,query):!owns?null:resume?'continue':job.state==='failed'?'new_request':null}
}
function publicJob(job:any,account:string,project:any,summary=false){
  const actions=jobActions(project,job,account),queryable=actions.query
  const {identity,operation_key,execution,task_spec,route_choices,rule_manifest,catalog_snapshot,review_checkpoint,
    pending_result,provider_receipts={},agent_prompt,saved_agent_plan,config={},plan,result,call_history, ...data}=job
  const owner=job.actor===account
  const safeConfig={adapter:config.adapter,resolution:config.resolution,text:config.text,directorText:config.directorText,image:config.image,video:config.video}
  const receipts=Object.fromEntries(Object.entries(provider_receipts).map(([name,r]:[string,any])=>{
    const keys=['request_id','task_id','call_id','usage','usage_status','provider','model','requested_model','actual_model','text_cost',
      'role','wire_prompt_hash','wire_format_hash','transport_phase','connect_retries','transport_error','elapsed_ms','first_event_ms','finish_reason','rulings','reused_from','stop_reason']
    if(owner&&!summary&&r.task_spec){
      const {agent,stage,fragments}=r.task_spec
      r={...r,task_spec:{agent,stage,fragments:fragments?.map(({id,fingerprint})=>({id,fingerprint}))}}
      keys.push('task_spec')
    }
    if(owner&&!summary&&name==='compiled_request')keys.push('prompt','references','parameters')
    return [name,Object.fromEntries(keys.filter(k=>r[k]!=null).map(k=>[k,r[k]]))]
  }).filter(([,r])=>Object.keys(r).length))
  // Read-only views still use these references to match the current board,
  // cut and master. Do not return the submitted input text.
  const projection={context:Object.fromEntries(['board','check2','check3','check4','check5','brief','language','chinese_master']
      .filter(k=>typeof plan.context?.[k]==='string').map(k=>[k,plan.context[k]])),
    input:{prop_id:plan.input?.prop_id,prop_view:plan.input?.prop_view,scene_view_role:plan.input?.scene_view_role},
    task:plan.task,shot_id:plan.shot_id,character_id:plan.character_id,agent:plan.agent,
    language:plan.language,prompt_only:plan.prompt_only,line:plan.line&&{line_id:plan.line.line_id},review_target:plan.review_target}
  const shortResult=result&&{artifact_ref:result.artifact_ref,asset_ref:result.asset_ref}
  const repairs=owner&&!summary?Object.entries<any>(provider_receipts).flatMap(([name,r])=>{
    if(!name.startsWith('work_order_')||!r.report)return []
    const {items=[],comparison=[]}=r.report
    return [{stage:name,sources:items.flatMap(i=>(i.route?.sources??[]).map(s=>({id:i.id,owner:i.route.owner,
      path:s.path,ref:s.ref,group:s.group,line_id:s.line_id}))),comparison:comparison.map(({path,previous,current})=>({path,previous,current}))}]
  }):[]
  const first=initialTextRecovery(job)
  const mediaReviewReport = (job.plan.keyframe_review_id || job.plan.video_review_id) && job.auto_review?.phase === 'blocked'
    ? ['_final','_recheck',''].map(suffix=>provider_receipts['text_check_'+job.auto_review.attempt+suffix]?.report).find(Boolean) : undefined
  if(summary||!owner){
    if(data.auto_review){
      const {phase,attempt,can_resume,recovery,review_stage}=data.auto_review
      data.auto_review={phase,attempt,can_resume,recovery,review_stage}
    }
    delete data.dialogue_protection
    delete data.revision_applied
  }
  return redact({ ...data,plan:summary||!owner?projection:plan,result:summary?shortResult:owner||plan.task==='text_review'?result:shortResult,
    call_history:owner&&!summary?call_history:undefined,repair_trace:repairs,
    ...(!job.rule_manifest?{version_evidence_incomplete:true}:{}), config:safeConfig,provider_receipts:receipts,
    ...(first?{auto_review:{...data.auto_review,phase:'interrupted',can_resume:true,recovery:first}}:{}),
    ...(needsDirectorRecheck(job)?{needs_director_recheck:true}:{}),
    ...(mediaReviewReport&&owner&&!summary ? { media_review_report:mediaReviewReport } : {}),
    actions,recovery_action:actions.next,
    query_unavailable_reason:job.state==='awaiting_query'&&!queryable?
      (job.actor!==account||!authorized(project,job)?'authority_changed':'missing_receipt'):undefined,
    query_available:queryable })
}
const visibleJob = (job: any, account: string) => Boolean(job && (job.plan.task !== 'text_revision' || job.actor === account))
function publicProject(project: any, account: string) {
  const { requests, notifications, preference_events, dependencies,archived_jobs,provider_policy,operations={},billing,action_holds, ...data } = project
  const visibleOperations=Object.fromEntries(Object.entries(operations).filter(([,op]:any)=>
    op.initiator===account||op.executor===account))
  const confirmedBoard = active(project, 3)?.artifact_ref
  const cutCheck = active(project, 4)
  const cut = project.artifacts[cutCheck?.artifact_ref]?.data.cut ?? []
  const videoBoard = confirmedBoard ?? current(project, 'storyboard')?.ref
  const videoChangesByRef:Record<string,string[]>={}
  const adoptableVideos = videoBoard ? Object.values(project.assets)
    .filter((asset: any) => {
      if (asset.kind!=='video') return false
      const changes=videoChanges(project,asset,asset.board_ref,videoBoard,asset.shot_id)
      if (changes.length) {
        videoChangesByRef[asset.ref]=changes
        return false
      }
      if (asset.human_review?.decision==='accept' && !reviewFitsBoard(project,asset,videoBoard,asset.shot_id))
        videoChangesByRef[asset.ref]=['joins']
      if (!asset.localized) return true
      const language = current(project, 'language', asset.language)
      const shot = cut.find((entry: any) => entry.shot_id === asset.shot_id)
      return shot && language?.upstream === cutCheck?.ref &&
        (shot.in_ms ?? 0) + shot.duration_ms <= asset.duration_ms &&
        localizedDialogueMatches(project, asset, language.data.lines, asset.shot_id)
    })
    .map((asset: any) => asset.ref) : []
  const member_profiles = project.member_profiles ?? Object.fromEntries(Object.values(project.members).map((id: any) => [id, storelessProfile(String(id))]))
  const delivery_rights=project.members.operations===account?Object.fromEntries(Object.values<any>(project.artifacts)
    .filter(a=>a.type==='delivery'&&a.status==='approved').map(a=>{
      try{verifyDownload(project,account,a);return [a.ref,true]}catch(error){if(!(error instanceof Problem))throw error;return [a.ref,false]}
    })):undefined
  const briefRef=project.current.brief
  const parts=Object.keys(dependencies?.parts??{}).filter(id=>dependencies.parts[id].brief===briefRef)
  const shared=project.members.operations===account||project.members.director===account
  return redact({ ...data,delivery_rights,active_basis_valid:!!active(project,1)?.basis?.cast&&validBasis(project,active(project,1)?.basis),scene_inventory:sceneInventory(project),brief:masked(project.brief,briefScope(project)),artifacts:Object.fromEntries(Object.entries(project.artifacts).map(([k,a]:any)=>[k,{...a,data:masked(a.data,field(project.id,k))}])), pending_reviews:dependencies?.pending,producer_choice:shared?dependencies?.choices[briefRef]:undefined,
    producer_candidates:shared?parts.map(id=>({id,status:producerStatus(project,id),intent:dependencies.parts[id].intent,evidence:dependencies.parts[id].evidence,data:project.jobs[id]?.result?.data})):undefined,billing:project.members.operations===account?billing:undefined, operations:visibleOperations, production_languages:productionLanguages(project), member_profiles, adoptable_videos: adoptableVideos, video_changes:videoChangesByRef, jobs: Object.fromEntries(Object.entries(project.jobs).filter(([, j]) => visibleJob(j, account)).map(([id, j]: [string, any]) => [id, {
    ...publicJob(j,account,project), ...(j.plan.task === 'text_review' ? { review_current:textReviewIsCurrent(project, j) } : {}),
  }])), notifications: notifications.filter((item: any) => item.to === account), role: role(project, account) })
}
function storelessProfile(account: string) {
  return demoProfiles[account] ?? { name: account, role: '' }
}
function validateDispatchRequest(p:any,body:any){
  check(!body.regenerate,'请单独确认要替换的内容','regenerate',409,'preview_changed')
  if(body.retry===true){
    check(!body.data&&p.brief_dispatch?.operation_id&&p.brief_dispatch.brief_ref===p.current.brief,'原派工已变化，请刷新','retry',409,'preview_changed')
    return
  }
  check(body.dispatch_version===2&&body.dispatch_policy==='fixed'&&body.initial_scope==='empty','请重新确认固定派工范围','dispatch_policy',409,'preview_changed')
}
function projectTaskState(project: any, account: string) {
  const myRole = role(project, account)
  const confirmed = (step: number, language?: string) => Boolean(project.confirmations[project.active[String(step) + (language ? ':' + language : '')]])
  const review=type=>project.artifacts[project.dependencies?.pending[type]]??current(project,type)
  const idea = review('concept')
  const script = review('script')
  const board = current(project, 'storyboard')
  const languages = productionLanguages(project)
  let stage = '需求', action = '填写创作需求', actor = 'operations', tab = 'brief'
  if (!current(project, 'brief')) return { stage, action, actor, tab, my_turn: !!actor && project.members[actor] === account, progress: { confirmed:0, total:4 + project.languages.length * 2 } }
  stage = '创意'
  if (!confirmed(1)||idea?.status==='pending_review') {
    tab = 'story'
    if (idea?.status === 'pending_review') { action = '选择或退回创意方向'; actor = 'operations' }
    else { action = '准备创意方向'; actor = 'director' }
  } else if (!confirmed(2)||script?.status==='pending_review') {
    stage = '剧情剧本'; tab = 'story'
    if (script?.status === 'pending_review') { action = '审核或退回剧情剧本'; actor = 'operations' }
    else { action = '准备完整剧情剧本'; actor = 'director' }
  } else if (!confirmed(3) || (board?.has_shot_rework && board.ref !== active(project, 3)?.artifact_ref)) {
    const ready = board?.upstream === active(project, 2)?.ref
    stage = '分镜脚本与素材'; action = ready ? '检查并确认文字分镜' : '把剧情剧本转换为分镜脚本'; actor = 'director'
    tab = ready ? 'shots' : 'story'
  } else if (!confirmed(4)) {
    stage = '画面与接镜'; action = '选择镜头视频并确认画面'; actor = 'director'; tab = 'shots'
  } else {
    const language = languages.find(code => !confirmed(6, code))
    if (language && !confirmed(5, language)) {
      stage = '语言素材'; action = language === 'zh-CN' ? '制作中文母版的同步预览' : '确认译文并制作该语种视频'; actor = 'director'; tab = 'language'
    } else {
      const deliveryLanguage = language
      if (deliveryLanguage) {
        stage = '成片验收'; tab = 'delivery'
        const delivery = current(project, 'delivery', deliveryLanguage)
        const languageCheck = active(project,5,deliveryLanguage)
        const currentDelivery = delivery?.upstream === languageCheck?.ref ? delivery : null
        if (currentDelivery?.status === 'pending_review') { action = '验收成片'; actor = project.members.reviewer ? 'reviewer' : 'operations' }
        else if (currentDelivery?.status === 'draft') { action = '检查并提交成片验收'; actor = 'director' }
        else if (languageCheck && !languageCheck.delivery_manifest) {
          stage = '语言素材'; action = '更新同步预览与合成清单'; actor = 'director'; tab = 'language'
        } else { action = '合成并提交成片'; actor = 'director' }
      } else {
        stage = '已交付'; action = myRole === 'operations' ? '下载验收版' : '查看已交付成片'; actor = null; tab = 'delivery'
      }
    }
  }
  const shared = [1,2,3,4].filter(step => confirmed(step)).length
  const languageCount = languages.filter(code => confirmed(5, code)).length
  const deliveryCount = languages.filter(code => confirmed(6, code)).length
  return { stage, action, actor, tab, my_turn: !!actor && project.members[actor] === account, progress: {
    confirmed: shared + languageCount + deliveryCount,
    total: 4 + languages.length * 2,
    shared, languages:languageCount, deliveries:deliveryCount,
  } }
}

export function createApp(store: Store = openStore(), overrides?: Record<string,string>, preparedPlan?: PreparedAgentPlan, transport?: typeof fetch) {
  const { passwords, hints, remote } = loginPolicy(overrides)
  const background = worker(store, preparedPlan, transport)
  const inspectionEnabled = Boolean(passwords.inspector)
  const inspectionLogin = inspectionEnabled && passwords.inspector
    ? clean(process.env.WORKBENCH_INSPECTION_ACCOUNT) || 'inspector'
    : null
  check(!inspectionLogin || inspectionLogin === 'inspector' || (!reservedAccount(inspectionLogin.toLowerCase()) && !store.user(inspectionLogin.toLowerCase())), '专用账号名称冲突')
  const isInspectionLogin = (account: string) => account.toLowerCase() === inspectionLogin?.toLowerCase()
  const rememberInspectionLogin = Boolean(inspectionLogin && process.env.WORKBENCH_INSPECTION_REMEMBER_LOGIN === '1')
  const setSessionCookie = (res: ServerResponse, token: string, remembered = false) => {
    res.setHeader('Set-Cookie', 'workbench=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + (remembered ? 365 : 1) * 86400)
  }
  const profile = (account: string) => {
    if (inspectionEnabled && account === 'inspector') return { name: inspectionLogin && inspectionLogin !== 'inspector' ? inspectionLogin : '全流程检查', role: 'inspector' }
    const custom = store.user(account)
    return custom ? { name: custom.name, role: custom.role } : demoProfiles[account] ?? { name: account, role: '' }
  }
  const hasRole = (account: string, expected: string) => profile(account).role === expected || (inspectionEnabled && account === 'inspector' && expected === 'operations')
  const provisionMember = (value: any, expectedRole: string, createdBy: string) => {
    const data = typeof value === 'string' ? { account: value } : object(value, expectedRole)
    const account = clean(data.account)
    check(!isInspectionLogin(account) && (!reservedAccount(account) || (account !== 'inspector' && Object.hasOwn(passwords, account))), '该账号不可分配，请填写团队成员账号', expectedRole)
    const existing = store.user(account)
    if (existing) {
      check(existing.role === expectedRole, '该账号岗位与项目角色不一致', expectedRole)
      return { account, profile: { name: existing.name, role: existing.role } }
    }
    if (Object.hasOwn(passwords, account)) {
      check(hasRole(account, expectedRole), '该账号岗位与项目角色不一致', expectedRole)
      return { account, profile: { ...profile(account), role: expectedRole } }
    }
    check(data.password, '新成员需要设置初始密码', expectedRole + '/password')
    const created = store.createUser({ ...data, account, role: expectedRole }, createdBy)
    return { account, profile: { name: created.name, role: created.role } }
  }
  const app = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self'; style-src-elem 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'")
    const method = req.method
    try {
      const parts = new URL(req.url!, 'http://localhost').pathname.split('/').filter(Boolean).map(decodeURIComponent)
      if (parts[0] !== 'api') {
        const name = parts.length === 0 ? 'index.html' : parts.length === 1 ? parts[0] : ''
        check(['index.html', 'app.js', 'video-groups.js', 'style.css', 'studio-atmosphere.webp'].includes(name), '页面不存在', undefined, 404)
        return await file(req, res, join(web, name), types[name.split('.').at(-1)!])
      }
      if (!['GET', 'HEAD'].includes(method || '') && req.headers.origin) {
        const origin = new URL(req.headers.origin)
        check(origin.host === req.headers.host && ['http:', 'https:'].includes(origin.protocol), '不允许跨站提交', undefined, 403)
      }
      const [, resource, projectId, item, detail, sub] = parts
      if (resource === 'login-options' && method === 'GET') return send(res, 200, { remember: rememberInspectionLogin, demo_accounts:hints, mode:remote ? 'remote' : 'mock' })
      if (resource === 'register' && method === 'POST') {
        const body = await json(req)
        const account = clean(body.account)
        check(!isInspectionLogin(account) && !reservedAccount(account) && !store.user(account), '账号已存在', 'account', 409, 'account_exists')
        const created = store.createUser({ ...body, role: 'operations' }, 'self-register')
        const token = store.login(created.account)
        res.setHeader('Set-Cookie', 'workbench=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400')
        return send(res, 201, { account: created.account, role: created.role, name: created.name })
      }
      if (resource === 'login' && method === 'POST') {
        const body = await json(req)
        const login = clean(body.account), supplied = String(body.password ?? '')
        const inspection = isInspectionLogin(login)
        const account = inspection ? 'inspector' : login
        const expected = (account !== 'inspector' || inspection) && Object.hasOwn(passwords, account) ? passwords[account] : undefined
        const equal = timingSafeEqual(Buffer.from(hash(supplied)), Buffer.from(hash(expected ?? 'invalid')))
        const localUser = inspection || reservedAccount(account) ? null : store.authenticate(account, supplied)
        const authenticated = localUser ?? (expected && equal ? { account, ...profile(account) } : null)
        check(authenticated, '账号或密码错误', undefined, 401, 'invalid_login')
        const remembered = rememberInspectionLogin && inspection && body.remember === 'on'
        const token = store.login(account, remembered)
        setSessionCookie(res, token, remembered)
        return send(res, 200, { account, role: authenticated.role, name: authenticated.name })
      }
      const token = cookie(req)
      const account = store.account(token)
      check(account && (!reservedAccount(account) || (Object.hasOwn(passwords,account) &&
        (account === 'inspector' || token.startsWith(remote ? 'remote-' : 'mock-')))), '请登录', undefined, 401, 'login_required')
      if (resource === 'me' && method === 'GET') {
        if (rememberInspectionLogin && account === 'inspector' && store.renewRememberedLogin(token)) setSessionCookie(res, token, true)
        return send(res, 200, { account, ...profile(account) })
      }
      if (resource === 'logout' && method === 'POST') {
        store.logout(token)
        res.setHeader('Set-Cookie', 'workbench=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')
        return send(res, 200, { ok: true })
      }
      if (resource === 'runtime' && method === 'GET') {
        const config = dashscopeConfig()
        return send(res, 200, realEnabled() ? {
          mode: 'remote', text_only: process.env.WORKBENCH_TEXT_ONLY === '1', region: config.region, configured: textStatus(config).configured, provider:textStatus(config).provider,
          models: { text: config.text, image: config.image, video: config.video, speech: config.speech, speech_th: speechModelFor(config, 'th') },
        } : { mode: 'mock', text_only: process.env.WORKBENCH_TEXT_ONLY === '1' })
      }
      if (resource === 'usage' && method === 'GET') {
        const visible = store.all().filter(project => Object.values(project.members).includes(account))
        return send(res, 200, {
          generated_at: new Date().toISOString(),
          projects: visible.map(project => {
            const summary = usage(project,store.book)
            return {
              id: project.id, title: project.title, languages: project.languages, members: project.members,
              active: project.active, updated: project.updated, ...episodePosition(project),
              pricing: providerConfigStatus(project.id).pricing, billing:project.members.operations===account?project.billing??[]:[],
              ops:redact(operationsView(project,store.book,account)),
              totals: summary.totals, unavailable: summary.unavailable,
              jobs: summary.jobs.filter(job => visibleJob(job, account)).map(j=>publicJob(j,account,project,true)),
            }
          }).sort((a, b) => b.updated.localeCompare(a.updated)),
        })
      }
      if (resource === 'sample' && method === 'GET') return send(res, 200, {
        title: fixture.title, brief: { ...fixture.brief, raw: '给《末班车之后》做一条真人 BL 宣推片。阿哲和小林是分手三个月的成年前任。小林拖着行李离开，阿哲在车站追上他。前三秒看出有人要走、有人舍不得，结尾停在小林有没有回头。约 36 秒、竖屏。分别制作中文、英文、泰文，成片带配音、字幕和背景音乐。' },
        characters: fixture.script.characters,
      })
      if (resource === 'notifications' && method === 'GET') {
        return send(res, 200, store.all().filter(p=>Object.values(p.members).includes(account)).flatMap(p => p.notifications.filter(n => n.to === account).map(n => ({ ...n, project_id: p.id, title: p.title }))).sort((a,b) => b.at.localeCompare(a.at)))
      }
      check(resource === 'projects', '接口不存在', undefined, 404)
      if (!projectId && method === 'GET') {
        return send(res, 200, store.all().filter(p => Object.values(p.members).includes(account)).map(p => ({
          id: p.id, title: p.title, languages: p.languages, active: p.active, updated: p.updated, ...episodePosition(p),
          task_state: projectTaskState(p, account),
        })).sort((a,b) => b.updated.localeCompare(a.updated)))
      }
      if (!projectId && method === 'POST') {
        const body = await json(req)
        const title = clean(body.title)
        check(title && title.length <= 120, '请输入项目名称', 'title')
        check(hasRole(account, 'operations'), '仅运营可创建项目', undefined, 403, 'forbidden')
        const createdProject=store.atomic(()=>{
          const members: any = {}
          if (inspectionEnabled && account === 'inspector') Object.assign(members, { director:account, owner:account })
          const member_profiles: Record<string, { name: string; role: string }> = { [account]: profile(account) }
          for (const roleName of ['director','owner'] as const) {
            const value = body.members?.[roleName]
            if (value) {
              const member = provisionMember(value, roleName, account)
              members[roleName] = member.account
              member_profiles[member.account] = member.profile
            }
          }
          if (store.user(account)) check(members.director && members.owner, '新团队创建项目时需要填写编导和负责人账号', 'members')
          const project = createProject(title, account, members)
          project.member_profiles = member_profiles
          store.save(project)
          return project
        })
        return send(res, 201, publicProject(createdProject, account))
      }
      const project = store.get(projectId)
      role(project, account)
      if (item === 'billing' && ['GET','POST'].includes(method || '')) {
        role(project,account,'operations')
        if (method === 'GET') return send(res, 200, project.billing ?? [])
        const accountRole = role(project, account)
        check(accountRole === 'operations', '只有运营可以录入实际账单', undefined, 403, 'forbidden')
        const body = await json(req)
        const amount = Number(body.amount)
        const currency = clean(body.currency) || 'CNY'
        check(Number.isFinite(amount) && amount >= 0 && amount <= 100000000, '账单金额无效', 'amount')
        check(['CNY','USD'].includes(currency), '币种仅支持 CNY 或 USD', 'currency')
        const record = {
          id:id(), amount, currency, actor:account, at:new Date().toISOString(),
          period_start:clean(body.period_start) || null, period_end:clean(body.period_end) || null,
          provider_reference:clean(body.provider_reference).slice(0,200) || null,
          note:clean(body.note).slice(0,1000) || null,
        }
        const result = store.mutate(projectId, account, 'billing.create', { ...body, expected_version:project.version }, String(req.headers['idempotency-key'] || ''), p => {
          role(p, account, 'operations')
          p.billing ??= []
          p.billing.push(record)
          return record
        })
        return send(res, 201, result)
      }
      if (item === 'team' && ['GET','POST'].includes(method || '')) {
        const accountRole = role(project, account)
        if (method === 'GET') return send(res, 200, {
          members: Object.entries(project.members).map(([roleName, id]) => ({ role: roleName, account: id, ...profile(String(id)) })),
        })
        check(accountRole === 'operations', '只有运营可以管理项目成员', undefined, 403, 'forbidden')
        const body = await json(req)
        const result=store.mutate(projectId,account,'team.update',body,String(req.headers['idempotency-key']||''),p=>{
          role(p,account,'operations')
          const changed:string[]=[]
          for(const name of ['director','owner'] as const){
            if(!body.members?.[name])continue
            const member=provisionMember(body.members[name],name,account)
            const previous=p.members[name]
            if(previous===member.account)continue
            p.members[name]=member.account
            ;(p.member_profiles??={})[member.account]=member.profile
            changed.push(name)
            if(!Object.values(p.members).includes(previous))delete p.member_profiles[previous]
            for(const note of [...p.notifications]){
              if(note.to!==previous||note.closed_at)continue
              const assigned=note.kind==='brief_submitted'||note.kind==='returned'||note.kind==='operations_feedback'||note.kind==='owner_feedback'
              if(name!=='director'||!assigned)continue
              note.closed_at=new Date().toISOString()
              if(!p.notifications.some(n=>!n.closed_at&&n.to===member.account&&n.kind===note.kind&&n.ref===note.ref))
                notify(p,member.account,account,note.kind,note.ref,note.language,note.note)
            }
          }
          return {changed,version:p.version+1}
        })
        return send(res,200,{...result,result:publicProject(store.get(projectId),account),receipt:result.result?.changed?result.result:undefined})
      }
      if(item==='skill-catalog' && method==='GET'){role(project,account);return send(res,200,skillCatalog())}
      if (item === 'model-config' && ['GET','POST'].includes(method || '')) {
        const accountRole = role(project, account)
        if (method === 'GET') return send(res, 200, { ...providerConfigStatus(projectId), can_edit:['operations','owner'].includes(accountRole) })
        check(['operations','owner'].includes(accountRole), '只有运营或负责人可以修改模型配置', undefined, 403,'forbidden')
        return send(res, 200, { ...saveProviderConfig(await json(req), projectId), can_edit:true })
      }
      if (!item && method === 'GET') return send(res, 200, publicProject(project, account))
      if (item === 'usage' && method === 'GET') { const summary = usage(project,store.book); return send(res, 200, { ...summary,ops:redact(operationsView(project,store.book,account)), pricing: providerConfigStatus(projectId).pricing, jobs: summary.jobs.filter(job => visibleJob(job, account)).map(j=>publicJob(j,account,project,true)) }) }
      if (item === 'drafts' && !detail && method === 'GET') return send(res, 200, store.drafts(projectId, account))
      if (item === 'drafts' && detail && method === 'POST') {
        const body = await json(req)
        return send(res, 200, store.saveDraft(projectId, account, detail, body.data))
      }
      if (item === 'drafts' && detail && method === 'DELETE') return send(res, 200, store.clearDraft(projectId, account, detail))
      if (item === 'jobs' && detail === 'preview' && method === 'POST') {
        const body = await json(req)
        if(body.task==='dispatch')validateDispatchRequest(project,body)
        const preview=['dispatch','prepare_prompts','batch_repair'].includes(body.task)||body.localized_batch
          ?previewBatch(project,account,body):body.resume_review?previewContinuation(project,account,body):previewJob(project,account,body)
        return send(res,200,publicPreview(preview))
      }
      if (item === 'text-review-rules' && method === 'POST') {
        const body = await json(req)
        const result = store.mutate(projectId, account, item, body, clean(req.headers['idempotency-key']), p => saveReviewRules(p, account, body.rules))
        return send(res, 200, result)
      }
      if (item === 'text-review' && detail && method === 'POST') {
        const body = await json(req)
        const result = store.mutate(projectId, account, item + '/' + detail, body, clean(req.headers['idempotency-key']), p => {
          check(textReviewIsCurrent(p, p.jobs[detail]), '审核版本已变化，请先复审当前版本', 'job_id', 409)
          return recordReviewDecision(p, account, detail, body)
        })
        return send(res, 200, result)
      }
      if (item === 'prepare-initial-prompts' && method === 'POST') {
        role(project, account, 'director')
        check(active(project, 2), '请先确认剧情剧本', 'script')
        check(current(project, 'storyboard')?.upstream === active(project, 2).ref, '请先生成当前剧本的分镜', 'storyboard')
        const data=await json(req)
        // Older clients used an empty POST. Preserve that entry while new clients
        // can replay the same key and receive the original operation.
        const result=store.mutate(projectId,account,'prepare.prompts',{expected_version:project.version,...data},
          String(req.headers['idempotency-key']||id()),p=>{
            const op=newOperation(p,account,account,'prepare_prompts',current(p,'storyboard')!.ref,['reference','location_reference'],'text')
            background.planPrompts(p,op.id,data.preview_token)
            return op.id
          })
        if(!result.replay)for(const jobId of background.fillBatch(projectId,result.result))background.start(projectId,jobId)
        return send(res,202,{ok:true,operation_id:result.result})
      }
      if (item === 'brief-dispatch' && method === 'POST') {
        const body = await json(req)
        const result=store.mutate(projectId,account,'brief.dispatch',body,String(req.headers['idempotency-key']||''),
          p=>{validateDispatchRequest(p,body);return confirmedDispatch(p,account,body)})
        if(!result.replay)background.startBriefDispatch(projectId)
        return send(res, 202, result)
      }
      if(item==='jobs'&&detail==='cleanup'&&sub==='preview'&&method==='GET')
        return send(res,200,cleanupPreview(project,account,store.book))
      if (item === 'jobs' && detail && method === 'GET') {
        check(visibleJob(project.jobs[detail], account), '任务不存在', 'job', 404)
        const job=project.jobs[detail]
        return send(res, 200, {...publicJob(job,account,project),availability:jobAvailability(project,job)})
      }
      if (item === 'jobs' && detail && sub === 'query' && method === 'POST') {
        const job = project.jobs[detail]
        check(job?.actor===account&&authorized(project,job),'执行授权已变化，请联系运营核对原请求','job',403,'forbidden')
        check(visibleJob(job, account), '任务不存在', 'job', 404)
        check(job.state !== 'awaiting_query' || canQueryOriginal(job),
          '未保存可查询的原任务回执，请先在服务商侧核对提交记录', 'provider_job_id', 409, 'provider_receipt_missing')
        await background.start(projectId, detail, true)
        return send(res, 200, publicJob(store.get(projectId).jobs[detail],account,project))
      }
      if (['deliveries', 'media'].includes(item) && ['GET', 'HEAD'].includes(method!)) {
        let asset = project.assets[detail]
        let downloadName
        if (item === 'deliveries') {
          const artifact = project.artifacts[detail]
          check(artifact?.type === 'delivery', '交付不存在', 'ref', 404)
          const approved = Object.values(project.confirmations).find(c => c.step === 6 && c.artifact_ref === detail && c.file_ref === artifact.data.file_ref)
          if (sub === 'download') {
            role(project, account, 'operations')
            check(approved, '该版本尚未通过成片验收', 'ref', 403, 'approval_required')
            // The approval and explicit grant are scoped to this exact file.
            const evidence=verifyDownload(project,account,artifact)
            downloadName = project.title + '-' + artifact.language + '-' + detail.split('@').at(-1) + '.mp4'
            return await verifiedDownload(req,res,mediaPath(project.assets[artifact.data.file_ref].file),'video/mp4',
              downloadName,evidence.file,()=>{
                const latest=store.get(projectId)
                check(latest.artifacts[detail],'原交付版本已不可用','file',409,'delivery_changed')
                const verified=verifyDownload(latest,account,latest.artifacts[detail])
                check(verified.file.sha256===evidence.file.sha256&&verified.file.ref===evidence.file.ref,
                  '交付文件已变化','file',409,'delivery_changed')
                res.setHeader('X-InReel-Delivery',verified.historical?'historical':'current')
              })
          } else check(sub === 'preview', '接口不存在', undefined, 404)
          asset = project.assets[artifact.data.file_ref]
        } else check(asset?.kind !== 'delivery' || /^(preview|rough)_file@/.test(detail), '请从交付版本访问成片', 'ref', 404)
        check(asset&&canReuse(project,asset), '素材不存在或复用权限已变化', 'ref', 404)
        const contentType = types[asset.file.split('.').at(-1)] || 'application/octet-stream'
        return await file(req, res, mediaPath(asset.file), contentType, downloadName)
      }
      check(['POST', 'PATCH'].includes(method!), '接口不存在', undefined, 404)
      const key = String(req.headers['idempotency-key'] || '')
      if (item === 'jobs' && detail === 'cleanup' && method === 'POST') {
        const body = await json(req)
        const states = body.states??['failed','awaiting_query','superseded']
        check(Array.isArray(states)&&states.length,'清理范围无效','states')
        check(states.every((state: string) => ['failed','awaiting_query','superseded'].includes(state)), '可清理的任务状态无效', 'states')
        const result = store.mutate(projectId, account, 'jobs.cleanup', { ...body, states }, key, p => {
          return cleanupJobs(p,account,store.book,states,body.token)
        })
        return send(res, 200, result)
      }
      if (item === 'assets') {
        const kind = String(req.headers['x-asset-purpose'] || '')
        check(uploadTypes.includes(kind), '上传用途无效', 'purpose')
        role(project, account, kind === 'script' ? 'operations' : 'director')
        const filename = decodeURIComponent(String(req.headers['x-filename'] || ''))
        const referenceKind = clean(req.headers['x-reference-kind'])
        const characterId = clean(req.headers['x-character-id'])
        const propId = clean(req.headers['x-prop-id'])
        check(!referenceKind || ['location','prop'].includes(referenceKind), '参考图类型无效', 'reference_kind')
        check(!characterId || /^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(characterId), '人物参考标识无效', 'character_id')
        check(!propId || (referenceKind === 'prop' && /^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(propId)), '道具参考标识无效', 'prop_id')
        check(!(referenceKind && characterId), '人物参考和场景/道具参考不能同时标记', 'reference_kind')
        const bytes = await readBody(req, uploadLimit)
        const expected_version = Number(req.headers['x-expected-version'])
        const asset = await upload(filename, bytes, kind)
        const result = store.mutate(projectId, account, 'upload', { expected_version, kind, filename, sha256: asset.sha256, reference_kind:referenceKind || null, character_id:characterId || null, prop_id:propId || null }, key,
          p => addAsset(p, account, { ...asset, language: kind === 'dubbing' ? 'th' : null,
            ...(referenceKind ? { purpose:'reference', reference_kind:referenceKind } : {}),
            ...(characterId ? { purpose:'reference', character_id:characterId } : {}),
            ...(propId ? { prop_id:propId } : {}) }, kind === 'music' ? 'bgm' : kind))
        return send(res, 201, result)
      }
      const body = await json(req)
      if(item==='operations'&&detail&&sub==='clear-incident'&&method==='POST'){
        return send(res,200,store.mutate(projectId,account,'incident.clear',{...body,task:detail},key,
          p=>clearIncident(p,store.book,account,detail,body.at,body.note)))
      }
      if(item==='operations'&&detail&&sub==='reconcile'&&method==='POST'){
        return send(res,200,store.mutate(projectId,account,'reconcile',{...body,call:detail},key,
          p=>store.book.reconcile(p,account,detail,body.note)))
      }
      if(item==='operations'&&detail&&sub==='repair'&&method==='POST'){
        const result=store.mutate(projectId,account,'operation.repair',{...body,operation_id:detail},key,
          p=>{
            requireConfirmation(body.preview_token)
            return populateBatch(p,account,detail,true,body.preview_token)
          })
        if(!result.replay)for(const jobId of result.result)background.start(projectId,jobId)
        return send(res,202,result)
      }
      if (item==='operations' && detail && ['pause','resume'].includes(sub) && method==='POST'){
        const result=store.mutate(projectId,account,'operation.'+sub,{...body,operation_id:detail},key,
          p=>setPaused(p,account,detail,sub==='pause'))
        if(!result.replay&&sub==='resume')background.wake(projectId,detail)
        return send(res,200,result)
      }
      if(item==='text-preferences'&&method==='POST'){
        if(detail==='preview')return send(res,200,revisionPreferences(project,account,body.target))
        if(detail==='cancel')return send(res,200,store.mutate(projectId,account,'preferences.cancel',body,key,
          p=>cancelPreference(p,account,body)))
      }
      if (item === 'text-revision' && detail && sub === 'apply') {
        const result = store.mutate(projectId, account, 'text-revision.apply', { ...body, job_id:detail }, key, p => applyTextRevision(p, account, detail))
        return send(res, 200, result)
      }
      if (item === 'episodes' && method === 'POST' && !detail) {
        const title = clean(body.title)
        check(title && title.length <= 120, '请输入续集名称', 'title')
        const result = store.sequel(projectId, account, { ...body, title }, key, (source, number) => createSequel(source, account, title, number))
        return send(res, 201, result)
      }
      if (item === 'jobs' && detail === 'localized-batch') {
        const result = store.mutate(projectId, account, 'jobs.localized_batch', body, key,
          p => planLocalizedVideos(p,account,clean(body.language),body.models,body.preview_token))
        if(result.replay&&Array.isArray(result.result))return send(res,202,result)
        const operation_id=result.result
        if(!result.replay)for(const jobId of background.fillBatch(projectId,operation_id))background.start(projectId,jobId)
        const next=store.get(projectId)
        const ids=next.operations?.[operation_id]?.items?.filter(i=>i.state==='owned').map(i=>i.job)??[]
        return send(res,202,{...result,version:next.version,operation_id,result:ids})
      }
      if (item === 'jobs') {
        const result = store.mutate(projectId, account, 'jobs', body, key, p => {
          if(!localTask(body)||body.resume_review)requireConfirmation(body.preview_token)
          if(realEnabled()&&body.task==='video'&&!body.prompt_only&&!body.resume_review){
            const approved=active(p,3)
            check(body.purpose===(approved?'formal':'trial')&&body.board_ref===(approved?.artifact_ref??current(p,'storyboard')?.ref),
              '请明确选择试做或正式生成并核对分镜版本','purpose',409,'preview_changed')
          }
          const flow=p.brief_dispatch
          const dispatch=!!(body.resume_review&&flow?.step===body.task&&flow.jobs[flow.step]===body.resume_review&&
            ['failed','awaiting_query'].includes(flow.status)&&flow.brief_ref===current(p,'brief')?.ref)
          if(dispatch)check(!realEnabled()||body.auto_dispatch===true,'继续自动派工需要确认后续文字费用','auto_dispatch',409)
          const parent=dispatch&&flow?dispatchOperation(p,flow,account):undefined
          // The continuation preview binds both the saved step and the remaining dispatch.
          // The transaction rolls back this grant if the token or the checkpoint is stale.
          if(parent)parent.execution_mode=executionMode()
          const {job,operation_id,reused}=enqueueOperation(p,account,body,parent)
          if(dispatch&&flow){
            flow.jobs[flow.step]=job.id
            flow.status='running'
            delete flow.error
          }
          // Store only the id for idempotency. A continuation contains private
          // model responses that must not be duplicated in the request history.
          return {job_id:job.id,operation_id,reused,dispatch:dispatch||!!body.handoff_id}
        })
        const saved=result.result
        const latest=store.get(projectId)
        const job=latest.jobs[saved.job_id??saved.job?.id]
        check(job,'任务已经清理，请刷新任务记录','job',409)
        if(!result.replay){
          if(saved.dispatch)background.startBriefDispatch(projectId)
          else if(!saved.reused)background.start(projectId,job.id)
        }
        const availability=jobAvailability(latest,job)
        return send(res,202,{...result,operation_id:saved.operation_id,result:publicJob(job,account,latest),availability,
          disposition:disposition(job,saved.reused,result.replay,job.actor===account&&authorized(latest,job)&&canQueryOriginal(job),availability.available),
          reused_job:!result.replay&&saved.reused&&availability.available})
      }
      const routes: Record<string, [string, any?]> = {
        brief: [detail === 'submit' ? 'brief.submit' : 'brief.save'],
        artifacts: [sub === 'submit' ? 'submit' : sub === 'restore' ? 'restore' : 'artifact', sub === 'submit' || sub === 'restore' ? { ref: detail } : {}],
        storyboards: [detail === 'arrange' ? 'storyboard.arrange' : 'artifact'],
        checkpoints: ['decide', { step: Number(detail) }],
        shots: [sub === 'edit' ? 'shot.edit' : sub === 'observations' ? 'shot.observe' : sub === 'wardrobe' ? 'wardrobe' : 'select', { shot_id: detail }],
        joins: ['join.review', { shot_id: detail }],
        notifications: ['read', { id: detail }],
        'concept-rebind':['concept.rebind'],'delivery-revoke':['delivery.revoke'],'delivery-grant':['delivery.grant'],withdraw:['withdraw'],'producer-choice':['producer.choose'],
        characters: [sub === 'reference' ? 'character.reference' : 'characters', { character_id: detail }], languages: ['languages'], feedback: ['feedback'],
      }
      check(Object.hasOwn(routes, item), '接口不存在', undefined, 404)
      if (item === 'shots') check(detail && [undefined, 'select', 'edit', 'observations', 'wardrobe'].includes(sub), '镜头操作不存在', undefined, 404)
      if (item === 'storyboards') check(detail === 'arrange', '分镜操作不存在', undefined, 404)
      const [action, defaults] = routes[item]
      const payload = { ...body, ...defaults }
      const result = store.mutate(projectId, account, action, payload, key, p => {
        const previousBrief = current(p, 'brief')?.ref
        const reviewed = p.artifacts[payload.ref]
        let review
        if (reviewed && reviewed.text_review?.mode !== 'automatic' && artifactReviewTypes[reviewed.type] &&
            (action === 'submit' || (action === 'decide' && payload.decision === 'approve'))) {
          const fingerprint = reviewFingerprint(artifactReview(p, reviewed.ref))
          const match = Object.values(p.jobs).findLast(job => job.plan.review_fingerprint === fingerprint && job.state === 'succeeded')
          review = { fingerprint, job_id:match?.id ?? null, mode:'advisory' }
        }
        const item=current(p,action==='characters'?'characters':payload.type,payload.language)
        const brief=action.startsWith('brief.'),previous=brief?p.brief:item?.data
        const input=payload.data?{...payload,data:editableData(payload.data,previous,brief?briefScope(p):field(p.id,item?.ref))}:payload
        const value = apply(p, account, action, input)
        if (review) reviewed.text_review = review
        if (action === 'brief.submit' && value.ref !== previousBrief && body.submit_only!==true && body.auto_dispatch!==false && (!realEnabled() || body.auto_dispatch === true)) {
          validateDispatchRequest(p,body)
          confirmedDispatch(p,account,body,true)
        }
        return value
      })
      if (!result.replay && action === 'brief.submit' && !body.submit_only && body.auto_dispatch!==false && store.get(projectId).brief_dispatch?.status === 'running') background.startBriefDispatch(projectId)
      return send(res, 200, redact(result))
    } catch (error: any) {
      if (res.headersSent) return res.destroy()
      if (error instanceof Problem) return send(res, error.status, redact({ code: error.code, message: error.message, field: error.field ?? null }))
      if (error instanceof URIError) return send(res, 400, { code: 'invalid_url', message: '网址格式有误' })
      console.error(error)
      send(res, 500, { code: 'internal_error', message: '服务处理失败' })
    }
  })
  background.recover()
  return { app, background, store }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const config = startupConfig()
  console.log(config.mode === 'mock' ? '本机模拟模式' : '真实模式，生成任务可能计费。')
  if (config.mode === 'mock') for (const warning of voiceWarnings()) console.warn(warning)
  loginPolicy() // Reject invalid credentials before opening or migrating the project database.
  const { app } = createApp(openStore(process.env.WORKBENCH_DB || undefined))
  app.listen(Number(process.env.PORT || 3180), '127.0.0.1', () => console.log('工作台 http://127.0.0.1:' + (process.env.PORT || 3180)))
}
