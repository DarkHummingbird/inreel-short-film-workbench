import {check, clean, Problem} from './common.ts'

// Legacy jobs used the provider name as their execution mode.
export function remoteJob(config:any) {
  return config?.adapter==='remote'||config?.adapter==='dashscope'
}
export function realEnabled() {
  const mode=process.env.MODEL_MODE??'mock'
  check(['mock','dashscope','remote'].includes(mode),'未知运行模式，请使用 remote 或 mock。旧版 dashscope 仍可用。','MODEL_MODE',422,'provider_config')
  return mode!=='mock'
}

const providers={
  dashscope:{label:'百炼',path:'/compatible-mode/v1/chat/completions'},
  ark:{label:'火山方舟',path:'/api/v3/chat/completions'},
  deepseek:{label:'DeepSeek',path:'/chat/completions'},
} as const
type Provider=keyof typeof providers
export type TextRoute={provider:Provider,model:string,protocol:'chat',format:'json_schema'|'json_object',endpoint:string}
export const contractVersion='text-v3'
const modelId=/^[a-zA-Z0-9][a-zA-Z0-9./_-]{0,100}$/
const fail=(msg:string):never=>{throw new Problem(422,'provider_config',msg,'models.text')}

// New services are opt-in, server-side only. Neither a model response nor a
// project request can set the destination URL, credential name or capability.
export function externalModels():Record<string,'json_schema'|'json_object'> {
  let list
  try{list=JSON.parse(process.env.INREEL_CHAT_MODELS||'{}')}catch{fail('INREEL_CHAT_MODELS 配置格式错误')}
  if(!list||typeof list!=='object'||Array.isArray(list))fail('请按模型登记服务与输出能力')
  for(const [id,mode] of Object.entries(list)){
    const [provider,model,...rest]=id.split(':')
    if(rest.length||!model||!modelId.test(model)||!['ark','deepseek'].includes(provider)||
       !(mode==='json_object'||(provider==='ark'&&mode==='json_schema')))fail('外部 Chat 模型或输出模式未获支持')
  }
  return list
}
export function routeFor(id:string,config:{workspace:string,region:string},vision=false):TextRoute {
  if(!vision && id.includes(':')){
    const mode=externalModels()[id]
    if(!mode)fail('当前文字连接已移除或未登记，请重新选择')
    const [provider,model]=id.split(':') as ['ark'|'deepseek',string]
    const host=provider==='ark'?'https://ark.cn-beijing.volces.com':'https://api.deepseek.com'
    return {provider,model,protocol:'chat',format:mode,endpoint:host+providers[provider].path}
  }
  if(!modelId.test(id))fail('模型标识不正确')
  const strict=vision ? id==='qwen4-max'||id==='qwen3-vl-plus' :
    /^(?:qwen4-max|qwen3\.[78]-(?:flash|max)|qwen3\.7-plus)(?:-\d{4}-\d\d-\d\d)?$/.test(id)
  return {provider:'dashscope',model:id,protocol:'chat',format:strict?'json_schema':'json_object',
    endpoint:'https://'+config.workspace+'.'+config.region+'.maas.aliyuncs.com'+providers.dashscope.path}
}
export function credential(route:TextRoute,bailianKey:string){
  if(route.provider==='dashscope')return bailianKey
  const key=clean(route.provider==='ark'?process.env.ARK_API_KEY:process.env.DEEPSEEK_API_KEY)
  if(!key)fail(providers[route.provider].label+' 尚未配置服务端密钥')
  return key
}
export function routesFor(config:any,roles:string[]){
  return Object.fromEntries([...new Set(roles)].map(id=>[id,routeFor(id,config)]))
}
export function providerLabel(route?:TextRoute){return providers[route?.provider??'dashscope'].label}
export function modelPrices(ids:string[],defaultId:string,pricing:any){
  let overrides
  try{overrides=JSON.parse(process.env.INREEL_TEXT_PRICES||'{}')}catch{fail('INREEL_TEXT_PRICES 格式错误')}
  return Object.fromEntries([...new Set(ids)].map(id=>{
    const pair=overrides?.[id]
    if(pair!==undefined&&(!Array.isArray(pair)||pair.length!==2||pair.some(n=>!Number.isFinite(n)||n<0)))
      fail('请按每千输入和输出 Token 的价格配置 '+id)
    return [id,pair??(id===defaultId?[pricing.text_input_per_1k,pricing.text_output_per_1k]:[null,null])]
  }))
}
export function textCharge(rates:any,usage:any[]){
  const input=usage?.find(u=>u.unit==='input_tokens')?.quantity
  const output=usage?.find(u=>u.unit==='output_tokens')?.quantity
  if(![rates?.[0],rates?.[1],input,output].every(Number.isFinite))return null
  return (input*rates[0]+output*rates[1])/1000
}
