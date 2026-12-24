import assert from 'node:assert/strict'
import {randomInt} from 'node:crypto'
import {dimensions} from '../../src/promo-audience.ts'
import {digest} from './replay.ts'

type Outcome=boolean|'unknown'|'excluded'
export function ratio(rows:Outcome[]){
  const numerator=rows.filter(v=>v===true).length
  const denominator=rows.filter(v=>typeof v==='boolean').length
  const unknown=rows.filter(v=>v==='unknown').length
  const excluded=rows.filter(v=>v==='excluded').length
  assert.equal(rows.length,denominator+unknown+excluded)
  return {numerator,denominator,unknown,excluded,value:denominator?numerator/denominator:null}
}
export function costs(rows:{id:string,amount:number|null,currency:string,reused?:boolean}[],accepted:number){
  assert.ok(Number.isSafeInteger(accepted)&&accepted>=0)
  const entries=new Map<string,number|null>()
  let excluded=0
  const currency=rows.find(r=>!r.reused)?.currency??null
  for(const r of rows){
    if(r.reused){excluded++;continue}
    assert.ok(r.id&&currency&&r.currency===currency)
    assert.ok(r.amount===null||Number.isFinite(r.amount)&&r.amount>=0)
    if(entries.has(r.id)){
      assert.equal(entries.get(r.id),r.amount)
      excluded++
    }else entries.set(r.id,r.amount)
  }
  const known=[...entries.values()].filter((n):n is number=>n!==null)
  const unknown=entries.size-known.length
  const numerator=known.length?known.reduce((s,n)=>s+n,0):null
  const complete=entries.size>0&&!unknown
  return {currency,numerator,denominator:accepted,unknown,excluded,complete,value:complete&&accepted?numerator!/accepted:null}
}
type Repair={solved:boolean,damage:boolean}|null
export const effective=(rows:Repair[])=>ratio(rows.map(r=>r===null?'unknown':r.solved&&!r.damage))
type Review={truth:boolean|null,decision:'block'|'allow'|'refer'|'suggest'}
export function judgement(rows:Review[]){
  const rate=(truth:boolean)=>ratio(rows.map(r=>r.truth===null?'unknown':r.truth!==truth?'excluded':
    r.decision==='refer'?'unknown':truth?r.decision!=='block':r.decision==='block'))
  return {false_positive:rate(false),miss:rate(true),referred:rows.filter(r=>r.decision==='refer').length}
}
type Journey={scope:'T1'|'T2'|'T3',completed:boolean|null,resumed?:boolean,rewritten?:boolean,auto_selected?:boolean,cancelled?:boolean}
export function journeys(rows:Journey[]){
  return Object.fromEntries(['T1','T2','T3'].map(scope=>{
    const group=rows.filter(r=>r.scope===scope)
    const rate=(include:boolean)=>ratio(group.map(r=>r.auto_selected?'excluded':r.cancelled?(include?false:'excluded'):
      r.completed===null?'unknown':r.completed&&!r.resumed&&!r.rewritten))
    return [scope,{first:rate(false),including_cancelled:rate(true),resumed:group.filter(r=>r.resumed).length,
      manual_rewrite:group.filter(r=>r.rewritten).length,automated_choice:group.filter(r=>r.auto_selected).length,
      cancelled:group.filter(r=>r.cancelled).length,completed:group.filter(r=>r.completed).length}]
  }))
}
export function elapsed(rows:(number|null)[]){
  const ordered=rows.filter((v):v is number=>v!==null).sort((a,b)=>a-b),n=ordered.length
  assert.ok(ordered.every(v=>Number.isFinite(v)&&v>=0))
  return {n,unknown:rows.length-n,median:n?(ordered[(n-1)>>1]+ordered[n>>1])/2:null,p95:n?ordered[Math.ceil(n*.95)-1]:null}
}
export function arrival(items:{role:string,rule:string,received:boolean|null}[]){
  const seen=new Map<string,boolean|null>()
  for(const row of items){
    const id=JSON.stringify([row.role,row.rule]),prior=seen.get(id)
    seen.set(id,prior===true||row.received===true?true:prior===false||row.received===false?false:null)
  }
  return ratio([...seen.values()].map(v=>v??'unknown'))
}
export function usability(items:{first:boolean|null,format_repaired:boolean}[]){
  return {first:ratio(items.map(v=>v.first===true)),not_returned:items.filter(v=>v.first===null).length,
    format_repairs:items.filter(v=>v.format_repaired).length}
}
export function adoption(items:{seen:boolean,adopted:boolean|null}[]){
  return {rate:ratio(items.map(v=>!v.seen?'excluded':v.adopted??'unknown')),unseen:items.filter(v=>!v.seen).length}
}

export const axes=Object.keys(dimensions)
type Score={value:number,evidence:string}
type Ballot={judge:string,scores:Record<string,Score>}
// Keep the private order key out of the reviewer payload.
export function blindPair(a:string,b:string,draw=()=>randomInt(2)){
  assert.ok(typeof a==='string'&&typeof b==='string'&&a.trim()&&b.trim())
  const flip=draw()
  assert.ok(flip===0||flip===1)
  return {privateOrder:flip?['B','A']:['A','B'],visible:{left:flip?b:a,right:flip?a:b,dimensions}}
}
export function scorecard(hardFailures:string[],votes:Ballot[]){
  if(hardFailures.length)return {status:'blocked',count:hardFailures.length}
  assert.ok(votes.length<=3&&votes.every(v=>v.judge.trim())&&new Set(votes.map(v=>v.judge.trim())).size===votes.length)
  const valid=(s?:Score)=>!!s&&Number.isInteger(s.value)&&s.value>=1&&s.value<=5&&!!s.evidence?.trim()
  if(votes.length<2||votes.slice(0,2).some(v=>axes.some(k=>!valid(v.scores[k]))))return {status:'not_evaluated'}
  const disputes=axes.filter(k=>Math.abs(votes[0].scores[k].value-votes[1].scores[k].value)>=2)
  const pending=disputes.filter(k=>!valid(votes[2]?.scores[k]))
  const initial=axes.map(k=>({axis:k,scores:votes.slice(0,2).map(v=>v.scores[k].value),
    third:disputes.includes(k)&&!pending.includes(k)?votes[2].scores[k].value:null}))
  return {status:pending.length?'third_required':'reviewed',pending,initial,
    agreement:ratio(axes.map(k=>!disputes.includes(k))),ballot_hashes:votes.map(digest)}
}

// Each pair is one story. A different release may change one named factor only.
export function comparePairs(pairs:any[],factor:'model'|'skill'|'reviewer'|'policy'){
  const families=new Set<string>()
  const tally=()=>({win:0,tie:0,loss:0,failed:0,not_evaluated:0})
  const first=tally(),final=tally()
  for(const {family,left,right} of pairs){
    assert.ok(family&&!families.has(family))
    families.add(family)
    const keys=['model','skill','reviewer','policy','input','prompt','thinking','stream','context','visible','version','budget','price']
    for(const item of [left,right])assert.ok(keys.every(k=>item.config[k]!=null)&&Object.keys(item.config).length===keys.length)
    assert.deepEqual(keys.filter(k=>digest(left.config[k])!==digest(right.config[k])),[factor])
    for(const [phase,counts] of [['first',first],['final',final]] as const){
      const a=left[phase],b=right[phase]
      if(a==='failed'||b==='failed')counts.failed++
      else if(!Number.isFinite(a)||!Number.isFinite(b))counts.not_evaluated++
      else counts[b>a?'win':b<a?'loss':'tie']++
    }
  }
  return {factor,families:families.size,first,final}
}
type ScreeningRef={shot:string,start_ms:number,end_ms:number,file_version:string|null}
// A valid join establishes provenance only. It never supplies a viewing score.
export function screening(refs:Partial<Record<'board'|'sheet'|'asset'|'delivery',ScreeningRef>>){
  const stages=['board','sheet','asset','delivery'] as const
  const missing=stages.filter(k=>!refs[k]?.file_version)
  if(missing.length)return {status:'not_evaluated',missing}
  const base=refs.board!
  if(!base.shot||!Number.isInteger(base.start_ms)||!Number.isInteger(base.end_ms)||
    base.start_ms<0||base.end_ms<=base.start_ms||stages.some(k=>digest(refs[k])!==digest(base)))
    return {status:'version_mismatch'}
  return {status:'ready_for_human',ref:digest(base)}
}
