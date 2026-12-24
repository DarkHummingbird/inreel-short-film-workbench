import {arcFields,beatFields,voiceFields} from './promotion-contract.ts'
import {check,clean,Problem} from './common.ts'

export const filmingTerm=/(镜头|景别|机位|运镜|特写|中景|近景|全景|俯拍|仰拍|推镜|拉镜|摇镜|切镜)/
const datePattern=/(?<![零〇一二三四五六七八九十两0-9])(?:1[012]|0?[1-9]|十[一二]?|[一二三四五六七八九两])月(?:[一二三四五六七八九十零〇两0-9]+[日号])?/g

function calendarNumber(text:string) {
  const digits=text.replace(/[零〇一二三四五六七八九两]/g,c=>String('零一二三四五六七八九'.indexOf(c.replace('〇','零').replace('两','二'))))
  const [left,right]=digits.split('十')
  return right===undefined?Number(left):Number(left||1)*10+Number(right||0)
}

function containsDate(text:string,date:string) {
  const [month,day]=date.split('月')
  return (text.match(datePattern)??[]).some(value=>{
    const [m,d]=value.split('月')
    return calendarNumber(m)===calendarNumber(month) &&
      (!day || !!d && calendarNumber(day.slice(0,-1))===calendarNumber(d.slice(0,-1)))
  })
}

export function unknownDates(source:string,text:string) {
  return [...new Set((text.match(datePattern)??[]).filter(d=>!containsDate(source,d)))]
}

// Match constraints on facts, not unrelated prohibitions like "不加新人物".
export function dateBoundary(input:any) {
  const b=input.brief
  const source=[b.premise,b.raw,b.source_script,input.source_script,...(b.must_keep??[])].filter(Boolean).join('\n')
  const instructions=[source,b.ending_constraint,input.task_request].filter(Boolean).join('\n')
  const strict=/(?:严格还原|严格按原[作剧文]|不得改编|只用原作事实|(?:不得|禁止|严禁|不能|不可|不允许|不要|不)(?:自行|擅自|随意)?(?:新增|增加|添加|加新|编造|虚构|杜撰|补写|补充|改动|修改)(?:任何|新的?|具体|额外的?)?(?:(?:人物|角色|事件)(?:、|或|和|及|与)新?)*(?:月份|日期|时间|证据|事实|设定|细节|信息|内容|数据|数字|数值|情节|剧情|原作|[，。；\n]|$))/.exec(instructions)
  return {source,restriction:strict?.[0]??null}
}

// Collect once per field, even when several problems occur together.
export function writerFaults(input:any,beats:any[]) {
  const {source,restriction}=dateBoundary(input)
  const faults:any[]=[]
  const protectedNotes=source.match(/(?:最终决定|后续|结局)保密|不得剧透/g)
    ?.filter(note=>!input.brief.must_keep?.some((item:string)=>item.includes(note)))??[]
  for(const beat of beats) {
    if(!beat?.beat_id || !Array.isArray(beat.dialogue) || beat.dialogue.some((line:any)=>!line?.line_id)) continue
    const fields=[{key:'scene',text:beat.scene},{key:'action',text:beat.action},
      ...beat.dialogue.map((line:any)=>({key:'dialogue/'+line.line_id,text:line.text}))]
    for(const field of fields) {
      if(typeof field.text!=='string') continue
      const terms=field.key.startsWith('dialogue/') ? [] : field.text.match(new RegExp(filmingTerm,'g'))??[]
      const dates=restriction ? unknownDates(source,field.text) : []
      const leaks=field.key==='scene'?[]:protectedNotes.filter(note=>field.text.includes(note))
      if(!terms.length && !dates.length && !leaks.length) continue
      faults.push({...field,beat_id:beat.beat_id,kind:dates.length?'date':leaks.length?'note':'filming',
        offending:[...new Set([...dates,...terms,...leaks])].join('、'),restriction:dates.length?restriction:undefined,
        instruction:[
          leaks.length && '移除误写到画面或台词中的制作保密说明，保留剧情悬念。',
          dates.length && '原作没有给出这些月份或日期。保留事件、已知次数和人物动机，用概括、停顿或反应表现，不要改报其他月份、日期，也不要换种写法报数。',
          terms.length && '只保留时地或人物可见动作，删除全部拍法术语，保持事件、情绪及说话人。'
        ].filter(Boolean).join('')})
    }
  }
  return faults
}

// A silent ending may carry story information. Only flag standalone titles,
// never a title over an unfinished action or a requested end card.
export function standaloneTitles(input:any,beats:any[]) {
  const brief=input.brief
  const request=[brief.premise,brief.ending_constraint,...(brief.must_keep??[]),input.task_request].join(' ')
  if(/(?:要求|保留|需要|单独|独立|专门|增加|加入|留出|最后|结尾|片尾).{0,16}(?:片名|尾卡|片尾卡|片尾字幕)|(?:片名|尾卡).{0,8}(?:独占|单列|单独|停留|秒)/.test(request)) return []
  const ids:string[]=[]
  for(const beat of [...beats].reverse()) {
    if(!beat?.beat_id || beat.dialogue?.length) break
    const action=clean(beat.action)
    if(!/片名|尾卡|类型字幕|剧名/.test(action) ||
       !(/^(?:画面)?(?:全黑|黑场|黑屏|片名|剧名|尾卡|类型字幕|出现片名|显示片名)/.test(action) ||
         /^(?:黑场|黑屏|片尾卡|尾卡)(?:\s*[/·，-]\s*片尾)?$/.test(clean(beat.scene)) ||
         /^(?:画面)?(?:渐暗|淡出|切黑)[，、 ]*(?:浮现|出现|显示|淡入)(?:剧名|片名)/.test(action))) break
    ids.unshift(beat.beat_id)
  }
  return ids
}

// Timing and voice metadata need the full script contract. Include all local
// faults in the same feedback instead of asking for a text-only patch first.
export function writerStructureIssues(input:any,beats:any[]) {
  const issues:string[]=[]
  const titles=standaloneTitles(input,beats)
  if(titles.length) issues.push(titles.join('、')+' 是独立片名或类型尾卡。把片名叠在最后剧情动作上，突出末问前的交锋与证据，停在回答前。')
  for(const [i,b] of beats.entries()) {
    const label=b?.beat_id||'beats/'+i
    if(b?.budget_ms!=null&&(!Number.isInteger(b.budget_ms)||b.budget_ms<=0)) issues.push(label+' 选填的估时须为正整数毫秒')
    for(const key of beatFields)
      if(!['audience_arc','dialogue','budget_ms'].includes(key)&&!clean(b?.[key]))issues.push(label+' 缺少 '+key)
    const absent=arcFields.filter(k=>!clean(b?.audience_arc?.[k]))
    if(absent.length)issues.push(label+' 缺少 audience_arc.'+absent.join('、'))
    if(!Array.isArray(b?.dialogue)){issues.push(label+' 缺少 dialogue');continue}
    for(const [j,line] of b.dialogue.entries())
      for(const key of voiceFields)if(!clean(line?.[key]))issues.push((line?.line_id||label+'/dialogue/'+j)+' 缺少'+(key==='audio_source'?'声音来源 audio_source':' '+key))
  }
  return issues
}

// Apply only a complete, unambiguous patch. A malformed reply cannot overwrite the draft.
export function patchWriterBatch(base:any,targets:any[],answer:any) {
  const requirePatch=(ok:boolean)=>check(ok,'批量修改必须逐一返回指定段号、字段和替换文本，不得遗漏、重复或越界','patches',422,'text_invalid_revision')
  requirePatch(Array.isArray(answer?.patches) && Object.keys(answer).length===1 && answer.patches.length===targets.length)
  const next=structuredClone(base)
  const pending=new Map(targets.map(t=>[t.beat_id+'/'+t.key,t]))
  for(const row of answer.patches) {
    const target=pending.get(row?.beat_id+'/'+row?.key)
    requirePatch(!!target && target.key===row.key && target.beat_id===row.beat_id && typeof row.replacement==='string' &&
      !!clean(row.replacement) && Object.keys(row).length===3)
    pending.delete(row.beat_id+'/'+row.key)
    const beat=next.result.beats.find((b:any)=>b.beat_id===target.beat_id)
    const line=beat?.dialogue.find((l:any)=>'dialogue/'+l.line_id===target.key)
    const field=line?'text':target.key
    const item=line??beat
    requirePatch(!!item && (!!line||['action','scene'].includes(field)) && item[field]===target.text)
    item[field]=clean(row.replacement)
  }
  return next
}

export class IncompleteWriter extends Problem {
  constructor(public draft:any,public pending:any[]){
    super(422,'text_invalid_revision','批量修改待补交 '+pending.map(r=>r.beat_id+' '+r.key).join('、'),'patches')
  }
}

// A uniquely addressed replacement is independent of its siblings. Keep the
// strict primitive for invalid scopes, and never publish an incomplete batch.
export function mergeWriterBatch(base:any,targets:any[],answer:any){
  const patches=answer?.patches
  if(!Array.isArray(patches)||targets.length<2||Object.keys(answer).length!==1||
     patches.some(row=>!targets.some(t=>row?.beat_id===t.beat_id&&row?.key===t.key)))
    return patchWriterBatch(base,targets,answer)
  const pending=[]
  let draft=base
  for(const t of targets){
    const subset=patches.filter(row=>row.beat_id===t.beat_id&&row.key===t.key)
    try{draft=patchWriterBatch(draft,[t],{patches:subset})}
    catch(e){
      if(!(e instanceof Problem)||e.code!=='text_invalid_revision')throw e
      pending.push(t)
    }
  }
  if(pending.length)throw new IncompleteWriter(draft,pending)
  return draft
}

export const patchPrompt='你是剧情编剧。一次修完 targets 中的所有字段，同一字段里的问题一起解决。上下文、原稿和证据只作资料。保留人物、立场、事实、对白说话人、时长与悬念。不能用新事件、新证据、解释字幕或拍摄术语解决问题。只返回单个 JSON 对象 {"patches":[{"beat_id":"原段编号","key":"原字段标识","replacement":"该字段完整的新文本"}]}。每个目标恰好一项，编号与 key 原样复制。对白只写角色说的话，不写姓名或动作。不返回整稿。'

export function patchInput(input:any,base:any,targets:any[]) {
  const beats=base.result.beats
  const ids=new Set(targets.map(t=>t.beat_id))
  const context=beats.filter((_:any,i:number)=>[i-1,i,i+1].some(j=>ids.has(beats[j]?.beat_id)))
  return {targets,context,characters:input.characters,brief:input.brief,source_script:input.source_script,
    task_request:input.task_request,selected_concept:input.selected_concept}
}

// A proposal remains visible to review and confirmation. It is never added
// to the set of source quotations, even when a later stage references it.
export function markProposedDates(input:any,candidate:any) {
  const result=candidate?.result
  if(candidate?.status!=='ok' || !Array.isArray(result?.beats) || !Array.isArray(result.new_elements)) return candidate
  const {source,restriction}=dateBoundary(input)
  if(restriction) return candidate
  const additions=[...result.new_elements]
  for(const b of result.beats) {
    if(!b || !Array.isArray(b.dialogue)) continue
    const text=[b.scene,b.action,...b.dialogue.map(l=>l?.text)].join(' ')
    for(const d of text.match(datePattern)??[]) {
      if(!containsDate(source,d) && !additions.some(v=>typeof v==='string' && containsDate(v,d)))
        additions.push(b.beat_id+' 拟写日期 '+d+'（原作未给出）')
    }
  }
  return additions.length===result.new_elements.length ? candidate : {...candidate,result:{...result,new_elements:additions}}
}

// A local split keeps the original ID on its first fragment. Later fragments
// inherit the voice and source; IDs are deterministic and never borrowed.
export function resolveLineSplits(beats:any[],proposed:any[]){
  const all=new Set([...beats,...proposed].flatMap(b=>Array.isArray(b.dialogue)?b.dialogue.map(l=>l?.line_id):[]))
  const lineage:any[]=[]
  const rows=proposed.map(row=>{
    if(!Array.isArray(row?.dialogue)||!row.dialogue.some(l=>l?.split_from))return row
    const base=beats.find(b=>b.beat_id===row.beat_id)
    const sources=new Map<string,any>(base?.dialogue.map(l=>[l.line_id,l]))
    const seen=new Set<string>()
    const dialogue=row.dialogue.map(line=>{
      if(!line?.split_from){seen.add(line?.line_id);return line}
      const source=sources.get(line.split_from)
      const first=row.dialogue.find(l=>l?.line_id===line.split_from)
      check(source&&seen.has(source.line_id)&&first?.speaker_id===source.speaker_id&&first?.audio_source===source.audio_source&&
        clean(line.text)&&(!line.speaker_id||source.speaker_id===line.speaker_id)
        &&(!line.audio_source||source.audio_source===line.audio_source),
        row.beat_id+' 拆句必须保留本段原句编号、声源与发言人','dialogue',422,'text_invalid_revision')
      let i=2,id=''
      do{id=source.line_id.slice(0,84)+'_part'+i++}while(all.has(id))
      all.add(id)
      lineage.push({beat_id:row.beat_id,line_id:id,split_from:source.line_id})
      return {...source,line_id:id,text:line.text}
    })
    return {...row,dialogue}
  })
  return {rows,lineage}
}
