import {check} from './common.ts'
import type {Edit} from './promo-revision.ts'

export type Pace={
  direction:'shorten'|'extend'|'allow_more'|'allow_less'
  preferred_seconds?:number
  max_extra_seconds?:number
  priority?:number
}

function valid(ok:boolean,message:string){
  check(ok,message,'pace',422,'director_unverified')
}

// Only the director can open a budget. All unmentioned beats and all confirmed
// boards are immutable. A reserve is permission, never an instruction to spend.
export function allocatePace(beats:any[],changes:Edit[]){
  const requests=changes.filter(c=>c.pace)
  if(!requests.length)return changes
  const ids=new Set<string>()
  const limits=requests.map(c=>{
    const p=c.pace!
    const row=beats?.find(b=>b.beat_id===c.id)
    const ms=row?.budget_ms
    valid(!ids.has(c.id)&&c.target_ids?.length===1&&['timing','content'].includes(c.operation!)&&
      Number.isSafeInteger(ms)&&ms>=1000&&ms%1000===0,c.id+' 调时需单独指定一个已有整秒段落。合并同段意见，组内停顿只改内容')
    ids.add(c.id)
    const old=ms/1000
    const increase=p.direction==='extend'||p.direction==='allow_more'
    const reserve=p.direction==='allow_more'||p.direction==='allow_less'
    const cap=p.max_extra_seconds
    const target=p.preferred_seconds
    valid(['shorten','extend','allow_more','allow_less'].includes(p.direction)&&
      (reserve?target===undefined:cap===undefined)&&
      [target,cap,p.priority].every(n=>n===undefined||Number.isSafeInteger(n)&&n>0),
      c.id+' 主动调时可写 preferred_seconds，允许借时只写 max_extra_seconds')
    const sign=increase?1:-1
    const size=reserve ? cap??1 : target==null?1:sign*(target-old)
    valid(size>0&&(increase||reserve||size<old),c.id+' 当前 '+old+' 秒，目标须与调时方向一致，至少保留 1 秒')
    return {c,old,sign,reserve,size:increase?size:Math.min(size,old-1),delta:reserve?0:sign*size}
  })
  valid(limits.some(l=>!l.reserve),'只有可借用的段落，没有实际调时目标。请给出缩短或延长目标，组内改动作则删除 pace')
  let balance=limits.reduce((n,l)=>n+l.delta,0)
  const needed=Math.abs(balance)
  const reserves=limits.filter(l=>l.reserve&&l.sign*balance<0)
    .sort((a,b)=>(a.c.pace!.priority??5)-(b.c.pace!.priority??5)||b.size-a.size||
      beats.findIndex(v=>v.beat_id===a.c.id)-beats.findIndex(v=>v.beat_id===b.c.id))
  for(const l of reserves){
    l.delta=l.sign*Math.min(l.size,Math.abs(balance))
    balance+=l.delta
  }
  valid(!balance,'调时 '+[...ids].join('、')+' 需分配 '+needed+' 秒，已授权最多 '+(needed-Math.abs(balance))+
    ' 秒，还差 '+Math.abs(balance)+' 秒。请授权其他段落'+(balance>0?'缩短 allow_less':'延长 allow_more')+
    '。须在 changes 中为每个可借段单列 timing 和 pace，max_extra_seconds 填正整数秒。只在理由中提到不构成授权。条数不足时可减小幅度或保留段长改动作。未改动原稿')
  const ranges=new Map<string,{before_ms:number,after_ms:number}>()
  let cursor=0
  for(const b of beats){
    const item=limits.find(l=>l.c.id===b.beat_id)
    const delta=(item?.delta??0)*1000
    if(item)ranges.set(b.beat_id,{before_ms:b.budget_ms,after_ms:b.budget_ms+delta})
    cursor+=delta
  }
  valid(cursor===0,'调时后总长发生变化')
  return changes.map(c=>c.pace?{...c,allocation:ranges.get(c.id)}:c)
}

// Apply the ledger once, before requesting any prose. Replays must start on
// the same input version. Content patches cannot write the clock.
export function timedDraft(draft:any,changes:Edit[]){
  if(!changes.some(c=>c.allocation))return draft
  const copy=structuredClone(draft)
  for(const c of changes){
    if(!c.allocation)continue
    const b=copy.result.beats.find(v=>v.beat_id===c.id)
    valid(b?.budget_ms===c.allocation.before_ms,c.id+' 计时依据已变化，请重新审读')
    b.budget_ms=c.allocation.after_ms
  }
  return copy
}
