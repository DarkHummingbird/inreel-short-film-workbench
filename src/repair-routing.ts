import {caseAdvice} from './agent-cases.ts'
import {canonical} from './common.ts'
import type {SheetSpan} from './shot-timeline.ts'

type Source={path:string,field:string,start:number,end:number,group?:string,window?:string,shot?:string,line_id?:string,locked?:boolean,ref?:string}
type Mapping={target:any,spans:Source[],value?:string}
// The in-memory key is the exact result used by the compiler. Clones
// (including old jobs) need an explicit, verified ledger to regain cell scope.
export const compiledSheets=new WeakMap<object,SheetSpan[]>()

// Keep the ledger outside both model schemas. Never infer a sheet cell by
// splitting legacy text on punctuation that could also occur in the content.
export function repairSources(plan:any,result:any,target:any,sheet=compiledSheets.get(result)):Mapping{
  const spans:Source[]=[]
  const prompt=target?.prompt
  if(plan.task==='text_revision')return {target,spans,value:result?.value}
  if(typeof prompt!=='string')return {target,spans}
  const body=result?.video_prompt
  const group=plan.input?.approved_shot?.shot_id??plan.shot_id
  if(typeof body==='string'&&prompt.startsWith(body)){
    if(sheet)for(const span of sheet)spans.push({...span,field:'/prompt'})
    else if(!body.includes('【镜头'))spans.push({path:'/video_prompt',field:'/prompt',start:0,end:body.length,group})
    let offset=body.length+'\n素材用途：'.length
    let mapped=prompt.startsWith('\n素材用途：',body.length)
    for(const [i,r] of (plan.video_references??[]).entries()){
      const source={path:'/video_references/'+i+'/role',group,ref:r.ref,locked:true}
      if(target.references?.[i]?.role===r.role)
        spans.push({...source,field:'/references/'+i+'/role',start:0,end:r.role.length})
      const label='图'+(i+1)+'为'
      mapped=mapped&&prompt.startsWith(label+r.role,offset)
      if(mapped)spans.push({...source,field:'/prompt',start:offset,end:offset+label.length+r.role.length})
      offset+=label.length+r.role.length+1
    }
  }
  for(const key of ['image_prompt','composition']){
    if(!result?.[key])continue
    for(const line of result[key].split('\n').map(s=>s.trim()).filter(Boolean)){
      const start=prompt.indexOf(line)
      if(start>=0&&start===prompt.lastIndexOf(line))spans.push({field:'/prompt',path:'/'+key,start,end:start+line.length,group})
    }
  }
  return {target,spans}
}
const escapeKey=(s:string)=>s.replaceAll('~','~0').replaceAll('/','~1')
function read(root:any,path:string){
  return path.slice(1).split('/').reduce((v,k)=>v?.[k.replaceAll('~1','/').replaceAll('~0','~')],root)
}
export function routeRepair(plan:any,issue:any,map:Mapping){
  const origin=issue.evidence?.find(e=>!e.unverified&&e.source!=='target'&&e.source&&e.path)
  const upstream=origin&&['creative','writer','storyboard'].includes(plan.task)&&
    (origin.path.includes('/promotion_analysis/')?'analysis':origin.path.includes('/characters/')?'characters':null)
  if(upstream)return {owner:upstream,reason:'核对来源版本，不在当前候选中修改上游',writable:[],sources:[]}
  const route=resolveRepair(plan,issue,map)
  const advisory=caseAdvice(plan.task,route.owner,route.sources.map(s=>s.path))
  return advisory?{...route,advisory}:route
}
function resolveRepair(plan:any,issue:any,map:Mapping){
  const {target,spans}=map
  const sources:Source[]=[]
  const handoff=(owner:string,reason:string)=>({owner,reason,writable:[] as string[],sources})
  const unknown=()=>handoff('human','证据缺失、跨字段或无法唯一定位，需核对原始依据')
  const task=plan.task
  const shot=plan.input?.approved_shot
  const revision=task==='text_revision'
  for(const e of issue.evidence??[]){
    if(e.unverified)return unknown()
    if(e.source!=='target')continue
    const text=read(target,e.path)
    if(text==null)return unknown()
    if(revision){
      const path=plan.revision?.target?.path
      const address=Array.isArray(path)?'/'+path.join('/'):path
      if(e.path!==address&&!(e.path==='/prompt'&&e.quote&&map.value?.includes(e.quote)&&text.indexOf(e.quote)===text.lastIndexOf(e.quote)))return unknown()
      sources.push({path:'/value',field:e.path,start:0,end:String(text).length})
    }else if(e.path==='/editor_prompt'&&task==='keyframe'){
      sources.push({path:'/image_prompt',field:e.path,start:0,end:text.length})
    }else if(e.path==='/prompt'||e.path.startsWith('/references/')){
      if(!e.quote||typeof text!=='string'||e.implicit&&text!==e.quote)return unknown()
      const start=text.indexOf(e.quote)
      if(start<0||start!==text.lastIndexOf(e.quote))return unknown()
      const end=start+e.quote.length
      const matches=spans.filter(s=>s.field===e.path&&s.start<end&&s.end>start)
      if(matches.length!==1||start<matches[0].start||end>matches[0].end)return unknown()
      sources.push(matches[0])
    }else{
      if(typeof target.prompt==='string'&&target.model)return unknown()
      if(typeof text==='object'||!e.path.startsWith('/')||/\/(?:\w+_id|order|duration_ms|budget_ms|beat_ids|character_ids|audio_source)(\/|$)/.test(e.path))return unknown()
      if(task==='storyboard'&&e.path.includes('/dialogue/'))return handoff('storyboard_director','分镜无权改动已确认对白')
      sources.push({path:e.path,field:e.path,start:0,end:String(text).length})
    }
  }
  if(!sources.length)return unknown()
  if(sources.some(s=>s.path.startsWith('/video_references/')))return handoff('binding','素材标签来自绑定或导入，请核对引用及用途')
  const camera=sources.some(s=>/\/(composition|size|angle|movement)$/.test(s.path))
  if(camera&&(shot?.camera_locked||/锁定机位|机位锁定|不得改变机位|不可调整机位/.test([shot?.camera,shot?.framing,shot?.action].join(' '))))
    return handoff('storyboard_director','机位已锁定，需分镜与编导确认构图')
  if(sources.some(s=>s.locked))return handoff('storyboard_director','已确认对白或固定说明不可改写')
  const owner=task==='video'?'vfx':spans.length||plan.agent==='art'?'art':task
  return {owner,reason:'仅修改已核实的原字段',sources,writable:[...new Set(sources.map(s=>s.path))]}
}

export function fieldDiff(before:any,after:any,path=''):string[]{
  if(before===after)return []
  if(before&&after&&typeof before==='object'&&typeof after==='object'&&Array.isArray(before)===Array.isArray(after))
    return [...new Set([...Object.keys(before),...Object.keys(after)])].flatMap(k=>fieldDiff(before[k],after[k],path+'/'+escapeKey(k)))
  return [path]
}
// Compare template, locks and actual values separately. Length changes in
// one cell must not appear as changes in every later cell.
export function editableResult(candidate:any){
  const result=candidate.result
  if(!result)return {value:candidate.value}
  const spans=compiledSheets.get(result)
  if(!spans)return result
  const cells:any={shots:[],lines:[]}
  let offset=0,template=''
  for(const s of [...spans].sort((a,b)=>a.start-b.start)){
    template+=result.video_prompt.slice(offset,s.start)+'{'+s.path+'}'
    const [, ,key,i,field]=s.path.split('/')
    const value=result.video_prompt.slice(s.start,s.end)
    if(field)(cells[key][i]??={})[field]=value
    else cells[key]=value
    offset=s.end
  }
  cells.template=template+result.video_prompt.slice(offset)
  return {...result,video_prompt:cells}
}
export function selectCandidate(base:any[],next:any[],outside:string[]=[],closed=new Set<string>()){
  const active=(items:any[])=>new Set(items.filter(i=>i.priority!=='P3').map(i=>i.id))
  const old=active(base),current=active(next)
  const resolved=[...old].filter(id=>!current.has(id)),introduced=[...current].filter(id=>!old.has(id))
  const decision=(reason:string,take=false,human=false)=>({reason,take,human,resolved,introduced,outside})
  if(outside.length)return decision('scope',false,true)
  if(next.some(i=>i.priority<='P1'&&!base.some(b=>b.id===i.id&&b.priority<=i.priority)))return decision('hard_regression',false,true)
  if(introduced.some(id=>closed.has(id)))return decision('reopened',false,true)
  if(introduced.length)return decision(resolved.length?'tradeoff':'regression',false,true)
  if(resolved.length)return decision('resolved',true)
  const count=(items:any[])=>new Set(items.filter(i=>i.priority==='P3').map(i=>i.id)).size
  return count(next)<count(base)?decision('suggestions',true):decision('tie')
}

export function fieldSummary(base:any,next:any,allowed:string[]){
  const old=editableResult(base),current=editableResult(next)
  const size=(value:any)=>typeof value==='string'?[...value].length:null
  return [...new Set(allowed)].map(path=>{
    const before=read(old,path),after=read(current,path)
    return {path,changed:canonical(before)!==canonical(after),before:size(before),after:size(after)}
  })
}
