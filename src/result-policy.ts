import {canReuse,canWear,shotStamp} from './source-rights.ts'
import {canonical,hash} from './common.ts'
import type {Project} from './store.ts'
import {frozen,validBasis} from './producer-parts.ts'

// Never infer send permission from a source, a review or a checkpoint.
export function sourceJobs(p:Project,plan:any){
  const ids=new Set<string>()
  if(plan.prop_source)ids.add(plan.prop_source.job)
  const refs=[...Object.values(plan.context??{}),plan.revision?.target?.ref,plan.review_target?.ref]
  for(const ref of refs as string[]){
    const c=p.confirmations[ref]
    const item=p.artifacts[c?.artifact_ref??ref]
    const b=c?.basis??item?.basis
    for(const id of [...b?.origin??[],...b?.roles??[],b?.facts,b?.analysis,item?.text_review?.mode==='automatic'&&item.text_review.job_id])if(id)ids.add(id)
  }
  for(const ref of plan.input_snapshot?.manifest?.refs??[]){
    const id=p.assets[ref.ref]?.job_id
    if(id)ids.add(id)
  }
  return [...ids].sort()
}
export function sourceProblems(p:Project,plan:any){
  const problems:string[]=[]
  for(const entry of Array.isArray(plan.production?.wardrobe)?plan.production.wardrobe:[]){
    const item=p.wardrobes?.[entry.ref]
    if(!canWear(p,item)||entry.description!==item?.description||entry.character_id!==item?.character_id)problems.push('source_changed')
  }
  const approved=p.confirmations[p.active[3]]
  if(approved?.shot_stamps&&plan.context?.board===approved.artifact_ref){
    const b=p.artifacts[approved.artifact_ref]
    const shots=plan.input_snapshot?.manifest?.target?.refs??(plan.shot_id?[plan.shot_id]:Object.keys(approved.shot_stamps))
    for(const id of shots){
      const shot=b?.data.shots.find(s=>s.shot_id===id)
      if(Object.values(b?.data.production?.[id]?.wardrobe??{}).some(ref=>!canWear(p,p.wardrobes?.[String(ref)])))problems.push('source_changed')
      if(!shot||approved.shot_stamps[id]!==shotStamp(p,b,shot))problems.push('source_changed')
    }
  }
  for(const row of plan.input_snapshot?.manifest?.refs??[]){
    const asset=p.assets[row.ref]
    const board=p.confirmations[p.active[3]]
    if(board&&[plan.context?.board,plan.context?.storyboard].includes(board.artifact_ref)){
      const item=p.artifacts[board.artifact_ref]
      const bindings=p.dependencies?.manifests[item?.manifest]?.bindings??[]
      if(bindings.some(b=>b.ref===row.ref&&b.sha256&&b.sha256!==asset?.sha256))problems.push('source_changed')
    }
    if(!canReuse(p,asset))problems.push('source_changed')
    if(frozen(asset?.reuse?.generation?.release))problems.push('release_frozen')
    if(row.digest!=null&&asset?.sha256!==row.digest)problems.push('source_changed')
  }
  if(plan.prop_source){
    const origin=p.jobs[plan.prop_source.job]
    const selected=origin?.result?.data?.props?.find((r:any)=>r.prop_id===plan.prop_source.prop_id)
    if(origin?.state!=='succeeded'||!selected||origin.plan.context.board!==p.current.storyboard||
        origin.plan.context.check2!==p.active[2]||hash(canonical(selected))!==plan.prop_source.digest)problems.push('source_changed')
  }
  if(!validBasis(p,plan.basis))problems.push('source_changed')
  for(const j of sourceJobs(p,plan)){
    const source=p.jobs[j]
    if(source&&frozen(source.release_id))problems.push('release_frozen')
  }
  return [...new Set(problems)]
}
export function inputDigest(plan:any){
  return hash(canonical(JSON.parse(JSON.stringify(plan.input??null))))
}
export function readableResult(p:Project,job:any){
  const row=job?.plan?.input_snapshot?.manifest
  return !!job&&job.state==='succeeded'&&!frozen(job.release_id)&&
    (!row||row.input===inputDigest(job.plan))&&!sourceProblems(p,job.plan).length
}
