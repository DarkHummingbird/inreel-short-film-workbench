import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, statSync, unlinkSync } from 'node:fs'
import { dashscope, dashscopeConfig, providerConfigPath, providerConfigStatus, saveProviderConfig, UnknownProviderResult, validateConfig, voiceFor, wanCapabilities } from '../src/dashscope.ts'
import { persist, probe, mediaPath } from '../src/media.ts'

test('每个项目保存独立 API Key 配置文件且权限为 600', () => {
  const first = 'p-config-test-a-' + process.pid
  const second = 'p-config-test-b-' + process.pid
  const base = { region:'cn-beijing', text:'qwen3.8-flash', image:'qwen-image-3.0-pro', video:'wan3.0-video', speech:'qwen-audio-3.1-tts-flash', textThinking:true }
  try {
    saveProviderConfig({ ...base, workspace:'team-a-space', api_key:'team-a-secret', text_input_per_1k:0.002, text_output_per_1k:0.006,
      image_each:0.2, video_second:0.1, speech_character:0.001 }, first)
    saveProviderConfig({ ...base, workspace:'team-b-space', api_key:'team-b-secret' }, second)
    assert.equal(dashscopeConfig(first).apiKey, 'team-a-secret')
    assert.equal(dashscopeConfig(second).apiKey, 'team-b-secret')
    assert.equal(dashscopeConfig(first).workspace, 'team-a-space')
    assert.equal(dashscopeConfig(second).workspace, 'team-b-space')
    assert.equal(dashscopeConfig(first).vision, 'qwen3-vl-plus')
    assert.equal(statSync(providerConfigPath(first)).mode & 0o777, 0o600)
    assert.equal(JSON.parse(readFileSync(providerConfigPath(first), 'utf8')).api_key, 'team-a-secret')
    assert.equal(providerConfigStatus(first).pricing.video_second, 0.1)
  assert.equal(providerConfigStatus(first).text_thinking, true)
    assert.equal(providerConfigStatus(first).models.vision, 'qwen3-vl-plus')
    assert.equal(JSON.parse(readFileSync(providerConfigPath(second), 'utf8')).api_key, 'team-b-secret')
  } finally {
    for (const id of [first, second]) { try { unlinkSync(providerConfigPath(id)) } catch {} }
  }
})

test('百炼请求协议、首帧能力、用量与原任务查询', async () => {
  const config = { ...dashscopeConfig(), workspace: 'llm-example', region: 'cn-beijing', video:'wan3.0-video' }
  assert.equal(wanCapabilities(config.video).first_frame, true)
  assert.equal(wanCapabilities('other-video').first_frame, false)
  assert.ok(wanCapabilities(config.video).supported_durations_ms.includes(7000))
  const sent: any[] = [], logs: any[] = []
  const transport = (async (url: any, options: any) => {
    sent.push({ url: String(url), ...options })
    if (String(url).endsWith('/chat/completions')) return Response.json({
      id: 'req-text', choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
    })
    if (String(url).endsWith('/video-synthesis')) return Response.json({ request_id: 'req-submit', output: { task_id: 'task-video', task_status: 'PENDING' } })
    if (String(url).endsWith('/tasks/task-video')) return Response.json({ request_id: 'req-query', output: { task_status: 'RUNNING' } })
    if (String(url).endsWith('/image-generation/generation')) return Response.json({ request_id: 'req-image', output: { task_id: 'task-image', task_status: 'PENDING' } })
    throw new Error('unexpected route')
  }) as typeof fetch
  const adapter = dashscope(config, (name, result) => logs.push({ name, result }), transport)
  assert.deepEqual(await adapter.json('只输出 JSON', { id: 'example' }), { ok: true })
  const textBody = JSON.parse(sent[0].body)
  assert.equal(textBody.messages[0].role, 'system')
  assert.equal(textBody.messages[1].content, '{"id":"example"}')
  assert.equal(textBody.enable_thinking, true)
  assert.deepEqual(logs[0].result.usage, [{ unit:'input_tokens',quantity:8 },{ unit:'output_tokens',quantity:5 }])
  const wrappedAdapter = dashscope(config, () => {}, (async () => Response.json({
    id:'req-wrapped',
    choices:[{ message:{ content:'```json\n[{"ok":true}]\n```' } }],
  })) as typeof fetch)
  assert.deepEqual(await wrappedAdapter.json('只输出 JSON',{}), { ok:true })
  const stored = await persist(Buffer.from('isolated-transport-fixture'), 'png', { kind: 'image', width:720, height:1280 })
  const plan = { first_frame_ref:'frame@v1', video_prompt:'hold', avoid:[], duration_ms:7000 }
  assert.equal(await adapter.startMedia('video', plan, { 'frame@v1': stored }), 'task-video')
  const payload = JSON.parse(sent[1].body)
  assert.equal(sent[1].headers['X-DashScope-Async'], 'enable')
  assert.equal(payload.input.media[0].type, 'first_frame')
  assert.match(payload.input.media[0].url, /^data:image\/png;base64,/)
  assert.equal(payload.parameters.duration,7)
  await assert.rejects(() => adapter.queryMedia('video', 'task-video'), UnknownProviderResult)
  assert.equal(sent[2].method,'GET')
  assert.equal(sent.filter(call => call.url.endsWith('/video-synthesis')).length,1)
  const production = { references: { location: 'station@v1', prop: 'case@v1' },
    layout:{ geometry:{ clearance_zones:[{
      zone_id:'counter_service',name:'柜台内侧站立区',kind:'service_area',
      x:4,y:5,w:1.2,h:.8,attached_object_id:'counter_main',
      requirement:'柜台内侧必须保留连续可站人的操作地面',
    }] } },
    wardrobe: [{ character_id: 'person', ref: 'person_wardrobe@v1', description: '浅灰外套' }] }
  assert.equal(await adapter.startMedia('image', { image_prompt:'scene', composition:'wide', avoid:[],
    reference_map:[{ character_id:'person',asset_ref:'frame@v1' }], production },
  { 'frame@v1':stored, 'station@v1':stored, 'case@v1':stored }), 'task-image')
  const content = JSON.parse(sent[3].body).input.messages[0].content
  assert.equal(content.length, 4)
  assert.equal(content[0].image,payload.input.media[0].url)
  assert.match(content[3].text, /图2对应场景主视角，图3对应道具参考/)
  assert.match(content[3].text, /服装使用已选版本：person：浅灰外套/)
  assert.match(content[3].text, /空间负空间硬约束/)
  assert.match(content[3].text, /柜台内侧站立区/)
  assert.deepEqual(logs.filter(entry => entry.name === 'compiled_request').at(-1).result.references.map(entry => entry.ref),
    ['frame@v1', 'station@v1', 'case@v1'])
  assert.equal(await adapter.startMedia('video', {...plan, video_mode:'references',video_references:[{ref:'frame@v1',role:'人物'},{ref:'scene@v1',role:'场景'}]}, {'frame@v1':stored,'scene@v1':stored}), 'task-video')
  const multi=JSON.parse(sent.at(-1).body)
  assert.deepEqual(multi.input.media.map(m=>m.type),['reference_image','reference_image'])
  assert.match(multi.input.prompt,/图1为人物；图2为场景/)
  assert.ok(!multi.input.media.some(m=>m.type==='first_frame'))
  const tiny=await persist(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'),'png',{kind:'image',width:1,height:1})
  await adapter.startMedia('video',{...plan,video_mode:'references',video_references:[{ref:'tiny@v1',role:'道具'}]},{'frame@v1':stored,'tiny@v1':tiny})
  const uri=JSON.parse(sent.at(-1).body).input.media[0].url
  const converted=await persist(Buffer.from(uri.split(',')[1],'base64'),'jpg')
  const size=await probe(mediaPath(converted.file))
  assert.ok(size.width>=240 && size.height>=240)
  const visionSent: any[] = []
  const visionReceipts: any[] = []
  const visionAdapter = dashscope({ ...config, vision:'qwen3-vl-plus' }, (_, receipt) => visionReceipts.push(receipt), (async (url:any, options:any) => {
    visionSent.push({url:String(url),...options})
    return Response.json({ id:'req-vision', choices:[{message:{content:'{"ok":true}'}}], usage:{prompt_tokens:10,completion_tokens:2} })
  }) as typeof fetch)
  assert.deepEqual(await visionAdapter.json('读取图片并输出 JSON', { task:'layout' }, 'vision', [stored]), { ok:true })
  const visionBody=JSON.parse(visionSent[0].body)
  assert.equal(visionBody.model,'qwen3-vl-plus')
  assert.equal(visionBody.stream,undefined)
  assert.equal(visionBody.enable_thinking,false)
  assert.equal(visionBody.messages[1].content[0].type,'image_url')
  assert.match(visionBody.messages[1].content[0].image_url.url,/^data:image\/png;base64,/)
  assert.equal(visionBody.messages[1].content[1].type,'text')
  assert.equal(visionReceipts.at(-1).raw_content, '{"ok":true}')
  const invalidVision = dashscope({ ...config, vision:'qwen3-vl-plus' }, () => {}, (async () => Response.json({
    id:'req-vision-invalid',
    choices:[{ message:{ content:'0.0', reasoning_content:'过长但仍未形成最终对象' }, finish_reason:'length' }],
    usage:{ prompt_tokens:10, completion_tokens:2 },
  })) as typeof fetch)
  await assert.rejects(() => invalidVision.json('读取图片并输出 JSON', { task:'layout' }, 'vision', [stored]),
    /不是 JSON 对象（实际返回：0\.0）/)
  for (const [mode,resolution,size] of [['character','1080P','1920*1080'],['keyframe','1440P','1440*2560']]) {
    const client=dashscope({...config,image:'qwen-image-3.0',resolution},()=>{},transport)
    await client.startMedia('image',{mode,reference_map:[],image_prompt:'测试'}, {})
    assert.equal(JSON.parse(sent.at(-1).body).parameters.size,size)
  }
  for (const [video,resolution] of [['happywan','480P'],['wan3.0-video-prime','1080P'],['wan2.7-i2v','1080P']]) {
    const client=dashscope({...config,video,resolution},()=>{},transport)
    await client.startMedia('video',plan,{'frame@v1':stored})
    assert.equal(JSON.parse(sent.at(-1).body).parameters.resolution,resolution)
  }
  for (const video of ['happywan','happywan-prime']) {
    const client=dashscope({...config,video,text:'qwen4-max'},()=>{},transport)
    await client.json('只输出 JSON',{})
    assert.equal(JSON.parse(sent.at(-1).body).model,'qwen4-max')
    for (const references of [false,true]) {
      await client.startMedia('video',{...plan,duration_ms:45000,...(references ? {
        video_mode:'references',video_references:[{ref:'frame@v1',role:'人物'}],
      } : {})},{'frame@v1':stored})
      const body=JSON.parse(sent.at(-1).body)
      assert.equal(body.model,video)
      assert.equal(body.input.media[0].type,references?'reference_image':'first_frame')
      assert.deepEqual(body.parameters,{resolution:'720P',ratio:references?'9:16':'adaptive',duration:45,
        reference_task_type:references?'reference':'auto',watermark:false,audio:true})
    }
  }
})

test('流式文字任务保留首段回执，收到结束标记后解析 JSON', async () => {
  const config = { ...dashscopeConfig(), workspace:'llm-example', textStream:true }
  const events = [
    { id:'req-sse', model:'qwen-snapshot', choices:[{ delta:{ reasoning_content:'sample', content:'{"ok":' } }] },
    { id:'req-sse', choices:[{ delta:{ content:'true}' } }] },
    { id:'req-sse', choices:[], usage:{ prompt_tokens:8, completion_tokens:5 } },
  ].map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('')
  const receipts:any[] = []
  let calls = 0
  const adapter = dashscope(config, (_, receipt) => receipts.push(receipt), (async (url, request) => {
    calls++
    assert.equal(JSON.parse(String(request.body)).stream_options.include_usage,true)
    const data = calls === 1 ? events + 'data: [DONE]\r\n\r\n' : events
    return new Response(data, { headers:{ 'Content-Type':'text/event-stream' } })
  }) as typeof fetch)
  assert.deepEqual(await adapter.json('JSON',{}), { ok:true })
  assert.equal(receipts[0].request_id,'req-sse')
  assert.ok(receipts[0].first_event_ms>=0)
  assert.deepEqual(receipts[1].usage, [{ unit:'input_tokens',quantity:8 },{ unit:'output_tokens',quantity:5 }])
  assert.equal(receipts[2].transport_phase,'done')
  assert.equal(receipts[2].model,'qwen-snapshot')
  assert.equal(receipts[2].requested_model,config.text)
  assert.equal(receipts[2].reasoning_present,true)
  await assert.rejects(() => adapter.json('JSON',{}), UnknownProviderResult)
  assert.equal(calls,2)
  assert.equal(receipts[3].request_id,'req-sse')
})

test('百炼超时、缺凭证和无效 Key 不触发再次提交', async () => {
  const config = { ...dashscopeConfig(), workspace:'llm-example' }
  const key = process.env.DASHSCOPE_API_KEY
  delete process.env.DASHSCOPE_API_KEY
  try { assert.throws(() => validateConfig(config), { code:'provider_config' }) }
  finally { if (key !== undefined) process.env.DASHSCOPE_API_KEY = key }
  let calls = 0
  const adapter = dashscope(config, () => {}, (async () => {
    calls++
    if (calls === 1) throw new Error('timeout')
    return Response.json({ code:'InvalidApiKey' }, { status:401 })
  }) as typeof fetch)
  await assert.rejects(() => adapter.json('JSON',{}), UnknownProviderResult)
  assert.equal(calls,1)
  await assert.rejects(() => adapter.json('JSON',{}), { code:'provider_auth' })
  assert.equal(calls,2)
})

function speechFixture() {
  const wav = Buffer.alloc(44 + 24000 * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(24000, 24)
  wav.writeUInt32LE(48000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  return wav
}

test('泰语合成使用已配置音色与语言提示，并导入供应商的实际音频', async () => {
  const config = dashscopeConfig()
  config.workspace = 'llm-example'
  config.voices.th = 'sample_voice'
  const wav = speechFixture()
  const record: any[] = []
  const adapter = dashscope(config, (name, receipt) => record.push({ name, receipt }), (async (url: any, options: any) => {
    if (String(url).endsWith('/SpeechSynthesizer')) {
      const { input, model } = JSON.parse(options.body)
      assert.equal(model, config.speech)
      assert.equal(input.voice, 'sample_voice')
      assert.deepEqual(input.language_hints, ['th'])
      assert.equal(input.text, 'อย่าเพิ่งไป')
      return Response.json({ request_id:'req-thai', output:{ audio:{ url:'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/file.wav' } }, usage:{ characters:10 } })
    }
    assert.equal(String(url), 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/file.wav')
    assert.equal(options.headers, undefined)
    return new Response(wav)
  }) as typeof fetch)
  const asset = await adapter.speak({ target_text:'อย่าเพิ่งไป' }, 'th')
  assert.equal(asset.language,'th')
  assert.equal(asset.duration_ms,1000)
  assert.deepEqual(record[0].receipt.usage,[{ unit:'speech_characters', quantity:10 }])
})

test('官方带版本号的音色 ID 可以通过本地配置校验', () => {
  const config = dashscopeConfig()
  config.voices['zh-CN'] = 'anmingyuan_v3.1'
  config.voices.en = 'Eric_v3.1'
  assert.equal(voiceFor(config, 'zh-CN'), 'anmingyuan_v3.1')
  assert.equal(voiceFor(config, 'en'), 'Eric_v3.1')
  config.voices.th = 'invalid voice'
  assert.throws(() => voiceFor(config, 'th'), { code: 'provider_config' })
})

test('北京泰语空配置使用百炼 Waan，拼接音频并记录实际用量', async () => {
  const config = { ...dashscopeConfig(), workspace: 'ws-test', region: 'cn-beijing' }
  config.voices.th = ''
  const wav = speechFixture()
  const records: any[] = []
  let sent: any
  class ThaiSocket extends EventTarget {
    readyState = 0
    binaryType = ''
    constructor() {
      super()
      queueMicrotask(() => {
        this.readyState = 1
        this.dispatchEvent(new Event('open'))
      })
    }
    send(data: string) {
      sent = JSON.parse(data)
      const taskId = sent.header.task_id
      queueMicrotask(() => {
        for (const chunk of [wav.subarray(0, 44), wav.subarray(44)]) {
          const binary = new Uint8Array(chunk).buffer
          this.dispatchEvent(new MessageEvent('message', { data: binary }))
        }
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
          header: { task_id: taskId, event: 'task-finished', attributes: { request_uuid: 'thai-request' } },
          payload: { usage: { characters: 10 } },
        }) }))
      })
    }
    close() {
      this.readyState = 3
      this.dispatchEvent(new Event('close'))
    }
  }
  const adapter = dashscope(config, (stage, receipt) => records.push({ stage, ...receipt }), fetch, (url, headers) => {
    assert.equal(url, 'wss://ws-test.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference')
    assert.match(headers.Authorization, /^Bearer /)
    return new ThaiSocket() as unknown as WebSocket
  })
  const asset = await adapter.speak({ target_text: 'อย่าเพิ่งไป' }, 'th')
  assert.equal(asset.voice, 'Waan')
  assert.equal(asset.model, 'sambert-waan-v1')
  assert.equal(asset.duration_ms, 1000)
  assert.equal(sent.payload.model, 'sambert-waan-v1')
  assert.equal(sent.payload.input.text, 'อย่าเพิ่งไป')
  assert.equal(records[1].request_id, 'thai-request')
  assert.equal(records[0].task_id, records[1].task_id)
  assert.deepEqual(records[1].usage, [{ unit: 'speech_characters', quantity: 10 }])
})

test('仅在 HTTP 连接尚未建立时重试 POST', async () => {
  const config = { ...dashscopeConfig(), workspace:'llm-example' }
  let calls = 0
  const adapter = dashscope(config, () => {}, (async () => {
    calls++
    if (calls === 1) throw new TypeError('fetch failed', { cause: { code:'UND_ERR_CONNECT_TIMEOUT' } })
    return Response.json({ choices:[{ message:{ content:'{"ok":true}' } }] })
  }) as typeof fetch)
  assert.deepEqual(await adapter.json('JSON', {}), { ok:true })
  assert.equal(calls, 2)

  let uncertainCalls = 0
  const reset = dashscope(config, () => {}, (async () => {
    uncertainCalls++
    throw new TypeError('fetch failed', { cause: { code:'ECONNRESET' } })
  }) as typeof fetch)
  await assert.rejects(() => reset.json('JSON', {}), UnknownProviderResult)
  assert.equal(uncertainCalls, 1)
})

test('流式连接重置只保留已收到 stop 和完整对象的结果，不重复提交',async()=>{
  for (const [finish,content,success] of [['stop','{"ok":true}',true],['stop','{"ok":',false],[null,'{"ok":true}',false],['length','{"ok":true}',false]] as const){
    let calls=0
    const record:any={}
    const adapter=dashscope({...dashscopeConfig(),textStream:true},(_,v)=>Object.assign(record,v),async(_,init)=>{
      calls++
      assert.equal(new Headers(init?.headers).get('accept'),'text/event-stream')
      let sent=false
      const body=new ReadableStream({pull(controller){
        if(sent) return controller.error(Object.assign(new Error('reset'),{code:'ECONNRESET'}))
        sent=true
        const chunk={id:'local1',choices:[{finish_reason:finish,delta:{content}}]}
        controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(chunk)+'\n\n'))
      }})
      return new Response(body,{headers:{'Content-Type':'text/event-stream'}})
    })
    if(success) assert.deepEqual(await adapter.json('JSON',{}),{ok:true})
    else await assert.rejects(()=>adapter.json('JSON',{}),UnknownProviderResult)
    assert.equal(calls,1)
    assert.equal(record.transport_phase,success?'stop_before_disconnect':'stream_interrupted')
  }
})
