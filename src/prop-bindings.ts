import type {Project} from './store.ts'

export function propReferenceId(p:Project,asset:any){
  if(asset?.prop_id)return asset.prop_id
  const job=p.jobs?.[asset?.job_id]
  return job?.plan?.task==='prop_reference'?job.plan.input?.prop_id??null:null
}

// Match the compiler's stable order. A timed prop shadows its static binding
// even before its first appearance, so it cannot leak into the opening frame.
export function propBindings(p:Project,binding:any,opening=false){
  const windows=Array.isArray(binding?.prop_views)?binding.prop_views:[]
  const timed=new Set(windows.map(v=>v.prop_id))
  const timedRefs=new Set(windows.map(v=>v.ref))
  const visible=windows.filter(v=>!opening||v.start_ms===0)
  const mapped=Object.entries<string>(binding?.props??{}).filter(([id,ref])=>!timed.has(id)&&!timedRefs.has(ref))
  const entries=mapped.map(([prop_id,ref])=>({prop_id,ref,field:'props'}))
  for(const v of visible)entries.push({...v,field:'prop_views'})
  const ref=binding?.prop
  const prop_id=propReferenceId(p,p.assets?.[ref])??Object.keys(binding?.props??{}).find(k=>binding.props[k]===ref)
  if(ref&&!timed.has(prop_id)&&!timedRefs.has(ref))entries.push({ref,prop_id,field:'prop'})
  return {entries,visible,props:[...new Set(entries.map(e=>e.ref))]}
}
