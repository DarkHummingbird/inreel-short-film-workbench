import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createServer as createH2,connect,constants} from 'node:http2'
import {sendTextH2} from '../src/text-transport.ts'
import {once} from 'node:events'
import {chatClient,UnknownProviderResult} from '../src/model-client.ts'
import {textRecovery,type TextProgress} from '../src/text-recovery.ts'
import {FormatError} from '../src/text-contract.ts'

const config={workspace:'test',region:'cn-beijing',text:'qwen4-max',vision:'qwen3-vl-plus',
  apiKey:'loopback-only',textThinking:false,textStream:true}

test('HTTP/2 等待响应头和流式正文时都能保活，重置与取消均不重发',async t=>{
  const server=createH2()
  const sessions=new Set<any>()
  let posts=0,pings=0
  server.on('session',session=>{
    sessions.add(session)
    session.on('ping',()=>pings++)
    session.on('close',()=>sessions.delete(session))
  })
  server.on('stream',(stream,h)=>{
    const n=++posts
    assert.equal(h[':method'],'POST')
    assert.equal(h.connection,undefined)
    assert.equal(h['accept-encoding'],'identity')
    stream.on('error',()=>{})
    stream.resume()
    if(n===4)return
    if(n===3)return stream.close(constants.NGHTTP2_INTERNAL_ERROR)
    setTimeout(()=>{
      stream.respond({':status':200,'content-type':n===1?'application/json':'text/event-stream'})
      if(n===1)return stream.end('{"ok":true}')
      stream.write('data: first\n\n')
      setTimeout(()=>stream.end('data: [DONE]\n\n'),100)
    },100)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{for(const s of sessions)s.destroy();server.close()})
  const addr=server.address()
  assert.ok(addr&&typeof addr!=='string')
  const post=(signal?:AbortSignal)=>sendTextH2(connect('http://127.0.0.1:'+addr.port),'/chat',
    {method:'POST',body:'{}',signal,headers:{connection:'close'}},10)
  assert.deepEqual(await (await post()).json(),{ok:true})
  assert.ok(pings>0)
  const response=await post(),before=pings
  assert.match(await response.text(),/\[DONE\]/)
  assert.ok(pings>before)
  await assert.rejects(post())
  const ctrl=new AbortController()
  const cancel=post(ctrl.signal)
  await once(server,'stream')
  ctrl.abort()
  await assert.rejects(cancel,{name:'AbortError'})
  assert.equal(posts,4)
})

test('第21轮响应未收完就收到 FIN，识别 HTTP 提前结束，仅完整 stop 可取回',async t=>{
  let count=0
  const server=createServer((req,res)=>{
    req.resume()
    req.on('end',()=>{
      const n=++count
      const content=n===1?'中'.repeat(3158):'{"ok":true}'
      const payload={id:'test',choices:[{delta:{content},finish_reason:n===3?'stop':null}]}
      res.writeHead(200,{'Content-Type':'text/event-stream'})
      res.write('data: '+JSON.stringify(payload)+'\n\n')
      // FIN without a final HTTP chunk, as opposed to socket.destroy().
      setTimeout(()=>res.socket?.end(),50)
    })
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const addr=server.address()
  assert.ok(addr&&typeof addr!=='string')
  for(let i=1;i<=3;i++){
    const log:any={}
    const client=chatClient(config,(_,data)=>Object.assign(log,data),
      (_,opts)=>fetch('http://127.0.0.1:'+addr.port,opts))
    if(i===3)assert.deepEqual(await client.json('JSON',{}),{ok:true})
    else await assert.rejects(client.json('JSON',{}),UnknownProviderResult)
    assert.equal(count,i)
    assert.equal(log.transport_phase,i===3?'stop_before_disconnect':'stream_interrupted')
    assert.ok(['HPE_INVALID_EOF_STATE','UND_ERR_SOCKET','ECONNRESET'].includes(log.transport_error),log.transport_error)
    assert.equal(log.stream_events,1)
    if(i===1)assert.equal(log.content_length,3158)
  }
})

test('自动传输只为百炼千问 4 Max 非思考结构化创作改用完整回包，始终单发并核对用量',async()=>{
  for(const [name,mode,model,thinking,stream] of [
    ['writer','auto','qwen4-max',false,false],['storyboard','auto','qwen4-max',false,false],
    ['vfx','auto','qwen4-max',false,false],['writer','auto','qwen4-max',true,true],
    ['text_review','auto','qwen4-max',false,true],['writer','auto','qwen3.8-flash',false,true],
    ['writer',true,'qwen4-max',false,true],['director',false,'qwen4-max',false,false]
  ] as const){
    const record:any={}
    let requests=0
    const client=chatClient({...config,textStream:mode,text:model,textThinking:thinking},(_,data)=>Object.assign(record,data),async(_,opts)=>{
      requests++
      const body=JSON.parse(String(opts?.body))
      assert.equal(!!body.stream,stream)
      assert.equal(!!body.stream_options?.include_usage,stream)
      assert.equal(body.response_format.json_schema.strict,true)
      const payload={id:'local',model,usage:{prompt_tokens:30,completion_tokens:2},
        choices:[{[stream?'delta':'message']:{content:'{"ok":true}'},finish_reason:'stop'}]}
      return stream?new Response('data: '+JSON.stringify(payload)+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}}):Response.json(payload)
    })
    assert.deepEqual(await client.json('JSON',{},'agent',[],{name,schema:{type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false}}),{ok:true})
    assert.equal(record.response_mode,stream?'stream':'buffered')
    assert.equal(record.usage[1].quantity,2)
    assert.equal(requests,1)
  }
})

test('本机收到完整 POST 后断线，客户端暂停，不自动重发或复用流式连接',async t=>{
  const sockets=new Set()
  const connection:string[]=[]
  const server=createServer((req,res)=>{
    sockets.add(req.socket)
    connection.push(req.headers.connection??'')
    req.on('end',()=>{
      if(connection.length===1)return req.socket.destroy()
      const payload={id:'local',choices:[{delta:{content:'{"ok":true}'},finish_reason:'stop'}]}
      res.writeHead(200,{'Content-Type':'text/event-stream'}).end('data: '+JSON.stringify(payload)+'\n\ndata: [DONE]\n\n')
    })
    req.resume()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const address=server.address()
  assert.ok(address&&typeof address!=='string')
  const receipt:any={}
  const client=chatClient(config,(_,v)=>Object.assign(receipt,v),
    (_,init)=>fetch('http://127.0.0.1:'+address.port,init))
  await assert.rejects(client.json('JSON',{}),UnknownProviderResult)
  assert.equal(connection.length,1)
  assert.equal(receipt.transport_phase,'before_headers')
  assert.equal(receipt.request_id,undefined)
  for(let i=0;i<2;i++)assert.deepEqual(await client.json('JSON',{}),{ok:true})
  assert.deepEqual(connection,['close','close','close'])
  assert.equal(sockets.size,3)
})

test('只对能够明确定位到 TLS 握手前的重置自动重连',async()=>{
  let calls=0
  const receipt:any={}
  const client=chatClient(config,(_,v)=>Object.assign(receipt,v),async()=>{
    if(++calls===1)throw new TypeError('fetch failed',{cause:{
      code:'ECONNRESET',message:'Client network socket disconnected before secure TLS connection was established'
    }})
    return Response.json({choices:[{message:{content:'{"ok":true}'}}]})
  })
  assert.deepEqual(await client.json('JSON',{}),{ok:true})
  assert.equal(calls,2)
  assert.equal(receipt.connect_failure,'tls_handshake_reset')
  assert.equal(receipt.connect_retries,1)
})

test('Flash 在网络不可达时先重连，HTTP/2 提交后即使同一错误也不重复请求',async()=>{
  let attempts=0
  const phases:string[]=[]
  const client=chatClient({...config,text:'qwen3.8-flash'},(_,log)=>{
    if(log.transport_phase)phases.push(log.transport_phase)
  },async()=>{
    attempts++
    throw Object.assign(new Error('offline'),{code:'ENETUNREACH',h2Submitted:attempts>1})
  })
  await assert.rejects(client.json('JSON',{}),UnknownProviderResult)
  assert.equal(attempts,2)
  assert.deepEqual(phases,['reconnecting','before_headers'])
})

test('补正过程恢复保留格式诊断，校验已完成和待发送的请求，禁止跳步或换稿',async()=>{
  let saved:TextProgress|undefined,charges=0
  const save=(state:TextProgress)=>{saved=structuredClone(state)}
  const bill=()=>{charges++}
  const first=textRecovery(undefined,false,save,()=>assert.fail())
  const error=new FormatError('array[4]','异常交付')
  const corrected={system:error.message,input:{draft:1}}
  await assert.rejects(first.run('agent',{},bill,async()=>{throw error}),FormatError)
  await first.run('agent_format_1',corrected,bill,async()=>({ok:true}))
  await assert.rejects(first.run('text_reviewer',{id:1},bill,async()=>{throw new UnknownProviderResult('断线')}),UnknownProviderResult)
  assert.equal(charges,3)
  assert.ok(saved)
  const reused:string[]=[]
  const resume=textRecovery(saved,false,save,stage=>reused.push(stage))
  const stop={code:'text_review_superseded'}
  assert.throws(resume.complete,stop)
  await assert.rejects(resume.run('agent',{},bill,async()=>assert.fail()),{message:error.message,shape:error.shape})
  assert.deepEqual(await resume.run('agent_format_1',corrected,bill,async()=>assert.fail()),{ok:true})
  assert.deepEqual(reused,['agent','agent_format_1'])
  await assert.rejects(resume.run('text_reviewer',{id:2},bill,async()=>assert.fail()),stop)
  assert.throws(resume.complete,stop)
  const stale=textRecovery(saved,false,save,()=>assert.fail())
  await assert.rejects(stale.run('agent',{updated:true},bill,async()=>assert.fail()),stop)
  assert.equal(charges,3)
})
