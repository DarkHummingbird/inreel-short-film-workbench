import {reviseBeats,type Edit} from './promo-revision.ts'
import {check,Problem} from './common.ts'

// A return to an earlier action may fall inside a new multi-shot request.
// Resolve the editor's cue against this version only. Never guess a pose from
// another shot in the same room or from a beat that ended inside its group.
export function returnCuts(shots:any[], current:any) {
  const note=String(current.continuity??'')
  if(!note.includes('段回接') && !note.startsWith('本组从'))return []
  const index=shots.findIndex(s=>s.shot_id===current.shot_id)
  if(index<=0)return []
  const tags=String(current.action??'').match(/\[\d+(?:\.\d+)?-\d+(?:\.\d+)?s\]/g)??[]
  const cuts:{segment:number,window?:string,source_id:string,source_end:string}[]=[]
  const blocked=new Set<number>()
  function record(segment:number, source:any) {
    if(segment<1 || segment>Math.max(tags.length,1))return
    if(!source?.end_state || shots.indexOf(source)>=index || cuts.some(c=>c.segment===segment)) {
      blocked.add(segment)
      return
    }
    cuts.push({segment,...(tags.length?{window:tags[segment-1]}:{}),source_id:source.shot_id,source_end:source.end_state})
  }
  for(const [,n,id] of note.matchAll(/第\s*(\d+)\s*段回接\s*([A-Za-z][\w-]*)\s*落幅/g)){
    const sources=shots.filter(s=>s.beat_ids?.includes(id))
    const source=sources.length===1?sources[0]:null
    record(Number(n),source?.beat_ids.at(-1)===id ? source : null)
  }
  // Older drafts sometimes refer to the original shot by a short ID.
  const old=note.match(/^本组从\s*([A-Za-z][\w-]*)\s*的同一(?:手位|动作|姿势|落幅)[^。]*接起/)
  if(old && !cuts.length && !blocked.size){
    const id=old[1]
    const exact=shots.filter(s=>s.shot_id===id)
    const matches=exact.length?exact:shots.filter(s=>s.shot_id.startsWith(id+'_'))
    if(matches.length===1)record(1,matches[0])
  }
  return cuts.filter(c=>!blocked.has(c.segment))
}

// Use the board as the shared source even when videos are prepared concurrently.
export function sceneContext(shots:any[], current:any) {
  const i=shots.findIndex(s=>s.shot_id===current.shot_id)
  const same=(s:any)=>s && (current.scene_group_id && s.scene_group_id
    ? current.scene_group_id===s.scene_group_id : current.scene===s.scene)
  const master=shots.find(same) ?? current
  const returns=returnCuts(shots,current)
  return {
    master_id:master.shot_id, master_camera:master.camera, master_framing:master.framing,
    ...(returns.length ? {return_cuts:returns} : {master_pose:master.start_state,master_continuity:master.continuity}),
    previous_end:same(shots[i-1])?shots[i-1].end_state:null,
    next_start:same(shots[i+1])?shots[i+1].start_state:null
  }
}

// Keep the last reviewed document authoritative outside requested edits.
// A changed duration or duplicated dialogue is still rejected by the ordinary validators.
export function scopedRewrite(base:any,candidate:any,changes:Partial<Edit>[]) {
  if(!base || candidate?.status!=='ok' || !changes?.length) return candidate
  const writing=Array.isArray(base.result.beats)
  const list=writing?'beats':'shots', key=writing?'beat_id':'shot_id'
  const rows=candidate.result?.[list]
  check(Array.isArray(rows),'返工应保留原稿结构',list,422,'text_invalid_revision')
  const wanted=new Set(changes.flatMap(c=>c.target_ids??[c.id]))
  const result={...base.result,[list]:writing && changes.some(c=>c.operation) ? reviseBeats(base.result.beats,rows,changes as Edit[]) : base.result[list].map((old:any)=>{
    if(!wanted.has(old[key])) return old
    const matches=rows.filter(r=>r?.[key]===old[key])
    check(matches.length===1,'请保留原编号并只提交一次 '+old[key],list,422,'text_invalid_revision')
    const next=matches[0]
    return writing ? {...next,...(old.budget_ms!=null?{budget_ms:old.budget_ms}:{})} : {...next,order:old.order,
      duration_ms:old.duration_ms,beat_ids:old.beat_ids,dialogue:old.dialogue}
  })}
  if(writing) {
    for(const field of ['hook','ending']) {
      const row=field==='hook'?base.result.beats[0]:base.result.beats.at(-1)
      if(wanted.has(row.beat_id) && candidate.result[field]) result[field]=candidate.result[field]
    }
  }
  return {...candidate,result}
}

export function promoTiming(beats:any[]) {
  const last=beats.findLastIndex(b=>b.dialogue?.length)
  if(last<0) return []
  const tail=beats.slice(last+1).reduce((n,b)=>n+(b.duration_ms ?? b.budget_ms ?? 0),0)
  const notes:string[]=[]
  const first=beats[0]
  if(first.beat_id && !first.dialogue?.length && /纸|字迹|文件|账单|卡片|银行卡|合同|单据|表格|方案/.test(first.action))
    notes.push(first.beat_id+' 开场涉及文字或卡片。遮住小字，核对反常能否由动作、可见后果或声音独立成立。成立时保留无对白开场。')
  if(tail>5000 && /[？?]$/.test(beats[last].dialogue.at(-1).text?.trim()))
    notes.push((beats[last].beat_id ?? beats[last].shot_id)+' 尾问所在段之后还有 '+tail/1000+' 秒无对白。若反应带来新信息可保留，仅在空等时收紧尾问，把富余时间给前面的反证。')
  return notes
}

// A long take can work. Flag time spent on a single action for the director
// to weigh against actual changes in information, performance and sound.
export function paceWindows(parts:any[]){
  const notes:string[]=[]
  const total=parts.reduce((n,r)=>n+(r.duration_ms??r.budget_ms??0),0)/1000
  if(!total || parts.some(r=>!(r.duration_ms??r.budget_ms)))return notes
  for(const part of parts){
    const id=part.shot_id??part.beat_id
    const ranges=[...String(part.action).matchAll(/\[([\d.]+)-([\d.]+)s\]([^[]*)/gu)]
    if(!ranges.length){
      const sec=(part.duration_ms??part.budget_ms)/1000
      if(sec>=8&&sec/total>=0.15)notes.push(id+' 占全片 '+Math.round(100*sec/total)+'%（'+sec+'秒），核对动作中段是否有新的信息、关系或情绪变化。')
      continue
    }
    let start=0,prev=-1
    for(const [index,[,a,b,action]] of ranges.entries()){
      if(Number(a)!==prev||!/^\s*延续/.test(action))start=Number(a)
      prev=Number(b)
      const next=ranges[index+1]
      if(next&&Number(next[1])===prev&&/^\s*延续/.test(next[3]))continue
      const span=prev-start
      if(span>=8 && (span/total>=0.15||span>=12))
        notes.push(id+' 组内 '+start+'–'+prev+' 秒连续 '+span+' 秒，核对观众获得的新信息及最后一次变化时点。若重复，保留组长，重排组内节拍。')
    }
  }
  return notes
}

// This is the model-facing contract only. Stored boards still use the
// canonical timeline and line objects required by review, editing and video.
export function groupedSchema(source:any){
  const schema=structuredClone(source)
  // A successful response has no required diagnostic payload. Failure and
  // needs_input responses must still explain why there is no draft.
  schema.required=schema.required.filter(k=>k!=='issues')
  schema.allOf[0].else.required=['issues']
  const root=schema.properties.result.anyOf[0]
  const row=root.properties.shots.items
  const omit=(obj:any,keys:string[])=>{
    obj.required=obj.required.filter(k=>!keys.includes(k))
    for(const key of keys)delete obj.properties[key]
  }
  omit(root,['total_duration_ms'])
  omit(row,['order','dialogue','action','duration_ms'])
  row.required=row.required.filter(k=>k!=='scene_group_id')
  row.required.push('segments')
  // The provider can enforce the same row shape everywhere. No optional
  // first cut, no second clock for the model to reconcile with the last cut.
  row.properties.segments={type:'array',minItems:1,items:{type:'object',additionalProperties:false,
    required:['description','end_s','transition','line_ids'],properties:{
      end_s:{type:'number',exclusiveMinimum:0,maximum:45,multipleOf:0.1},
      transition:{enum:['起幅','切镜','延续']},
      description:{type:'string',minLength:1},
      line_ids:{type:'array',uniqueItems:true,items:{type:'string',minLength:1}}
    }}}
  return schema
}

export function compileSegments(parts:any[],duration:number,id:string,order:string[]=[]){
  const fail=(valid:boolean,message:string)=>check(valid,id+' '+message,'shots',422,'text_invalid_revision')
  fail(Array.isArray(parts)&&parts.length>0,'segments 至少包含一段声画')
  fail(Number.isInteger(duration/1000)&&duration>=2000&&duration<=45000,'组尾 end_s 必须为 2 至 45 整秒')
  const cues:string[]=[]
  let start=0
  const action=parts.map((part,i)=>{
    const last=i===parts.length-1
    const end=last?duration/1000:part?.end_s
    if(last&&part?.end_s!=null)fail(part.end_s===end,
      '末段结束时间与组长不符。保留中间切点，补足至 '+end+' 秒的承接声画，末段 end_s 填 '+end)
    const mode=i===0?'起幅':part?.transition
    fail(Number.isFinite(end)&&Number.isInteger(end*10)&&end>start&&(last||end<duration/1000),
      '第 '+(i+1)+' 段 end_s '+(Object.hasOwn(part??{},'end_s')?'收到 '+JSON.stringify(end):'缺失')+
      '，须晚于 '+start+' 秒并早于组尾 '+duration/1000+' 秒，最多一位小数')
    fail(i===0||['切镜','延续'].includes(mode),'第 '+(i+1)+' 段需指定切镜或延续')
    const text=part?.description
    fail(typeof text==='string'&&!!text.trim()&&!/\[\d+(?:\.\d+)?-/.test(text),'逐段写清动作、反应或声音，无需手写时间标签')
    const lines=part.line_ids??[]
    fail(Array.isArray(lines)&&lines.every(v=>typeof v==='string'&&v.trim())&&new Set([...cues,...lines]).size===cues.length+lines.length,
      'line_ids 必须是未重复的起声编号数组')
    const sorted=[...lines].sort((a,b)=>order.indexOf(a)-order.indexOf(b))
    cues.push(...sorted)
    const row='['+start+'-'+end+'s] '+mode+' '+text.trim()+(lines.length?'（'+sorted.join('、')+'）':'')
    start=end
    return row
  }).join('\n')
  return {action,cues}
}

// A director may change staging inside a confirmed video group. The server
// keeps its dialogue, duration, source IDs and envelope in the parent draft.
const stageFields=['purpose','character_ids','scene','scene_group_id','framing','camera','start_state','action','end_state','continuity']
export function boardRepairTargets(rows:any[]){
  return rows.map(r=>({shot_id:r.shot_id,from_s:0,to_s:r.duration_ms/1000,
    required_cues:r.dialogue.map(l=>l.line_id),editable:[...stageFields.filter(k=>k!=='action'),'segments']}))
}
export function mergeBoardPatches(base:any,targets:Set<string>,reply:any){
  const requirePatch=(ok:boolean,message:string)=>check(ok,message,'shots',422,'text_invalid_revision')
  const patches=reply?.patches
  requirePatch(Array.isArray(patches)&&Object.keys(reply).length===1&&patches.length===targets.size,
    '只交 patches。每个目标各一条，不重发整份分镜。')
  const draft=structuredClone(base)
  const remaining=new Set(targets)
  for(const patch of patches){
    const id=patch?.shot_id
    const row=draft.result.shots.find(r=>r.shot_id===id)
    requirePatch(!!row&&remaining.delete(id),'镜头编号缺失、越界或重复。仅可修改 '+[...targets].join('、'))
    let fields=patch
    if(Object.hasOwn(patch,'segments')){
      requirePatch(!Object.hasOwn(patch,'action'),id+' 不要同时提交 action 与 segments')
      const {segments,...other}=patch
      const required=row.dialogue.map(l=>l.line_id)
      // A single shot can carry several cue references. Order simultaneous
      // references by the production dialogue, never move one across a cut.
      const {action,cues}=compileSegments(segments,row.duration_ms,id,required)
      requirePatch(cues.length===required.length&&cues.every((c,i)=>required[i]===c),
        id+' 只标本组仍有效的起声编号，按制作版顺序 '+JSON.stringify(required))
      fields={...other,action}
    }
    const keys=Object.keys(fields).filter(k=>k!=='shot_id')
    requirePatch(keys.length>0&&keys.every(k=>stageFields.includes(k)),id+' 仅提交改动的声画字段。禁止改对白、时间或来源。')
    for(const key of keys)row[key]=fields[key]
  }
  return draft
}

// Keep valid sibling edits when a multi-group answer omits or malforms one
// patch. This partial draft is only for the next repair, never for publishing.
export class IncompleteBoard extends Problem {
  constructor(public draft:any,public faults:{field:string,actual:any,expected:string}[]){
    super(422,'text_invalid_revision',faults.map(f=>f.expected).join('；'),'shots')
  }
}
export function mergeBoardBatch(base:any,targets:Set<string>,reply:any){
  if(!Array.isArray(reply?.patches)||Object.keys(reply).length!==1||
      reply.patches.some(p=>!targets.has(p?.shot_id)))return mergeBoardPatches(base,targets,reply)
  let draft=base
  const faults=[]
  for(const id of targets){
    const patches=reply.patches.filter(p=>p.shot_id===id)
    try{
      draft=mergeBoardPatches(draft,new Set([id]),{patches})
    }catch(e){
      if(!(e instanceof Problem)||e.code!=='text_invalid_revision')throw e
      const index=base.result.shots.findIndex(s=>s.shot_id===id)
      faults.push({field:'shots/'+index+'/action',actual:id,expected:id+' '+e.message})
    }
  }
  if(faults.length)throw new IncompleteBoard(draft,faults)
  return draft
}
