import {crossScriptWrite} from './director-staging.ts'
import {check,clean} from './common.ts'
import {resolveCuts} from './director-cut.ts'
import {allocatePace,type Pace} from './director-timing.ts'
import {dialogueConflict,lineAliases} from './director-dialogue.ts'

// Only expand prose. A nickname must never grant additional write access.
function resolveReferences(text:string,ids:string[],targets:string[],field:'change'|'acceptance',lines:ReturnType<typeof lineAliases>){
  const mentions:string[]=[]
  const issues=new Set<string>()
  const value=text.replace(/“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|\bL\d+\b(?!-[\w])|\b(?:B\d+|shot_\d+|S\d+)(?:[_-](?!(?:B|S|shot_)\d+(?:\b|_))[A-Za-z0-9_]+)*\b/gi,(token,offset)=>{
    if(/^[“「"]/.test(token))return token
    if(/^L/i.test(token)){
      const candidates=lines(token)
      if(candidates.length>1)issues.add(token+' 对应多个台词编号，请明确使用 '+candidates.join('、'))
      return candidates.length===1?candidates[0]:token
    }
    const options=ids.includes(token)?[token]:ids.filter(id=>id.startsWith(token+'_')||id.startsWith(token+'-'))
    if(options.length!==1){
      issues.add(token+(options.length?' 对应多个段号，请明确使用 '+options.join('、'):' 涉及不存在的段号，可用 '+ids.join('、')))
      return token
    }
    const id=options[0]
    mentions.push(id)
    if(field==='change'&&!targets.includes(id)&&/(?:修改|调整|重写|缩短|延长|压缩|改写|删除|删去)\s*$/.test(text.slice(0,offset)))
      issues.add('不可要求修改范围外的段落 '+id)
    return id
  })
  check(!issues.size,[...issues].join('。'),field,422,'director_unverified')
  return {value,mentions}
}

export type Edit={id:string,issue_id?:string,context_ids?:string[],linked_review?:{id:string,reason:string},reason?:string,required?:boolean,change:string,operation?:string,target_ids?:string[],remove_line_ids?:string[],
  acceptance?:string,pace?:Pace,allocation?:{before_ms:number,after_ms:number}}
export function directorEdits(material:any,r:any,individual=false):Edit[]{
  const writing=Array.isArray(material.beats)
  const ids:string[]=writing?material.beats.map(b=>b.beat_id):material.shots.map(s=>s.shot_id)
  const lines=lineAliases(writing?material.beats:[])
  const fail=(ok:boolean,msg:string)=>check(ok,msg,'director',422,'director_unverified')
  const keys=r?.revision_ids, actions=r?.actions, plan=r?.edit_plan
  fail(Array.isArray(keys)&&Array.isArray(actions)&&actions.length>0&&(material.automatic_revision||keys.length<=5)&&
    (!keys.length||keys.length===actions.length)&&(!plan||(Array.isArray(plan)&&plan.length===keys.length)),
    '每条退改须有一个主编号、一条意见和一个对应操作')
  const assigned=new Set<string>()
  const edits=keys.map((id:string,i:number)=>{
    const raw=clean(actions[i])
    const pace=plan?.[i]?.pace
    const criteria=plan?.[i]?.acceptance
    const op=plan?.[i]?.operation??'content'
    const targets=plan?.[i]?.target_ids??[id]
    fail(!!raw && (!plan || !!plan[i]?.operation && Array.isArray(plan[i]?.target_ids)) &&
      ['content','timing','structure','narrative','upstream'].includes(op),'操作缺失或不支持')
    fail(ids.includes(id)&&targets.includes(id),id+' 未匹配目标 '+JSON.stringify(targets).slice(0,120)+'，请将本条主编号与实际修改范围配对')
    fail(targets.every(t=>ids.includes(t)),id+' 含不存在的编号 '+targets.filter(t=>!ids.includes(t)).join('、').slice(0,120)+'，仅用现有段号')
    fail(targets[0]===id,id+' 应对应目标首项，收到 '+JSON.stringify(targets).slice(0,120))
    for(const t of targets){
      fail(material.automatic_revision||!assigned.has(t),t+' 涉及重复或相互冲突的意见，请合并处理')
      assigned.add(t)
    }
    const context=plan?.[i]?.context_ids??[]
    fail(context.every(t=>ids.includes(t)),id+' 引用段落不存在')
    const {value:change,mentions}=resolveReferences(raw,ids,targets,'change',lines)
    const acceptance=criteria&&resolveReferences(criteria,ids,targets,'acceptance',lines).value
    if(!acceptance){
      const known=ids.filter(t=>change.includes(t))
      fail((!mentions.length&&!known.length)||targets.some(t=>change.includes(t)),id+' 与意见正文的编号不一致')
    }
    if(writing&&op!=='upstream'){
      const conflict=dialogueConflict(material.beats,targets,change,acceptance)
      check(!conflict,conflict,'change',422,'director_unverified')
    }
    if(material.repair_context)fail(op==='content'||op==='upstream','字段补正不能调整结构')
    if(!writing&&op==='content')fail(!crossScriptWrite(change+'。'+(acceptance??'')),
      '将局部调度记入 staging，分镜仅改本组，剧情与锁定台词用 upstream')
    if(!writing)fail(op==='content'||op==='upstream','已确认剧本的分镜仅可组内修改，跨组调整须退回上游')
    const requested=plan?.[i]?.remove_line_ids
    fail(requested===undefined||(!writing&&op==='content'),'只有分镜 content 可指定制作删句')
    const cuts=material.automatic_revision?(requested??[]):!writing&&op==='content'?resolveCuts(material.shots,targets,change,requested,material.fact_table?.required??material.must_keep):[]
    if(pace)fail(writing&&!material.repair_context&&targets.length===1&&['timing','content'].includes(op),id+' 仅剧本单段内容或调时可带 pace')
    if(op==='content'&&pace)fail(!/(?:删除|删去|合并|拆分|取消|移除|新增|调换)(?:该段|本段|段落|整段|第\d+段|\s*B\d+)(?!的)/.test(change),id+' 调时不能改变段落结构')
    if(op==='content'&&!pace&&!material.automatic_revision){
      // A verified restatement of this row's clock is not a timing request.
      // Check the rest of the instruction too, including an explicit override.
      const ms=targets.length===1?(writing?material.beats:material.shots)[ids.indexOf(id)]?.[writing?'budget_ms':'duration_ms']:null
      const instruction=change.replace(/(?:预算|段长|本段时长)\s*(?:仍为|仍是|维持在?|保持在?|不变[，,]?\s*为)\s*(\d+(?:\.\d+)?)\s*(毫秒|秒)(?=\s*(?:[。，,；;！!]|$))/g,
        (s,n,unit)=>Number(n)*(unit==='秒'?1000:1)===ms?'':s)
      fail(!/(?:删除|删去|合并|拆分|取消|移除|新增|调换)(?:该段|本段|段落|整段|第\d+段|\s*(?:B\d+|shot_\d+))|(?:预算|段长|本段时长|时长由|压缩至|延长至|缩短至|匀出).{0,16}(?:秒|毫秒)/i.test(instruction),id+' 内容修改不能删段或改变段长')
    }
    if(op==='timing'&&!pace)fail(targets.length>=2,'调时必须同时列出增减时长的段落')
    if(op==='structure'||op==='narrative'){
      if(/删除|删去|合并/.test(change))fail(targets.length>=2,'删除或合并须列出承接段')
      fail(targets.every((t,j)=>ids.indexOf(t)===ids.indexOf(id)+j),'结构调整须按原顺序列出连续范围，包含承接段')
    }
    if(!pace&&op!=='content'&&op!=='upstream')fail(mentions.every(t=>targets.includes(t)||context.includes(t)),id+' 变动的段落必须全部纳入范围')
    if(op==='upstream')fail(keys.length===1,'上游退回单独提交')
    return {id,change,...(context.length?{context_ids:context}:{}),...(plan?.[i]?.linked_review?{linked_review:plan[i].linked_review}:{}),
      ...(acceptance?{acceptance}:{}),...(pace?{pace}:{}),...(cuts.length?{remove_line_ids:cuts}:{}),...(plan?{operation:op,target_ids:targets}:{})}
  })
  return individual||material.automatic_revision?edits:allocatePace(material.beats,edits)
}

// Replace authorized spans only. A structural edit can mint new IDs within its
// boundaries, but may never borrow an ID from another span.
export function reviseBeats(original:any[],rows:any[],changes:Edit[]){
  const requireValid=(ok:boolean,msg:string)=>check(ok,msg,'beats',422,'text_invalid_revision')
  const ids=original.map(b=>b.beat_id)
  const incoming=rows.map(b=>b?.beat_id)
  requireValid(incoming.every(id=>clean(id))&&new Set(incoming).size===incoming.length,'段号缺失或重复，收到 '+incoming.join(','))
  const result:any[]=[]
  let pos=0
  const total=(list:any[])=>list.reduce((n,b)=>n+b.budget_ms,0)
  const priorLines=new Map(original.flatMap(b=>b.dialogue.map(l=>[l.line_id,l])))
  for(let i=0;i<ids.length;i++){
    const id=ids[i]
    const owned=changes.filter(c=>(c.target_ids??[c.id]).includes(id))
    const edit=owned.find(c=>['structure','narrative'].includes(c.operation??''))??owned[0]
    const span=['structure','narrative'].includes(edit?.operation??'')
    if(span){
      const group=edit!.target_ids!
      const after=ids[i+group.length]
      const end=after===undefined?rows.length:incoming.indexOf(after,pos)
      const slice=rows.slice(pos,end)
      requireValid(end>pos&&slice.every(b=>!ids.includes(b.beat_id)||group.includes(b.beat_id)),id+' 结构修改越界或缺少承接段，请保留范围外编号')
      if(edit!.operation==='narrative')requireValid(group.length===slice.length&&group.every(t=>slice.some(b=>b.beat_id===t)),id+' 调换叙事顺序须保留原段号')
      result.push(...slice)
      pos=end
      i+=group.length-1
    }else{
      requireValid(incoming[pos]===id,'请保留原编号并只提交一次 '+id+'，收到 '+incoming.join(','))
      const row=rows[pos++]
      const budget=edit?.allocation?.after_ms??(edit?.operation==='timing'?row.budget_ms:original[i].budget_ms)
      result.push(!edit?original[i]:{...(edit.operation==='timing'?original[i]:row),budget_ms:budget})
    }
  }
  requireValid(pos===rows.length,'范围外不得新增段落')
  for(const c of changes.filter(c=>c.operation==='timing'&&!c.pace)){
    const inGroup=b=>c.target_ids!.includes(b.beat_id)
    requireValid(total(result.filter(inGroup))===total(original.filter(inGroup)),c.id+' 调时范围的总时长须保持 '+total(original.filter(inGroup))+' ms')
  }
  for(const b of result){
    requireValid(Array.isArray(b.dialogue),b.beat_id+' 缺少对白数组')
    for(const l of b.dialogue){
      const source=priorLines.get(l?.line_id)
      requireValid(!!l&&(!source||source.speaker_id===l.speaker_id),b.beat_id+' 不可对调已有台词的说话人')
      if(source?.audio_source)requireValid(source.audio_source===l.audio_source,b.beat_id+' 不可擅自改变原台词的声源')
    }
  }
  return result
}
