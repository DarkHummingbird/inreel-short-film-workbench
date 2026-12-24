import {evidenceIndex,quoteEvidence,locate} from './evidence-index.ts'
import {automaticReviewFingerprint} from './text-review.ts'
import {productionSkill} from './production-skills.ts'
import {propBindings} from './prop-bindings.ts'
import type {Project} from './store.ts'
import {dependencies,event,contentKey,register,type Basis} from './dependency-model.ts'
import {check,canonical,hash,conflict} from './common.ts'
import {contracts} from './contracts.ts'

export function frozen(release?:string){
  return !!release&&(process.env.INREEL_FROZEN_RELEASES??'').split(',').map(v=>v.trim()).includes(release)
}
const digest=(v:any)=>hash(canonical(JSON.parse(JSON.stringify(v??null))))
export function recordParts(p:Project,j:any){
  const brief=j.plan.context.brief
  if(!brief||j.state!=='succeeded'||!j.result?.data)return
  const data=j.result.data,d=dependencies(p)
  const intent=j.plan.input.intent??'prepare'
  const fields=['facts','promotion_analysis','proposed_characters','missing_fields']
  const groups={...Object.fromEntries(fields.map(k=>[k,data[k]])),summary:Object.fromEntries(Object.entries(data).filter(([k])=>!fields.includes(k)))}
  const index=evidenceIndex(p,p.artifacts[brief])
  const evidence=(data.facts??[]).map((fact,i)=>{
    const hit=fact.origin==='provided'&&fact.source_quote?quoteEvidence(index,fact.source_quote):{reason:'unverified'}
    const spans=!fact.source_quote?[]:index.sources.flatMap(({field,ref,digest,text})=>{
      if(!['raw','source_script'].includes(field))return []
      const pos=locate(text,fact.source_quote)
      if(!pos)return []
      const {start,end}=pos
      return index.fragments.filter(f=>f.field===field&&f.start<end&&f.end>start).map(f=>({
        field,ref,digest,start,end,speaker:f.speaker,kind:f.kind,paragraph:f.paragraph,
        conditional:/如果|假如|倘若|要是/.test(f.quote),negative:/没|否认|谣言|不属实|并非|未曾|从未|是假的/.test(f.quote)
      }))
    })
    return {i,reason:hit.reason,spans,review:hit.reason!=='verified'&&fact.origin==='provided'}
  })
  d.parts[j.id]={brief,intent,evidence,release:j.release_id,digest:digest(data),keys:Object.fromEntries(
    Object.entries(groups).filter(([,v])=>v!=null).map(([k,v])=>[k,contentKey(p,j.id,k,v)]))}
  const flow=p.brief_dispatch
  const ownsSlot=flow?.status!=='running'||flow.brief_ref!==brief||flow.jobs.producer===j.id
  if(ownsSlot&&!j.rechecked_from&&(!j.retry_of||j.resume_review||p.brief_dispatch?.jobs.producer===j.id)&&!d.choices[brief]&&intent==='prepare'&&j.auto_review?.phase==='passed'){
    d.choices[brief]={brief,facts:j.id,...(data.promotion_analysis?{analysis:j.id}:{})}
    event(p,j.actor,'initial',brief,d.choices[brief])
  }
}
export function sourceValid(p:Project,id:string,brief:string){
  return productionValid(p,id,brief)&&p.jobs[id].plan.automatic_review_fingerprint===automaticReviewFingerprint(p)
}
function productionValid(p:Project,id:string,brief:string){
  const row=p.dependencies?.parts[id],j=p.jobs[id]
  return !!row&&row.brief===brief&&j?.state==='succeeded'&&j.auto_review?.phase==='passed'&&j.plan.task==='producer'&&
    j.plan.input.sources?.[0]?.ref===brief&&j.release_id===row.release&&!frozen(row.release)&&
    (!j.rechecked_from||!frozen(p.jobs[j.rechecked_from]?.release_id)&&!!p.jobs[j.rechecked_from])&&
    j.prompt_fingerprint===contracts.producer.fingerprint&&
    j.skill?.fingerprint===productionSkill('producer','producer',j.plan.input.project_settings?.goal)?.fingerprint&&
    !!j.result?.data&&row.digest===digest(j.result.data)
}
export function producerStatus(p:Project,id:string){
  const j=p.jobs[id]
  if(!productionValid(p,id,p.current.brief))return 'unavailable'
  if(j.plan.automatic_review_fingerprint===automaticReviewFingerprint(p))return 'current'
  return j.result.response?.status==='ok'&&digest(j.result.response.result)===digest(j.result.data)?'review_required':'unavailable'
}
export function choosePart(p:Project,actor:string,body:any){
  const d=dependencies(p),brief=p.current.brief,part=body.part
  check(brief&&brief===body.brief&&['facts','analysis'].includes(part),'请重新选择提交稿和分项','part')
  const choice=d.choices[brief]??={brief}
  conflict((choice[part]??null)===body.base_ref,'制片分项已变化')
  const id=body.job_id
  if(id!==null){
    conflict(sourceValid(p,id,brief),'来源不可用，请复核制片稿')
    const r=d.parts[id]
    check((r.intent==='prepare'||r.intent===part)&&r.keys[part==='analysis'?'promotion_analysis':part],'任务范围没有此分项','part')
    choice[part]=id
  }else delete choice[part]
  event(p,actor,'choose',brief,{part,id,previous:body.base_ref})
  return choice
}
export function basisFor(p:Project,task:string):Basis|undefined{
  const brief=p.current.brief
  if(!brief)return
  if(task==='creative'){
    const cast=p.current.characters
    const b:Basis={brief,...p.dependencies?.choices[brief],...(cast?{cast}:{}),roles:p.artifacts[cast]?.basis?.roles??[]}
    if(p.artifacts[brief].data.goal!=='series_promotion'){delete b.facts;delete b.analysis}
    return b
  }
  const step=task==='writer'?1:task==='storyboard'||task==='prop_plan'||task==='prop_reference'?2:task==='video'?3:0
  if(!step)return
  const c=p.confirmations[p.active[step]]??(task==='video'?p.confirmations[p.active[2]]:null)
  const item=p.artifacts[c?.artifact_ref]
  return c?.basis??item?.basis
}
export function sources(b?:Basis){
  return [...new Set([b?.facts,b?.analysis,...b?.roles??[]].filter(Boolean) as string[])]
}
export function validBasis(p:Project,b?:Basis){
  return !b||b.brief===p.current.brief&&sources(b).every(id=>sourceValid(p,id,b.brief))&&
    (b.origin??[]).every(id=>p.jobs[id]?.state==='succeeded'&&!frozen(p.jobs[id].release_id))
}
export function bindArtifact(p:Project,item:any,b:Basis|undefined,job?:any){
  if(b)item.basis=structuredClone(b)
  if(job&&item.basis)item.basis.origin=[...new Set([...item.basis.origin??[],job.id])]
  const bindings:any[]=[]
  function add(ref:string,role:string,extra={}){
    if(!ref)return
    const a=p.assets[ref]
    bindings.push({ref,role,order:bindings.length,sha256:a?.sha256??null,episode:a?.reuse?.episode_id??null,...extra})
  }
  if(item.type==='storyboard')for(const shot of item.data.shots??[]){
    const shot_id=shot.shot_id,targets=item.data.production?.[shot_id]
    for(const id of shot.character_ids??[]){
      add(item.data.references?.[id],'portrait',{shot_id,character_id:id,wardrobe:targets?.wardrobe?.[id]})
    }
    add(item.data.keyframes?.[shot_id],'frame',{shot_id})
    add(targets?.location,'location',{shot_id})
    add(targets?.layout,'layout',{shot_id})
    for(const entry of propBindings(p,targets).entries)add(entry.ref,'prop',{...entry,shot_id})
  }
  if(item.type==='cut')for(const shot of item.data.cut??[])add(shot.video_ref,'picture',{shot_id:shot.shot_id,start:shot.in_ms??0,duration:shot.duration_ms})
  if(item.type==='language')for(const line of item.data.lines??[])add(line.audio_ref,'audio',{line:line.line_id,start:line.audio_start_ms})
  if(item.type==='delivery')add(item.data.file_ref,'delivery')
  item.manifest=register(p,item.ref,{bindings,sources:[...new Set([...bindings.map(a=>a.ref),job?.id,item.independent?null:item.parent_ref,item.upstream,b?.brief,b?.cast,...sources(b),...item.basis?.origin??[]].filter(Boolean))],
    digest:digest(item.data),basis:item.basis,candidate:!!job,
    candidates:item.data?.concepts?.map(c=>contentKey(p,item.ref,c.concept_key,c)),input:job?.plan.input_snapshot?.dependency_digest})
}
