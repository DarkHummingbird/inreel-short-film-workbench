import {masterFixture} from './task-fixture.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { clone, fixture, id } from '../src/common.ts'
import { createProject, current, openStore } from '../src/store.ts'
import { createApp } from '../src/server.ts'
import { put } from '../src/workflow.ts'

test('剧本与逐镜提示词两轮修改、回退、采用和越权隔离', async t => {
  const oldMode = process.env.MODEL_MODE
  const oldGuard = process.env.WORKBENCH_TEXT_ONLY
  process.env.MODEL_MODE = 'mock'
  process.env.WORKBENCH_TEXT_ONLY = '1'
  const store = openStore(':memory:')
  const director = 'dir_zhou'
  const p = createProject('对话修改试跑', 'op_lin')
  p.languages = ['zh-CN']
  const brief = put(p,director,'brief',{...clone(fixture.brief),raw:'测试',planned_shot_count:5},null)
  const concept = put(p,director,'concept',{},brief.ref)
  p.active['1'] = 'check1@v1'
  p.confirmations['check1@v1'] = {ref:'check1@v1',artifact_ref:concept.ref}
  const script = put(p,director,'script',clone(fixture.script),'check1@v1')
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = {ref:'check2@v1',artifact_ref:script.ref}
  const shots = clone(fixture.shots), shot = shots[0]
  const keyframe = 'S01_keyframe@v1'
  p.assets[keyframe] = { ref:keyframe, kind:'image',width:720,height:1280,bytes:10 }
  const board = put(p,director,'storyboard',{shots,references:{},keyframes:{[shot.shot_id]:keyframe},total_duration_ms:shots.reduce((total,s)=>total+s.duration_ms,0)},'check2@v1')
  p.active['3'] = 'check3@v1'
  p.confirmations['check3@v1'] = {ref:'check3@v1',artifact_ref:board.ref}
  store.save(p)
  const seen = []
  const {app,background} = createApp(store,undefined,(agent,input) => {
    assert.equal(agent,'text_revision')
    seen.push(input)
    return {value:input.value+' '+input.instruction,note:'对话修改',requirement:input.instruction === '放慢步伐' ? {key:'dialogue',value:'对白保持原样'} : null}
  })
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async () => {
    await background.idle()
    await new Promise<void>(resolve=>app.close(()=>resolve()))
    store.close()
    if (oldMode === undefined) delete process.env.MODEL_MODE
    else process.env.MODEL_MODE = oldMode
    if (oldGuard === undefined) delete process.env.WORKBENCH_TEXT_ONLY
    else process.env.WORKBENCH_TEXT_ONLY = oldGuard
  })
  const base = 'http://127.0.0.1:'+(app.address() as {port:number}).port+'/api/projects/'+p.id
  const cookies = {director:'workbench='+store.login(director),operations:'workbench='+store.login('op_lin')}
  async function request(path,body?,who = 'director') {
    const headers = {cookie:cookies[who],'Content-Type':'application/json','Idempotency-Key':id()}
    const res = await fetch(base+path,body ? {method:'POST',headers,body:JSON.stringify({...body,expected_version:store.get(p.id).version})} : {headers})
    return {status:res.status,data:await res.json()}
  }
  async function run(body) {
    const result = await request('/jobs',body)
    assert.equal(result.status,202,JSON.stringify(result.data))
    await background.idle()
    const job = store.get(p.id).jobs[result.data.result.id]
    assert.equal(job.state,'succeeded',JSON.stringify(job.error))
    return job
  }
  const video = await run({task:'video',shot_id:shot.shot_id,prompt_only:true})
  const scriptTarget = {ref:script.ref,path:['beats',0,'action']}
  const first = await run({task:'text_revision',target:scriptTarget,instruction:'放慢步伐'})
  const second = await run({task:'text_revision',target:scriptTarget,instruction:'转身再快一些',parent_id:first.id})
  assert.equal(seen[1].value,first.result.data.value)
  assert.deepEqual(seen[1].requirements,{dialogue:'对白保持原样'})
  assert.equal(seen[1].context.beats,undefined)
  const videoTarget = {job_id:video.id}
  const cross = await request('/jobs',{task:'text_revision',target:videoTarget,instruction:'复用人设',parent_id:second.id})
  assert.equal(cross.status,409)
  const visual = await run({task:'text_revision',target:videoTarget,value:'镜头中人物缓缓走近。构图不变。',range:{start:5,end:9},instruction:'停顿一下'})
  assert.equal(seen.at(-1).value,'缓缓走近')
  const visualTwo = await run({task:'text_revision',target:videoTarget,instruction:'然后继续向前',parent_id:visual.id})
  assert.equal(seen.at(-1).value,visual.result.data.value)
  assert.deepEqual(seen.at(-1).requirements,{})
  const read = await request('/jobs/'+first.id,undefined,'operations')
  assert.equal(read.status,404)
  const appliedVisual = await request('/text-revision/'+visualTwo.id+'/apply',{})
  assert.equal(appliedVisual.status,200,JSON.stringify(appliedVisual.data))
  assert.equal(store.get(p.id).jobs[appliedVisual.data.result.job_id].result.data.video_prompt,'镜头中人物'+visualTwo.result.data.value+'。构图不变。')
  const adoptedEarlier = await request('/text-revision/'+first.id+'/apply',{})
  assert.equal(adoptedEarlier.status,200,JSON.stringify(adoptedEarlier.data))
  assert.equal(current(store.get(p.id),'script').data.beats[0].action,first.result.data.value)
  assert.equal((await request('/text-revision/'+second.id+'/apply',{})).status,409)
  assert.equal(current(store.get(p.id),'script').data.beats[0].dialogue[0]?.text,script.data.beats[0].dialogue[0]?.text)
  assert.equal((await request('/jobs',{task:'video',shot_id:shot.shot_id})).data.code,'text_only')
})

test('混合文字与媒体替身任务乱序返回时，只写回原对象和镜头', {timeout:20000}, async t => {
  const { applyTextRevision, queue, worker } = await import('../src/jobs.ts')
  const { hash } = await import('../src/common.ts')
  const keys = ['MODEL_MODE','WORKBENCH_TEXT_ONLY','DASHSCOPE_API_KEY','DASHSCOPE_WORKSPACE_ID','DASHSCOPE_TEXT_STREAM'] as const
  const previous = Object.fromEntries(keys.map(key=>[key,process.env[key]]))
  Object.assign(process.env,{MODEL_MODE:'dashscope',DASHSCOPE_API_KEY:'substitute-test-key',DASHSCOPE_WORKSPACE_ID:'substitute',DASHSCOPE_TEXT_STREAM:'0'})
  delete process.env.WORKBENCH_TEXT_ONLY
  const store = openStore(':memory:')
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    store.close()
  })
  const actor = 'dir_zhou', p = createProject('混合并行试跑','op_lin')
  p.languages = ['zh-CN']
  const brief = put(p,actor,'brief',{...clone(fixture.brief),raw:'混合任务',planned_shot_count:5},null)
  const characters = put(p,actor,'characters',clone(fixture.script.characters),brief.ref)
  const script = put(p,actor,'script',clone(fixture.script),null)
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = {ref:'check2@v1',artifact_ref:script.ref}
  const shots = clone(fixture.shots)
  put(p,actor,'storyboard',{shots,references:{},keyframes:{},production:{},total_duration_ms:shots.reduce((total,shot)=>total+shot.duration_ms,0)},'check2@v1')
  store.save(p)
  const requests = new Map<string,ReturnType<typeof Promise.withResolvers<Response>>>()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1xkAAAAASUVORK5CYII=','base64')
  const bytesFor = (tag:string) => Buffer.concat([png,Buffer.from(tag)])
  const hold = (tag:string) => {
    assert.equal(requests.has(tag),false)
    const request = Promise.withResolvers<Response>()
    requests.set(tag,request)
    return request.promise
  }
  const transport = async (input,options) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/chat/completions')) {
      const data = JSON.parse(JSON.parse(String(options.body)).messages[1].content)
      return hold(data.instruction)
    }
    if (url.pathname.endsWith('/image-generation/generation')) {
      const payload = JSON.parse(String(options.body))
      const prompt = payload.input.messages[0].content.at(-1).text
      return Response.json({output:{task_id:prompt.match(/probe-[\w-]+/)[0]}})
    }
    if (url.pathname.startsWith('/api/v1/tasks/')) return hold(url.pathname.split('/').at(-1))
    if (url.hostname === 'substitute.alicdn.com') return new Response(bytesFor(url.pathname.slice(1)))
    throw new Error('检测到未授权的替身端点 '+url.pathname)
  }
  const background = worker(store,(agent,input) => {
    if (agent === 'text_revision') return undefined
    if (agent === 'text_review') return { status:'ok', result:{ target_key:input.target_key,
      coverage:{ production:'checked', compliance:'checked' } }, issues:[], missing:[] }
    assert.equal(agent,'art')
    return { status:'ok', issues:[], result:{mode:input.mode,image_prompt:input.task_request,avoid:[],reference_map:[],
      composition:'清晰的画面',continuity_checks:['保持人物与场景一致']} }
  },transport)
  const enqueue = body => store.update(p.id,project=>queue(project,actor,body)).result
  const media = [
    ...shots.slice(0,4).map(shot=>({task:'keyframe',shot_id:shot.shot_id,task_request:'probe-'+shot.shot_id})),
    {task:'reference',character_id:characters.data[0].character_id,task_request:'probe-character'},
    {task:'location_reference',shot_id:shots[0].shot_id,task_request:'probe-location'},
    {task:'prop_reference',shot_id:shots[0].shot_id,prop_id:'luggage',task_request:'probe-prop'},
  ]
  const prepared = []
  for (const args of media.slice(-3)) {
    const job = enqueue({...args,prompt_only:true})
    await background.start(p.id,job.id)
    assert.equal(store.get(p.id).jobs[job.id].state,'succeeded',JSON.stringify(store.get(p.id).jobs[job.id].error))
    prepared.push(job)
  }
  const running = new Map<string,Promise<void>>()
  const generated = new Map<string,any>()
  for (const args of media) {
    const job = enqueue(args)
    generated.set(args.task_request,job)
    running.set(args.task_request,background.start(p.id,job.id)!)
  }
  const revisions = new Map<string,any>()
  for (const job of prepared) {
    const tag = 'revision-'+job.plan.task
    const candidate = enqueue({task:'text_revision',target:{job_id:job.id},instruction:tag})
    revisions.set(tag,candidate)
    running.set(tag,background.start(p.id,candidate.id)!)
  }
  async function ready(tag:string) {
    for (let tick=0; tick<200 && !requests.has(tag); tick++) await new Promise(resolve=>setTimeout(resolve,5))
    assert(requests.has(tag),'未收到替身提交：'+tag)
    return requests.get(tag)!
  }
  async function finish(tag:string) {
    const response = tag.startsWith('revision-')
      ? { choices:[{ message:{ content:JSON.stringify({value:'仅修改 '+tag,note:tag,requirement:{key:'scope',value:tag}}) } }] }
      : { output:{task_status:'SUCCEEDED',choices:[{message:{content:[{image:'https://substitute.alicdn.com/'+tag}]}}]} }
    const request = await ready(tag)
    request.resolve(Response.json(response))
    await running.get(tag)
  }
  await Promise.all([...running.keys()].map(ready))
  store.update(p.id,state => {
    const board = current(state,'storyboard')
    const data = clone(board.data)
    data.shots[1].action += ' 改变第二镜动作。'
    put(state,actor,'storyboard',data,board.upstream)
  })
  const late = media[0]
  const newer = enqueue({...late,task_request:'probe-new-first-shot'})
  running.set('probe-new-first-shot',background.start(p.id,newer.id)!)
  for (const tag of ['revision-location_reference','probe-prop','probe-'+shots[2].shot_id,'probe-location','revision-prop_reference',
    'probe-new-first-shot','probe-'+shots[1].shot_id,'probe-character','revision-reference','probe-'+shots[0].shot_id,'probe-'+shots[3].shot_id]) await finish(tag)
  const state = store.get(p.id), board = current(state,'storyboard')
  for (const [tag,task] of generated) {
    const job = state.jobs[task.id]
    const asset = state.assets[job.result.asset_ref]
    assert.equal(job.provider_job_id,tag)
    assert.equal(asset.job_id,task.id)
    assert.equal(asset.sha256,hash(bytesFor(tag)))
    if (task.plan.shot_id) assert.equal(asset.shot_id,task.plan.shot_id)
  }
  assert.equal(state.jobs[generated.get('probe-'+shots[1].shot_id).id].state,'superseded')
  assert.equal(board.data.keyframes[shots[1].shot_id],undefined)
  assert.equal(board.data.keyframes[shots[0].shot_id],state.jobs[newer.id].result.asset_ref)
  assert.equal(board.data.keyframes[shots[2].shot_id],state.jobs[generated.get('probe-'+shots[2].shot_id).id].result.asset_ref)
  assert.equal(board.data.keyframes[shots[3].shot_id],state.jobs[generated.get('probe-'+shots[3].shot_id).id].result.asset_ref)
  for (const [tag,task] of revisions) {
    const job = state.jobs[task.id]
    assert.equal(job.result.data.requirements.scope,tag)
    assert.match(job.plan.input.value,new RegExp(tag.replace('revision-','probe-').replace('location_reference','location').replace('prop_reference','prop').replace('probe-reference','probe-character')))
    assert.throws(()=>enqueue({task:'text_revision',target:{job_id:prepared.find(item=>item.id !== job.plan.revision.target.job_id).id},instruction:'试串入其他对象',parent_id:job.id}),/上一轮修改属于其他对象或底稿|提示词或参考素材已更新/)
  }
  const candidate = revisions.get('revision-reference')
  const applied = store.update(p.id,project=>applyTextRevision(project,actor,candidate.id)).result
  assert.equal(store.get(p.id).jobs[applied.job_id].result.data.image_prompt,'仅修改 revision-reference')
})

test('角色、创意、单镜和两种语言从各自的稿件采用局部修改', async t => {
  const { contracts } = await import('../src/contracts.ts')
  const { applyTextRevision, queue, worker } = await import('../src/jobs.ts')
  const oldMode = process.env.MODEL_MODE
  process.env.MODEL_MODE = 'mock'
  const store = openStore(':memory:')
  t.after(() => {
    store.close()
    if (oldMode === undefined) delete process.env.MODEL_MODE
    else process.env.MODEL_MODE = oldMode
  })
  const actor = 'dir_zhou', p = createProject('扩展对话修改试跑','op_lin')
  p.languages = ['en','th']
  const brief = put(p,actor,'brief',{...clone(fixture.brief),raw:'测试',planned_shot_count:5},null)
  const chars = put(p,actor,'characters',clone(fixture.script.characters),brief.ref)
  const concept = put(p,actor,'concept',clone(contracts.creative.examples[0].output.result),brief.ref)
  const script = put(p,actor,'script',clone(fixture.script),null)
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = {ref:'check2@v1',artifact_ref:script.ref}
  const shots = clone(fixture.shots)
  const total = shots.reduce((sum,shot)=>sum+shot.duration_ms,0)
  const board = put(p,actor,'storyboard',{shots,total_duration_ms:total,keyframes:{},references:{},production:{}},'check2@v1')
  const cut = put(p,actor,'cut',{cut:shots},null)
  p.active['4'] = 'check4@v1'
  p.confirmations['check4@v1'] = {ref:'check4@v1',artifact_ref:cut.ref}
  masterFixture(p)
  const lines = shots.flatMap(shot=>shot.dialogue.map(line=>({
    ...line,shot_id:shot.shot_id,source_text:line.text,target_text:'初始译文',audio_ref:null,
  })))
  const en = put(p,actor,'language',{lines:clone(lines),reviewed:true},'check4@v1','en')
  const th = put(p,actor,'language',{lines:clone(lines),reviewed:true},'check4@v1','th')
  store.save(p)
  const backend = worker(store,(_,input)=>({ value:input.instruction, note:'替身修改', requirement:{key:'scope',value:input.scope} }))
  const revise = (ref,path,instruction,parent_id?) => store.update(p.id, project=>queue(project,actor,{task:'text_revision',target:{ref,path},instruction,parent_id})).result
  async function acceptRevision(job) {
    await backend.start(p.id,job.id)
    assert.equal(store.get(p.id).jobs[job.id].state,'succeeded',JSON.stringify(store.get(p.id).jobs[job.id].error))
    return store.update(p.id,project=>applyTextRevision(project,actor,job.id)).result
  }
  const eng = revise(en.ref,['lines',0,'target_text'],'Wait a second.')
  await backend.start(p.id,eng.id)
  assert.throws(()=>revise(th.ref,['lines',0,'target_text'],'รอสักครู่',eng.id),/上一轮修改属于其他对象/)
  await acceptRevision(eng)
  assert.equal(current(store.get(p.id),'language','en').data.lines[0].target_text,'Wait a second.')
  assert.equal(current(store.get(p.id),'language','en').data.reviewed,false)
  assert.equal(current(store.get(p.id),'language','th').data.lines[0].target_text,'初始译文')
  await acceptRevision(revise(chars.ref,[0,'description'],'人物神情更克制'))
  await acceptRevision(revise(concept.ref,['concepts',0,'hook'],'开场先听见行李箱轮声'))
  await acceptRevision(revise(board.ref,['shots',0,'action'],'人物先停下，随后抓住拉杆'))
  const after = store.get(p.id)
  assert.equal(current(after,'characters').data[0].description,'人物神情更克制')
  assert.equal(current(after,'concept').data.concepts[0].hook,'开场先听见行李箱轮声')
  assert.deepEqual(current(after,'storyboard').data.shots[0].dialogue,shots[0].dialogue)
  assert.deepEqual(current(after,'storyboard').data.shots.slice(1),shots.slice(1))
})
