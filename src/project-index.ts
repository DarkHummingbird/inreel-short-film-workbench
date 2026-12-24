import {auditHistory,reverseIndex} from './dependency-impact.ts'
import {canonical,hash} from './common.ts'
import type {Project} from './store.ts'
import type {DatabaseSync} from 'node:sqlite'
import {propBindings} from './prop-bindings.ts'

type Status='confirmed'|'missing'|'orphan'
type RecordRow={kind:string,source:string,ref:string|null,status:Status,reason?:string}
const digest=(value:unknown)=>hash(canonical(JSON.parse(JSON.stringify(value))))

// This is a rebuildable inventory. It never fills an absent historical digest
// using the current file, or uses a matching filename to attest an old job.
export function projectIndex(p:Project){
  const rows:RecordRow[]=[]
  const artifacts=p.artifacts??{},assets=p.assets??{},confirmations=p.confirmations??{}
  const inspect=(kind:string,source:string,ref:string,table:any)=>{
    const found=!!ref&&Object.hasOwn(table,ref)
    rows.push({kind,source,ref:ref??null,status:!ref?'missing':found?'confirmed':'orphan',
      ...(!ref?{reason:'missing_ref'}:!found?{reason:'unresolved_ref'}:{})})
  }
  const missing=(kind:string,source:string,reason:string)=>rows.push({kind,source,ref:null,status:'missing',reason})
  for(const [slot,ref] of Object.entries(p.current??{}))inspect('current',slot,ref,artifacts)
  for(const [slot,ref] of Object.entries(p.active??{}))inspect('active',slot,ref,confirmations)
  for(const [ref,item] of Object.entries(confirmations)){
    inspect('approval',ref,item.artifact_ref,artifacts)
    if(item.upstream)inspect('approval_parent',ref,item.upstream,item.step===1?artifacts:confirmations)
    if(item.step===5&&!item.delivery_manifest?.dependencies)missing('manifest',ref,'language_proof')
    for(const key of ['file_ref','preview_ref'])if(item[key])inspect(key,ref,item[key],assets)
  }
  for(const [ref,item] of Object.entries(artifacts)){
    const data=item.data??{}
    if(item.upstream)inspect('parent',ref,item.upstream,Object.hasOwn(artifacts,item.upstream)?artifacts:confirmations)
    for(const key of ['file_ref','preview_ref','source_ref'])if(data[key])inspect(key,ref,data[key],assets)
    for(const line of data.lines??[])if(line.audio_ref)inspect('audio',ref,line.audio_ref,assets)
    for(const cut of data.cut??[])inspect('video',ref,cut.video_ref,assets)
    if(item.type!=='storyboard')continue
    for(const key of ['keyframes','references'])for(const id of Object.values(data[key]??{}))inspect(key,ref,id as string,assets)
    for(const [shot,binding] of Object.entries<any>(data.production??{})){
      const source=ref+'/'+shot
      for(const key of ['location','layout'])if(binding[key])inspect(key,source,binding[key],assets)
      for(const row of propBindings(p,binding).entries)inspect('prop',source,row.ref as string,assets)
      for(const wardrobe of Object.values(binding.wardrobe??{}))inspect('wardrobe',source,wardrobe as string,p.wardrobes??{})
    }
  }
  for(const [ref,a] of Object.entries(assets)){
    const reason=!a.sha256?'asset_digest':!a.file&&a.kind!=='script'?'asset_file':null
    rows.push({kind:'asset',source:ref,ref,status:reason?'missing':'confirmed',...(reason?{reason}:{})})
    if(a.reuse&&(!a.reuse.episode_id||!a.reuse.version))missing('reuse',ref,'reuse_source')
    if(a.job_id)inspect('origin_job',ref,a.job_id,p.jobs??{})
  }
  for(const [lang,choices] of Object.entries({...p.localized_selected,'zh-CN':p.selected??{}}))
    for(const [shot,ref] of Object.entries(choices))inspect('selection',lang+'/'+shot,ref,assets)
  for(const [id,job] of Object.entries(p.jobs??{})){
    if(!job.rule_manifest?.task_spec)missing('task',id,'rule_snapshot')
    if(!job.plan?.input_snapshot?.dependency_digest)missing('task',id,'input_snapshot')
    if(job.revision_applied&&!job.plan?.revision?.preference)missing('preference',id,'inheritance')
    if(job.result?.asset_ref)inspect('result',id,job.result.asset_ref,assets)
  }
  const counts={confirmed:0,missing:0,orphan:0}
  for(const row of rows)counts[row.status]++
  return {version:1,project:p.id,counts,rows,
    dependencies:{version:1,reverse:reverseIndex(p),jobs:auditHistory(p)},
    business:digest([p.current,p.artifacts,p.active,p.confirmations,p.assets,p.languages,p.selected,p.localized_selected,p.preference_events])}
}

// Existing project JSON remains authoritative. One side table per database,
// replaced atomically and discarded on version mismatch.
export function writeProjectIndex(db:DatabaseSync,p:Project,state:string){
  db.exec('CREATE TABLE IF NOT EXISTS project_reference_index (id TEXT PRIMARY KEY, version INTEGER, digest TEXT, payload TEXT)')
  const digest=hash(state)
  const prior=db.prepare('SELECT digest FROM project_reference_index WHERE id=? AND version=1').get(p.id)
  if(prior?.digest===digest)return 0
  const data=projectIndex(p)
  db.prepare('INSERT OR REPLACE INTO project_reference_index VALUES (?,?,?,?)').run(p.id,data.version,digest,JSON.stringify(data))
  return 1
}
export function readProjectIndex(db:DatabaseSync,p:Project){
  if(process.env.INREEL_PROJECT_INDEX==='1'&&db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_reference_index'").get()){
    const row=db.prepare('SELECT payload FROM project_reference_index WHERE id=? AND digest=? AND version=1').get(p.id,hash(JSON.stringify(p)))
    if(row){
      const index=JSON.parse(String(row.payload))
      if(index.dependencies?.version===1)return index as ReturnType<typeof projectIndex>
    }
  }
  return projectIndex(p)
}
