import {canonical,check,hash,id,now} from './common.ts'
import type {Project} from './store.ts'

type PreferenceScope={project:string,actor:string,branch:string|null,entity:string,field:string,language:string|null}
export type PreferenceEvent={id:string,at:string,scope:PreferenceScope,source:string,output:string,
  job_id:string|null,values:Record<string,string>,cancelled:string[],previous:string|null}

const reference=(t:any)=>t.ref??t.job_id
function fieldGroup(target:any){
  const path=target.target.path
  const line=path.includes('dialogue')?target.context?.related_segment?.dialogue?.[path.at(-2)]?.line_id:target.context?.related_segment?.line_id
  return [path.at(-1),line].filter(Boolean).join('/')
}

// Follow only authoritatively linked versions. Never infer continuity from
// a matching display name, a counter or a recycled beat number.
function lineage(p:Project,ref:string,shotId?:string){
  const parents=new Map((p.preference_events??[]).filter(e=>e.output!==e.source).map(e=>[e.output,e.source]))
  const versions=new Set<string>()
  while(ref&&!versions.has(ref)){
    versions.add(ref)
    const item=p.artifacts[ref]
    if(shotId&&item?.type==='storyboard'&&
      (!item.data.shots?.some(s=>s.shot_id===shotId)||item.shot_structure_revision?.added?.includes(shotId)))break
    ref=parents.get(ref)??item?.shot_revision?.previous_board_ref??item?.shot_structure_revision?.previous_board_ref
  }
  return versions
}
export function readPreferences(p:Project,actor:string,target:any){
  const scope:PreferenceScope={project:p.id,actor,branch:p.current.brief??null,entity:target.scope,
    field:fieldGroup(target),language:target.language??null}
  const ref=reference(target.target)
  const versions=lineage(p,ref,target.context?.related_segment?.shot_id)
  const history=(p.preference_events??[]).filter(e=>canonical(e.scope)===canonical(scope))
  const event=history.findLast(e=>versions.has(e.output))
  const candidates:any[]=[]
  let values:Record<string,string>=event?.values??{},previous=event?.id??null
  if(!history.length){
    for(const job of Object.values(p.jobs)){
      const rev=job.plan?.revision,applied=job.revision_applied
      if(!applied||job.actor!==actor||rev?.scope!==scope.entity||
        (job.plan.language??null)!==scope.language||rev.target?.path?.at(-1)!==target.target.path.at(-1)||
        (job.plan.context?.brief&&job.plan.context.brief!==scope.branch))continue
      const legacy=job.result?.data?.requirements
      if(!legacy||typeof legacy!=='object'||Array.isArray(legacy))continue
      if(scope.branch&&job.plan.context?.brief===scope.branch&&ref===(applied.artifact_ref??applied.job_id)&&
        canonical(rev.target.path)===canonical(target.target.path)){
        values=legacy
        previous=job.id
      }else if(!rev.preference&&Object.keys(legacy).length&&(!target.context?.related_segment?.line_id||canonical(rev.target.path)===canonical(target.target.path)))candidates.push({job_id:job.id,values:legacy})
    }
  }
  const token=hash(canonical([scope,ref,target.version,previous,values]))
  return {scope,previous,token,values:{...values},candidates:previous?[]:candidates}
}

export function savePreference(p:Project,state:ReturnType<typeof readPreferences>,target:any,values:Record<string,string>,job?:any){
  const source=reference(target.target)
  const output=job?.revision_applied?.artifact_ref??job?.revision_applied?.job_id??source
  check(Object.keys(values).length<=20,'偏好超过保留上限','requirements')
  const cancelled=Object.keys(state.values).filter(key=>!Object.hasOwn(values,key))
  const event:PreferenceEvent={id:id(),at:now(),scope:state.scope,source,output,values:{...values},cancelled,
    previous:state.previous,job_id:job?.id??null}
  ;(p.preference_events??=[]).push(event)
  return event
}
