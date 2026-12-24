import {canonical,hash} from './common.ts'
import type {Project} from './store.ts'

// A source lookup never returns the source project to the target project.
type Check=(link:any,operator:string)=>boolean
const readers=new WeakMap<Project,Check>()
export function attachReader(p:Project,read:Check){readers.set(p,read)}
export function inheritReader(p:Project,source:Project){
  const parent=readers.get(source)
  attachReader(p,(link,operator)=>link.project===source.id?matchesLink(source,link,operator):!!parent?.(link,operator))
}
const stamp=(x:any)=>hash(canonical(JSON.parse(JSON.stringify(x))))
export function intactBinding(p:Project,c:any,ref:string){
  const b=p.artifacts[c?.artifact_ref]
  const bindings=p.dependencies?.manifests[b?.manifest]?.bindings??[]
  return !!b&&!bindings.some(row=>row.ref===ref&&row.sha256&&row.sha256!==p.assets[ref]?.sha256)
}
export function sourceLink(p:Project,ref:string){
  const c=p.confirmations[p.active[3]]
  const a=p.assets[ref]
  return {project:p.id,ref,approval:c.ref,board:c.artifact_ref,digest:a.sha256,job:a.job_id??null,
    release:p.jobs[a.job_id]?.release_id??null,kind:a.reference_kind??a.reuse?.kind??null,identity:a.character_id??a.reuse?.character_id??null}
}
export function wardrobeLink(p:Project,ref:string){
  const c=p.confirmations[p.active[3]],a=p.wardrobes![ref]
  return {type:'wardrobe',project:p.id,ref,approval:c.ref,board:c.artifact_ref,digest:stamp([a.character_id,a.description])}
}
export function canWear(p:Project,a:any){
  if(!a)return false
  if(!a.source)return true
  const {links,operator}=a.source,read=readers.get(p)
  return !!read&&operator===p.members.operations&&Array.isArray(links)&&links.length>0&&
    a.source.digest===stamp([a.character_id,a.description])&&links.at(-1).project===a.source.episode_id&&
    links.every(l=>read(l,operator)&&(!l.release||!(process.env.INREEL_FROZEN_RELEASES??'').split(',').map(v=>v.trim()).includes(l.release)))
}
export function matchesLink(p:Project,l:any,operator:string){
  if(l.type==='wardrobe'){
    const c=p.confirmations[l.approval]
    return p.members.operations===operator&&!!c&&!!p.wardrobes?.[l.ref]&&
      !!p.artifacts[l.board]&&stamp(wardrobeLink({...p,active:{...p.active,3:l.approval}},l.ref))===stamp(l)
  }
  const a=p.assets[l.ref],c=p.confirmations[l.approval]
  if(!c||!intactBinding(p,c,l.ref))return false
  return p.id===l.project&&p.members.operations===operator&&a?.kind==='image'&&!!c&&
    c.artifact_ref===l.board&&!!p.artifacts[l.board]&&(!a.job_id||p.jobs[a.job_id]?.state==='succeeded')&&
    stamp(sourceLink({...p,active:{...p.active,3:l.approval}},l.ref))===stamp(l)
}
export function canReuse(p:Project,a:any){
  if(!a)return false
  if(!a.reuse)return true
  const {links,generation,operator}=a.reuse
  const read=readers.get(p)
  return !!a.sha256&&!!read&&operator===p.members.operations&&Array.isArray(links)&&links.length>0&&
    links.at(-1).approval===a.reuse.approval&&links.at(-1).ref===a.reuse.version&&links[0].ref===a.reuse.original?.version&&
    links[0].project===a.reuse.original?.episode_id&&links.at(-1).project===a.reuse.episode_id&&
    links.every(l=>(!l.identity||l.identity===a.reuse.character_id)&&(!l.kind||l.kind===a.reuse.kind)&&l.digest===a.sha256&&(!l.job||l.release&&generation?.release===l.release)&&read(l,operator))
}

// Order is significant. A file move with unchanged bytes is not a new image.
export function shotStamp(p:Project,b:any,shot:any){
  const id=shot.shot_id,d=b.data,t=d.production?.[id]??{}
  const people=Object.entries(d.references??{}).filter(([key])=>shot.character_ids?.includes(key))
  const refs=[...people.map(([,ref])=>ref),d.keyframes?.[id],t.location,t.layout,t.prop,...Object.values(t.props??{}),
    ...(t.prop_views??[]).map(v=>v.ref)].filter(Boolean)
  return stamp([id,shot.duration_ms,people,t,Object.entries(t.props??{}),Object.values(t.wardrobe??{}).map(r=>p.wardrobes?.[String(r)]),
    refs.map(r=>{
      const a=p.assets[String(r)],j=p.jobs[a?.layout_plan_job_id]
      return [r,a?.sha256,a?.reference_kind,a?.character_id,a?.prop_id,a?.scene_group_id,a?.scene_view_role,a?.job_id,a?.source_location,
        a?.layout_spec,a?.calibration_mode,a?.layout_plan_job_id,j?.vision_calibrated,j?.state,j?.plan?.input?.layout_context?.primary_view?.asset_ref,j?.result?.response?.issues,j?.result?.data?.layout??j?.result?.response?.result?.layout,a?.reuse?.links]
    })])
}
export function boardStamps(p:Project,b:any){
  return Object.fromEntries((b.data.shots??[]).map(s=>[s.shot_id,shotStamp(p,b,s)]))
}
