import {connect, type ClientHttp2Session, type ClientHttp2Stream} from 'node:http2'
import {Readable} from 'node:stream'

// One TLS session per text request. PING keeps an idle tunnel alive without
// sending a second POST or advancing the model's content progress timers.
export function sendTextH2(session:ClientHttp2Session,path:string,init:RequestInit,interval=10000,onPing?:()=>void){
  return new Promise<Response>((resolve,reject)=>{
    let stream:ClientHttp2Stream|undefined
    let ping:ReturnType<typeof setInterval>|undefined
    let closed=false,waiting=false,responded=false
    const signal=init.signal
    const timer=setTimeout(()=>fail(Object.assign(new Error('HTTP/2 connect timeout'),{code:'UND_ERR_CONNECT_TIMEOUT'})),15000)
    timer.unref()
    function close(){
      if(closed)return
      closed=true
      clearTimeout(timer)
      clearInterval(ping)
      signal?.removeEventListener('abort',abort)
      session.destroy()
    }
    function fail(error:Error){
      if(closed)return
      if(!responded){
        // Once request() returns a stream, a reset cannot prove the POST
        // was never delivered. Do not infer that from an error code alone.
        reject(Object.assign(new Error(error.message,{cause:error}),{name:error.name,h2Submitted:!!stream}))
      }
      if(stream&&!stream.destroyed)stream.destroy(error)
      close()
    }
    function interrupted(){
      fail(Object.assign(new Error('HTTP/2 exchange interrupted'),{code:'ERR_HTTP2_STREAM_CANCEL'}))
    }
    function abort(){fail(signal?.reason??new DOMException('Aborted','AbortError'))}
    session.on('error',fail)
    session.once('close',()=>{if(!responded)interrupted();else close()})
    if(signal?.aborted)return abort()
    signal?.addEventListener('abort',abort,{once:true})
    function send(){
      if(closed)return
      clearTimeout(timer)
      try{
        if(session.encrypted&&session.alpnProtocol!=='h2')return interrupted()
        const headers=new Headers(init.headers)
        for(const key of ['connection','host','keep-alive','transfer-encoding','upgrade'])headers.delete(key)
        headers.set('accept-encoding','identity')
        if(typeof init.body!=='string')throw new TypeError('Expected JSON request')
        headers.set('content-length',String(Buffer.byteLength(init.body)))
        stream=session.request({':method':'POST',':path':path,...Object.fromEntries(headers)})
        stream.on('error',fail)
        stream.once('aborted',interrupted)
        stream.once('close',()=>{if(!responded)interrupted();else close()})
        stream.once('response',raw=>{
          if(closed)return
          try{
            const h=new Headers()
            for(const [key,v] of Object.entries(raw))if(!key.startsWith(':')&&v!=null)h.set(key,String(v))
            const status=Number(raw[':status'])
            const body=([204,205,304].includes(status)?null:Readable.toWeb(stream!)) as ReadableStream<Uint8Array>|null
            const response=new Response(body,{status,headers:h})
            if(!body)stream!.resume()
            responded=true
            resolve(response)
          }catch(e){fail(e as Error)}
        })
        stream.end(init.body)
        ping=setInterval(()=>{
          if(closed||waiting||session.destroyed||session.closed)return
          waiting=true
          try{
            session.ping(error=>{waiting=false;if(!error)onPing?.()})
          }catch{waiting=false} // A GOAWAY may race the last response.
        },interval)
        ping.unref()
      }catch(e){fail(e as Error)}
    }
    if(session.connecting)session.once('connect',send)
    else send()
  })
}

export function textTransport(url:string,init:RequestInit,onPing?:()=>void) {
  const target=new URL(url)
  if(process.env.DASHSCOPE_TEXT_HTTP2!=='1'||target.protocol!=='https:'||
      !target.hostname.endsWith('.maas.aliyuncs.com')||target.pathname!=='/compatible-mode/v1/chat/completions'||
      init.method!=='POST')return fetch(url,init)
  return sendTextH2(connect(target.origin),target.pathname+target.search,init,10000,onPing)
}
