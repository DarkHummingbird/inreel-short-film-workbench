import {readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {check,hash,Problem} from './common.ts'
import {mediaPath,referenceJpeg} from './media.ts'
import {credential,providerLabel,routeFor,type TextRoute} from './model-router.ts'
import {compatiblePrompt,deliveryObject,FormatError,messageText,wireFormat,type Delivery} from './text-contract.ts'
import {OutputGuard,stopMessages,textBudget,tokenParameter} from './text-budget.ts'
import {textTransport} from './text-transport.ts'

export type OnWire=(wire:import('./operation-ledger.ts').Wire,envelope?:import('./wire-scope.ts').Envelope)=>void
type Config={apiKey:string,region:string,workspace:string,text:string,vision:string,textThinking:boolean,textStream?:boolean|'auto'}
type Unit = { unit: string, quantity: number }
export type Log = (stage: string, record: {
  terminal?:boolean,provider_error_code?:string,provider_error_kind?:string,provider?:string,protocol?:string,output_mode?:string,contract_name?:string,contract_hash?:string,local_keywords?:string[],
  connect_retries?:number,connect_failure?:string,
  response_mode?:'stream'|'buffered',stream_events?:number,last_event_ms?:number,
  invalid_json_shape?: string, transport_phase?:string, elapsed_ms?:number, first_event_ms?:number, transport_error?:string,
  output_budget?:ReturnType<typeof textBudget>,first_content_ms?:number,stop_reason?:string,
  request_id?: string, task_id?: string, usage?: Unit[], plan?: any, result_url?: string,
  actual_model?:string|null, wire_prompt_hash?:string, wire_format_hash?:string, usage_status?:string,
  model?: string, requested_model?: string, reasoning_present?: boolean, parameters?: Record<string, unknown>, prompt?: string, references?: { ref: unknown, role: string }[],
  joins?: Record<string, unknown>, raw_content?: string, finish_reason?: string, reasoning_chars?: number, content_length?: number,
}) => void
export const units = (usage: any, fields: Record<string, string>): Unit[] =>
  Object.entries(fields).flatMap(([field, unit]) => Number.isFinite(usage?.[field]) && usage[field] >= 0 ? [{ unit, quantity: usage[field] }] : [])
const tokens = { prompt_tokens: 'input_tokens', completion_tokens: 'output_tokens', input_tokens: 'input_tokens', output_tokens: 'output_tokens' }

function usageStatus(usage:any){
  const present=units(usage,tokens)
  return ['input_tokens','output_tokens'].every(unit=>present.some(u=>u.unit===unit))?'reported':'unknown'
}

export class UnknownProviderResult extends Error {
  constructor(message: string) { super(message); this.name = 'UnknownProviderResult' }
}
export function providerError(status: number, code: any, route?:TextRoute) {
  const label=providerLabel(route)
  const safe = typeof code === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(code) ? '（' + code + '）' : ''
  if ([401,403].includes(status) || ['InvalidApiKey', 'invalid_api_key'].includes(code)) return new Problem(422, 'provider_auth', label+'拒绝凭证或模型权限，请检查 Key、地域与业务空间' + safe, 'model')
  return new Problem(422, 'provider_error', label+'调用失败' + safe + (status ? ' · HTTP ' + status : ''), 'model')
}
export function limitedId(value: any) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : undefined
}
function rejectedChat(error:any,status:number,route:TextRoute,record:(data:any)=>void){
  const code=limitedId(error?.code??error?.type)
  const general=providerError(status,code,route)
  const schema=general.code!=='provider_auth'&&/json.?schema|response_format|structured output|grammar/i.test(String(error?.message??''))
  const suspended=/model[._-]?(?:suspended|paused|disabled|retired)|model[._-]?not[._-]?available/i.test(code??'')
  record({provider_error_code:code,provider_error_kind:suspended?'paused':schema?'schema':'request'})
  if(suspended)throw new Problem(422,'model_paused',providerLabel(route)+' 返回模型不可用，请重新确认模型。','model')
  return schema?new Problem(422,'provider_schema',providerLabel(route)+' 拒绝本次输出结构，请检查接口和格式支持范围','response_format'):general
}
function connectionCode(error: unknown) {
  // Undici may report a clean TCP FIN in the middle of a chunked body
  // as TypeError("terminated") with an unnumbered HTTPParserError cause.
  const cause=(error as any)?.cause??error
  if(cause?.name==='HTTPParserError' && /Invalid EOF state/i.test(cause.message??''))return 'HPE_INVALID_EOF_STATE'
  const failure = error as { name?: string, code?:string, cause?: { code?: string } }
  const code = failure?.cause?.code || failure?.code || failure?.name
  return code && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : null
}
export function connectionDetail(error: unknown) {
  const code = connectionCode(error)
  if(code==='HPE_INVALID_EOF_STATE')return '（HTTP 响应尚未收完，连接已提前关闭）'
  return code ? '（' + code + '）' : ''
}
// A reset alone cannot tell us whether a POST was received. For HTTPS the
// Node TLS handshake failure is distinguishable from a reset after writing.
function beforeSubmission(error:unknown,chat:boolean){
  if((error as any)?.h2Submitted===true)return
  const code=connectionCode(error)
  if(code==='UND_ERR_CONNECT_TIMEOUT')return 'connect_timeout'
  if(!chat)return
  if(code&&['EAI_AGAIN','ENOTFOUND','ECONNREFUSED','ENETDOWN','EHOSTUNREACH','ENETUNREACH'].includes(code))return code
  if((error as any)?.h2Submitted===false&&['ECONNRESET','ERR_HTTP2_STREAM_CANCEL'].includes(code??''))return 'h2_before_submit'
  const cause=(error as any)?.cause??error
  if(code==='ECONNRESET'&&cause?.message==='Client network socket disconnected before secure TLS connection was established')
    return 'tls_handshake_reset'
}

export async function referenceBytes(asset:any){
  check(asset?.file&&/^[^/\\]+$/.test(asset.file),'参考文件不可用','reference')
  const bytes=await readFile(mediaPath(asset.file))
  check(bytes.length===asset.bytes&&bytes.length<=10*1024*1024&&asset.sha256===hash(bytes),
    '参考文件与原摘要不一致','reference',409,'source_changed')
  return bytes
}
export async function dataUrl(asset: any, compact = false, multiReference = false) {
    check(asset?.kind === 'image' && asset.bytes <= 10 * 1024 * 1024, '图片缺失或超过 10 MB', 'reference')
    const bytes=await referenceBytes(asset)
    const tooSmall = Number.isFinite(asset.width) && Number.isFinite(asset.height) && (asset.width < 240 || asset.height < 240)
    if (compact && (tooSmall || asset.bytes > (multiReference ? 64 : 500) * 1024)) {
      return 'data:image/jpeg;base64,' + (await referenceJpeg(asset.file, multiReference, tooSmall,bytes)).toString('base64')
    }
    const ext = asset.file.split('.').at(-1)
    const mime = ({ png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp' } as Record<string, string>)[ext]
    check(mime, '参考图格式不支持', 'reference')
    return 'data:image/' + mime + ';base64,' + bytes.toString('base64')
  }

// One HTTP path for connection errors and result-unknown semantics. Media
// uses its configured base. Chat resolves a provider and credential per call.
export function modelRequest(config:Config,log:Log,transport:typeof fetch,host:string,onWire?:OnWire){
  async function request(path: string, body?: any, asyncJob = false, stage?:string, route?:TextRoute,guard?:OutputGuard,refs:string[]=[]) {
    const started=Date.now()
    const post = body !== undefined
    const serialized=post?JSON.stringify(body):undefined
    let response
    const chat=!!route
    const apiKey=route?credential(route,config.apiKey):config.apiKey
    const connectBackoff = chat ? [700, 2000, 5000, 10000] : [700, 1400]
    const attempts = connectBackoff.length + 1
    const timeoutMs = post
      ? body?.model === config.vision ? 300000 : chat ? 180000 : 90000
      : 15000
    for (let attempt = 0; attempt < attempts; attempt++) {
      if(stage)onWire?.({stage,attempt,query:!post,provider:route?.provider??'dashscope',
        model:route&&route.provider!=='dashscope'?route.provider+':'+route.model:body?.model??stage,
        bytes:post?Buffer.byteLength(JSON.stringify(body)):undefined,maxTokens:body?.max_tokens,
        quantity:body?.parameters?.duration??(body?.input?.text?[...body.input.text].length:undefined)},post?{body:JSON.parse(serialized!),destination:route?.endpoint??(host+path),refs}:undefined)
      try {
        const send=chat&&route?.provider==='dashscope'&&transport===fetch?textTransport:transport
        response = await send(route?.endpoint??(host + path), {
          method: post ? 'POST' : 'GET',
          headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', Connection:'close',
            ...(chat && body?.stream ? {Accept:'text/event-stream'} : {}), ...(asyncJob ? { 'X-DashScope-Async': 'enable' } : {}) },
          body: serialized,
          redirect: 'error',
          signal: guard?.controller.signal??AbortSignal.timeout(timeoutMs),
        })
        if(attempt&&stage&&chat)log(stage,{transport_phase:'connected'})
        break
      } catch (error) {
        if(guard?.reason)throw error
        const reason=post&&beforeSubmission(error,chat)
        if (reason) {
          if(stage)log(stage,{connect_retries:Math.min(attempt+1,attempts-1),connect_failure:reason,
            transport_phase:attempt+1===attempts?'not_submitted':'reconnecting'})
          if (attempt + 1 === attempts) throw new Problem(503, 'provider_connect_timeout', '未能连接'+providerLabel(route)+'，已尝试 ' + attempts + ' 次，本次请求均未送达服务商', 'model')
          await delay(connectBackoff[attempt],undefined,{signal:guard?.controller.signal})
          continue
        }
        if (stage) log(stage,{transport_phase:'before_headers',elapsed_ms:Date.now()-started,transport_error:connectionCode(error)??'unknown'})
        if (post) throw new UnknownProviderResult('收到响应头前连接中断，提交结果未知，请核对服务商记录' + connectionDetail(error))
        if (attempt + 1 === attempts) throw new UnknownProviderResult('暂未查到服务商任务，请稍后查询原任务' + connectionDetail(error))
        await delay(700 * (attempt + 1))
      }
    }
    check(response, '服务商未返回响应', 'model')
    if (body?.stream && response.ok && response.headers.get('content-type')?.includes('text/event-stream')) return response
    let data
    try { data = await response.json() }
    catch (error) {
      if(stage) log(stage,{transport_phase:'response_body',elapsed_ms:Date.now()-started,transport_error:connectionCode(error)??'unknown'})
      if (response.status < 500 && response.status !== 408 && !response.ok){
        if(post&&stage)log(stage,{terminal:true,transport_phase:'response_error'})
        throw providerError(response.status,null,route)
      }
      throw new UnknownProviderResult('服务商响应无法解析，请核对原请求')
    }
    if (response.status >= 500 || response.status === 408) throw new UnknownProviderResult('服务商暂未确认请求状态，请核对原任务')
    if (!response.ok || data.code || data.error) {
      if(route&&stage)throw rejectedChat(data.error??data,response.status,route,record=>log(stage,{
        ...record,request_id:limitedId(data.request_id??data.id),transport_phase:'response_error',elapsed_ms:Date.now()-started,
      }))
      if(post&&stage)log(stage,{terminal:true,transport_phase:'response_error',request_id:limitedId(data.request_id)})
      throw providerError(response.status, data.code ?? data.error?.code,route)
    }
    return data
  }
  return request
}

export function chatClient(config:Config,log:Log,transport=fetch,onWire?:OnWire){
  const request=modelRequest(config,log,transport,'',onWire)
  async function json(system: string, input: any, stage = 'text', images: any[] = [],delivery?:Delivery) {
    // DashScope JSON mode requires the literal word even on short, dedicated prompts.
    if(!/\bjson\b/i.test(system))system='仅输出一个 JSON 对象。\n'+system
    const vision = images.length > 0
    const userContent = vision
      ? [
          ...await Promise.all(images.map(async asset => ({ type:'image_url', image_url:{ url:await dataUrl(asset, true, true) } }))),
          { type:'text', text:JSON.stringify(input) },
        ]
      : JSON.stringify(input)
    const started=Date.now()
    const route=routeFor(vision?config.vision:config.text,config,vision)
    const {format,meta}=wireFormat(route,delivery)
    if(delivery&&format.type==='json_object')system=compatiblePrompt(system,delivery)
    const thinking=route.provider==='dashscope'?{enable_thinking:vision?false:config.textThinking}:{}
    const budget=!vision?textBudget(stage,input,delivery,!!thinking.enable_thinking):undefined
    const limits=tokenParameter(vision?config.vision:config.text,budget)
    // Choose before the POST. Retrying an interrupted paid request in another
    // mode could charge twice. Keep the same schema, guard and local checks.
    const buffered=config.textStream==='auto' && route.provider==='dashscope' &&
      route.model==='qwen4-max' && format.type==='json_schema' &&
      budget?.kind==='creation' && !thinking.enable_thinking
    const streaming=!!config.textStream && !vision && !buffered
    log(stage,{...meta,requested_model:route.model,actual_model:null,wire_prompt_hash:hash(system),
      wire_format_hash:hash(JSON.stringify(format)),response_mode:streaming?'stream':'buffered',parameters:limits,...(budget?{output_budget:budget}:{})})
    const guard=budget?new OutputGuard(budget,started,streaming):undefined
    let content,finish
    try{
      const result = await request('', {
        model:route.model, messages:[{role:'system',content:system},{role:'user',content:userContent}],
        response_format:format,...thinking,...limits,
        ...(streaming ? { stream:true, stream_options:{include_usage:true} } : {}),
      },false,stage,route,guard,images.map(a=>a.ref))
      if (result instanceof Response) {
        const stream=await streamContent(result,stage,started,route,guard)
        content=stream.content
        finish=stream.finish
      } else {
        finish=result.choices?.[0]?.finish_reason
        const message = result.choices?.[0]?.message
        log(stage, {
          elapsed_ms:Date.now()-started,
          request_id: limitedId(result.id ?? result.request_id),
          model: limitedId(result.model), actual_model:limitedId(result.model)??null, requested_model:route.model,
          usage_status:usageStatus(result.usage),
          reasoning_present: typeof message?.reasoning_content === 'string' && message.reasoning_content.length > 0,
          finish_reason: String(result.choices?.[0]?.finish_reason ?? '').slice(0, 80) || undefined,
          reasoning_chars: typeof message?.reasoning_content === 'string' ? message.reasoning_content.length : undefined,
          content_length: typeof message?.content === 'string' ? message.content.length : undefined,
          usage: units(result.usage, tokens),
        })
        content = messageText(message?.content)
        if(guard&&typeof content==='string')guard.progress(content,content)
        if(guard?.reason){
          log(stage,{stop_reason:guard.reason,elapsed_ms:Date.now()-started,transport_phase:'output_rejected'})
          throw new Problem(422,'text_output_limit',stopMessages[guard.reason]+'，已保留前序进度。','output')
        }
      }
    }catch(error){
      if(!guard?.reason||error instanceof Problem&&error.code==='text_output_limit')throw error
      log(stage,{stop_reason:guard.reason,transport_phase:'guard_stopped',elapsed_ms:Date.now()-started,
        first_content_ms:guard.firstContentMs,content_length:guard.length})
      throw new UnknownProviderResult(stopMessages[guard.reason]+'，已停止等待。请核对服务商的结果和费用后再恢复。')
    }finally{guard?.close()}
    if(budget&&finish==='length'){
      log(stage,{stop_reason:'length',elapsed_ms:Date.now()-started})
      throw new Problem(422,'text_output_limit','模型达到输出上限，未采纳截断稿。请检查该模型的输出额度后恢复。','output')
    }
    if (vision) {
      const raw = typeof content === 'string' ? content : JSON.stringify(content)
      log(stage, { raw_content:raw?.slice(0, 50000) })
    }
    try{return deliveryObject(content,delivery,finish)}
    catch(e){
      if(e instanceof FormatError)log(stage,{invalid_json_shape:e.shape})
      throw e
    }
  }

  async function streamContent(response: Response, stage: string, started:number, route:TextRoute,guard?:OutputGuard) {
    const requestedModel=route.model
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    const signal=guard?.controller.signal
    const cancel=()=>{void reader.cancel().catch(()=>{})}
    signal?.addEventListener('abort',cancel,{once:true})
    let pending = '', content = '', requestId: string | undefined
    let usageStatusValue='unknown'
    let events=0,lastEventMs:number|undefined
    let reasoningPresent = false, model: string | undefined, finish:string|undefined
    function complete(phase:string) {
      log(stage,{model,actual_model:model??null,usage_status:usageStatusValue,requested_model:requestedModel,reasoning_present:reasoningPresent,
        first_content_ms:guard?.firstContentMs,finish_reason:finish,content_length:content.length,transport_phase:phase,elapsed_ms:Date.now()-started})
      return {content,finish}
    }
    // A stop packet terminates generation. A later disconnect can lose the
    // usage trailer. Never infer completion from syntactically valid JSON alone.
    function stopped() {
      if (finish!=='stop' || !requestId) return false
      try {
        const value=JSON.parse(content)
        return value && typeof value==='object' && !Array.isArray(value)
      } catch { return false }
    }
    try {
      for (;;) {
        signal?.throwIfAborted()
        const { value, done } = await reader.read()
        signal?.throwIfAborted()
        if (done) break
        pending += value
        let end
        while ((end = pending.indexOf('\n')) >= 0) {
          if(end>2097152){guard?.stop('frame');signal?.throwIfAborted()}
          const line = pending.slice(0, end)
          pending = pending.slice(end + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') {
            return complete('done')
          }
          const event = JSON.parse(data)
          events++
          lastEventMs=Date.now()-started
          const id = limitedId(event.id ?? event.request_id)
          if (id && !requestId) {
            requestId = id
            log(stage, { request_id: requestId,first_event_ms:Date.now()-started })
          }
          if (event.usage) {
            usageStatusValue=usageStatus(event.usage)
            log(stage,{usage:units(event.usage,tokens),usage_status:usageStatusValue})
          }
          if(event.error){
            throw rejectedChat(event.error,Number(event.error.status??0),route,record=>log(stage,{
              ...record,transport_phase:'stream_error',elapsed_ms:Date.now()-started,content_length:content.length,
            }))
          }
          const returnedModel=limitedId(event.model)
          if(returnedModel&&returnedModel!==model){
            model=returnedModel
            log(stage,{model,actual_model:model})
          }
          if (event.choices?.[0]?.finish_reason) finish=String(event.choices[0].finish_reason).slice(0,80)
          const delta = event.choices?.[0]?.delta
          reasoningPresent ||= typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0
          const fragment=messageText(delta?.content)??''
          content+=fragment
          guard?.progress(content,fragment+(typeof delta?.reasoning_content==='string'?delta.reasoning_content:''))
          signal?.throwIfAborted()
        }
        if(pending.length>2097152){guard?.stop('frame');signal?.throwIfAborted()}
      }
    } catch (error) {
      if(guard?.reason){
        if(['idle','total'].includes(guard.reason)&&stopped())return complete('stop_before_timeout')
        throw error
      }
      if (error instanceof UnknownProviderResult||error instanceof Problem) throw error
      const code=connectionCode(error)??'unknown'
      log(stage,{transport_phase:'stream_interrupted',elapsed_ms:Date.now()-started,content_length:content.length,transport_error:code,
        first_content_ms:guard?.firstContentMs,last_event_ms:lastEventMs,stream_events:events})
      if (['ECONNRESET','UND_ERR_SOCKET','HPE_INVALID_EOF_STATE','ERR_HTTP2_STREAM_CANCEL','ERR_HTTP2_STREAM_ERROR','ERR_HTTP2_SESSION_ERROR'].includes(code) && stopped()) return complete('stop_before_disconnect')
      throw new UnknownProviderResult('流式响应中断，请按原请求记录核对' + connectionDetail(error))
    } finally {
      signal?.removeEventListener('abort',cancel)
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    if(stopped()) return complete('stop_before_eof')
    log(stage,{transport_phase:'incomplete_stream',elapsed_ms:Date.now()-started,content_length:content.length})
    throw new UnknownProviderResult('流式响应未收到结束标记，请按原请求记录核对')
  }
  return {json}
}
