import { check } from './common.ts'

// The board editor and the provider share the same local timeline with whole-second group durations.
export function timeline(text:string, duration:number, field:string, required=false) {
  const markers=[...String(text).matchAll(/\[(\d+(?:\.\d)?)-(\d+(?:\.\d)?)s\]/g)]
  if (!required && !markers.length) return []
  let end=0
  const labels=markers.map(([label,a,b],i)=>{
    check(+a===end && +b>+a && text.slice(markers[i].index!+label.length,markers[i+1]?.index).trim(),
      field+' 时间段须从零连续递增，每段写出画面和声音，检查 '+label,field)
    end=+b
    return label
  })
  check(labels.length && duration%1000===0 && duration>=2000 && duration<=45000 && end*1000===duration,
    field+' 请按 [0-3s] 格式从零逐段写到 '+duration/1000+' 秒，单组限 2–45 整秒'+(end>0&&end*1000<duration?'。缺少 ['+end+'-'+duration/1000+'s]，在本组内交代余下的动作、反应或声音，不能把组尾截断。':''),field)
  return labels
}

export function shotCount(text:string,labels:string[]){
  const holds=String(text).match(/\[\d+(?:\.\d)?-\d+(?:\.\d)?s\]\s*延续/g)?.length??0
  return Math.max(1,labels.length-holds)
}

// Only for planning generation requests. Never rename a set or merge approved shots.
import {continuousPlace} from '../public/video-groups.js'
export {continuousPlace}

export function suggestGroups(beats:any[], limit?:number|null, preferred?:number) {
  const groups:{beat_ids:string[],duration_ms:number}[]=[]
  if (!beats?.length || beats.some(b=>!Number.isInteger(b.budget_ms) || b.budget_ms<1 || b.budget_ms%1000)) return []
  const target=preferred ? Math.min(45,preferred)*1000 : null
  const joins=beats.map((b,i)=>i>0&&continuousPlace(beats[i-1],b))
  // An outgoing performance cue is a preference, never permission to cross
  // a time jump or the provider limit. A regular cut can stay inside a group.
  const linked=beats.map(b=>/^连续表演(?:[，。 ：:]|$)/.test(String(b.audience_arc?.transition_intent??'').trim()))
  // Automatic planning has no target clock. Prefer fewer requests, then keep
  // performances intact and avoid isolated tails. Explicit targets are soft.
  const best:{next:number,count:number,cost:number}[]=[]
  best[beats.length]={next:beats.length,count:0,cost:0}
  for(let i=beats.length-1;i>=0;i--){
    let ms=0
    for(let j=i;j<beats.length;j++){
      ms+=beats[j].budget_ms
      if(ms>45000 || j>i&&!joins[j])break
      if(ms<2000 || !best[j+1])continue
      const split=linked[j] && joins[j+1]
      const count=1+best[j+1].count
      const cost=best[j+1].cost+(target
        ? (target-ms)**2+(ms>target?target**2/2:0)+(split?target**2/4:0)
        : (split?1:0)+(ms/45000)**2/beats.length)
      if(!best[i] || (!target && count!==best[i].count ? count<best[i].count :
          cost<best[i].cost || cost===best[i].cost&&count<=best[i].count))
        best[i]={next:j+1,count,cost}
    }
  }
  if(!best[0] || limit && best[0].count>limit)return []
  for(let i=0;i<beats.length;i=best[i].next){
    const run=beats.slice(i,best[i].next)
    groups.push({beat_ids:run.map(b=>b.beat_id),duration_ms:run.reduce((t,b)=>t+b.budget_ms,0)})
  }
  return groups
}

function quoteLine(text:string) {
  return /^“[^“”]*”$/u.test(text) ? text : '“'+text+'”'
}

// Check new generated HappyWan drafts only. Legacy/manual drafts still use timeline().
export function checkShootingSheet(text:string, shot:any) {
  const expect=(ok:boolean, message:string)=>check(ok,message,'video_prompt')
  const labels=timeline(text,shot.duration_ms,'video_prompt',true)
  for(const heading of ['视听限制','画面描述','【片段标题】','场景','【人物】','【道具】'])
    expect(text.includes(heading),'拍摄单缺少'+heading)
  expect(Number(text.match(/时长\s*[／/:：]\s*(\d+)\s*秒/)?.[1])*1000===shot.duration_ms,'时长 / 数字秒 必须等于本组时长')
  expect(!/@v\d+|\{\{\s*Mixed/i.test(text),'正文删除素材版本编号和 Mixed 占位符')
  const rows=text.split(/\r?\n/).map(s=>s.trim())
  const shots=rows.filter(s=>/^\[\d/.test(s))
  expect(shots.length===labels.length,'每个时间段独占一行，先写时间标签再写【镜头01】')
  let number=0
  shots.forEach((row,i)=>{
    const header=row.slice(labels[i].length).trim().match(/^【镜头(\d+)】\s*[｜|]\s*(起幅|切镜|延续)/)
    if(header?.[2]!=='延续') number++
    expect(!!header && +header[1]===number && (header[2]==='起幅')===(i===0) && row.split(/[｜|]/).length>=7,
      labels[i]+' 按【镜头01】｜起幅或切镜或延续｜时长｜景别｜视角｜运镜｜构图｜景深｜光线｜调度｜动作｜声音 排版，切镜递增，延续不换号')
  })
  const lines=rows.filter(s=>/^【对白\d+】/.test(s))
  expect(lines.length===shot.dialogue.length,'对白表应逐句列出全部对白，无对白省略表')
  shot.dialogue.forEach((l:any,i:number)=>{
    const id='对白'+String(i+1).padStart(2,'0')
    const row=lines[i]
    const match=row.match(/对应镜头(\d+)\s*[｜|]\s*第([\d.]+)\s*[-–至]\s*第?([\d.]+)秒/)
    const index=shots.findIndex(s=>s.includes(id+'插入'))
    const bounds=labels[index]?.match(/[\d.]+/g)?.map(Number)
    expect(row.startsWith('【'+id+'】') && row.includes(quoteLine(l.text)),id+' 须按顺序保留中文双引号中的逐字原文')
    expect(!!match && !!bounds && shots[index].includes('【镜头'+match[1]+'】') &&
      +match[2]>=bounds[0] && +match[2]<bounds[1] && +match[3]>+match[2] && +match[3]*1000<=shot.duration_ms,
      id+' 需在镜内标（'+id+'插入），表内写对应镜头01｜第1-3秒，起点落在对应镜内，终点不越组')
  })
}

const sceneFields=['limits','visual','title','scene','cast','props']
const legacyFields=['size','angle','movement','focus_light','action','sound']
const shotFields=['size','angle','movement','composition','depth','light','blocking','action','sound']
const lineFields=['performance']
function fields(names:string[],extra:Record<string,any>={}) {
  const properties={...Object.fromEntries(names.map(n=>[n,{type:'string',minLength:1}])),...extra}
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:false}
}
function windows(shot:any) {
  const tags=timeline(shot.action,shot.duration_ms,'action')
  return tags.length ? tags : ['[0-'+shot.duration_ms/1000+'s]']
}
// Only automatically generated sheets inherit the approved edit points.
export function bindTransitions(sheet:any,shot:any){
  if(!Array.isArray(sheet?.shots))return sheet
  const tags=windows(shot)
  return {...sheet,shots:sheet.shots.map((s,i)=>({...s,transition:i===0?'起幅':
    String(shot.action).split(tags[i])[1]?.trim().match(/^(切镜|延续)/)?.[1]??s?.transition}))}
}
// Resolve explicit line identifiers only. Unmarked older boards retain free timing.
export function dialogueWindows(shot:any) {
  const labels=windows(shot)
  const segments=String(shot.action).split(/\[\d+(?:\.\d)?-\d+(?:\.\d)?s\]/).slice(1)
  return shot.dialogue.map((line:any)=>{
    if(!line.line_id) return null
    // Explicit compiled cues take precedence over prose mentioning a later line.
    const bound=segments.findIndex(segment=>segment.trim().match(/（([^（）]+)）$/)?.[1].split('、').includes(line.line_id))
    const i=bound>=0?bound:segments.findIndex(segment=>segment.split(/[^A-Za-z0-9_-]+/).includes(line.line_id))
    if(i<0) return null
    const [start,end]=labels[i].slice(1,-2).split('-').map(Number)
    return {line_id:line.line_id,start,end}
  })
}
export function sheetSchema(shot:any,speakers:Record<string,string>={}) {
  const array=(n:number,items:any)=>({type:'array',minItems:n,maxItems:n,items})
  const tags=windows(shot)
  const locked=tags.every((tag,i)=>i===0||/^(切镜|延续)/.test(String(shot.action).split(tag)[1]?.trim()??''))
  const castKnown=shot.dialogue.every(l=>Object.hasOwn(speakers,l.speaker_id))
  return fields(sceneFields,{
    shots:array(tags.length,fields(shotFields,locked?{}:{transition:{enum:['起幅','切镜','延续']}})),
    lines:array(shot.dialogue.length,fields(castKnown?lineFields:['speaker',...lineFields],{start_s:{type:'number'},end_s:{type:'number'}})),
  })
}
// Check initial prop orientation only in the cast sheet, never after an on-screen turn.
export function checkOpeningContinuity(opening:string, props:string, blocking:string) {
  for (const noun of ['碗','杯','瓶','盘','盒','罐']) {
    const base=noun+'底'
    if (!opening.includes(base+'朝向桌面') && !opening.includes(base+'朝下')) continue
    const mentions=props.split(/[；。\n]/).filter(part=>part.includes(noun))
    for (const part of mentions) {
      const direct=part.includes(base+'朝上')
      const ambiguous=/[杯碗瓶盘盒罐]/.test(part.replaceAll(noun,''))
      check(!direct && (ambiguous || !part.includes('底部朝上')) || /禁止|不能|不可朝上|不得|避免|翻转后|随后/.test(part),
        '首帧中'+base+'朝下，道具栏不能写底部朝上。需要翻转请在后续动作里说明。','video_prompt')
    }
  }
  check(!/(?:向.{0,5}靠拢|相向移动|相向滑动)[，,]保持静止(?:姿态)?直[至到](?:碰撞|相碰|接触)/.test(blocking),
    '起幅调度中相向移动与接触前保持静止冲突。调度写起点和路径，动作写接触时点。','video_prompt')
}
export type SheetSpan={path:string,start:number,end:number,group:string,shot?:string,window?:string,line_id?:string,locked?:boolean}
const liveRule='现场对白仅发言者嘴部可见时同步，切至听者时保留画外现场声，听者不动嘴。'
export function renderSheet(sheet:any,shot:any,speakers:Record<string,string>={},opening='',spans?:SheetSpan[]) {
  const tags=windows(shot)
  const requireValue=(ok:boolean,msg:string)=>check(ok,msg,'video_prompt')
  const validate=(o:any,names:string[])=>requireValue(names.every(k=>typeof o?.[k]==='string' && o[k].trim() && !/[\r\n]/.test(o[k])),'拍摄单逐项填写单行文字 '+names.join(','))
  validate(sheet,sceneFields)
  requireValue(Array.isArray(sheet.shots)&&sheet.shots.length===tags.length&&Array.isArray(sheet.lines)&&sheet.lines.length===shot.dialogue.length,'shots 数量应为 '+tags.length+'，lines 数量应为 '+shot.dialogue.length)
  if (/无(?:新增)?(?:背景音乐|配乐)|禁止(?:添加)?(?:背景音乐|配乐)/.test(sheet.limits))
    requireValue(!sheet.shots.some((s:any)=>/(?:背景音乐|配乐|BGM)(?:逐渐|缓缓|慢慢)?(?:渐弱|减弱|响起|淡出|渐入|持续|消失)/i.test(s?.sound)),
      '无配乐时只写现场声音，不得要求不存在的音乐渐弱或淡出')
  const id=(n:number)=>String(n).padStart(2,'0')
  const length=shot.dialogue.reduce((sum:number,line:any)=>sum+(line.text.match(/[\p{L}\p{N}]/gu)?.length??0),0)
  const stripRule=(text:string)=>text.replaceAll(liveRule,'').trim()
  const limits=stripRule(sheet.limits)
  const rows=['视听限制：'+limits,'画面描述：'+sheet.visual,'【片段标题】'+sheet.title,'场景 / '+sheet.scene,
    '时长 / '+shot.duration_ms/1000+'秒　台词字数 / '+length+'字','【人物】'+sheet.cast,'【道具】'+sheet.props]
  if(shot.dialogue?.some(line=>line.audio_source==='live'))rows[0]+=(limits&&!limits.endsWith('。')?'。':'')+liveRule
  // Offsets refer to the exact submitted text. Template delimiters grant no edit rights.
  const positions:Array<{row:number,span:SheetSpan}>=[]
  function mark(row:number,key:string,start:number,value:string,extra:Partial<SheetSpan>={}){
    if(spans&&value)positions.push({row,span:{path:'/video_prompt/'+key,group:shot.shot_id,start,end:start+value.length,...extra}})
  }
  const headers=['limits','visual','title','scene',null,'cast','props']
  headers.forEach((key,i)=>{
    if(key)mark(i,key,key==='limits'?'视听限制：'.length:rows[i].length-sheet[key].length,key==='limits'?limits:sheet[key])
  })
  const table:string[]=[]
  let count=0
  const audio:Record<string,string>={live:'现场对白',playback:'设备回放',offscreen:'画外音',voiceover:'旁白或内心声'}
  const cues=dialogueWindows(shot)
  sheet.lines.forEach((l:any,i:number)=>{
    validate(l,Object.hasOwn(speakers,shot.dialogue[i].speaker_id)?lineFields:['speaker',...lineFields])
    requireValue(!i||l.start_s>=sheet.lines[i-1].start_s,'第'+(i+1)+'句起声早于前一句。按制作版对白顺序起声，允许尾音跨切')
    requireValue(l.line_id===undefined||l.line_id===shot.dialogue[i].line_id,'对白编号与制作版不符')
    const cue=cues[i]
    if(cue) requireValue(l.start_s>=cue.start && l.start_s<cue.end,
      cue.line_id+' 在分镜指定的 ['+cue.start+'-'+cue.end+'s] 内起声，尾音可以跨切。')
    requireValue(Number.isFinite(l.start_s)&&Number.isFinite(l.end_s)&&l.start_s>=0&&l.end_s>l.start_s&&l.end_s*1000<=shot.duration_ms,'第'+(i+1)+'句起止时间须为组内秒数')
  })
  function shotDetail(value:string) {
    let text=value.replace(/[（(](?:无对白|对白\d+(?:插入|延续)(?:、对白\d+(?:插入|延续))*)[）)]/g,'')
      .replaceAll(liveRule,'')
    for(const line of shot.dialogue) {
      text=text.replaceAll(quoteLine(line.text),'').replaceAll('"'+line.text+'"','')
    }
    return text.trim()
  }
  sheet.shots.forEach((s:any,i:number)=>{
    const keys=s?.focus_light && !s?.composition ? legacyFields : shotFields
    validate(s,keys)
    requireValue(!/(?:上方|下方|左侧|右侧|侧方|左方|右方|左上|右上)\s*(?:或|\/|／)\s*(?:上方|下方|左侧|右侧|侧方|左方|右方|左上|右上)/.test(s.blocking??''),
      tags[i]+' 进出画只给一个确定方向，不能并列候选。')
    const planned=i>0 && String(shot.action).split(tags[i])[1]?.trim().match(/^(切镜|延续)/)?.[1]
    if(planned) requireValue(s.transition===planned,tags[i]+' 请遵守分镜明确标出的'+planned)
    if(i===0) checkOpeningContinuity(opening,sheet.props,s.blocking ?? '')
    requireValue(!/(?:或是?|或者|／|\/)(?:保持|缓慢|快速|轻微|固定|静止|推|拉|摇|移|跟|俯拍|仰拍|平视|侧拍)/.test(s.movement+s.angle),
      tags[i]+' 机位和运镜各选唯一方案，不能提供备选项')
    requireValue(i===0?s.transition==='起幅':['切镜','延续'].includes(s.transition),'首段起幅，其后切镜或延续')
    if(s.transition!=='延续') count++
    const [a,b]=tags[i].slice(1,-2).split('-').map(Number)
    const marks:string[]=[]
    sheet.lines.forEach((l:any,j:number)=>{
      if(l.start_s>=b || l.end_s<=a) return
      const label='对白'+id(j+1)
      marks.push(label+(l.start_s<a?'延续':'插入'))
      if(l.start_s<a) return
      const source=shot.dialogue[j]
      const header='【'+label+'】'+(Object.hasOwn(speakers,source.speaker_id)?speakers[source.speaker_id]:l.speaker)+'｜'+(audio[source.audio_source]??'原声')+'｜'
      // Remove only the exact generated speaker/audio header for this
      // event. A stage direction can legitimately mention a different line.
      let performance=stripRule(l.performance)
      if(performance.startsWith(header))performance=performance.slice(header.length)
      if(performance.startsWith(audio[source.audio_source]+'｜'))performance=performance.slice(audio[source.audio_source].length+1)
      performance=performance.replaceAll(quoteLine(source.text),'').replaceAll('"'+source.text+'"','').trim()
      const line=quoteLine(source.text)
      table[j]=header+performance+'｜对应镜头'+id(count)+'｜第'+l.start_s+'-'+l.end_s+'秒（'+Number((l.end_s-l.start_s).toFixed(3))+'秒）｜'+line
      const row=7+tags.length+j
      const meta={line_id:source.line_id,shot:id(count),window:tags[i]}
      mark(row,'lines/'+j+'/speaker_id',0,header.slice(0,header.indexOf('｜')),{...meta,locked:true})
      mark(row,'lines/'+j+'/audio_source',header.indexOf('｜')+1,audio[source.audio_source]??'原声',{...meta,locked:true})
      mark(row,'lines/'+j+'/performance',header.length,performance,meta)
      mark(row,'lines/'+j+'/text',table[j].length-line.length,line,{...meta,locked:true})
    })
    let row=[tags[i]+'【镜头'+id(count)+'】',s.transition,(b-a).toFixed(1).replace(/\.0$/,'')+'秒'].join('｜')
    mark(rows.length,'shots/'+i+'/transition',0,row,{shot:id(count),window:tags[i],locked:true})
    for(const key of keys){
      let value=shotDetail(s[key])
      if(key==='sound')value=value.replace(/[，,。；]无对白[。.]?$/,'')
      mark(rows.length,'shots/'+i+'/'+key,row.length+1,value,{shot:id(count),window:tags[i]})
      row+='｜'+value
    }
    rows.push(row+'（'+(marks.join('、')||'无对白')+'）')
  })
  if(spans){
    let offset=0
    const offsets=[...rows,...table].map(row=>{const start=offset;offset+=row.length+1;return start})
    for(const {row,span} of positions)spans.push({...span,start:offsets[row]+span.start,end:offsets[row]+span.end})
  }
  return [...rows,...table].join('\n')
}

// Only new grouped boards are sent back for these edits. Existing timelines remain readable.
export function boardCutIssues(shots:any[]) {
  const problems:string[]=[]
  for(const s of shots) {
    const issues:string[]=[]
    if(/随后|然后|继而|又坐下|再站起|再将|(?:缓缓|猛地|迅速)(?:站起|起身|坐下|拉开|走向|放下|拿起|推开|靠拢)(?!前|之前)/.test(
      String(s.start_state).replace(/(?:即将|准备|尚未|将要|正要)[^，。；]*/g,'')
    ))
      issues.push('start_state 原文「'+String(s.start_state).slice(0,120)+'」含动作过程。改为动作发生前的坐立姿势、手的位置和物件距离，原动作完整移至 action 第一段')
    if(/(?:特写|近景|中景|面部|侧面|画外音|画外声|俯拍|固定)[（(]?或(?:过肩|近景|侧面|同步|正面|特写|缓推)/.test(s.action))
      issues.push('机位和声源各选唯一方案')
    if(/(?:随后|然后|接着|再|紧接着)(?:切回|切至|切到|反打)/.test(s.action))
      issues.push('段内第二次切换视角需要独立时间标签')
    if(issues.length) problems.push(s.shot_id+' '+issues.join('，'))
  }
  return problems
}

// Only for a locally compiled and contract-checked sheet. Artistic precision
// requests must not override a locked cut or a verified speaker assignment.
export function shootingNotes(report:any,prompt:string,shot:any){
  if(report.status!=='ok'||!prompt||!shot?.action)return report
  const rows=prompt.split('\n').filter(r=>/^\[\d/.test(r))
  const issues=report.issues.map(issue=>{
    if(issue.category!=='production'||issue.severity!=='review'||issue.priority==='P1'||issue.interpretation||
       !issue.evidence?.length||!issue.evidence.every(e=>!e.unverified&&e.source==='target'&&e.path==='/prompt'))return issue
    const request=String(issue.suggestion??'')
    const message=String(issue.message??'')
    const renumber=request.match(/\[([\d.]+-[\d.]+s)\][^。；]{0,15}【镜头(\d+)】(?:修改|改|调整)为【镜头\d+】/)
    if(renumber){
      const key='['+renumber[1]+']'
      const matches=rows.filter(r=>r.startsWith(key))
      const i=rows.indexOf(matches[0])
      const prior=rows[i-1]?.match(/【镜头(\d+)】/)?.[1]
      if(shot.action.split(key).length===2&&/^延续(?:\s|$)/.test(shot.action.split(key)[1].trim())&&
        matches.length===1&&matches[0].startsWith(key+'【镜头'+renumber[2]+'】｜延续｜')&&(prior===renumber[2]||(!i&&!shot.duration_ms))&&
        !/丢失|漏掉|缺失|说话人|对白|字幕|人物|道具/.test(message+request))
        return {...issue,severity:'suggestion',original:issue,adjustment:'分镜与拍摄单时段、延续标记和镜号一致',suggestion:'保留延续镜号。若确需换机位，请在分镜中改为切镜。'}
    }
    const id=message.match(/镜头(\d+)/)?.[1]
    const lines=rows.filter(r=>r.includes('【镜头'+id+'】'))
    const detail=lines[0]??''
    const confirmed=!Array.isArray(shot.dialogue)||shot.dialogue.some((l,j)=>l.audio_source==='live'&&
      detail.includes('对白'+String(j+1).padStart(2,'0'))&&prompt.includes(quoteLine(l.text)))
    if(confirmed&&id&&lines.length===1&&/口型|嘴部|动嘴/.test(message)&&/未明确|细化|可能导致|具体时间/.test(message)&&
      /前半段|先拍/.test(detail)&&/后半段|再.*切至/.test(detail)&&/转为画外音/.test(detail)&&
      prompt.includes('切至听者时保留画外现场声，听者不动嘴')&&
      !/听者(?:开口|说出|跟读)|错配|台词错误|说话人错误|同时说|明确要求.*动嘴/.test(message+detail))
      return {...issue,severity:'suggestion',original:issue,adjustment:'单一镜号内已标说话人、听者、画外声和口型限制'}
    return issue
  })
  return {...report,issues}
}
