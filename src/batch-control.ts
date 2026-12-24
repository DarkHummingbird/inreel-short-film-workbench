import {check,hash,canonical,Problem} from './common.ts'
import type {Project} from './store.ts'
import type {Operation} from './operations.ts'

export type BatchItem={target:string,version:string,action:string,job?:string,state:string,reason?:string,candidates?:any[],last_state?:string,preview?:string}
const target=(r:any)=>r.character_id??r.shot_id
export function planItems(op:Operation,version:string,requests:any[]){
  check(!op.items,'不可覆盖原批次')
  const keys=new Set<string>()
  op.items=[]
  for(const r of requests){
    const key=canonical([r.task,target(r)])
    if(keys.has(key))continue
    keys.add(key)
    op.items.push({action:r.task,target:target(r),version,preview:r.preview_token,
      ...(r.existing?{job:r.existing,state:'linked'}:r.asset?{state:r.blocked_asset?'needs_confirmation':'awaiting_selection',candidates:r.asset,...(r.blocked_asset?{reason:'source_changed'}:{})}:{state:'planned'})})
  }
}
export function batchSummary(p:Project,op:Operation){
  const counts:Record<string,number>={}
  const items=(op.items??[]).map(i=>{
    const j=i.job&&p.jobs[i.job]
    const state=i.state==='linked'&&j?.state==='succeeded'?'reused':
      ['linked','owned'].includes(i.state)?j?.state??i.last_state??'missing':i.state
    counts[state]=(counts[state]??0)+1
    return {target:i.target,action:i.action,job:i.job,state,reason:i.reason,...(i.candidates?{candidates:i.candidates}:{})}
  })
  return {id:op.id,kind:op.kind,paused:op.paused,total:items.length,counts,items}
}
// Runs inside the project write transaction. Failed creation is a durable
// item even when there is no job. A repair cannot re-claim any other state.
export function fillItems(op:Operation,requests:any[],create:(r:any)=>any,repair=false){
  const ids:string[]=[]
  if(op.paused)return ids
  for(const i of op.items??[]){
    if(i.state!==(repair?'creation_failed':'planned'))continue
    const r=requests.find(r=>target(r)===i.target&&r.task===i.action)
    try{
      check(r,'当前版本已不需要此目标','batch',409,'target_changed')
      if(r.asset){i.state=r.blocked_asset?'needs_confirmation':'reused';i.candidates=r.asset}
      else if(r.existing){i.job=r.existing;i.state='linked'}
      else{
        const {job,reused}=create({...r,preview_token:i.preview})
        i.state=reused?(job.state==='succeeded'?'reused':'linked'):'owned'
        i.job=job.id
        if(!reused)ids.push(job.id)
      }
      delete i.reason
    }catch(e){
      if(!(e instanceof Problem))throw e
      i.state=e.code==='preview_changed'?'needs_confirmation':'creation_failed'
      i.reason=e.code+(e.field?' · '+e.field:'')
    }
  }
  return ids
}
export function capacity(projectLimit=2,providerLimit=3){
  check([projectLimit,providerLimit].every(n=>Number.isSafeInteger(n)&&n>0),'并发配置无效')
  const active=new Map<string,number>()
  const waiting=new Set<()=>void>()
  return async function run<T>(project:string,providers:string[],execute:()=>Promise<T>){
    const keys=['project:'+project,...new Set(providers.map(s=>'provider:'+s))]
    const count=(k:string)=>active.get(k)??0
    while(keys.some((k,i)=>count(k)>=(i?providerLimit:projectLimit)))await new Promise<void>(wake=>waiting.add(wake))
    for(const k of keys)active.set(k,count(k)+1)
    try{return await execute()}finally{
      for(const k of keys)if(count(k)===1)active.delete(k);else active.set(k,count(k)-1)
      for(const wake of waiting)wake()
      waiting.clear()
    }
  }
}
export const batchVersion=(p:Project,language:string)=>hash(canonical([p.active['3'],p.active['4'],p.current['language:'+language],p.selected]))
