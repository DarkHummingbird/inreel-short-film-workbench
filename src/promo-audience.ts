import {readFileSync} from 'node:fs'
import {check,clean} from './common.ts'
import type {Edit} from './promo-revision.ts'

export const firstViewPrompt=readFileSync(new URL('../contracts/skill-sources/promotion/first-view.md',import.meta.url),'utf8')
export const dimensions={
  opening:'前三秒吸引力',promise:'核心卖点',conflict:'冲突与人物立场',emotion:'情绪变化',
  pace:'信息密度与结尾留白',performance:'动作与对白可演性',curiosity:'追剧理由',
}
export const qualitySchema={type:'object',additionalProperties:false,required:Object.keys(dimensions),
  properties:Object.fromEntries(Object.keys(dimensions).map(k=>[k,{type:'object',additionalProperties:false,
    required:['id','decision','reason'],properties:{id:{type:'string',minLength:1},
    decision:{enum:['keep','revise','upstream']},reason:{type:'string',minLength:1,maxLength:320}}}]))}

// The time label gives a window for the onset, not a time for every word.
// Compiled suffixes win over a line ID mentioned in a description.
export function openingEvidence(row:any,startMs:number) {
  const marks=[...String(row.action??'').matchAll(/\[(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)s\]([^[]*)/g)]
  if(!marks.length)return
  const cues:string[]=[],before:string[]=[],crossing:string[]=[],later:string[]=[]
  const first=new Map<string,number>()
  for(const [i,m] of marks.entries()){
    const ids=m[3].trim().match(/（([^（）]+)）$/)?.[1].split('、')??[]
    for(const id of ids)if(!first.has(id))first.set(id,i)
    const begin=startMs+Number(m[1])*1000,end=startMs+Number(m[2])*1000
    if(begin>=3000)continue
    if(end<=3000)cues.push(m[0].trim())
    else {
      const start=i===0 && row.start_state ? row.start_state :
        m[3].trim().split(/[，。！？\n]/,1)[0].replace(/（[^（）]*）$/,'')
      cues.push('跨过第3秒，仅参考起始状态，后续待核对。'+start)
    }
  }
  for(const line of row.dialogue??[]){
    if(!line.line_id)continue
    const i=first.get(line.line_id)??marks.findIndex(m=>m[3].split(/[^\w-]+/).includes(line.line_id))
    if(i<0)continue
    const [_,a,b]=marks[i]
    const bucket=startMs+Number(a)*1000>=3000?later:startMs+Number(b)*1000>3000?crossing:before
    bucket.push(line.line_id)
  }
  return {cues,before,crossing,later}
}

// Construct a new payload by allowlist. No names, brief, summaries, notes or review history.
export function audienceInput(material:any){
  let start=0
  const speakers=new Map<string,number>()
  const source=material.beats??material.shots
  const timed=source.every(row=>(row.duration_ms??row.budget_ms)>0)
  const rows=source.map((row:any)=>{
    const start_ms=start
    if(timed)start+=row.duration_ms??row.budget_ms
    return {id:row.beat_id??row.shot_id,...(timed?{start_ms,end_ms:start}:{}),action:row.action,sound:row.sound,
      ...(row.shot_id?{start_state:row.start_state,end_state:row.end_state}:{}),
      dialogue:(row.dialogue??[]).map(line=>{
        if(!speakers.has(line.speaker_id))speakers.set(line.speaker_id,speakers.size+1)
        return {line_id:line.line_id,voice:speakers.get(line.speaker_id),text:line.text,audio_source:line.audio_source}
      })}
  })
  for(const row of rows){
    const parts=[row.action,row.sound,row.start_state,row.end_state,...row.dialogue.map(d=>d.text)]
      .filter(Boolean).flatMap(text=>text.match(/[^。！？\n]{1,230}[。！？]?/gu)??[])
    row.cues=Object.fromEntries(parts.map((part,i)=>[row.id+'.'+(i+1),part]))
    if(!timed && row===rows[0])row.opening_window={estimated:true,cues:parts.slice(0,1)}
    if(timed && row.start_ms<3000){
      const evidence=openingEvidence(row,row.start_ms)
      row.opening_window={until_ms:Math.min(row.end_ms,3000),estimated:!evidence,
        ...(evidence??{cues:[row.start_state||parts[0]].filter(Boolean)})}
    }
  }
  return {task:'first_view',opening_ids:rows.filter(r=>r.opening_window).map(r=>r.id),rows}
}
export function validateView(input:any,view:any){
  const valid=(ok:boolean)=>check(ok,'首次观看反馈缺少原段声画依据','first_view',422,'director_unverified')
  const keys=['opening','interpretation','turn','next_question']
  valid(keys.every(k=>clean(view?.[k])&&view[k].length<=500)&&Array.isArray(view?.risks)&&view.risks.length<=5)
  const problems:string[]=[]
  const risks=view.risks.map((r,i)=>{
    const key=clean(r?.cue)
    const eligible=input.rows.filter(row=>r?.id==null||r.id===row.id)
    const keyed=eligible.filter(row=>Object.hasOwn(row.cues??{},key))
    // Recover an exact quotation only if the evidence identifies one row.
    const matches=keyed.length?keyed:eligible.filter(row=>
      (r?.id!=null||key.length>=4) && [row.action,row.sound,row.start_state,row.end_state,
        ...row.dialogue.map(l=>l.text)].some(text=>text?.includes(key)))
    const row=matches.length===1?matches[0]:null
    const cue=keyed.length?row?.cues[key]:key
    if(!row||!cue||cue.length>240||!clean(r?.reading)||r.reading.length>400){
      problems.push('第'+(i+1)+'条风险'+(!row?'引用编号不存在、重复或与段号不符':'需有效引用及1至400字 reading'))
      return null
    }
    return {id:row.id,cue,reading:r.reading}
  })
  check(!problems.length,problems.join('，')+'。有效 cue '+input.rows.flatMap(v=>Object.keys(v.cues??{})).join('、').slice(0,900),
    'first_view',422,'director_unverified')
  // The model sees the rest of the story. Its summary cannot serve as proof
  // that the hook was actually delivered within the opening window.
  const start=input.rows.flatMap(r=>r.opening_window?.cues??[])
  const opening=start.length?start.join(' ').slice(0,500):view.opening
  return {...Object.fromEntries(keys.map(k=>[k,view[k]])),opening,risks}
}
export function validateQuality(material:any,result:any,edits:Edit[]){
  const rows=material.beats??material.shots
  const valid=(ok:boolean,msg:string)=>check(ok,msg,'quality',422,'director_unverified')
  valid(Object.keys(result.quality??{}).length===Object.keys(dimensions).length,'需完整提交七项审读')
  for(const key of Object.keys(dimensions)){
    const item=result.quality?.[key]
    valid(!!clean(item?.reason)&&item.reason.length<=320&&['keep','revise','upstream'].includes(item.decision)&&rows.some(r=>(r.beat_id??r.shot_id)===item.id),key+' 缺少真实段号与声画判断')
    if(item.decision!=='keep')valid(edits.some(e=>(e.target_ids??[e.id]).includes(item.id)&&
      (e.operation==='upstream')===(item.decision==='upstream')),key+' 退改结论缺少相符的操作和目标')
  }
  const decisions=[...Object.values(result.quality),...(Array.isArray(result.risk_responses)?result.risk_responses:[])]
  for(const edit of edits){
    const link=edit.linked_review
    const linked=link&&material.automatic_revision&&edit.operation==='content'&&clean(link.reason)&&
      decisions.some((q:any)=>q?.decision==='revise'&&q.id===link.id)&&
      edits.some(e=>!e.linked_review&&e.operation!=='upstream'&&(e.target_ids??[e.id]).includes(link.id))
    valid(linked||edit.operation==='timing'&&!!edit.pace?.direction.startsWith('allow')||decisions.some((q:any)=>q&&q.decision!=='keep'&&
      (edit.target_ids??[edit.id]).includes(q.id)),'退改计划与七项审读结论不符')
  }
  const answers=result.risk_responses
  valid(Array.isArray(answers)&&answers.length===material.first_view.risks.length && material.first_view.risks.every((risk,i)=>
    answers[i]?.id===risk.id && !!clean(answers[i]?.reason)&&
    (answers[i].decision==='keep'||edits.some(e=>(e.target_ids??[e.id]).includes(risk.id)))),
    '按首次观看风险原顺序逐条说明保留或修正的依据，修正项必须关联退改范围')
}

export function resolveDirectorIds(material:any,result:any){
  if(!result)return
  const rows=material.beats??material.shots??[]
  const ids=rows.map(r=>r.beat_id??r.shot_id)
  const parent=(id:string)=>{
    if(!id||ids.includes(id))return id
    const matches=rows.filter(r=>r.dialogue?.some(l=>l.line_id===id))
    return matches.length===1?(matches[0].beat_id??matches[0].shot_id):id
  }
  if(Array.isArray(result.revision_ids))result.revision_ids=result.revision_ids.map(parent)
  if(Array.isArray(result.edit_plan))result.edit_plan.forEach((edit,i)=>{
    if(!Array.isArray(edit?.target_ids))return
    const targets=edit.target_ids.map(parent)
    edit.target_ids=targets
    const primary=result.revision_ids?.[i]
    // Only normalize ordering within an explicit, valid, non-overlapping set.
    // Structural ranges must still be contiguous in the source.
    if(!Array.isArray(result.revision_ids)||!targets.includes(primary)||
       new Set(targets).size!==targets.length||!targets.every(t=>ids.includes(t)))return
    if(['timing','content'].includes(edit.operation)){
      edit.target_ids=[primary,...targets.filter(t=>t!==primary)]
    }else if(['structure','narrative'].includes(edit.operation)){
      const sorted=ids.filter(id=>targets.includes(id))
      if(sorted.every((t,j)=>ids.indexOf(t)===ids.indexOf(sorted[0])+j)){
        edit.target_ids=sorted
        result.revision_ids[i]=sorted[0]
      }
    }
  })
  const risks=material.first_view?.risks??[]
  const answers=result.risk_responses
  if(Array.isArray(result.dispatch)&&!result.dispatch.length)delete result.dispatch
  if(Array.isArray(answers)&&answers.length===risks.length&&answers.every(a=>a&&typeof a==='object'&&!Object.hasOwn(a,'id')))
    answers.forEach((a,i)=>{a.id=risks[i].id})
  for(const item of [...Object.values(result.quality??{}),...(Array.isArray(answers)?answers:[])])
    if(item?.id)item.id=parent(item.id)
  if(Array.isArray(answers)&&answers.length===risks.length&&new Set(risks.map(r=>r.id)).size===risks.length &&
    risks.every(r=>answers.some(a=>a?.id===r.id)))result.risk_responses=risks.map(r=>answers.find(a=>a.id===r.id))
}
