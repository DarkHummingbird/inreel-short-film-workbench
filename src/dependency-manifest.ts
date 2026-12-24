import {canonical,hash} from './common.ts'
import {sources} from './producer-parts.ts'
import type {Project} from './store.ts'
export function manifest(p:Project,plan:any,body:any){
  const {task,input,context,line,shot_id,character_id,basis}=plan
  const all=task==='prop_plan'
  const group=input?.scene_context?.shot_ids??input?.layout_context?.shots?.map((s:any)=>s.shot_id)
  const target=all?{type:'board',ref:context.board}:line?{type:'line',ref:line.line_id,start:line.start_ms,end:line.end_ms}:
    group?{type:'group',refs:group}:shot_id?{type:'shot',ref:shot_id}:character_id?{type:'character',ref:character_id}:
    body.asset_ref?{type:'asset',ref:body.asset_ref}:{type:'document'}
  const refs:any[]=[]
  function walk(v:any,path:string){
    if(typeof v==='string'&&Object.hasOwn(p.assets,v))refs.push({path,ref:v,digest:p.assets[v].sha256??null})
    else if(v&&typeof v==='object')for(const [k,a] of Object.entries(v))walk(a,path+'/'+k)
  }
  walk({input,cut:plan.cut,line:plan.line,production:plan.production,video:plan.video_references,delivery:plan.delivery_manifest},'')
  const timeline=(plan.delivery_manifest?.cut??plan.cut)?.map((s:any,index:number)=>({index,shot:s.shot_id,ref:s.video_ref,start:s.start_ms,
    in_ms:s.in_ms??0,duration_ms:s.duration_ms,digest:p.assets[s.video_ref]?.sha256??null}))
  const reads:Record<string,string[]>={}
  if(context.brief)reads[context.brief]=Object.keys(input?.brief??input?.story_facts??{})
  if(context.brief&&(input?.story_facts||input?.raw_brief||input?.source_script||plan.constraint_manifest?.ids?.length))reads[context.brief]=[...new Set([...reads[context.brief],'requirements','raw','source_script'])]
  if(context.characters)reads[context.characters]=['character_id','name','description','goal']
  if(basis?.facts)reads[basis.facts]=['facts']
  if(basis?.analysis)reads[basis.analysis]=[...reads[basis.analysis]??[],'promotion_analysis']
  if(context.board)reads[context.board]=all?['shots','director_cut','director_staging']:['shots','production','references','keyframes']
  for(const [k,v] of Object.entries(reads))if(!v.length)delete reads[k]
  return {version:1,target,reads,timeline,basis,prop_source:plan.prop_source,sources:[...new Set([...Object.values(context),...sources(basis),...basis?.origin??[],...refs.map(r=>r.ref)].filter(Boolean))],
    fields:[...Object.keys(input??{}),...(plan.cut?['cut']:[]),...(plan.line?['line']:[])],refs,input:hash(canonical(JSON.parse(JSON.stringify(input??null)))),
    constraints:plan.constraint_manifest?'explicit':basis?.facts?'inherited':body.use_facts===false?'excluded':basis?'missing':'na'}
}
