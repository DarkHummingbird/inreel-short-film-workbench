import {clone,fixture} from '../src/common.ts'
import {createProject} from '../src/store.ts'
import {apply,put} from '../src/workflow.ts'

export const actor='dir_zhou', op='op_lin', requirement='必须保留耳后紫色胎记。'
export function sample(raw='《末班车之后》阿哲和小林在车站分别。',extra={},attachment?:string){
 const p=createProject('只读回归',op)
 if (attachment) {
   const ref='script_doc@v1'
   p.assets[ref]={ref,kind:'script',text:attachment}
   extra={...extra,source_ref:ref}
 }
 const brief=apply(p,op,'brief.submit',{data:{raw,requirements:requirement,...extra}})
 const concept=put(p,actor,'concept',{},brief.ref)
 p.active['1']='check1'
 p.confirmations.check1={ref:'check1',artifact_ref:concept.ref}
 function approve(){
   const script=put(p,actor,'script',clone(fixture.script),'check1')
   apply(p,actor,'submit',{ref:script.ref})
   apply(p,op,'decide',{ref:script.ref,decision:'approve'})
   return script
 }
 const script=approve()
 const shots=clone(fixture.shots)
 const board=apply(p,actor,'artifact',{type:'storyboard',data:{
  shots,total_duration_ms:shots.reduce((a,s)=>a+s.duration_ms,0),production:{},references:{},keyframes:{}}})
 const portrait={task:'reference',character_id:script.data.characters[0].character_id,prompt_only:true}
 return {p,board,script,brief,approve,shots:board.data.shots,portrait}
}

// No filesystem, service or external transport. Simulate a fresh read on each worker step.
export function memory(p:any){
 return {get:()=>clone(p),update:(_:string,f:any)=>({result:f(p),version:++p.version})} as any
}

// Exercise the wire format with a stubbed transport and no real credentials.
export function offlineText(t:import('node:test').TestContext){
 const env=process.env
 process.env={...env,MODEL_MODE:'dashscope',WORKBENCH_TEXT_ONLY:'1',DASHSCOPE_API_KEY:'offline',
   DASHSCOPE_WORKSPACE_ID:'offline',DASHSCOPE_TEXT_STREAM:'0',DASHSCOPE_TEXT_THINKING:'0'}
 t.after(()=>{process.env=env})
}
import {buildDeliveryManifest,fileEvidence} from '../src/workflow.ts'

// Only metadata. Pass through the actual language approval and delivery gates.
export function deliveryFixture(p:any){
  const zh='zh-CN'
  const base=p.artifacts[p.confirmations[p.active[4]]?.artifact_ref]??
    put(p,actor,'cut',{cut:[{shot_id:'S01',dialogue:[],duration_ms:30000}]},null)
  if(!p.active[4]){
    p.active[4]='check4'
    p.confirmations.check4={ref:'check4',artifact_ref:base.ref,step:4}
  }
  base.data.cut=clone(base.data.cut)
  let start=0
  const lines=base.data.cut.flatMap(shot=>{
    shot.start_ms??=start
    shot.duration_ms??=3000
    start+=shot.duration_ms
    shot.video_ref??='video_'+shot.shot_id
    p.assets[shot.video_ref]={kind:'video',audio:true,language:zh,sha256:shot.video_ref,spoken_dialogue:shot.dialogue}
    return shot.dialogue.map(line=>({shot_id:shot.shot_id,line_id:line.line_id,speaker_id:line.speaker_id,
      target_text:line.text,source_text:line.text,subtitle_start_ms:shot.start_ms,subtitle_end_ms:start}))
  })
  const lang=put(p,actor,'language',{lines,reviewed:true},p.active[4],zh)
  const preview='preview_'+lang.ref
  p.assets[preview]={kind:'delivery',sha256:preview,language:zh}
  lang.data.preview_ref=preview
  lang.data.preview_file=fileEvidence(p,preview)
  lang.data.preview_manifest=buildDeliveryManifest(p,lang,null)
  const approval=apply(p,actor,'decide',{step:5,ref:lang.ref,decision:'approve',preview_ref:preview})
  return (file_ref:string)=>{
    p.assets[file_ref]={kind:'delivery',language:zh,duration_ms:start,sha256:file_ref}
    return put(p,actor,'delivery',{file_ref,file_evidence:fileEvidence(p,file_ref),
      language_confirmation_ref:approval.ref,delivery_manifest:approval.delivery_manifest},approval.ref,zh)
  }
}
export function masterFixture(p:any){
  const item=deliveryFixture(p)('master')
  apply(p,actor,'submit',{ref:item.ref})
  return apply(p,p.members.operations,'decide',{step:6,ref:item.ref,decision:'approve',file_ref:'master',content_checked:true})
}
