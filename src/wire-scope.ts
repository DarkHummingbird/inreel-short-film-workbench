import {canonical,check} from './common.ts'
import {contracts} from './contracts.ts'
import {routeFor} from './model-router.ts'
import type {Wire} from './operation-ledger.ts'

// Ephemeral. Never copy content, addresses or data URLs to the ledger.
export type Envelope={destination:string,body:any,refs:string[]}
export function categories(plan:any){
  const {input,task}=plan
  const source=['video','keyframe','repaint','visual_board','prop_reference','storyboard','prop_plan'].includes(task)||input?.source_script||input?.raw_brief||input?.brief?.premise||input?.documents?.brief
  const excerpt=input?.story_facts?.premise||input?.fact_table||plan.revision||task==='translate'||task==='dubbing'||
    input?.documents?.target||input?.approved_script||input?.lines
  const references=plan.production||plan.video_references||input?.character_references?.length||input?.layout_context?.primary_view||input?.reference_assets?.length||input?.keyframe_ref
  return ['text',...(source?['source']:excerpt?['excerpt']:[]),...(references?['reference']:[])]
}
const requireScope=(value:any)=>check(value,'实际请求的字段、引用或目的地超出预览范围','provider',403,'provider_scope')
function fields(obj:any,allowed:string[]){
  requireScope(obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>allowed.includes(k)))
}
function checkEmbedded(value:any,permits:(kind:string)=>boolean){
  if(!value||typeof value!=='object')return
  for(const [k,v] of Object.entries(value)){
    requireScope(!/^(api[_-]?key|authorization|credential|password|secret|raw_response|reasoning_content)$/i.test(k))
    if(v&&['raw_brief','source_script','brief_text'].includes(k))requireScope(permits('source'))
    if(v&&k==='source_text')requireScope(permits('excerpt'))
    checkEmbedded(v,permits)
  }
}
export function checkWire(plan:any,config:any,w:Wire,envelope:Envelope,compiled?:any){
  requireScope(envelope)
  const {body,destination,refs}=envelope
  const declared=plan.input_snapshot?.categories??[]
  const permits=(kind:string)=>declared.includes(kind)||kind==='excerpt'&&declared.includes('source')
  let observed:string[]=[]
  const media=['image','video','speech'].includes(w.stage)
  const host='https://'+config.workspace+'.'+config.region+'.maas.aliyuncs.com'
  if(media){
    const paths={image:'aigc/image-generation/generation',video:'aigc/video-generation/video-synthesis',speech:'audio/tts/SpeechSynthesizer'}
    requireScope(w.provider==='dashscope'&&body.model===w.model&&(destination===host+'/api/v1/services/'+paths[w.stage]||
      w.stage==='speech'&&destination===host.replace('https:', 'wss:')+'/api-ws/v1/inference'))
    fields(body,['model','input','parameters'])
    if(w.stage==='speech'){
      fields(body.input,['text','voice','format','sample_rate','language_hints'])
      requireScope(!refs.length&&!body.parameters&&permits('excerpt')&&body.input.text===plan.line?.target_text)
    }else{
      fields(body.input,w.stage==='video'?['media','prompt']:['messages'])
      if(w.stage==='video'&&plan.video_mode==='references')
        requireScope(canonical(refs)===canonical(plan.video_references.map(r=>r.ref)))
      requireScope(compiled&&compiled.model===w.model&&canonical(compiled.parameters)===canonical(body.parameters)&&
        canonical(refs)===canonical(compiled.references.flatMap(r=>r.ref)))
      if(w.stage==='video'){
        requireScope(body.input.prompt===compiled.prompt&&body.input.media.length===compiled.references.length)
        for(const item of body.input.media){
          fields(item,['type','url'])
          requireScope(item.type===(plan.video_mode==='references'?'reference_image':'first_frame')&&/^data:image\//.test(item.url))
        }
        if(plan.video_mode!=='references')requireScope(refs.length===1&&refs[0]===plan.input.keyframe_ref)
      }else{
        const message=body.input.messages[0]
        fields(message,['role','content'])
        requireScope(body.input.messages.length===1&&message.role==='user'&&message.content.length===compiled.references.length+1)
        for(const c of message.content.slice(0,-1)){fields(c,['image']);requireScope(/^data:image\//.test(c.image))}
        fields(message.content.at(-1),['text'])
        requireScope(message.content.at(-1).text===compiled.prompt)
      }
    }
  }else{
    const route=routeFor(w.model,config,!!refs.length)
    requireScope(destination===route.endpoint&&body.model===route.model&&w.provider===route.provider)
    fields(body,['model','messages','response_format','enable_thinking','max_tokens','max_completion_tokens','stream','stream_options'])
    requireScope(body.messages.length===2&&body.messages[0].role==='system'&&body.messages[1].role==='user')
    for(const message of body.messages)fields(message,['role','content'])
    const content=body.messages[1].content
    if(Array.isArray(content)){
      requireScope(content.length===refs.length+1&&content.at(-1)?.type==='text')
      for(const part of content.slice(0,-1)){
        fields(part,['type','image_url']);fields(part.image_url,['url'])
        requireScope(part.type==='image_url'&&/^data:image\//.test(part.image_url.url))
      }
      fields(content.at(-1),['type','text'])
    }else requireScope(typeof content==='string'&&!refs.length)
    const data=JSON.parse(typeof content==='string'?content:content.at(-1).text)
    checkEmbedded(data,permits)
    observed=Object.keys(data)
    if(w.stage==='translation'){
      fields(data,['target_language','lines'])
      const lines=plan.cut.flatMap(s=>s.dialogue.map(l=>({shot_id:s.shot_id,line_id:l.line_id,speaker_id:l.speaker_id,source_text:l.text})))
      requireScope(permits('excerpt')&&data.target_language===plan.language&&canonical(data.lines)===canonical(lines))
    }else{
      const schemas=Object.values(contracts).flatMap(c=>Object.keys(c.inputSchema.properties??{}))
      fields(data,[...schemas,...Object.keys(plan.input??{}),'feedback','target_rows','limits','repair_scope','previous_draft',
        'director_questions','fact_repairs','target_ids','review_material','beats','shots','rows','documents','rules','lines','target_key','fact_targets','fact_passages','dialogue_speakers','fact_sources','watch_order','relation_checks','source_constraints','handoff','targets','task','groups','line_windows','stage','disputes','evidence_bundles','previous_recheck','format_error','opening_ids','review_repairs','clarification','repair_comparison','staging_log'])
      for(const kind of categories({input:data}))requireScope(permits(kind))
    }
  }
  if(refs.length){
    const pinned=plan.input_snapshot?.manifest?.refs??[]
    requireScope(permits('reference')&&refs.every(ref=>pinned.some(r=>r.ref===ref&&r.digest)))
  }
  return {stage:w.stage,fields:(media?Object.keys(body.input):observed).sort(),refs:[...refs]}
}
