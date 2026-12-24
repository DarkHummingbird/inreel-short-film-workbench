import {stagedScript,type StagingRecord} from './director-staging.ts'
import {check} from './common.ts'
import type {Edit} from './promo-revision.ts'

export type DirectorCut={shot_id:string,line_id:string,speaker_id:string,text:string,reason:string}

// Only an authenticated director response can grant this authority. Do not
// infer cuts from a missing cue, a reviewer suggestion or a board patch.
export function resolveCuts(shots:any[],targets:string[],change:string,requested?:string[],mustKeep:string[]=[]){
  const lines=shots.filter(s=>targets.includes(s.shot_id)).flatMap(s=>s.dialogue??[])
  const fail=(ok:boolean,message:string)=>check(ok,message,'director',422,'director_unverified')
  const instruction=change.split('验收时确认')[0]
  // Historical reports sometimes give the command only in a standalone clause.
  const commands=instruction.split(/[，。；\n]/).map(s=>s.trim()).filter(s=>
    /^(?:删除|删去|删掉|移除|去掉|取消|省略)/.test(s)&&!/(?:前|后|之间)的|停顿|停留|重复的|多余的/.test(s))
  const inferred=commands.flatMap(s=>s.match(/^(?:删除|删去|删掉|移除|去掉|取消|省略)\s*(?:台词|对白)?\s*([A-Za-z][\w-]*)\s*(?:台词|对白)?$/)?.slice(1)??[])
  const ids=requested??inferred
  fail(Array.isArray(ids)&&new Set(ids).size===ids.length,'remove_line_ids 必须逐句列出不重复的编号')
  fail(inferred.every(id=>ids.includes(id)),'删除指令与 remove_line_ids 不一致，请核对编号')
  if(lines.length&&commands.some(s=>/台词|对白|\bL\d+\b/.test(s)))fail(!!ids.length,'请用 remove_line_ids 明确要删的台词编号')
  for(const id of ids){
    fail(typeof id==='string'&&lines.filter(l=>l.line_id===id).length===1,'删句编号 '+id+' 不在本次目标组内或无法唯一定位')
    const line=lines.find(l=>l.line_id===id)
    const locked=mustKeep.some(rule=>typeof rule==='string'&&(
      rule.trim()===line.text||rule.trim()===id||
      /必留|必须保留|不得删|保留原句|原话/.test(rule)&&
        (rule.split(/[^A-Za-z0-9_-]+/).includes(id)||line.text&&rule.includes(line.text))))
    fail(!locked,id+' 是明确必留的台词，改调度或请求上游确认')
    fail(!instruction.split(/[，。；\n]/).some(s=>/(?:保留|不删|不得删|禁止删|不要删|无需删)/.test(s)&&
      s.split(/[^A-Za-z0-9_-]+/).includes(id)),'同一句台词不能同时要求删除和保留 '+id)
  }
  return ids
}

export function cutDecisions(shots:any[],edits:Edit[]):DirectorCut[]{
  return edits.flatMap(edit=>(edit.remove_line_ids??[]).map(id=>{
    const shot=shots.find(s=>s.dialogue.some(l=>l.line_id===id))
    const {line_id,speaker_id,text}=shot.dialogue.find(l=>l.line_id===id)
    return {shot_id:shot.shot_id,line_id,speaker_id,text,reason:edit.change}
  }))
}

// A production edition, scoped to this board and its confirmed script version.
// Never write back to the confirmed script or to historical job inputs.
export function applyCuts(script:any,cuts:DirectorCut[]=[],staging:StagingRecord[]=[]){
  script=stagedScript(script,staging)
  if(!cuts.length||!script?.beats)return script
  const removed=new Set(cuts.map(c=>c.line_id))
  return {...script,beats:script.beats.map(b=>({...b,dialogue:b.dialogue.filter(l=>!removed.has(l.line_id))}))}
}

export function cutDraft(base:any,cuts:DirectorCut[]){
  if(!cuts.length)return base
  const removed=new Set(cuts.map(c=>c.line_id))
  return {...base,result:{...base.result,shots:base.result.shots.map(s=>({...s,
    dialogue:s.dialogue.filter(l=>!removed.has(l.line_id))}))}}
}

export function verifyCut(shots:any[],cuts:DirectorCut[]=[]){
  if(!cuts.length)return
  const active=new Set(shots.flatMap(s=>s.dialogue.map(l=>l.text)))
  const problems:string[]=[]
  for(const shot of shots){
    const prose=[shot.action,shot.start_state,shot.end_state,shot.continuity].join('\n')
    const tokens=new Set(prose.split(/[^A-Za-z0-9_-]+/))
    for(const c of cuts)if(tokens.has(c.line_id)||shot.dialogue.some(l=>l.line_id===c.line_id)||
        (c.text&&!active.has(c.text)&&(c.text.length>=4&&prose.includes(c.text)||prose.includes('“'+c.text+'”'))))
      problems.push(shot.shot_id+' 仍引用导演已删除的 '+c.line_id+'，请同步修改声画和起声')
  }
  check(!problems.length,problems.join('；'),'shots',422,'text_invalid_revision')
}
