import {canonical,hash} from './common.ts'
import type {Project} from './store.ts'

export function reverseIndex(p:Project){
  const reverse:Record<string,string[]>=Object.create(null)
  for(const [key,row] of Object.entries(p.dependencies?.manifests??{}))
    for(const source of new Set<string>(row.sources)) (reverse[source]??=[]).push(key)
  return {...reverse}
}
export function impact(p:Project,changes:{ref:string,fields?:string[],blocked?:boolean,shot_ids?:string[]}[]){
  const index=reverseIndex(p),seen=new Set<string>(),queue=[...changes]
  const results=new Map<string,{ref:string,reasons:string[],action:string}>()
  for(const c of queue){
    if(!Object.hasOwn(index,c.ref))continue
    for(const k of index[c.ref]){
      const row=p.dependencies!.manifests[k]
      const key=canonical([k,c.ref,!!c.blocked,c.fields,c.shot_ids])
      if(!c.blocked&&c.shot_ids?.length&&row.reads?.[c.ref]?.includes('shots')){
        const ids=row.target?.type==='group'?row.target.refs:row.target?.type==='shot'?[row.target.ref]:null
        if(ids?.length&&!ids.some(id=>c.shot_ids!.includes(id)))continue
      }
      if(seen.has(key))continue
      seen.add(key)
      const used=row.reads?.[c.ref]
      const affected=!c.fields||!used||c.fields.some(f=>used.includes(f))
      const result=results.get(row.ref)??{ref:row.ref,reasons:[],action:'relink'}
      if(!result.reasons.includes(c.ref))result.reasons.push(c.ref)
      if(c.blocked)result.action='blocked'
      else if(affected&&result.action!=='blocked')result.action=row.candidate?'regenerate':'review'
      results.set(row.ref,result)
      if(affected||c.blocked)queue.push({ref:row.ref,blocked:c.blocked})
    }
  }
  return [...results.values()]
}
export function snapshotIntegrity({integrity,...s}:any){
  return hash(canonical(JSON.parse(JSON.stringify(s))))
}
// Fingerprint only immutable approval facts, never the current pointer or UI state.
export function approvalDigest(c:any){
  if(!c)return null
  const {ref,artifact_ref,step,language,upstream,candidate,manifest,actor,at,file_ref}=c
  return hash(canonical(JSON.parse(JSON.stringify({ref,artifact_ref,step,language,upstream,candidate,manifest,actor,at,file_ref}))))
}
export function payloadDigest(plan:any){
  const {cut,line,production,video_references,delivery_manifest,prop_source}=plan
  return hash(canonical(JSON.parse(JSON.stringify({cut,line,production,video_references,delivery_manifest,prop_source}))))
}
export function alteredSnapshot(p:Project,plan:any){
  const s=plan.input_snapshot
  if(!s?.integrity)return false
  return s.integrity!==snapshotIntegrity(s)||s.payload_digest!==payloadDigest(plan)||
    Object.entries(s.approval_digests??{}).some(([ref,d])=>approvalDigest(p.confirmations[ref])!==d)
}
export function scopeDiff(s:any){
  if(!s?.manifest)return
  const old=new Set<string>(s.source_refs??[]),current=new Set<string>(s.manifest.sources??[])
  return {added:[...current].filter(id=>!old.has(id)),removed:[...old].filter(id=>!current.has(id))}
}
export function auditHistory(p:Project){
  return Object.entries(p.jobs).map(([id,j])=>{
    const s=j.plan?.input_snapshot, refs=s?.source_refs??[]
    const approvals=Object.values(s?.approval_refs??{}) as string[]
    const missing=approvals.some(ref=>!p.confirmations[ref]||!p.artifacts[p.confirmations[ref].artifact_ref])||
      s?.manifest?.refs?.some(r=>!p.assets[r.ref])||!s?.integrity||!s?.dependency_digest||(!j.plan.input&&!j.plan.cut&&!j.plan.line)||!s.manifest?.input||refs.some(r=>!p.artifacts[r]&&!p.assets[r]&&!p.confirmations[r])
    const conflict=s&&((s.integrity&&s.integrity!==snapshotIntegrity(s))||
      (!missing&&alteredSnapshot(p,j.plan))||
      s.manifest?.refs?.some(r=>p.assets[r.ref]&&r.digest!== (p.assets[r.ref].sha256??null))||s.project!==p.id||s.manifest?.input&&s.manifest.input!==hash(canonical(JSON.parse(JSON.stringify(j.plan.input??null)))))
    return {job:j.id??id,...(s?.manifest?{scope_diff:scopeDiff(s)}:{}),evidence:conflict?'conflict':missing?'incomplete':'verified',refs}
  })
}
