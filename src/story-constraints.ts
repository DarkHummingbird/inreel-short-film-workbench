import {attribution} from './evidence-index.ts'
// Only promote narrow, explicit source relations to deterministic conflicts.
// The reviewer still judges paraphrases, unreliable dialogue and ambiguous staging.
type Rule={kind:'required'|'forbidden'|'unknown',quote:string,rule:string,subject?:string}
const parts=[['椅面','椅背'],['正面','背面'],['封面','封底'],['门内','门外']]
const motion=/(?:落下|倒下|放平|放(?:了)?下|塌下|翻下)/
const uncertain=/是否|可能|尚未|没有说明|不(?:得|可|确定|知道|揭|显示|展示|拍|要|能)|禁止|避免|不可见|未知|留白|[？?]/
export function storyConstraints(source:string):Rule[]{
  const rules:Rule[]=[]
  for(const sentence of source.match(/[^。！？?；\n]+[。！？?；]*/gu)??[]){
    const s=sentence.trim().replace(/[。！？?；]+$/,'')
    const kind=attribution(sentence).kind
    if(!s||kind==='speech'||kind==='question'||kind==='uncertain'&&!/画外|不揭晓|不展示/.test(s))continue
    if(/画外|不揭晓|不揭开|保持未知|不展示/.test(s))
      rules.push({kind:'unknown',quote:s,rule:'visibility'})
    if(/不得|严禁|禁止|不许|仅(?:有|限|以)/.test(s))
      rules.push({kind:'forbidden',quote:s,rule:'boundary'})
    if(!uncertain.test(s)&&/必须|收尾|只在|只让/.test(s))
      rules.push({kind:'required',quote:s,rule:'event'})
    for(const pair of parts)for(const part of pair){
      if(!s.includes(part)||s.includes(pair.find(x=>x!==part)!)||uncertain.test(s))continue
      const detail=s.slice(s.indexOf(part)+part.length).split(/[，、]/)[0]
      if((pair===parts[0]&&motion.test(detail))||
        (pair!==parts[0]&&/^(?:上|处)?(?:写|印|刻|绣|标)(?:着|有|了)/.test(detail)))
        rules.push({kind:'required',quote:s,rule:'part',subject:part})
    }
    if(/只(?:是|有|听到|听见|能听到).{0,10}(?:口述|证词|口头|声音)|(?:只有|仅有).{0,10}(?:口头|口述|证言)/.test(s)&&
       /(?:没有|不含|禁止|并无|不得).{0,8}(?:书面|文字|字样|姓名|名字|签名)/.test(s))
      rules.push({kind:'forbidden',quote:s,rule:'medium'})
  }
  return rules
}

export function contradiction(r:Rule,text:string){
  for(const clause of text.replace(/“[^”]*”|「[^」]*」/g,'').split(/[，。；！\n]/)){
    if(uncertain.test(clause)||/未曾|并非|并未|猜测|怀疑|据说|否认/.test(clause))continue
    if(r.rule==='part'){
      const pair=parts.find(p=>p.includes(r.subject!))!
      const other=pair.find(x=>x!==r.subject)!
      const at=clause.indexOf(other)
      if(at<0)continue
      if(pair===parts[0]&&motion.test(clause.slice(at+other.length,at+other.length+13))&&
        !/(?:没有|未|并不|不会|不曾|不再)/.test(clause.slice(at)))return '动作部件被替换。保留原文中的'+r.subject+'，不让'+other+'执行同一动作。'
      if(pair!==parts[0]){
        const mark=r.quote.match(/(?:写|印|刻|绣|标)[着有了][“「]?([^，。、“”「」]{2,15})/)?.[1]
        const item=r.quote.match(/(契约|诏书|圣旨|照片|明信片|信封|信纸|纸条|合同|票根|车票|票据|卡片|文件|封套|收据)(?:的)?(?:正面|背面)/)?.[1]
        if(item&&!clause.includes(item))continue
        if(mark&&clause.slice(at).includes(mark)&&/(?:写|印|刻|绣|标)[着有了]/.test(clause.slice(at)))
          return '原作标记仅有'+r.subject+'的依据，请核对具体可见面。'
      }
    }
    if(r.rule==='visibility'&&/(?:实际|真实|现实).{0,8}(?:座位|位置|椅子)/.test(r.quote)&&
      /(?:实际|真实|现实).{0,8}(?:座位|位置|椅子)(?:上)?(?:依旧|仍然|仍|是|保持|已经|却|一直|为|依然|依旧是)*(?:空置|空着|空无一人|空的|无人|有人|坐着)/.test(clause))
      return '原作保留了现实位置的未知状态。只写画内已知动作，不断言画外是否有人。'
    if(r.rule==='medium'&&/(?:单据|凭证|收据|票根|票据|纸条|合同).{0,6}(?:写|印|标|签)[着有了].{0,10}(?:姓名|名字|签名)/.test(clause))
      return '证词不能变成书面物证。保留原有说话人和信息载体。'
  }
}

export function orderConflicts(beats:any[],source:string){
  const issues:any[]=[]
  if(!Array.isArray(beats))return issues
  for(const [i,b] of beats.entries()){
    if(!Array.isArray(b?.dialogue)||b.dialogue.some(l=>!l?.text)||!/(?:指认|指控|指证|说是|答复|回答).{0,45}(?:否认|从未|从没|没有离开|辩解|没离开)/.test(b.action))continue
    const reply=b.dialogue.findIndex(l=>/^(?:就是|正是|是)?你(?:自己|本人|啊|呀|买的|签的|拿的)/.test(l.text))
    if(reply<1)continue
    const response=b.dialogue[reply]
    const prior=b.dialogue.findIndex((l,j)=>j<reply&&l.speaker_id!==response.speaker_id&&
      /(?:谁|哪位|什么人).{0,12}[？?].{0,12}我.{0,5}(?:没|从未|不曾|根本不)/.test(l.text))
    const quote=source.match(/[^。！？\n]{0,40}(?:问|谁)[^。！？\n]{0,45}(?:你自己|你本人|就是你|是你)[^。！？\n]{0,30}[。！][^。！？\n]{0,40}(?:从没|从未|没离开|否认|不曾)[^。！？\n]{0,40}/)?.[0]
    if(prior>=0&&quote)issues.push({path:'/beats/'+i+'/dialogue/'+prior+'/text',rule:'testimony_order',quote,
      message:'对白提前否认，与原文及本段动作的指认顺序相反。先提问，听到指认后再回应，保留发言人。'})
  }
  return issues
}

// Apply the same limits before dispatching a director note and after drafting.
// A source can establish a written clue while still withholding the truth.
const hiddenIdentity=/(?:谁.{0,7}(?:买|购|签|寄|写|送|付)|(?:购票|购买|付款|签字|寄件|买|收件|送信)(?:人|者|家)|真实身份).{0,52}(?:不揭晓|不揭开|尚未揭晓|保密|保持未知)|(?:不揭开|不揭晓|不得透露|不得揭露).{0,28}(?:身份|买家|购票者|购买者|收件人|寄件人|签字人|付款人)/
const documentProof=/(?:票根|票面|字据|信封|账单|收据|凭证|记录|合同|订单|单据).{0,12}(?:显示|表明|写明|注明|证实|印着|印有|写着|记载|标明).{0,10}(?:购买者|购票人|买主|签署人|收件人|付款人|寄件人|本人|买家|姓名|名字|签名)|(?:购票人|买家|购买者|付款人|寄件人|签字人|收件人).{0,3}(?:姓名栏|署名栏|签名栏)|(?:票根|票面|信封|凭证|收据|合同|单据).{0,10}(?:姓名|编号|名字).{0,20}(?:比对|工牌|名牌|对应|匹配|一致)/
const removesProof=/(?:删去|撤销|删除|不(?:可|再|要|必|得|能)|取消|省去|避开|避免|去掉|无需|未(?:曾|能)?|没有|不含|并无)[^，。；]{0,16}(?:显示|注明|姓名|名字|编号|印有|工牌|比对|证明|印着|写明)/
export function sourceText(data:any){
  const b=data?.brief??{}
  return [...new Set([b.premise,b.raw,b.source_script,data?.source_script,data?.brief_text,b.ending_constraint,...(Array.isArray(b.must_keep)?b.must_keep:[])])]
    .filter(t=>typeof t==='string'&&t.trim()).join('\n')
}
export function boundaryConflicts(source:string,change:string,acceptance=''){
  if(!source||!change)return []
  const notes:string[]=[]
  const hidden=source.split(/[。！？\n]/).find(s=>hiddenIdentity.test(s))
  const hasProof=source.split(/[。！？\n]/).some(s=>documentProof.test(s)&&!removesProof.test(s))
  const clauses=change.replace(/(?:说|回答|喊|谎称|指认)[：:\s]*[“「][^”」\n]{1,100}[”」]/g,'').split(/[。！？；\n]/)
  if(hidden&&!hasProof&&clauses.some(c=>documentProof.test(c)&&!removesProof.test(c)&&
      !/(?:声称|谎称|猜测|可能|据说|怀疑|自称|误以为|口述|撒谎|假称)/.test(c))){
    notes.push('原文「'+hidden.slice(0,110)+'」保留身份悬念。缺少新增身份标记或书面比对的原文依据。保留当事人说法和反应，不补能证明身份的标记')
  }
  // Preserve a specified slow movement, but allow a quicker cut *after* it.
  for(const match of source.matchAll(/([\u4e00-\u9fff]{2})(?:正在|开始|才)?(?:缓慢|慢慢|徐徐)(?:地)?(放|落|升|抬|倒|转|滑|沉|降|合|打|推|开|关|垂|倾|松|退)/g)){
    const [,part,verb]=match
    const conflict=clauses.some(c=>{
      if(!c.includes(part)||/改回.{0,15}(?:缓慢|慢慢)|保持.{0,8}(?:缓慢|慢慢)|(?:不再|禁止|不可|不要|避免)[^，。；]{0,14}(?:突然|快速|加快|缩短)/.test(c))return false
      const motion=c.slice(c.indexOf(part)).split(/[，,]/).slice(0,2).join('')
      const primary=verb==='放'||verb==='落'?'(?:放|落|降)':verb
      return new RegExp('(?:突然|瞬间|快速|迅速|猛地|骤然).{0,10}'+primary).test(motion)||
        (c.includes('缩短'+part)&&c.includes(verb)&&/突然性|骤然|快速完成|瞬间完成/.test(c+acceptance))
    })
    if(conflict)notes.push('保留原文动作「'+match[0]+'…」。可压缩动作前后的等待，不要改变动作本身的速度')
  }
  return [...new Set(notes)]
}

export function sourceChecks(indexed:Map<string,any>,target:any){
  const problems:any[]=[]
  const seen=new Set<string>()
  for(const [id,ref] of indexed){
    if(id.includes('P'))continue
    if(!(['source_script','brief_text'].includes(ref.source)||ref.source==='brief'&&['/raw','/premise','/source_script','/ending_constraint'].includes(ref.path))||seen.has(ref.text))continue
    seen.add(ref.text)
    const rules=storyConstraints(ref.text)
    for(const row of indexed.values()){
      if(row.source!=='target'||!/(?:^|\/)(?:core_promise|difference|hook|alternate_hook|turn|conflict|ending|logline|action|start_state|end_state|reveal|prompt|image_prompt|video_prompt)$/.test(row.path))continue
      for(const r of rules){
        const message=contradiction(r,row.text)
        if(message)problems.push({path:row.path,ref,rule:r.rule,quote:r.quote,message})
      }
    }
    for(const problem of orderConflicts(target?.beats??[],ref.text))problems.push({...problem,ref})
  }
  return problems.filter((r,i)=>problems.findIndex(x=>r.rule===x.rule&&r.path===x.path)===i)
}

// Group references by event. Do not turn an actor's assertion into a fact,
// or the order of fields in a JSON object into the order of a performance.
export function readingMap(documents:any,evidence:Map<string,any>){
  const target=documents.target
  const refs=new Map<string,string>()
  for(const [id,field] of evidence)if(field.source==='target')refs.set(field.path,id)
  const events=(target?.beats??target?.shots??[])
  const script=Array.isArray(target?.beats)
  const rows=Array.isArray(events)?events.map((event,i)=>{
    const base='/'+(script?'beats':'shots')+'/'+i
    const speech=Array.isArray(event?.dialogue)?event.dialogue.map((line,j)=>({
      id:refs.get(base+'/dialogue/'+j+'/text'),speaker:line.speaker_id,source:line.audio_source
    })):[]
    return {id:event?.beat_id??event?.shot_id,action:refs.get(base+'/action'),sound:refs.get(base+'/sound'),speech}
  }):[]
  const concepts=Array.isArray(target?.concepts)?target.concepts.map((c,i)=>{
    const ref=k=>refs.get('/concepts/'+i+'/'+k)
    return {opening:ref('hook'),order:ref('strategy/reveal_order'),conflict:ref('conflict'),ending:ref('ending')}
  }):[]
  return {events:rows,concepts,opening:refs.get('/hook'),ending:refs.get('/ending'),
    requirements:documents.fact_table?.required??documents.brief?.must_keep??[]}
}

// These are review questions, not program verdicts. Keep source and target
// evidence separate so a justified flashback, denial or clue can be retained.
export function relationalRisks(indexed:Map<string,any>,target:any){
  const all=[...indexed.entries()]
  const sources=all.filter(([id,v])=>!id.includes('P')&&(v.source==='source_script'||v.source==='brief_text'||
    v.source==='brief'&&['/raw','/premise','/source_script','/ending_constraint'].includes(v.path)))
  const risks:any[]=[]
  const add=(kind:string,paths:string[],pattern:RegExp,message:string)=>{
    const match=kind==='opening_order'
      ?all.find(([,v])=>v.source==='upstream'&&v.path==='/hook')??sources.find(([,v])=>pattern.test(v.text))
      :sources.find(([,v])=>pattern.test(v.text))
    if(!match)return
    const fields=all.filter(([,v])=>v.source==='target'&&paths.includes(v.path))
    if(!fields.length)return
    const ref=match[1], excerpt=ref.source==='upstream'?ref.text:ref.text.match(pattern)![0]
    risks.push({kind,message,paths,refs:[...fields.map(([id])=>id),match[0]],evidence:[
      ...fields.map(([,v])=>({...v,quote:v.text.slice(0,240)})),{...ref,quote:excerpt.slice(0,240)}
    ].map(({text,...rest})=>rest)})
  }
  if(Array.isArray(target?.beats))for(const [i,b] of target.beats.entries()){
    if(!Array.isArray(b?.dialogue))continue
    const lines=b.dialogue
    for(const [j,line] of lines.entries()){
      if(!/(?:谁|哪位|什么人).{0,18}[？?].{0,12}我.{0,5}(?:没|从未|不曾|根本不)/.test(line?.text))continue
      const k=lines.findIndex((v,n)=>n>j&&v.speaker_id!==line.speaker_id&&/^(?:就是|正是|是)?你(?:自己|本人|啊|呀|买的|签的|拿的)/.test(v.text))
      if(k<0)continue
      add('knowledge_order',[j,k].map(n=>'/beats/'+i+'/dialogue/'+n+'/text'),
        /[^。！？\n]{0,36}(?:问|谁)[^。！？\n]{0,45}(?:你自己|你本人|就是你|是你)[^。！？\n]{0,26}[。！][^。！？\n]{0,40}(?:从没|从未|没离开|否认|不曾)[^。！？\n]{0,32}/,
        '提问者在听到指认前已自辩。核对是否已有知情依据，否则把回应拆到对方指认之后。')
    }
  }
  const source=sources.map(([,v])=>v.text).join('。')
  const first=target?.beats?.[0]
  if(first&&typeof target.hook==='string'){
    const opening=[first.action,first.sound,...(Array.isArray(first.dialogue)?first.dialogue.map(l=>l?.text):[])].join(' ')
    for(const [,quote] of target.hook.matchAll(/[“「]([^”」。？！]{3,40})[。？！]?[”」]/g)){
      if(opening.includes(quote))continue
      const i=target.beats.findIndex(b=>Array.isArray(b?.dialogue)&&b.dialogue.some(l=>typeof l?.text==='string'&&l.text.includes(quote)))
      if(i<=0)continue
      const j=target.beats[i].dialogue.findIndex(l=>typeof l?.text==='string'&&l.text.includes(quote))
      add('opening_order',['/hook','/beats/0/action','/beats/'+i+'/dialogue/'+j+'/text'],new RegExp(quote.replace(/[.*+?^$()|[\]\\{}]/g,'\\$&')),
        '开场承诺的「'+quote+'」实际到第 '+(i+1)+' 段才说。核对已选开场与本稿起幅。有意倒叙须有可辨的回切依据。')
    }
  }
  const mark=/(?:印|写|刻|标|绣|签)(?:有|着|上|了)?.{0,16}(?:姓名|名字|全名|身份证号|签名|署名)/
  for(const [,v] of all){
    if(v.source!=='target'||!/(?:^|\/)(?:hook|alternate_hook|conflict|action|turn|ending|reveal|prompt|video_prompt|image_prompt|reveal_order)$/.test(v.path))continue
    const statement=v.text.replace(/“[^”]*”|「[^」]*」/g,'').split(/[。！？；\n]/).filter(s=>!uncertain.test(s))
    const conflicts=boundaryConflicts(source,v.text)
    if(conflicts.length){
      for(const message of conflicts){
        const speed=message.startsWith('保留原文动作')
        add(speed?'motion_tempo':'evidence_medium',[v.path],speed?/[^。！？\n]{0,44}(?:缓慢|慢慢|徐徐)[^。！？\n]{0,28}/:hiddenIdentity,message)
      }
    }else if(!mark.test(source)&&statement.some(s=>mark.test(s)&&!/(?:未|没有|不|无)(?:曾|能|再)?(?:写|印|刻|标|签)/.test(s)))
      add('evidence_medium',[v.path],/[^。！？\n]{0,48}(?:不揭晓|未揭晓|只听到|口述|指认|只说|不得新增证据)[^。！？\n]{0,40}/,
        '原作未提供姓名标记的依据。核对是否把口头说法或未知信息升级成书面物证，若无依据则删去该标记。')
    if(statement.some(s=>/(?:现实|实际|真实|画外).{0,36}(?:没有人影|空无一人|空着|有人坐|无人落座|没有任何人|没有任何动静|画外静止)/.test(s)))
      add('visibility_scope',[v.path],/[^。！？\n]{0,45}(?:保持画外|真实.{0,20}不揭晓|位置.{0,8}不可见)[^。！？\n]{0,30}/,
        '核对是否断言了画外对象的状态。保留已知动作和人物猜测，不能把未揭晓内容写成已证实事实。')
  }
  return risks
}
// Resolve only explicit opposing instructions on the same literal subject.
// A difference between the work and an adaptation alone is not a conflict.
export function adaptationConflict(data:any){
  const clauses=[data.requirements,data.ending_constraint,data.raw].filter(Boolean)
    .flatMap(text=>text.split(/[。；\n]/)).filter(text=>attribution(text).kind==='narration')
  for(const original of data.must_keep??[]){
    const subject=original.replace(/^(?:必须|务必|请|需要)?(?:保留|留下|维持)/,'').replace(/[。！\s]+$/,'')
    if(!subject)continue
    const instruction=clauses.find(text=>['删除','取消','删去','去掉','不要保留','不再保留','不得保留','改掉'].some(verb=>{
      const i=text.indexOf(verb+subject)
      return i>=0&&!/(?:禁止|不可|不得|勿|不要|不许)$/.test(text.slice(0,i))
    }))
    if(instruction)return {original,instruction,owner:'operations'}
  }
}
