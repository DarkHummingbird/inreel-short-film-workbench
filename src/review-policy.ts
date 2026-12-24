import {checkFragment} from './rule-fragments.ts'
import {readFileSync} from 'node:fs'
import {canonical,hash} from './common.ts'

export const reviewMethods=['facts','story','board','art','video','recheck'].map(key=>{
  const source='contracts/skill-sources/review/'+key+'.md'
  const instruction=readFileSync(new URL('../'+source,import.meta.url),'utf8').trim()
  return {key,id:'review-'+key,title:instruction.split('\n')[0],source,instruction,version:key==='facts'?'1.1.0':'1.3.0',fingerprint:hash(instruction)}
})
export const reviewPolicyVersion=hash(canonical(['repair-v3',reviewMethods]))
export function reviewGuide(type:string,recheck=false){
  const keys=type==='brief_preparation'?['facts']:['creative','script'].includes(type)?['facts','story']:
    type==='storyboard'?['board']:type==='video_prompt'?['video']:['art']
  if(recheck)keys.push('recheck')
  return keys.map(key=>checkFragment(reviewMethods.find(m=>m.key===key)?.instruction,'review-'+key)).join('\n')
}

function stablePath(root:any,path:string){
  let node=root
  return path.split('/').map(key=>{
    if(!key)return ''
    const array=Array.isArray(node)
    node=node?.[key.replaceAll('~1','/').replaceAll('~0','~')]
    if(!array)return key
    return node?.line_id??node?.shot_id??node?.beat_id??node?.character_id??node?.concept_key??node?.asset_ref??node?.id??key
  }).join('/')
}

const attributes:[string,RegExp][]=[
  ['color',/颜色|色彩|色调|配色/],['eyewear',/眼镜|镜框|目镜|镜架/],['jacket',/夹克|外套/],
  ['identity',/人物身份|角色身份|认错人|人物错位/],['speaker',/说话人|发言者|说话者/],
  ['gaze',/视线|目光/],['framing',/景别|构图/],['lip_sync',/口型|嘴部同步/],['timing',/时长|超时/],
]
export function tickets(issues:any[],task:string,target?:any,context:any={}){
  const items=issues.map((issue,index)=>{
    const evidence=issue.evidence??[]
    const paths=[...new Set<string>(evidence.filter(e=>e.source==='target').map(e=>e.path))].sort()
    const priority=issue.severity==='suggestion'?'P3':issue.category==='compliance'?'P0':
      issue.source_rule||issue.interpretation||issue.priority==='P1'?'P1':'P2'
    const original=issue.original??issue
    const refs=evidence.filter(e=>e.source!=='target').map(e=>e.source+':'+stablePath(context.documents?.[e.source],e.path)).sort()
    const route=context.routes?.[index]
    const sources=route?.sources??[]
    const stable=sources.length?sources.map(s=>[s.group,s.line_id,s.ref,
      s.ref?'/video_references/role':s.line_id?s.path.replace(/\/lines\/\d+/,'/lines'):stablePath(target,s.path)].join('|')).sort()
      :paths.map(path=>stablePath(target,path)).sort()
    const quotes=evidence.map(e=>e.quote??'').sort()
    const classify=(value:string)=>attributes.filter(([,pattern])=>pattern.test(value)).map(([name])=>name)
    const named=classify(original.message??''),mentioned=classify(quotes.join(' '))
    const attribute=named.length?named.join('+'):mentioned.length===1?mentioned[0]:'unknown'
    const windows=[...new Set([...sources.map(s=>s.window).filter(Boolean),...quotes.flatMap(q=>q.match(/\[[\d.]+-[\d.]+s\]/g)??[])])].sort()
    const entity=original.entity_id??original.prop_id??original.character_id??original.entity??(/鞋|靴/.test(original.message)?'footwear':/衬衫|衬衣|上衣|衣服/.test(original.message)?'shirt':/皮包|手提包/.test(original.message)?'bag':/围巾/.test(original.message)?'scarf':null)
    const anchors=[...new Set([...stable,...refs,...windows])].filter(Boolean)
    const missing=!anchors.length&&!entity&&!issue.source_rule
    const uncertain=missing||attribute==='unknown'&&!issue.source_rule
    const key=[entity,context.family??task,task,issue.category,issue.source_rule,[...new Set(stable)],attribute,windows,
      [...(issue.rule_ids??[])].sort(),issue.interpretation,[...new Set(refs)],uncertain?quotes:null]
    const id=hash(canonical(key)).slice(0,16)
    const basis=evidence.map(e=>({source:e.source,path:e.path,verified:!e.unverified}))
    return {id,root_id:id,anchors,needs_disambiguation:missing,occurrence_id:hash(canonical([context.round??context.attempt,index,id,original])).slice(0,20),entity,priority,task,paths,basis,problem:original.original_message??original.message,acceptance:issue.suggestion,attribute,windows,uncertain,
      reported:original.reported??{priority:original.priority,severity:original.severity},
      adjustment:issue.adjustment??(issue.resolution==='covered_in_handoff'?'已核实由必保清单传递':
        original.reported?.priority==='P3'&&original.reported.severity==='review'&&priority==='P3'?'原报 P3，仅作建议':
        ({P0:'合规规则',P1:'事实或因果约束',P2:'制作可行性',P3:'创作建议'})[priority]),
      ...(route?{route}:{})}
  })
  // Two indistinguishable observations in one response are not proof of
  // recurrence. Keep the records separate and request disambiguation.
  const counts=new Map<string,number>()
  for(const item of items)if(item.uncertain)counts.set(item.id,1+(counts.get(item.id)??0))
  return items.map((item,index)=>{
    if(!item.needs_disambiguation&&(counts.get(item.id)??0)<2)return item
    return {...item,id:item.id+'-'+item.occurrence_id,ambiguous:true,needs_disambiguation:true,...(item.route?{route:{...item.route,owner:'human',
      reason:'同字段多条未知属性无法区分，请核对证据',writable:[]}}:{})}
  })
}
export function recordOccurrences(seen:Map<string,number>,keys:string[],closed=new Set<string>()){
  const active=new Set(keys)
  for(const key of seen.keys())if(!active.has(key)){seen.delete(key);closed.add(key)}
  for(const key of active)seen.set(key,1+(seen.get(key)??0))
  return Math.max(0,...seen.values())
}
export function score(items:any[]){
  return ['P0','P1','P2'].map(level=>items.filter(i=>i.priority===level).length)
}
export function better(next:number[],prior:number[]){
  const i=next.findIndex((n,i)=>n!==prior[i])
  return i>=0&&next[i]<prior[i]
}
export function localEdits(task:string,base:any,items:any[]){
  if(!['writer','storyboard'].includes(task)||!items.length)return []
  const writing=task==='writer',list=writing?'beats':'shots',key=writing?'beat_id':'shot_id'
  const changes=[]
  for(const item of items){
    const targets=new Set<string>()
    if(!item.paths.length||item.priority==='P0')return []
    for(const path of item.paths){
      const [,field,index,part]=path.split('/')
      if(field!==list || !['action','emotion','sound','reveal','framing','camera','continuity','start_state','end_state',...(writing?['dialogue']:[])].includes(part))return []
      const id=base?.result?.[list]?.[index]?.[key]
      if(!id)return []
      targets.add(id)
    }
    // Evidence spanning rows still represents one test. Fan out only at write time.
    const target_ids=[...targets]
    if(!changes.some(c=>c.change===item.acceptance && canonical(c.target_ids)===canonical(target_ids)))
      changes.push({id:target_ids[0],operation:'content',target_ids,change:item.acceptance})
  }
  return changes
}

export function lineWindows(shots:any[]){
  return shots.flatMap(shot=>{
      const lines=shot.dialogue??[]
      const ranges=[...String(shot.action).matchAll(/\[([\d.]+)-([\d.]+)s\]([^\[]*)/gu)]
      return lines.flatMap(line=>{
        const matches=ranges.filter(m=>m[3].split(/[^A-Za-z0-9_-]+/).includes(line.line_id)||m[3].includes(line.text))
        if(matches.length!==1)return []
        const start=Number(matches[0][1])
        return [{shot_id:shot.shot_id,line_id:line.line_id,start_s:start,remaining_s:shot.duration_ms/1000-start,
          chars:[...line.text].filter(c=>/[\p{L}\p{N}]/u.test(c)).length}]
      })
    })
}

// Compare the submitted text, including model-specific compilation. The old
// excerpt is context only and never receives a current evidence ID.
export function repairComparison(scope:any[],before:any,after:any){
  const read=(root:any,path:string)=>path.slice(1).split('/').reduce((v,k)=>v?.[k.replace(/~1/g,'/').replace(/~0/g,'~')],root)
  return scope.flatMap(item=>(item.paths??[]).flatMap((path:string)=>{
    const old=read(before,path),current=read(after,path)
    if(typeof old!=='string'||typeof current!=='string')return []
    if(old===current)return [{id:item.id,path,changed:false}]
    let start=0,end=0
    while(start<Math.min(old.length,current.length)&&old[start]===current[start])start++
    while(end<Math.min(old.length,current.length)-start&&old.at(-1-end)===current.at(-1-end))end++
    const excerpt=(text:string)=>text.slice(Math.max(0,start-100),text.length-end+100).slice(0,750)
    return [{id:item.id,path,changed:true,previous:excerpt(old),current:excerpt(current)}]
  })).slice(0,12)
}
