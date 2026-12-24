import {canonical,hash} from './common.ts'

// Code-reviewed releases only. No project content or user-provided case text.
// Append a withdrawal to supersede a release, never edit a historical version.
type Release={version:number,status:'draft'|'approved'|'withdrawn',authorized:boolean,reviewed:boolean,reason?:string}
const releases:readonly Release[]=[{version:1,status:'draft',authorized:false,reviewed:false}]
const advice={
  binding:'核实素材用途与绑定版本，重新编译标签。',
  vfx:'只修正证据对应的场景正文，重新核对引用。'
}
export function caseAdvice(task:string,owner:string,paths:string[],history:readonly Release[]=releases){
  const latest=history.at(-1)
  if(task!=='video'||latest?.status!=='approved'||!latest.reviewed||!latest.authorized||!paths.length)return
  if(owner!=='binding'&&owner!=='vfx')return
  if(!paths.every(path=>owner==='binding'?/^\/video_references\/\d+\/role$/.test(path):path==='/video_prompt/scene'))return
  const snapshot={id:'E10',version:latest.version,task,owner,advice:advice[owner]}
  return {...snapshot,digest:hash(canonical(snapshot))}
}
