import {credential,externalModels,providerLabel,realEnabled,routeFor} from './model-router.ts'
import {chatClient,dataUrl,referenceBytes,connectionDetail,limitedId,modelRequest,providerError,units,UnknownProviderResult,type Log} from './model-client.ts'
export {UnknownProviderResult} from './model-client.ts'
export {realEnabled} from './model-router.ts'
import { portraitLayout } from './portrait-layout.ts'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { check, clean, dataDir, id, Problem } from './common.ts'
import { importProviderMedia, locationPropReference } from './media.ts'
import { clearancePromptConstraint } from './scene-layout.ts'

const regions = ['cn-beijing', 'ap-southeast-1']
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9./_-]{0,100}$/
const voiceId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/
const priceFields = ['text_input_per_1k','text_output_per_1k','image_each','video_second','speech_character'] as const
const legacyProviderConfigPath = join(dataDir, 'provider-config.json')
export const providerConfigPath = (projectId?: string) => {
  check(!projectId || /^[A-Za-z0-9_-]{1,120}$/.test(projectId), '项目配置标识无效', 'project')
  return projectId ? join(dataDir, 'provider-config', projectId + '.json') : legacyProviderConfigPath
}
const textChoices=()=>[...supportedModels.text,...Object.keys(externalModels())]

function savedProviderConfig(projectId?: string): any {
  try {
    const value = JSON.parse(readFileSync(providerConfigPath(projectId), 'utf8'))
    return value && typeof value === 'object' ? value : {}
  } catch { return {} }
}

// Compatible protocol families, not an assertion about a particular workspace's grants.
const supportedModels = {
  text:['qwen3.8-flash','qwen4-max','qwen3.7-plus','qwen3.8-max','qwen-flash','qwen-plus'],
  image:['qwen-image-3.0-pro','qwen-image-3.0','qwen-image-2.1-pro','qwen-image-2.1-turbo'],
  video:['happywan','happywan-prime','wan3.0-video','wan3.0-video-prime','wan2.7-i2v'],
}
const imageSizes:Record<string,[number,number]> = {
  '720P':[720,1280], '1080P':[1080,1920], '1440P':[1440,2560],
}
export function resolutions(kind:'image'|'video', model:string) {
  if (kind==='image') return /^qwen-image-(3\.0(?:-pro)?|2\.1-(pro|turbo))(?:-\d{4}-\d{2}-\d{2})?$/.test(model)
    ? Object.keys(imageSizes) : ['720P']
  if (supportsVideoReferences(model)) return ['480P','720P','1080P']
  return wanCapabilities(model).first_frame ? ['720P','1080P'] : ['720P']
}
type ModelKind = keyof typeof supportedModels
const modelRoles=['producer','creative','writer','storyboard','art','vfx','director','text_review','text_revision','translate','review_recheck']
function agentModels(raw:any,fromDisk=false){
  check(raw && typeof raw==='object'&&!Array.isArray(raw),'岗位模型配置无效','agent_models')
  const result:Record<string,string>={}
  for(const [role,value] of Object.entries(raw)){
    // Keep retired connections visible until their owner explicitly replaces
    // them. routeFor will refuse to dispatch to an unregistered model.
    check(modelRoles.includes(role)&&typeof value==='string'&&(!value||textChoices().includes(value)||
      fromDisk&&/^(ark|deepseek):[a-zA-Z0-9][a-zA-Z0-9./_-]{0,100}$/.test(value)),'请为有效岗位选择受支持的文字模型','agent_models')
    if(value)result[role]=value
  }
  return result
}
export function requestConfig(projectId:string, choices:unknown, media?:string|null,role?:string) {
  const config = dashscopeConfig(projectId)
  const projectDefault=config.text
  if(role && Object.hasOwn(config.agentModels,role))config.text=config.agentModels[role]
  if (choices === undefined) return config
  check(choices && typeof choices === 'object' && !Array.isArray(choices),'请选择有效模型','models')
  for (const [field,value] of Object.entries(choices as object)) {
    if (field==='resolution' && media) continue
    check((field === 'text' || field === media) && Object.hasOwn(supportedModels,field),
      '该任务不能更改这类模型','models')
    const key = field as ModelKind
    check(typeof value === 'string' && (value === config[key] || (key==="text" && value===projectDefault) || (key==='text'?textChoices():supportedModels[key]).includes(value)),
      '请选择当前项目支持的模型','models')
    config[key] = value
  }
  if (media && Object.hasOwn(choices,'resolution')) {
    const value=(choices as {resolution:unknown}).resolution
    check(typeof value==='string' && resolutions(media,config[media]).includes(value),'当前模型不支持所选清晰度','resolution')
    if (value!=='720P') config.resolution=value as string
  }
  return config
}

export function textStatus(config:ReturnType<typeof dashscopeConfig>,id=config.text){
  if(id.includes(':')&&!Object.hasOwn(externalModels(),id))return {provider:'连接已移除',format:null,configured:false}
  const route=routeFor(id,config)
  let configured=false
  try{configured=!!credential(route,config.apiKey)&&(route.provider!=='dashscope'||!!config.workspace)}
  catch(e){if(!(e instanceof Problem)||e.code!=='provider_config')throw e}
  return {provider:providerLabel(route),format:route.format,configured}
}

export function providerConfigStatus(projectId?: string) {
  const saved = savedProviderConfig(projectId)
  const config = dashscopeConfig(projectId)
  return {
    mode: realEnabled() ? 'remote' : 'mock',
    region: config.region,
    workspace: config.workspace,
    text_options:Object.fromEntries([...new Set([config.text,...Object.values(config.agentModels),...textChoices()])].map(id=>[id,textStatus(config,id)])),
    choices: {...supportedModels,text:textChoices()}, agent_models:config.agentModels,
    image_options: Object.fromEntries([...supportedModels.image,config.image].map(model=>[model,{
      resolutions:resolutions('image',model), sizes:imageSizes,
    }])),
    video_options: Object.fromEntries([...supportedModels.video,config.video].map(model => [model,{
      ...wanCapabilities(model), resolutions:resolutions('video',model), references:supportsVideoReferences(model),
    }])),
    models: { text:config.text, vision:config.vision, image:config.image, video:config.video, speech:config.speech },
    text_thinking: config.textThinking,
    voices: { 'zh-CN':Boolean(config.voices['zh-CN']), en:Boolean(config.voices.en), th:Boolean(config.voices.th) },
    pricing: Object.fromEntries(priceFields.map(field => [field, Number.isFinite(saved.pricing?.[field]) ? Number(saved.pricing[field]) : null])),
    api_key_configured: Boolean(config.apiKey),
    source: Object.keys(saved).length ? (projectId ? 'project-config-file' : 'server-config-file') : 'environment',
    can_edit: false,
  }
}

export function saveProviderConfig(input: any, projectId?: string) {
  const current = savedProviderConfig(projectId)
  const region = clean(input.region)
  const workspace = clean(input.workspace)
  const models = {
    text: clean(input.text) || clean(current.text) || 'qwen3.8-flash',
    vision: clean(input.vision) || clean(current.vision) || 'qwen3-vl-plus',
    image: clean(input.image) || clean(current.image) || 'qwen-image-3.0-pro',
    video: clean(input.video) || clean(current.video) || 'wan2.7-i2v',
    speech: clean(input.speech) || clean(current.speech) || 'qwen-audio-3.1-tts-flash',
  }
  const externalText=Object.hasOwn(externalModels(),models.text)
  check(regions.includes(region) && ((externalText&&!workspace)||/^[a-z0-9][a-z0-9-]{0,62}$/.test(workspace)), '请填写同地域的百炼业务空间 ID（北京或新加坡）', 'workspace')
  check(Object.entries(models).every(([k,name]) => modelId.test(name)||(k==='text'&&textChoices().includes(name))), '模型标识格式有误', 'model')
  const key = clean(input.api_key)
  check(!key || key.length <= 500, 'API Key 格式异常', 'api_key')
  const textThinking = input.text_thinking == null ? current.textThinking !== false : input.text_thinking === true || ['1','true','on'].includes(String(input.text_thinking).toLowerCase())
  const pricing = Object.fromEntries(priceFields.map(field => {
    const value = input[field]
    if (value == null || value === '') {
      const switched=field.startsWith('text_')&&models.text!==current.text
      return [field,!switched&&Number.isFinite(current.pricing?.[field])?Number(current.pricing[field]):null]
    }
    const number = Number(value)
    check(Number.isFinite(number) && number >= 0, '价格必须是非负数字', field)
    return [field, number]
  }))
  const next = {
    ...current,
    region, workspace, ...models,
    ...(input.agent_models===undefined?{}:{agent_models:agentModels(input.agent_models)}),
    textThinking,
    ...(String(input.voice_zh || '').trim() ? { voice_zh:String(input.voice_zh).trim() } : {}),
    ...(String(input.voice_en || '').trim() ? { voice_en:String(input.voice_en).trim() } : {}),
    ...(String(input.voice_th || '').trim() ? { voice_th:String(input.voice_th).trim() } : {}),
    ...(key ? { api_key:key } : {}),
    pricing,
    updated_at:new Date().toISOString(),
  }
  const path = providerConfigPath(projectId)
  mkdirSync(join(path,'..'), { recursive:true, mode:0o700 })
  writeFileSync(path, JSON.stringify(next, null, 2), { mode:0o600 })
  chmodSync(path, 0o600)
  return providerConfigStatus(projectId)
}

export function dashscopeConfig(projectId?: string): ReturnType<typeof defaultConfig> & { resolution?:string } {
  return defaultConfig(projectId)
}
function defaultConfig(projectId?: string) {
  const saved = savedProviderConfig(projectId)
  const fallback = projectId ? savedProviderConfig() : {}
  const value = (key: string) => clean(saved[key]) || clean(fallback[key])
  const region = value('region') || process.env.DASHSCOPE_REGION || 'cn-beijing'
  const workspace = value('workspace') || clean(process.env.DASHSCOPE_WORKSPACE_ID)
  const text = value('text') || process.env.INREEL_TEXT_MODEL || process.env.DASHSCOPE_TEXT_MODEL || 'qwen3.8-flash'
  const vision = value('vision') || process.env.DASHSCOPE_VISION_MODEL || 'qwen3-vl-plus'
  const image = value('image') || process.env.DASHSCOPE_IMAGE_MODEL || 'qwen-image-3.0-pro'
  const video = value('video') || process.env.DASHSCOPE_VIDEO_MODEL || 'wan2.7-i2v'
  const speech = value('speech') || process.env.DASHSCOPE_SPEECH_MODEL || 'qwen-audio-3.1-tts-flash'
  const savedThinking = saved.textThinking ?? fallback.textThinking
  const textThinking = savedThinking == null ? process.env.DASHSCOPE_TEXT_THINKING !== '0' : savedThinking !== false
  const voices = {
    'zh-CN': value('voice_zh') || process.env.DASHSCOPE_VOICE_ZH || '',
    en: value('voice_en') || process.env.DASHSCOPE_VOICE_EN || '',
    th: value('voice_th') || process.env.DASHSCOPE_VOICE_TH || '',
  }
  const apiKey = value('api_key') || clean(process.env.DASHSCOPE_API_KEY)
  const roles=agentModels(saved.agent_models??fallback.agent_models??{},true)
  return { region, workspace, text, vision, image, video, speech, voices, apiKey, textThinking,
    agentModels:roles,reviewText:roles.text_review??text,directorText:roles.director??text,
    textStream:process.env.DASHSCOPE_TEXT_STREAM==='auto'?'auto' as const:process.env.DASHSCOPE_TEXT_STREAM!=='0' }
}
export function validateBailianConnection(config:ReturnType<typeof dashscopeConfig>){
  check(config.apiKey?.trim(), '请在模型配置页或服务端配置百炼 API Key', 'DASHSCOPE_API_KEY', 422, 'provider_config')
  check(regions.includes(config.region) && /^[a-z0-9][a-z0-9-]{0,62}$/.test(config.workspace), '请配置同地域的百炼业务空间 ID（北京或新加坡）', 'DASHSCOPE_WORKSPACE_ID', 422, 'provider_config')
}
export function validateConfig(config = dashscopeConfig(), needBailian=true) {
  if(needBailian)validateBailianConnection(config)
  check([config.vision, config.image, config.video, config.speech].every(name => modelId.test(name)), '模型标识格式有误', 'model', 422, 'provider_config')
  routeFor(config.text,config)
  return config
}
const videoV3 = /^wan3\.0-video(?:-prime)?(?:-\d{4}-\d{2}-\d{2})?$/
const happyWan = /^happywan(?:-prime)?$/
export const supportsVideoReferences = (model:string) => happyWan.test(model) || videoV3.test(model)
export const wanCapabilities = (model: string) => ({
  first_frame: /^wan2\.7-i2v(?:-\d{4}-\d{2}-\d{2})?$/.test(model) || supportsVideoReferences(model),
  character_references: false,
  supported_durations_ms: Array.from({ length: happyWan.test(model) ? 44 : videoV3.test(model) ? 29 : 14 }, (_, i) => (i + 2) * 1000),
  aspect_ratios: ['9:16'],
})
const thaiSambert = 'sambert-waan-v1'
export function speechModelFor(config: ReturnType<typeof dashscopeConfig>, language: string) {
  return language === 'th' && config.region === 'cn-beijing' && !clean(config.voices.th) ? thaiSambert : config.speech
}
export function voiceFor(config: ReturnType<typeof dashscopeConfig>, language: string) {
  if (speechModelFor(config, language) === thaiSambert) return 'Waan'
  const voice = config.voices[language as keyof typeof config.voices]
  check(voiceId.test(voice ?? ''), language === 'th' ? '请配置该模型可用的泰语音色，或上传逐句泰语备用配音' : '请配置该语种在百炼可用的系统音色', 'voice', 422, 'provider_config')
  return voice
}

const generationPath = '/services/aigc/image-generation/generation'
const videoPath = '/services/aigc/video-generation/video-synthesis'
const speechPath = '/services/audio/tts/SpeechSynthesizer'
type SocketFactory = (url: string, headers: Record<string, string>) => WebSocket
const openSocket: SocketFactory = (url, headers) => new WebSocket(url, { headers } as any)

// Count distinct reference files, never physical objects. A prop can be a set.
// Number only the transmitted images, including the combined layout fallback.
function propIdentityHint(refs:any[],assets:any,production:any,composite?:number){
  const groups=new Map<string,Map<string,string>>()
  for(const [i,{ref}] of refs.entries()){
    const id=assets[ref]?.prop_id??production?.reference_props?.[ref]??
      production?.prop_views?.find(v=>v.ref===ref)?.prop_id
    if(!id)continue
    if(!groups.has(id))groups.set(id,new Map())
    groups.get(id)!.set(ref,composite?'图'+composite+'右侧第'+(i+1)+'项':'图'+(i+1))
  }
  return [...groups.values()].filter(group=>group.size>1).map(group=>
    [...group.values()].join('、')+'是同一道具的不同参考，按当前可见面补充外观，保留原有实物数量，成套物件不合并，不因增加参考图复制物件。'
  ).join('')
}

export function describeMediaRequest(kind: 'image' | 'video', config: {image: string, video: string, resolution?:string}, plan: any, assets: any) {
  const resolution=config.resolution ?? '720P'
  check(resolutions(kind,config[kind]).includes(resolution),'当前模型不支持所选清晰度','resolution')
  const wardrobe = (plan.production?.wardrobe ?? []).map((entry: any) => entry.character_id + '：' + entry.description).join('；')
  if (kind === 'image') {
    const characterSheet = plan.mode === 'character'
    const editBase = plan.production?.edit_base
    const propRefs = [...new Set([
      ...(plan.production?.props ?? []),
      ...(plan.production?.references?.prop ? [plan.production.references.prop] : []),
    ])]
    const panel=plan.mode==='visual_board' && plan.production?.panel_source
    const refs = panel ? [{ref:panel,role:'本段原视觉分镜，仅提取指定格'}] : characterSheet ? [] : editBase ? [{ ref: editBase, role: '待局部修改的原始画面' }] : [
      ...plan.reference_map.map((r: any) => ({ ref: r.asset_ref, role: '角色 ' + r.character_id })),
      ...Object.entries(plan.production?.references ?? {}).filter(([kind]) => kind !== 'prop').map(([kind, ref]) => ({ ref, role: kind === 'location' ? '场景主视角' : kind === 'layout' ? '技术俯视坐标图，只借几何关系，不复制线稿风格' : kind === 'top' ? '已确认的俯视场景图' : '补充参考' })),
      ...propRefs.map(ref => ({ ref, role:'道具参考'+(plan.production?.prop_views??[]).filter(v=>v.ref===ref)
        .map(v=>'（'+v.view+' '+v.start_ms/1000+'–'+v.end_ms/1000+'秒）').join('') })),
      ...(plan.production?.extra_references ?? []).map((ref: string) => ({ ref, role:'手动添加的补充参考' })),
    ]
    check(!config.image.startsWith('qwen-image-2.1-') || refs.length <= 10, '该模型最多支持 10 张参考图，请减少参考图', 'reference')
    const capped = /^qwen-image-3\.0(?:-|$)/.test(config.image) && refs.length > 3
    const location = assets[plan.production?.references?.location]
    const props = propRefs.map(ref => assets[ref])
    check(!capped || !plan.production?.extra_references?.length,
      '当前模型最多接收三张参考图。添加补充参考后，请移除其他参考图再审核。', 'keyframe_references')
    check(!capped || (location?.kind === 'image' && props.length > 0 && props.every(asset => asset?.kind === 'image')),
      '生图模型最多接收三张参考图，请调整参考图', 'reference')
    const transmitted = capped
      ? refs.filter(ref => ref.ref !== location?.ref && !propRefs.includes(ref.ref))
      : refs
    check(!capped || (transmitted.length <= 2 && transmitted.length+propRefs.length+1===refs.length),'参考图超出模型容量，请减少参考或更换模型','reference')
    const descriptions = transmitted.map((r, index) => '图' + (index+1) + '对应' + r.role)
    if (capped) {
      descriptions.push('图' + (transmitted.length + 1) + '左侧是场景参考，右侧按顺序排列'+refs.filter(r=>propRefs.includes(r.ref)).map(r=>r.role).join('、')+
        (plan.mode==='visual_board'?'。分镜按指定布局绘制，勿复制参考图排版':'。只生成一个完整镜头画面，不要生成拼贴或分屏'))
    }
    const mapping = descriptions.join('，')
    const costume = wardrobe ? '服装使用已选版本：' + wardrobe + '。人物参考图用于识别身份，若图中服装与所选版本不同，按所选服装描述。' : ''
    const editInstruction = panel?'仅参考图1中指定格，将其重绘为独立完整画面。保持构图、人物和道具朝向，不画网格、格号或边框。':editBase ? '基于图1做局部重绘。只修改用户要求修复的问题区域；人物身份、脸型、年龄感、手部数量、服装、构图、镜头角度、背景结构、道具位置和光线不得变化。返回同一画幅的一张完整图片，不要添加说明、边框或拼贴。' : ''
    const spatialConstraint = clearancePromptConstraint(plan.production?.layout?.geometry)
    const sheetPose = characterSheet ? portraitLayout(plan.portrait_layout) : ''
    const bodyLines = String(plan.image_prompt ?? '').split('\n').map(line => line.trim())
    const structuralLines = new Set<string>()
    // Keep conflicting image references visible to the reviewer. Drop only exact duplicates.
    const body = bodyLines.filter(line => {
      if (mapping && line === mapping) return false
      if (!/^(?:构图|避免)[：:]/.test(line)) return true
      if (structuralLines.has(line)) return false
      structuralLines.add(line)
      return true
    }).join('\n').trim()
    const composition = plan.composition && !/^遵循(?:上述)?提示词中的构图要求$/.test(plan.composition.trim()) ? '构图：' + plan.composition : ''
    const avoid = plan.avoid?.length ? '避免：' + plan.avoid.join('，') : ''
    const identity=propIdentityHint(capped?refs.filter(r=>propRefs.includes(r.ref)):transmitted,assets,plan.production,
      capped?transmitted.length+1:undefined)
    const prompt = [mapping, identity, sheetPose, editInstruction, body, costume, spatialConstraint,
      !structuralLines.has(composition) && composition, !structuralLines.has(avoid) && avoid].filter(Boolean).join('\n')
    const [short,long]=imageSizes[resolution]
    const parameters = { size: (characterSheet ? [long,short] : [short,long]).join('*'), n: 1, prompt_extend: false, watermark: false }
    return { model: config.image, parameters, prompt, references: capped ? [
      ...transmitted, { ref: [plan.production.references.location, ...propRefs], role: '场景与多道具合图（左场景、右道具网格）' },
    ] : refs }
  }
  const referenceMode = plan.video_mode === 'references'
  const frame = !referenceMode && assets[plan.first_frame_ref]
  check(referenceMode || (frame?.height && Math.abs(frame.width / frame.height - 9 / 16) < 0.035), '首帧比例与 9:16 不符，请重新选帧', 'first_frame_ref')
  const references = referenceMode ? plan.video_references : [{ref:plan.first_frame_ref, role:'严格首帧'}]
  check(!referenceMode || (supportsVideoReferences(config.video) && Array.isArray(references) && references.length >= 1 && references.length <= 10), '多素材参考支持 HappyWan 和 Wan 3.0，且需 1 至 10 张图片', 'reference_images')
  const mapping = referenceMode ? '\n素材用途：' + references.map((r: any, i: number) => '图' + (i+1) + '为' + r.role).join('；') + '。按素材用途保持人物、场景和调度；参考图不保证是视频首帧。' : ''
  const spatialConstraint = clearancePromptConstraint(plan.production?.layout?.geometry)
  const avoid = [...new Set<string>(plan.avoid.map((s:string)=>s.trim().replace(/^避免[：:]?/, '').replace(/[。，；]+$/, '')).filter(Boolean))]
  const identity=referenceMode?propIdentityHint(references,assets,plan.production):''
  const prompt = plan.video_prompt + mapping + identity + (wardrobe ? '\n保持角色的已选服装：' + wardrobe : '') + spatialConstraint + (avoid.length ? '\n避免：' + avoid.join('；') : '')
  const parameters = happyWan.test(config.video)
    ? { resolution, ratio:referenceMode ? '9:16' : 'adaptive', duration:plan.duration_ms / 1000,
        reference_task_type:referenceMode ? 'reference' : 'auto', watermark:false, audio:true }
    : videoV3.test(config.video)
    ? { resolution, ratio: '9:16', duration: plan.duration_ms / 1000, prompt_extend: false, watermark: false, audio: true }
    : { resolution, duration: plan.duration_ms / 1000, prompt_extend: false, watermark: false }
  return { model: config.video, parameters, prompt, mode: referenceMode ? 'references' : 'first_frame', references,
    ...(plan.production?.joins ? { joins: plan.production.joins } : {}) }
}

export function dashscope(config: ReturnType<typeof dashscopeConfig>, log: Log, transport = fetch, connect = openSocket,onWire?:import('./model-client.ts').OnWire) {
  const host = 'https://' + config.workspace + '.' + config.region + '.maas.aliyuncs.com'
  const request=modelRequest(config,log,transport,host,onWire)
  const {json}=chatClient(config,log,transport,onWire)
  async function startMedia(kind: 'image' | 'video', plan: any, assets: any, compiled = describeMediaRequest(kind, config, plan, assets), beforeSubmit?: () => void) {
    check(process.env.WORKBENCH_TEXT_ONLY !== '1', '当前实例仅试跑文字，图片和视频生成已停用', 'task', 409, 'text_only')
    const { model, prompt, references, parameters } = compiled
    let input: any
    if (kind === 'image') {
      const images = await Promise.all(references.map(async (reference: any) => {
        if (!Array.isArray(reference.ref)) return { image: await dataUrl(assets[reference.ref], true, references.length > 1) }
        const [location, ...props] = reference.ref.map((ref: string) => assets[ref].file)
        return { image: 'data:image/jpeg;base64,' + (await locationPropReference(location, props,await Promise.all(reference.ref.map(ref=>referenceBytes(assets[ref]))))).toString('base64') }
      }))
      input = { messages: [{ role: 'user', content: [...images, { text: prompt }] }] }
    } else {
      const type = compiled.mode === 'references' ? 'reference_image' : 'first_frame'
      input = { prompt, media: await Promise.all(references.map(async (reference: any) => ({
        type, url: await dataUrl(assets[reference.ref], true),
      }))) }
    }
    beforeSubmit?.()
    log('compiled_request', compiled)
    const path = kind === 'image' ? generationPath : videoPath
    const payload = await request('/api/v1' + path, { model, input, parameters }, true,kind,undefined,undefined,references.flatMap(r=>r.ref))
    const taskId = limitedId(payload.output?.task_id)
    log(kind, { requested_model:model,actual_model:limitedId(payload.model??payload.output?.model)??null,usage_status:'unknown',request_id: limitedId(payload.request_id), task_id: taskId })
    if (!taskId) throw new UnknownProviderResult('服务商未返回任务号，请核对原提交记录')
    return taskId
  }
  async function queryMedia(kind: 'image' | 'video', taskId: string, polls = 1) {
    check(limitedId(taskId), '缺少可查询的服务商任务号', 'provider_job_id')
    for (let attempt = 0; attempt < polls; attempt++) {
      const result = await request('/api/v1/tasks/' + encodeURIComponent(taskId),undefined,false,kind).catch(error => {
        if (error instanceof UnknownProviderResult) throw error
        throw new UnknownProviderResult('原任务暂时无法查询：' + error.message)
      })
      const output = result.output
      const usage = kind === 'video' ? units(result.usage, { duration: 'video_seconds', video_count: 'videos' })
        : units(result.usage, result.usage?.output_image_count === undefined ? { image_count: 'images' } : { input_image_count: 'input_images', output_image_count: 'images' })
      const actual=limitedId(result.model??result.output?.model)
      log(kind, { terminal:['SUCCEEDED','FAILED','CANCELED'].includes(output?.task_status),requested_model:config[kind],...(actual?{actual_model:actual}:{}),request_id: limitedId(result.request_id), task_id: taskId, ...(usage.length ? { usage,usage_status:'reported' } : {}) })
      if (output?.task_status === 'SUCCEEDED') {
        const url = kind === 'video' ? output.video_url : output.choices?.[0]?.message?.content?.find((c: any) => c.image)?.image
        return download(url, kind).catch(error => {
          if (error instanceof UnknownProviderResult) throw error
          throw new UnknownProviderResult('服务商已完成，暂时无法导入原任务的媒体：' + error.message)
        })
      }
      if (['FAILED', 'CANCELED'].includes(output?.task_status)) throw providerError(0, output.code ?? output.task_status)
      if (!['PENDING', 'RUNNING', 'SUSPENDED'].includes(output?.task_status)) throw new UnknownProviderResult('服务商暂时无法确认该任务，请按原任务号核对')
      if (attempt < polls - 1) await delay(2500)
    }
    throw new UnknownProviderResult('服务商仍在处理，稍后查询原任务')
  }
  async function speak(line: any, language: string) {
    const voice = voiceFor(config, language)
    const model = speechModelFor(config, language)
    if (model === thaiSambert) {
      onWire?.({stage:'speech',attempt:0,query:false,model,provider:'dashscope',quantity:[...line.target_text].length},
        {body:{model,input:{text:line.target_text}},destination:host.replace(/^https:/,'wss:')+'/api-ws/v1/inference',refs:[]})
      const audio = await speakSambert(line.target_text)
      return { ...await importProviderMedia(audio, 'audio'), text: line.target_text, language, voice, model }
    }
    const result = await request('/api/v1' + speechPath, { model: config.speech, input: {
      text: line.target_text, voice, format: 'wav', sample_rate: 24000, language_hints: [language === 'zh-CN' ? 'zh' : language],
    } },false,'speech')
    const url = result.output?.audio?.url
    const reported=Number.isFinite(result.usage?.characters)&&result.usage.characters>=0
    log('speech', { usage_status:reported?'reported':'unknown',requested_model:model,actual_model:limitedId(result.model??result.output?.model)??null,request_id: limitedId(result.request_id), usage: units(result.usage, { input_tokens: 'input_tokens', output_tokens: 'output_tokens', characters: 'speech_characters' }), result_url: url })
    return { ...await download(url, 'audio'), text: line.target_text, language, voice, model }
  }
  function speakSambert(text: string): Promise<Buffer> {
    const taskId = id()
    const socket = connect(host.replace(/^https:/, 'wss:') + '/api-ws/v1/inference', {
      Authorization: 'Bearer ' + config.apiKey,
    })
    socket.binaryType = 'arraybuffer'
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      let submitted = false
      let done = false
      const finish = (error?: Error) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (socket.readyState < 2) socket.close()
        if (error) reject(error)
        else resolve(Buffer.concat(chunks))
      }
      const interrupted = () => finish(submitted
        ? new UnknownProviderResult('泰语合成连接中断，请核对原任务状态')
        : new Problem(422, 'provider_connection', '百炼泰语语音接口未能建立连接', 'model'))
      const timer = setTimeout(interrupted, 45000)
      socket.addEventListener('open', () => {
        if (done) return
        try {
          socket.send(JSON.stringify({
            header: { action: 'run-task', task_id: taskId, streaming: 'out' },
            payload: {
              task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer', model: thaiSambert,
              input: { text }, parameters: { text_type: 'PlainText', format: 'wav', sample_rate: 16000 },
            },
          }))
          submitted = true
          log('speech', { task_id: taskId })
        } catch { interrupted() }
      })
      socket.addEventListener('error', interrupted)
      socket.addEventListener('close', interrupted)
      socket.addEventListener('message', event => {
        if (done) return
        if (event.data instanceof ArrayBuffer) {
          size += event.data.byteLength
          if (size > 20 * 1024 * 1024) return finish(new Problem(422, 'invalid_media', '泰语音频超过导入限制', 'media'))
          chunks.push(Buffer.from(event.data))
          return
        }
        try {
          const message = JSON.parse(event.data)
          const header = message?.header
          if (header?.task_id !== taskId) return
          if (header.event === 'task-failed') return finish(providerError(0, header.error_code))
          if (header.event !== 'task-finished') return
          const usage=units(message.payload?.usage,{characters:'speech_characters'})
          log('speech', { usage_status:usage.length?'reported':'unknown',requested_model:thaiSambert,actual_model:limitedId(message.payload?.model)??null,task_id: taskId, request_id: limitedId(header.attributes?.request_uuid),
            usage })
          if (!size) return finish(new Problem(422, 'invalid_media', '百炼未返回可导入的泰语音频', 'media'))
          finish()
        } catch { interrupted() }
      })
    })
  }
  async function download(value: unknown, kind: 'image' | 'video' | 'audio') {
    let url
    try { url = new URL(String(value)) } catch { throw new UnknownProviderResult('服务商文件链接缺失，请核对原任务') }
    const allowed = /^(?:[a-z0-9-]+\.oss-(?:[a-z0-9-]+|accelerate)\.aliyuncs\.com|[a-z0-9-]+\.alicdn\.com)$/.test(url.hostname)
    check(allowed && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.port, '服务商返回了不受支持的媒体地址', 'media_url')
    url.protocol = 'https:'
    let response
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await transport(url, { redirect: 'error', signal: AbortSignal.timeout(25000) })
        break
      } catch (error) {
        if (attempt === 2) throw new UnknownProviderResult('暂未能保存媒体，请查询原任务' + connectionDetail(error))
        await delay(700 * (attempt + 1))
      }
    }
    check(response, '服务商媒体未返回响应', 'media')
    if (!response.ok || !response.body) throw new UnknownProviderResult('服务商媒体暂不可读取，请查询原任务')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    const max = kind === 'video' ? 80 * 1024 * 1024 : 20 * 1024 * 1024
    let length = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.length
        check(length <= max, '服务商文件超过本地导入限制', 'media')
        chunks.push(value)
      }
    } catch (error) {
      if (error instanceof Problem) throw error
      throw new UnknownProviderResult('媒体下载中断，请查询原任务')
    } finally { await reader.cancel().catch(() => {}) }
    return importProviderMedia(Buffer.concat(chunks), kind)
  }
  return { json, startMedia, queryMedia, speak, download }
}
