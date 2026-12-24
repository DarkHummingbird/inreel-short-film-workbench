import {canonical} from './common.ts'
import {boundaryConflicts,sourceText} from './story-constraints.ts'
import type {Edit} from './promo-revision.ts'
import {lineOrders,repeatedAfterEdit} from './director-dialogue.ts'

export const issueKey=(row:Edit,i:number)=>row.issue_id??'C'+(i+1)
const rowKey=row=>row.beat_id??row.shot_id
const targets=(c:Edit)=>c.target_ids??[c.id]

// Each issue keeps its acceptance test. Grouping writes never grants write
// access to intermediate rows or context-only references.
export function workOrder(changes:Edit[]){
  const rows=new Map<string,string[]>()
  changes.forEach((c,i)=>{
    for(const id of targets(c))rows.set(id,[...new Set([...(rows.get(id)??[]),issueKey(c,i)])])
  })
  return [...rows].map(([id,issues])=>({id,issues}))
}

export function changesSince(before:any[],after:any[]){
  const a=new Map(before.map(row=>[rowKey(row),row])),b=new Map(after.map(row=>[rowKey(row),row]))
  return [...new Set([...a.keys(),...b.keys()])].flatMap(id=>{
    const old=a.get(id),current=b.get(id)
    const fields=[...new Set([...Object.keys(old??{}),...Object.keys(current??{})])]
      .filter(key=>canonical(old?.[key]??null)!==canonical(current?.[key]??null))
    if(old&&current&&before.indexOf(old)!==after.indexOf(current))fields.push('order')
    return fields.length?[{id,fields,before:old,after:current}]:[]
  })
}

export function reviewExceptionSchema(ids:string[],sources:string[]=[]){
  const text={type:'string',minLength:1,maxLength:400,pattern:'\\S'}
  const properties={
    cause:{enum:['regression','missed']},kind:{enum:['fact','causality','disclosure','execution','upstream']},
    target_id:{enum:ids},quote:text,basis_id:{enum:['brief',...ids,...sources]},basis_quote:text,
    consequence:text,change:text,acceptance:text
  }
  return {type:'array',items:{type:'object',additionalProperties:false,properties,required:Object.keys(properties)}}
}

function evidence(row:any){
  return [row?.action,row?.sound,row?.reveal,row?.start_state,row?.end_state,row?.framing,
    ...(row?.dialogue??[]).map(l=>l.text)].filter(t=>typeof t==='string')
}
function cites(parts:string[],quote:string){
  return !!quote&&quote.trim().length>=2&&parts.some(t=>t.includes(quote.trim()))
}

// A new blocking issue must point to two actual, distinct pieces of evidence.
// Creative preference and timing do not have an exception category.
export function verifyFollowUp(input:any,checks:any,exceptions:any[]=[]){
  const m=input.review_material,source=sourceText({...input,source_script:m.source_script})
  const rows=m.beats??m.shots
  const find=(id:string)=>rows.find(r=>rowKey(r)===id)
  const changed=new Set((m.revision_diff??[]).map(r=>r.id))
  const edits:Edit[]=[],notes:string[]=[],decisions:string[]=[],unverified:string[]=[]
  const checkRows=m.previous_changes.map((c:Edit,i:number)=>{
    const key=issueKey(c,i),r=checks[key]
    const ids=targets(c),present=ids.every(id=>find(id))
    const label=key+' · '+ids.join('、')
    const unchanged=m.revision_diff&&ids.every(id=>!changed.has(id))
    const partial=m.shots&&m.review_stage&&c.operation==='content'&&c.required!==false&&
      m.revision_diff?.some(d=>ids.includes(d.id)&&d.before&&d.after)?ids.filter(id=>!changed.has(id)):[]
    const duplicate=repeatedAfterEdit(m,c)||(partial.length?'仍未修改 '+partial.join('、'):'')
    const unresolved=!!duplicate||r.outcome==='unresolved'||(!r.resolved&&r.outcome!=='uncertain'&&m.review_stage)
    if(unresolved||unchanged&&m.review_stage&&r.resolved&&c.required!==false){
      if(present)edits.push({...c,issue_id:key})
      else unverified.push(label+' 原段已重组，需要核对承接段')
    }
    const resolved=r.resolved&&r.outcome!=='uncertain'&&!unresolved&&!(unchanged&&m.review_stage&&c.required!==false)
    const message=label+' · '+(resolved?'已落实':unresolved||unchanged?'未落实':'待人确认')+'　'+(duplicate||r.note)
    if(!resolved)notes.push(message)
    return message
  })
  for(const e of exceptions){
    const basis=m.script_beats?.find(b=>'script/'+b.beat_id===e.basis_id)??find(e.basis_id)
    const same=e.quote.trim()===e.basis_quote.trim()
    const valid=cites(evidence(find(e.target_id)),e.quote)&&!same&&
      cites(e.basis_id==='brief'?[source]:evidence(basis),e.basis_quote)&&
      (e.cause!=='regression'||changed.has(e.target_id)||changed.has(e.basis_id))&&
      !boundaryConflicts(source,e.change,e.acceptance).length
    const label=e.target_id+' · '+(e.cause==='missed'?'重大遗漏':'改动影响')+'　'+e.consequence
    if(!valid){
      notes.push(label+'（依据不足，未自动派发）')
      continue
    }
    const explanation=label+'　「'+e.quote+'」与 '+e.basis_id+'「'+e.basis_quote+'」'
    if(e.kind==='upstream'){
      unverified.push(explanation)
      continue
    }
    decisions.push(explanation)
    if(!edits.some(c=>targets(c).includes(e.target_id)&&c.acceptance===e.acceptance)){
      edits.push({id:e.target_id,target_ids:[e.target_id],operation:'content',change:e.change,
        acceptance:e.acceptance,reason:explanation,required:true})
    }
  }
  return {checks:checkRows,notes,edits,decisions,unverified}
}

// Structural ranges may never overlap another structural range. For dialogue,
// only opposite explicit actions on the very same line require arbitration.
export function opposingEdits(rows:any[],material:any){
  const pairs:number[][]=[]
  const lines=(material.beats??material.shots).flatMap(b=>b.dialogue??[]).map(l=>l.line_id).filter(Boolean)
  const known=new Set<string>(lines)
  const orders=rows.map(r=>lineOrders(r.change,known))
  rows.forEach((a,i)=>rows.slice(i+1).forEach((b,n)=>{
    if(!a.target_ids.some(id=>b.target_ids.includes(id)))return
    const structural=r=>['structure','narrative'].includes(r.operation)
    const left=orders[i],right=orders[i+n+1]
    if(structural(a)&&structural(b)||lines.some(l=>left.keep.has(l)&&right.drop.has(l)||left.drop.has(l)&&right.keep.has(l)))pairs.push([i,i+n+1])
  }))
  return pairs
}

export function numberedEdits(changes:Edit[],history:any[]){
  const prior=new Set<string>(history.flatMap(h=>h.changes.map(issueKey)))
  const previous:Edit[]=history.at(-1)?.changes??[]
  // A carried issue can also be returned by this round's independent review.
  // Keep the original C identifier, never collapse different acceptance tests.
  const distinct:Edit[]=[]
  for(const c of changes){
    const existing=distinct.find(d=>d.operation===c.operation && canonical([...targets(c)].sort())===canonical([...targets(d)].sort())
      && d.change===c.change && (d.acceptance??d.change)===(c.acceptance??c.change))
    if(!existing)distinct.push(c)
    else if(!existing.issue_id&&c.issue_id)existing.issue_id=c.issue_id
  }
  changes=distinct
  const assigned=new Set(changes.map(c=>c.issue_id).filter(Boolean))
  let next=1
  return changes.map(c=>{
    const same=previous.find(row=>row.issue_id&&!assigned.has(row.issue_id)&&
      canonical(targets(row))===canonical(targets(c))&&row.operation===c.operation&&
      (row.change===c.change||!!row.acceptance&&row.acceptance===c.acceptance))
    while(prior.has('C'+next)||assigned.has('C'+next))next++
    const issue_id=c.issue_id??same?.issue_id??'C'+next++
    assigned.add(issue_id)
    return {...c,issue_id}
  })
}

