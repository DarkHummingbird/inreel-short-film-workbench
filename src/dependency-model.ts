import {canonical,hash,now,check} from './common.ts'
import type {Project} from './store.ts'

export type Basis={brief:string,cast?:string,facts?:string,analysis?:string,roles?:string[],origin?:string[]}
export type Dependencies={
  version:1, choices:Record<string,Basis>, parts:Record<string,any>, pending:Record<string,string>,
  events:any[], manifests:Record<string,any>, reverse:Record<string,string[]>
}
export function dependencies(p:Project){
  check(!p.dependencies||p.dependencies.version===1,'此版本只能读取项目，请升级后再保存','version',409)
  return p.dependencies??={version:1,choices:{},parts:{},pending:{},events:[],manifests:{},reverse:{}}
}
export function contentKey(p:Project,ref:string,kind:string,body:any){
  return hash(canonical([p.id,p.episode?.number??0,ref,kind,JSON.parse(JSON.stringify(body))]))
}
export function event(p:Project,actor:string,action:string,ref:string,detail:any={}){
  const d=dependencies(p)
  d.events.push({n:d.events.length+1,actor,action,ref,at:now(),detail:structuredClone(detail)})
}
export function register(p:Project,ref:string,record:any){
  const d=dependencies(p)
  const row=JSON.parse(JSON.stringify(record))
  const key=contentKey(p,ref,'manifest',row)
  if(!d.manifests[key]){
    d.manifests[key]={ref,...row}
    for(const source of new Set<string>(row.sources??[])){
      if(!Object.hasOwn(d.reverse,source))Object.defineProperty(d.reverse,source,{value:[],enumerable:true,writable:true})
      d.reverse[source].push(key)
    }
  }
  return key
}
