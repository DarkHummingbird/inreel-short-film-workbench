import {categories} from './wire-scope.ts'
import {approvalDigest,payloadDigest} from './dependency-impact.ts'
import {manifest} from './dependency-manifest.ts'
import {evidenceStamp} from './evidence-index.ts'
import {canonical,check,clean,hash} from './common.ts'
import {active,current,type Project} from './store.ts'
import {inferSceneGroupId} from './workflow.ts'

export function resolveSource(p:Project,body:any) {
  const submitted=current(p,'brief'), draft=current(p,'brief_draft')
  if (Object.hasOwn(body,'brief_source')) {
    const source=body.brief_source
    const item=source?.kind==='submitted'?submitted:source?.kind==='draft'?draft:null
    check(item && item.ref===source.ref && (body.use_submitted_brief==null ||
      body.use_submitted_brief===(item.type==='brief')), '需求来源已变化，请重新选择草稿或提交稿','brief_source',409,'source_changed')
    return item
  }
  if (body.use_submitted_brief===true) {
    check(submitted,'请先提交 Brief','brief',409,'version_conflict')
    return submitted
  }
  return body.use_submitted_brief===false ? draft??submitted : submitted??draft
}

const boardTasks=new Set(['layout_plan','layout_render','prop_plan','location_reference','location_view',
  'prop_reference','blocking_plan','keyframe','visual_board','art','video','repaint','crop'])

export function boardForTask(p:Project,task:string) {
  const approved=['video','repaint','crop'].includes(task) && active(p,3)
  return approved?p.artifacts[approved.artifact_ref]:current(p,'storyboard')
}

export function validBoard(p:Project,board:any) {
  const approval=active(p,2)
  const script=approval && p.artifacts[approval.artifact_ref]
  return !!approval && script?.type==='script' && script.status!=='needs_recheck' &&
    board?.type==='storyboard' && board.upstream===approval.ref && board.status!=='needs_recheck'
}

export function resolveTarget(board:any,body:any) {
  const shot=body.task==='layout_plan' && !Object.hasOwn(body,'shot_id') ? board.data.shots[0]
    : board.data.shots.find((s:any)=>s.shot_id===body.shot_id)
  check(shot,'目标镜头已失效，请重新选择有效镜头','shot_id',422,'target_invalid')
  return shot
}

function checkPrimary(p:Project,board:any,shot:any,body:any) {
  const field=body.task==='layout_render'?'primary_ref':'main_ref'
  const bound=board.data.production?.[shot.shot_id]?.location
  const ref=Object.hasOwn(body,field)?clean(body[field]):bound
  if (!ref && !Object.hasOwn(body,field)) return
  const asset=p.assets[ref]
  const origin=p.jobs[asset?.job_id]?.plan
  const group=inferSceneGroupId(shot)
  const groups=[asset?.scene_group_id,origin?.input?.scene_context?.scene_group_id].filter(Boolean)
  const kind=asset?.reference_kind??asset?.reuse?.kind
  // Imported and uploaded locations may predate group IDs. Only an existing binding
  // can establish which scene those unlabelled images belong to.
  check(ref && asset?.kind==='image' && (!asset.project_id||asset.project_id===p.id) &&
    (kind==='location'||(!kind && asset.source==='upload' && bound===ref)) &&
    (!asset.scene_view_role||asset.scene_view_role==='primary') &&
    (!origin || origin.task==='location_reference') &&
    (groups.length?groups.every(id=>id===group):bound===ref) &&
    (!asset.board_ref || validBoard(p,p.artifacts[asset.board_ref])) &&
    (!origin?.context?.check2 || origin.context.check2===active(p,2)?.ref),
    '主视角与当前场景或剧本不匹配，请重新选择本组主视角',field,422,'target_invalid')
}

export function checkDependencies(p:Project,body:any) {
  const task=body.task
  if (!boardTasks.has(task) && !(task==='reference' && Object.hasOwn(body,'shot_id'))) return
  const board=boardForTask(p,task)
  check(validBoard(p,board) && (!Object.hasOwn(body,'board_ref')||body.board_ref===board.ref),
    '请先为当前已确认剧本准备分镜，旧分镜仅供查看','board',409,'stale_board')
  if (task==='crop'||(task==='prop_plan'&&!Object.hasOwn(body,'shot_id'))) return
  const shot=resolveTarget(board,body)
  if (['layout_plan','layout_render','location_view','blocking_plan'].includes(task) ||
      (task==='location_reference' && Object.hasOwn(body,'main_ref'))) checkPrimary(p,board,shot,body)
  return shot
}


// Persist references and a digest only. Keep the original documents in their
// existing stores, and never reconstruct this evidence for historical jobs.
export function inputSnapshot(p:Project,plan:any,body:any) {
  const {context,input,task,language,shot_id,character_id,revision}=plan
  const evidence=evidenceStamp(p,plan)
  check(!evidence?.attachment||evidence.attachment.consistent,'附件内容与提交版本不符，请重新核对来源','source_ref',409,'source_changed')
  const approvals=Object.entries(context).filter(([key])=>/^check[1-6]$/.test(key)||key==='chinese_master')
  return {
    ...(evidence?{evidence}:{}),project:p.id,task,language,mode:body.prompt_only===true?'prompt_only':plan.video_mode??'default',
    purpose:plan.purpose,categories:categories(plan),
    manifest:manifest(p,plan,body),
    target:task==='prop_plan'?context.board:revision?.target??input?.target_key??shot_id??character_id??plan.line?.line_id??null,
    source_refs:input?.sources?.map(item=>item.ref)??[],
    approval_refs:Object.fromEntries(approvals),
    approval_digests:Object.fromEntries(approvals.map(([,ref])=>[ref,approvalDigest(p.confirmations[String(ref)])])),
    payload_digest:payloadDigest(plan),
    constraint_ids:plan.constraint_manifest?.ids??[],
    dependency_digest:hash(canonical(JSON.parse(JSON.stringify({
      context,input,evidence,basis:plan.basis,purpose:plan.purpose,production:plan.production,revision,video_mode:plan.video_mode,refs:plan.video_references,
      delivery:plan.delivery_manifest,crop:plan.crop,layout:plan.layout,prepared:body.prepared_plan,
    })))),
  }
}
