import {canonical,check,clean,clone} from './common.ts'
import {active,current,role,type Project} from './store.ts'
import {validBoard} from './task-input.ts'
import {sceneContext} from './promo-continuity.ts'
import {passages} from './fact-evidence.ts'
import {shotAssets,characterReferences} from './shot-assets.ts'
import {providerConfigStatus} from './dashscope.ts'
import {decideNext} from './control-policy.ts'

type Dispute={id:string,repetitions:number,missing:string,brief_ref:string,board_ref?:string,shot_id?:string}
type Suggest=(previous:readonly unknown[])=>unknown
const shapes={
  source:['term'],scene:['shot_id'],bindings:['shot_id','at_ms','purpose'],
  capability:['mode','duration_ms','resolution'],
}
function lookup(p:Project,scope:Dispute,q:any) {
  check(q && typeof q==='object' && !Array.isArray(q) && typeof q.tool==='string' && Object.hasOwn(shapes,q.tool),
    '仅支持白名单内的只读查询','tool',403,'tool_denied')
  const keys=['tool','project_id','ref',...shapes[q.tool]]
  check(q.project_id===p.id && Object.keys(q).length===keys.length && keys.every(k=>Object.hasOwn(q,k)),
    '项目或参数超出授权范围','tool',403,'tool_denied')
  const brief=current(p,'brief')
  check(brief&&brief.ref===scope.brief_ref,'需求版本过期','ref',409,'source_changed')
  if(q.tool==='source'){
    check(q.ref===brief.ref&&typeof q.term==='string'&&clean(q.term)&&q.term.length<=80,'请指定当前原文与短关键词','term')
    const found=passages(brief.ref,brief.data.premise??'').find(row=>row.text.includes(clean(q.term)))
    return found?{ref:brief.ref,passage:found.source_id,text:found.text}:null
  }
  const board=current(p,'storyboard')
  check(board&&validBoard(p,board)&&board.ref===scope.board_ref&&board.ref===q.ref,
    '当前分镜与争议依据不符','ref',409,'stale_board')
  const shot=board.data.shots.find(s=>s.shot_id===scope.shot_id)
  check(shot,'镜号已失效','shot_id',409,'target_invalid')
  if(q.tool==='capability'){
    check(['first_frame','references'].includes(q.mode)&&q.duration_ms===shot.duration_ms&&
      ['720P','1080P'].includes(q.resolution),'仅可核对本镜视频规格','mode')
    const config=providerConfigStatus(p.id)
    const models=Object.entries(config.video_options).filter(([,option])=>
      option[q.mode] && option.resolutions.includes(q.resolution)&&option.supported_durations_ms.includes(q.duration_ms))
      .map(([model])=>model)
    const price=config.pricing.video_second
    return {models,duration_ms:shot.duration_ms,mode:q.mode,resolution:q.resolution,
      estimate_cny:models.includes(config.models.video)&&Number.isFinite(price)?price!*q.duration_ms/1000:null,
      estimate_model:config.models.video,missing_price:!Number.isFinite(price),authorization:false}
  }
  check(q.shot_id===shot.shot_id,'只能查询争议镜头','shot_id',403,'tool_denied')
  if(q.tool==='scene'){
    const context=sceneContext(board.data.shots,shot)
    return {ref:board.ref,approval:active(p,2)?.ref,master:context.master_id,
      camera:context.master_camera?.slice(0,240),previous:context.previous_end?.slice(0,240),
      next:context.next_start?.slice(0,240),returns:context.return_cuts?.slice(0,4).map(r=>r.source_id)}
  }
  check(['location','prop','character'].includes(q.purpose)&&Number.isSafeInteger(q.at_ms)&&q.at_ms>=0&&q.at_ms<shot.duration_ms,
    '绑定用途或时点无效','purpose')
  const assets=shotAssets(p,board,shot)
  const timed=new Set((assets.prop_views??[]).map(v=>v.ref))
  const refs=q.purpose==='location'?[assets.references.location]:
    q.purpose==='character'?characterReferences(board,shot.character_ids).map(c=>c.asset_ref):
      [...(assets.props??[]).filter(ref=>!timed.has(ref)),...(assets.prop_views??[]).filter(v=>v.start_ms<=q.at_ms&&q.at_ms<v.end_ms).map(v=>v.ref)]
  const items=refs.filter(ref=>ref&&Object.hasOwn(p.assets,ref)).slice(0,12).map(ref=>{
    const a=p.assets[ref]
    return {ref,source:['upload','generated','reuse'].includes(a.source)?a.source:'unknown',
      view:clean(a.scene_view_role).slice(0,40),job_id:a.job_id}
  })
  return items.length?{items,board:board.ref,image_observed:false}:null
}

// Offline experiment. The caller supplies the dispute and the switch, never
// the model. Only bounded observations are sent back to the fake proposer.
export function evidenceTrial(p:Project,actor:string,scope:Dispute,propose:Suggest,enabled=false){
  role(p,actor,'director')
  const evidence:any[]=[],seen=new Set<string>()
  const end=(reason:string)=>({action:'human',reason,evidence})
  const decision=decideNext({authorized:true,inScope:true},{missingEvidence:true},
    {tools:enabled===true&&!!scope.id&&scope.repetitions>=2&&!!clean(scope.missing)})
  if(decision.action!=='lookup')return end('disabled')
  for(let i=0;i<2;i++){
    const q:any=propose(clone(evidence))
    if(q===null)return end('handoff')
    const key=canonical(q)
    if(seen.has(key))return end('repeated')
    seen.add(key)
    const result=lookup(p,scope,q)
    if(!result||evidence.some(e=>canonical(e.result)===canonical(result)))return end('no_evidence')
    evidence.push({tool:q.tool,result})
  }
  return end('limit')
}
