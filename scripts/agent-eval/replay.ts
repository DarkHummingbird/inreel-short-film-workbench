import {canonical,hash} from '../../src/common.ts'
import assert from 'node:assert/strict'

export const digest=(value:any)=>hash(canonical(JSON.parse(JSON.stringify(value))))
// Preserve repeated identity and order. Only volatile UUIDs get stable aliases.
export function normalizer(){
  const ids=new Map<string,string>()
  return (value:any)=>JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi,id=>{
    if(!ids.has(id))ids.set(id,'$uuid'+ids.size)
    return ids.get(id)!
  }))
}
export function replay(steps:any[],answers:Record<string,any>){
  const normalize=normalizer()
  const trace:{stage:string,request:string,answer:string|null,fault?:string}[]=[]
  let valid=true
  const exchange=(stage:string,input:any,response:any,fault?:string)=>{
    const step=steps[trace.length]
    const request=digest(normalize(input))
    const answer=fault?null:digest(normalize(response))
    const observed={stage,request,answer,...(fault?{fault}:{})}
    trace.push(observed)
    // Errors may be caught inside the worker. A bad sequence stays failed.
    if(!step||canonical(step)!==canonical(observed)||answer&&(!Object.hasOwn(answers,answer)||digest(answers[answer])!==answer)){
      observed.stage='mismatch'
      if(observed.fault)observed.fault='unexpected'
      valid=false
      throw new Error('sequence_mismatch')
    }
    if(fault==='disconnect')throw new TypeError('offline',{cause:{code:'ECONNRESET'}})
    // Use the verified template instantiated with this run's job identifiers.
    return structuredClone(response)
  }
  const finish=()=>assert.ok(valid&&trace.length===steps.length,'sequence_mismatch')
  return {exchange,finish,trace}
}
