import {check,canonical,hash,languages} from './common.ts'
import {resolutions,speechModelFor,supportsVideoReferences,textStatus,wanCapabilities} from './dashscope.ts'
import {outputLimit} from './text-budget.ts'
import {readLimits} from './operation-ledger.ts'
import {realEnabled,routeFor} from './model-router.ts'
import {localTask} from './task-spec.ts'
import {mediaDigest} from './task-identity.ts'

export function paused(model:string){
  return (process.env.INREEL_PAUSED_MODELS??'').split(',').some(id=>id.trim()===model&&!!model)
}
// The Chat adapter also accepts explicitly configured compatible IDs.
// Known media-only families must not silently fall through to Chat.
function declared(kind:string,model:string){
  if(!model)return false
  if(kind==='text')return !/^(?:qwen-image-|wan\d|happywan|sambert-|qwen-audio-)/.test(model)
  if(kind==='vision')return /^(?:qwen4-max(?:-\d{4}-\d{2}-\d{2})?|qwen[\d.]*-vl(?:-[\w.-]+)?)$/.test(model)
  if(kind==='video')return wanCapabilities(model).first_frame||supportsVideoReferences(model)
  if(kind==='image')return /^qwen-image-(?:3\.0(?:-pro)?|2\.1-(?:pro|turbo))(?:-\d{4}-\d{2}-\d{2})?$/.test(model)
  return kind==='speech'&&/^(?:sambert-|qwen.*-tts|cosyvoice)/i.test(model)
}

export function checkCapability(config:any,request:any){
  const {kind,mode,language,duration_ms,format}=request
  const id=request.model??config[kind]
  const require=(valid:boolean,problem:string)=>check(valid,problem,'models',422,'model_incompatible')
  require(declared(kind,id),'没有适用于当前输入的模型能力声明')
  check(!paused(id),'所选模型已暂停，请重新确认可用模型','models',422,'model_paused')
  const count=request.references??0
  require(Number.isInteger(count)&&count>=0,'参考数量无效')
  if(kind==='text'||kind==='vision'){
    const route=routeFor(id,config,kind==='vision')
    require(!format||format===route.format,'该连接不支持所需输出格式')
    require(kind==='text'?count===0:count===1,'文字或视觉输入数量不符')
  }else if(kind==='speech'){
    require(languages.includes(language)&&(!id.startsWith('sambert-')||id==='sambert-waan-v1'&&language==='th'),'未登记该配音语种')
  }else{
    require(resolutions(kind,id).includes(request.resolution??'720P'),'不支持当前分辨率')
    if(kind==='video'){
      const caps=wanCapabilities(id)
      require(mode==='references'?supportsVideoReferences(id)&&count>=1&&count<=10:
        mode==='first_frame'&&caps.first_frame&&count===1,'首帧模式或参考图数量不兼容')
      require(caps.supported_durations_ms.includes(duration_ms),'模型不支持本组时长')
      require(!request.aspect_ratio||caps.aspect_ratios.includes(request.aspect_ratio),'模型不支持当前画幅')
    }else{
      require(count<=(id.startsWith('qwen-image-2.1-')?10:3),'超出图片模型参考容量')
    }
  }
}

// A declared adapter and a configured credential are separate facts.
// A job preview has no proof of production quality or account entitlement.
export function modelStages(plan:any,config:any,choices:any={},prices:any={},media?:string|null,prepared=false){
  const rows:any[]=[]
  const {task,agent}=plan
  if(localTask(plan))return rows
  const source=(role:string,key:string)=>Object.hasOwn(choices??{},key)?'override':config.agentModels?.[role]?'role':'default'
  function add(stage:string,kind:string,model:string,origin:string,conditional=false){
    const chat=kind==='text'||kind==='vision'
    const route=chat?routeFor(model,config,kind==='vision'):null
    const rates=chat?prices.by_model?.[model]:[prices[{video:'video_second',image:'image_each',speech:'speech_character'}[kind]]]
    const configured=kind==='text'?textStatus(config,model).configured:!!(config.apiKey&&config.workspace)
    const known=declared(kind,model)
    const limit=chat?outputLimit(model):null
    const missing=!rates?.length||!rates.every(Number.isFinite)
    const capped=kind==='vision'&&realEnabled()&&Object.values(readLimits()).some(v=>v!==null)
    rows.push({stage,kind,model,
      ...(chat?{output_limit:limit,unbounded:limit===null}:{}),
      ...(capped&&(missing||limit===null)?{budget_blocked:missing?'视觉单价未配置':'视觉模型未配置输出上限'}:{}),source:origin,conditional,provider:route?.provider??'dashscope',format:route?.format??null,
      declared:known,configured,verified:null,paused:paused(model),missing_price:missing})
  }
  if(task==='dubbing'){
    add('speech','speech',speechModelFor(config,plan.language),'default')
    return rows
  }
  const vision=task==='layout_plan'&&!!plan.input?.layout_context?.primary_view?.asset_ref
  const main=vision?config.vision:config.text
  const origin=vision?'default':source(agent??task,'text')
  if(!prepared)add(task==='text_review'?'review':'main',vision?'vision':'text',main,origin)
  if(plan.automatic_review_fingerprint||task==='text_review'){
    const review=task==='text_review'?config.text:config.reviewText??config.text
    const reviewer=task==='text_review'?origin:source('text_review','reviewText')
    if(task!=='text_review')add('review','text',review,reviewer,prepared)
    add('director','text',config.directorText??config.text,source('director','directorText'),true)
    add('recheck','text',review,reviewer,true)
    if(config.agentModels?.review_recheck)add('appeal','text',config.agentModels.review_recheck,'role',true)
  }
  if(!prepared&&task!=='text_review')add('repair',vision?'vision':'text',main,origin,true)
  if(media&&!plan.prompt_only)add('media',media,config[media],source(media,media))
  return rows
}
export function validateStages(plan:any,config:any,stages:any[],compiled?:any){
  for(const s of stages){
    if(s.kind==='image'||s.kind==='video'){
      const refs=compiled?.references??(s.kind==='video'&&plan.video_mode==='references'?plan.video_references:undefined)
      checkCapability(config,{kind:s.kind,model:s.model,mode:plan.video_mode??'first_frame',
        references:refs?.length??(s.kind==='video'?1:0),resolution:config.resolution,
        duration_ms:plan.input?.approved_shot?.duration_ms,aspect_ratio:plan.input?.aspect_ratio})
    }else checkCapability(config,{kind:s.kind,model:s.model,language:plan.language,format:s.format,references:s.kind==='vision'?1:0})
  }
}
export function previewToken(p:any,actor:string,plan:any,body:any,config:any,spec:any,stages:any[],pricing:any){
  const {task,context,input,production,language,shot_id,video_mode,video_references,automatic_review_fingerprint,review_fingerprint}=plan
  // Stable across unrelated project writes. Include effective endpoints but
  // never send credentials or connection details to the browser.
  const target=({creative:'concept',writer:'script',storyboard:'storyboard'} as Record<string,string>)[task]
  const evidence={handoff:body.handoff_id,selection:plan.selection_revision,prop_source:plan.prop_source,output:target?[target,p.current[target]??null,p.counters[target]??0]:undefined,retry_of:body.retry_of,restart_step:!!body.restart_step,execution:realEnabled()?'remote':'mock',project:p.id,actor,task,purpose:plan.purpose,categories:plan.input_snapshot?.categories,source_stamp:plan.input_snapshot?.evidence,revision:plan.revision,context,input,production,language,shot_id,video_mode,video_references,
    voice:task==='dubbing'?config.voices?.[language]:undefined,line:plan.line,cut:plan.cut,manifest:plan.delivery_manifest,layout:plan.layout,crop:plan.crop,
    automatic_review_fingerprint,review_fingerprint,media:mediaDigest(p,plan),prepared:body.prepared_plan,
    prompts:!!body.prepare_initial_prompts,mode:!!body.prompt_only,video:config.video,image:config.image,
    resolution:config.resolution,region:config.region,workspace:config.workspace,thinking:config.textThinking,
    stream:config.textStream,spec,stages,pricing}
  return hash(canonical(JSON.parse(JSON.stringify(evidence))))
}
