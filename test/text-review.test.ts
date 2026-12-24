import {firstViewing,ratings} from './promo-fixtures.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../src/server.ts'
import { createProject, current, openStore } from '../src/store.ts'
import { clone, fixture, id } from '../src/common.ts'
import { put } from '../src/workflow.ts'
import { describeMediaRequest } from '../src/dashscope.ts'
import { contracts } from '../src/contracts.ts'

test('文字审核通过工作台接口执行，绑定提示词，校验证据，支持人工复核与文字试跑', async t => {
  const oldMode = process.env.MODEL_MODE
  const oldGuard = process.env.WORKBENCH_TEXT_ONLY
  process.env.MODEL_MODE = 'mock'
  process.env.WORKBENCH_TEXT_ONLY = '1'
  t.after(() => {
    if (oldMode === undefined) delete process.env.MODEL_MODE
    else process.env.MODEL_MODE = oldMode
    if (oldGuard === undefined) delete process.env.WORKBENCH_TEXT_ONLY
    else process.env.WORKBENCH_TEXT_ONLY = oldGuard
  })
  const store = openStore(':memory:')
  const director = 'dir_zhou', operator = 'op_lin'
  const p = createProject('文字审核接口验收', operator)
  p.languages = ['zh-CN']
  const brief = put(p, director, 'brief', { ...clone(fixture.brief), raw:'末班车试跑', planned_shot_count:5 }, null)
  const script = put(p, director, 'script', clone(fixture.script), brief.ref)
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:script.ref }
  const shots = clone(fixture.shots)
  const shot = shots[0]
  const frame = 'S01_frame@v1'
  p.assets[frame] = { kind:'image', width:720, height:1280, bytes:7 }
  const board = put(p, director, 'storyboard', { shots, total_duration_ms:shots.reduce((n, s) => n + s.duration_ms, 0), keyframes:{[shot.shot_id]:frame}, references:{}, production:{} }, 'check2@v1')
  p.active['3'] = 'check3@v1'
  p.confirmations['check3@v1'] = { ref:'check3@v1', artifact_ref:board.ref }
  store.save(p)
  let requests = 0
  const { app, background } = createApp(store, undefined, (agent, input) => {
    assert.equal(agent, 'text_review')
    requests++
    const issues = input.review_type === 'video_prompt' && input.contract.state === 'checked' ? [
      { category:'production', severity:'review', message:'动作需要复核', impact:'开场动作可能不一致', suggestion:'核对分镜起点', rule_ids:[],
        evidence:[{ evidence_id:input.documents.target.prompt.evidence_id, quote:'从站台出发' }] },
      { category:'compliance', severity:'review', message:'虚构引用', impact:'无法证实', suggestion:'核对规则', rule_ids:['not-configured'],
        evidence:[{ evidence_id:'E99999' }] },
    ] : []
    return { status:'ok', result:{target_key:input.target_key, coverage:{production:'checked',compliance:'checked'}}, issues, missing:[] }
  })
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(async () => {
    await background.idle()
    await new Promise<void>(resolve => app.close(() => resolve()))
  })
  const address = app.address() as { port: number }
  const base = 'http://127.0.0.1:' + address.port + '/api/projects/' + p.id
  const cookies = { director:'workbench=' + store.login(director), operator:'workbench=' + store.login(operator) }
  async function post(path: string, body: any, actor: keyof typeof cookies = 'director') {
    const response = await fetch(base + path, { method:'POST', headers:{ cookie:cookies[actor], 'Content-Type':'application/json','Idempotency-Key':id() },
      body:JSON.stringify({ ...body, expected_version:store.get(p.id).version }) })
    return { code:response.status, data:await response.json() }
  }
  async function run(body: any) {
    const queued = await post('/jobs', {task:'text_review', ...body})
    assert.equal(queued.code, 202, JSON.stringify(queued.data))
    await background.idle()
    return store.get(p.id).jobs[queued.data.result.id]
  }
  const catalog = await fetch(base+'/skill-catalog',{headers:{cookie:cookies.director}}).then(response=>response.json())
  assert.equal(catalog.length,Object.keys(contracts).length)
  assert.ok(catalog.find(entry=>entry.agent==='art').methods.some(method=>method.task==='visual_board'))
  const scriptReview = await run({ref:script.ref})
  assert.equal(scriptReview.state, 'succeeded')
  assert.equal(scriptReview.result.data.coverage.compliance, 'missing')
  const rules = [{id:'MARK-1',version:'1',source:'项目规范',scope:'全项目',text:'品牌标识需授权。'}]
  assert.equal((await post('/text-review-rules',{rules},'operator')).code, 200)
  assert.equal((await post('/text-review/'+scriptReview.id,{category:'compliance',decision:'approve',note:'经核对'},'operator')).code, 409)
  const media = {task:'video',shot_id:shot.shot_id,prepared_plan:{status:'ok',issues:[],result:{
    shot_id:shot.shot_id,first_frame_ref:frame,duration_ms:shot.duration_ms,aspect_ratio:'9:16',reference_assets:[],avoid:[],video_prompt:'从站台出发。',
  }}}
  const result = await run({media})
  assert.equal(result.state,'succeeded')
  assert.deepEqual(result.result.data.issues.map(issue => issue.evidence[0].path), ['/prompt'])
  assert.equal(result.result.data.coverage.contract,'checked')
  assert.equal(result.result.data.coverage.compliance,'missing')
  assert.match(result.result.data.missing[0], /人工复核/)
  const same = await run({media})
  assert.equal(same.id,result.id)
  assert.equal(requests,2)
  const revised = clone(media)
  revised.prepared_plan.result.video_prompt += '提起箱子。'
  assert.notEqual((await run({media:revised})).id,result.id)
  assert.equal((await post('/jobs',media)).data.code,'text_only')
  assert.equal((await post('/text-review/'+result.id,{category:'compliance',decision:'return',note:'需补充授权'})).code,403)
  assert.equal((await post('/text-review/'+result.id,{category:'compliance',decision:'return',note:'需补充授权'},'operator')).code,200)
  const report = await fetch(base,{headers:{cookie:cookies.director}}).then(value => value.json())
  assert.equal(report.jobs[scriptReview.id].review_current,false)
  assert.equal(report.jobs[result.id].review_decisions[0].decision,'return')
  const otherFrame = 'S01_frame@v2'
  store.update(p.id,state => {
    state.assets[otherFrame] = state.assets[frame]
    state.artifacts[board.ref].data.keyframes[shot.shot_id] = otherFrame
  })
  const afterChange = await fetch(base,{headers:{cookie:cookies.director}}).then(value => value.json())
  assert.equal(afterChange.jobs[result.id].review_current,false)
  const stale = await run({media})
  assert.equal(stale.result.data.coverage.contract,'failed')
  assert.match(stale.result.data.contract.message,/已选关键帧/)
})

test('非中文视频只要求实际对白使用目标语种，不要求翻译画面提示词', () => {
  assert.match(contracts.vfx.prompt,/画面、表演、运镜和声音说明一律使用简体中文/)
  assert.match(contracts.text_review.prompt,/language=en 或其他非中文交付语种不代表整段生成提示词需要翻译/)
  assert.match(contracts.text_review.prompt,/不得把“中文画面说明 \+ 目标语种对白”判为语言冲突/)
})

test('图片最终请求去除重复映射、重复构图和修改稿占位构图', () => {
  const mapping = '图1对应角色 person，图2对应场景主视角，图3对应道具参考'
  for (const composition of ['遵循提示词中的构图要求','遵循上述提示词中的构图要求']) {
    const result = describeMediaRequest('image',{video:'wan3.0-video',image:'qwen-image-3.0-pro'},{
      image_prompt:[mapping,'人物微抬头部，视线朝向画面左侧画外。','构图：近景，焦点在眼睛。','构图：近景，焦点在眼睛。'].join('\n'),
      composition,avoid:['避免其他人物入画'],reference_map:[{character_id:'person',asset_ref:'person@v1'}],
      production:{references:{location:'room@v1'},props:['cup@v1']},
    },{'person@v1':{kind:'image'},'room@v1':{kind:'image'},'cup@v1':{kind:'image'}})
    assert.equal(result.prompt.split(mapping).length-1,1)
    assert.equal(result.prompt.split('构图：近景，焦点在眼睛。').length-1,1)
    assert.doesNotMatch(result.prompt,/构图：遵循(?:上述)?提示词中的构图要求/)
  }
})

test('最终请求描述包含生成器追加的服装、参考与模型参数', () => {
  const data = { video_prompt:'向前走', duration_ms:6000, first_frame_ref:'shot@v1', video_mode:'first_frame', avoid:[],
    production:{wardrobe:[{character_id:'person_1',description:'深蓝外套'}]} }
  const result = describeMediaRequest('video',{video:'wan3.0-video',image:'qwen-image-3.0-pro'},data,{'shot@v1':{width:720,height:1280}})
  assert.equal(result.model,'wan3.0-video')
  assert.equal(result.parameters.duration,6)
  assert.match(result.prompt,/深蓝外套/)
  assert.deepEqual(result.references,[{ref:'shot@v1',role:'严格首帧'}])
})

test('生成稿先审核再发布，问题回传原 Agent，超限和过期稿不会交付', async t => {
  const env = { MODEL_MODE:'dashscope', DASHSCOPE_API_KEY:'review-fixture', DASHSCOPE_WORKSPACE_ID:'review-fixture',
    DASHSCOPE_TEXT_STREAM:'0', WORKBENCH_TEXT_ONLY:'0' }
  const original = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]))
  Object.assign(process.env, env)
  const store = openStore(':memory:')
  const p = createProject('自动审核验收','op_lin'), director = 'dir_zhou'
  p.languages = ['zh-CN']
  const brief = put(p,director,'brief',clone(fixture.brief),null)
  const script = put(p,director,'script',clone(fixture.script),brief.ref)
  p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:script.ref }
  p.active['2'] = 'check2@v1'
  store.save(p)

  const firstReview = Promise.withResolvers<void>(), allowFirstReview = Promise.withResolvers<void>()
  const staleReview = Promise.withResolvers<void>(), allowStaleReview = Promise.withResolvers<void>()
  const accepted = { shots:clone(fixture.shots), total_duration_ms:fixture.shots.reduce((sum,shot) => sum+shot.duration_ms,0) }
  const rejectedMarker = 'internal-unpublished-draft'
  let storyboardAttempts = 0, blockedAttempts = 0, remoteMediaCalls = 0, reviewedPromptReviews = 0
  let allowReviewedMedia = false
  const answer = (result: any) => Response.json({ id:id(), choices:[{ message:{ content:JSON.stringify(result) } }],
    usage:{ prompt_tokens:5, completion_tokens:3 } })
  const transport = (async (url, request) => {
    const target = new URL(url)
    if (!target.pathname.endsWith('/chat/completions')) {
      remoteMediaCalls++
      if (!allowReviewedMedia) assert.fail('文字审核未通过前不得发送媒体请求')
      if (target.pathname.endsWith('/image-generation/generation')) return Response.json({
        request_id:'reviewed-image-submit',output:{task_id:'reviewed-image-task',task_status:'PENDING'},
      })
      if (target.pathname.endsWith('/tasks/reviewed-image-task')) return Response.json({
        request_id:'reviewed-image-query',output:{task_status:'SUCCEEDED',choices:[{message:{content:[{
          image:'https://reviewed-media.oss-cn-beijing.aliyuncs.com/frame.png',
        }]}}]},
      })
      if (target.hostname === 'reviewed-media.oss-cn-beijing.aliyuncs.com') {
        return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'))
      }
      assert.fail('未预期的模拟媒体请求')
    }
    const { messages } = JSON.parse(String(request.body))
    const input = JSON.parse(messages[1].content)
    if(input.task==='first_view'){return answer(firstViewing)}
    if(input.task==='review_arbitration') return answer({decisions:input.disputes.map(d=>({
      id:d.id,decision:'accept',reason:'关键动作偏离剧本',change:d.suggestion,evidence_ids:d.target_ids
    }))})
    if (input.review_material?.automatic_revision) {
      const m=input.review_material
      if(m.review_stage==='verify'){
        assert.equal(m.shots[0].action,accepted.shots[0].action)
        assert.equal(m.revision_diff[0].before.action,rejectedMarker)
        assert.equal(m.previous_changes.length,1)
        return answer({status:'ok',issues:[],result:{deliverable:'原动作已恢复',exceptions:[],
          checks:{C1:{resolved:true,outcome:'resolved',note:'已恢复原动作'}}}})
      }
      assert.equal(m.review_stage,'first')
      assert.equal(m.shots[0].action,rejectedMarker)
      assert.deepEqual(m.required_fixes[0].paths,['/shots/0/action'])
      return answer({status:'ok',issues:[],result:{...ratings(input.review_material.shots[0].shot_id),stage:3,next_actor:'director',required_refs:[script.ref],
        actions:['保留现稿'],revision_ids:[],deliverable:'开场可读',human_decision:'当前无额外待决事项',target_language:null}})
    }
    if (input.review_type) {
      if (input.documents.target.prompt?.text.includes('reviewed-request')) reviewedPromptReviews++
      if (input.review_type === 'keyframe_prompt') {
        assert(input.documents.production.shot.start_state.evidence_id)
        assert.equal(input.documents.production.shot.action,undefined)
        assert.equal(input.documents.production.shot.continuity,undefined)
      }
      let field
      if (input.review_type === 'storyboard' && input.documents.target.shots[0].action.text === rejectedMarker) {
        firstReview.resolve()
        await allowFirstReview.promise
        field = input.documents.target.shots[0].action
      } else if (input.documents.target.prompt?.text.includes('persistently-bad-prompt')) {
        field = input.documents.target.prompt
      } else if (input.documents.target.prompt?.text.includes('stale-review-probe')) {
        staleReview.resolve()
        await allowStaleReview.promise
      }
      assert(input.rules.some(rule => rule.id === 'INREEL-BASELINE'))
      return answer({ status:'ok', result:{ target_key:input.target_key, coverage:{ production:'checked', compliance:'checked' } }, missing:[],
        issues:field ? [{ category:'production', severity:'review', message:'关键动作偏离剧本', suggestion:'恢复剧本里的原动作',
          impact:'影响接镜', evidence:[{evidence_id:field.evidence_id,quote:field.text.slice(0,100)}], rule_ids:[] }] :
          [{ category:'production', severity:'suggestion', message:'可润色', suggestion:'可调整措辞', impact:'可选',
            evidence:[{evidence_id:'E99999'}], rule_ids:[] }] })
    }
    if (Object.hasOwn(input,'approved_script')) {
      const draft = clone(accepted)
      storyboardAttempts++
      if (storyboardAttempts === 1) draft.shots[0].action = rejectedMarker
      else {
        assert.equal(input.target_rows.length,1)
        assert.equal(input.target_rows[0].action,rejectedMarker)
        assert.match(input.feedback.repair_scope[0].acceptance,/恢复剧本里的原动作/)
        assert.deepEqual(input.feedback.repair_scope[0].paths,['/shots/0/action'])
        draft.shots=draft.shots.slice(0,1)
      }
      return answer({ status:'ok', result:draft, issues:[] })
    }
    if (input.task_request === 'pose-choice') {
      const retry=messages[0].content.includes('上一稿审核反馈')
      if (retry) {
        assert.match(messages[0].content,/previous_draft/)
        assert.match(messages[0].content,/灰色袖口/)
      }
      return answer({status:'ok',issues:[],result:{mode:input.mode,
        image_prompt:retry?'灰色袖口，双手扶着桌沿':'灰色袖口，双手垂在身侧或轻搭在桌沿',
        reference_map:[],avoid:[],composition:'桌面近景',continuity_checks:['保持衣着']}})
    }
    if (input.task_request === 'persistently-bad-prompt') {
      blockedAttempts++
      if (blockedAttempts > 1) assert.match(messages[0].content,/恢复剧本里的原动作/)
    }
    return answer({ status:'ok', issues:[], result:{ mode:input.mode,image_prompt:input.task_request ?? '固定构图',
      reference_map:[], avoid:[], composition:'人物位置清楚', continuity_checks:['沿用已确认的动作'] } })
  }) as typeof fetch
  const { app, background } = createApp(store, undefined, undefined, transport)
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  t.after(async () => {
    allowFirstReview.resolve()
    allowStaleReview.resolve()
    await background.idle()
    await new Promise<void>(resolve => app.close(() => resolve()))
    store.close()
    for (const [key,value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const origin = 'http://127.0.0.1:' + (app.address() as {port:number}).port + '/api/projects/' + p.id
  const state = () => store.get(p.id)
  const directorCookie = 'workbench=' + store.login(director)
  async function post(path:string, data:any, cookie = directorCookie) {
    if(path==='/jobs'){
      const preview=await fetch(origin+'/jobs/preview',{method:'POST',headers:{cookie},body:JSON.stringify(data)})
      assert(preview.ok,await preview.clone().text())
      data={...data,preview_token:(await preview.json()).preview_token}
    }
    const response = await fetch(origin+path,{ method:'POST', headers:{cookie,'Idempotency-Key':id()},
      body:JSON.stringify({ ...data, expected_version:state().version }) })
    assert(response.ok, await response.clone().text())
    return (await response.json()).result
  }
  const queued = await post('/jobs',{task:'storyboard'})
  await firstReview.promise
  assert.equal(current(state(),'storyboard'),undefined)
  let visible = await fetch(origin,{ headers:{cookie:directorCookie} }).then(r=>r.json())
  assert.equal(visible.jobs[queued.id].result,null)
  assert.equal(visible.jobs[queued.id].auto_review.phase,'reviewing')
  assert(!JSON.stringify(visible).includes(rejectedMarker))
  allowFirstReview.resolve()
  await background.idle()
  assert.equal(storyboardAttempts,2)
  const approved = current(state(),'storyboard')
  assert.deepEqual(approved.data.shots,accepted.shots)
  assert.equal(approved.text_review.attempt,2)
  assert.deepEqual(approved.text_review.director_reviews.map(r=>r.stage),['first','verify'])
  assert.equal(state().jobs[queued.id].usage.find(unit=>unit.unit==='input_tokens').quantity,40)
  visible = await fetch(origin,{ headers:{cookie:directorCookie} }).then(r=>r.json())
  assert(!JSON.stringify(visible).includes(rejectedMarker))

  const shot_id = approved.data.shots[0].shot_id
  const pose=await post('/jobs',{task:'keyframe',shot_id,prompt_only:true,task_request:'pose-choice'})
  await background.idle()
  const fixed=state().jobs[pose.id]
  assert.equal(fixed.state,'succeeded',JSON.stringify(fixed.error))
  assert.equal(fixed.auto_review.attempt,2)
  assert.equal(fixed.result.response.result.image_prompt,'灰色袖口，双手扶着桌沿')
  const blocked = await post('/jobs',{task:'keyframe',shot_id,task_request:'persistently-bad-prompt'})
  await background.idle()
  assert.equal(state().jobs[blocked.id].error.code,'text_review_rejected')
  assert.equal(state().jobs[blocked.id].result,null)
  assert.equal(blockedAttempts,3)
  assert.match(state().jobs[blocked.id].error.message,/已完成 3 轮生成与审核/)
  assert.equal(remoteMediaCalls,0)

  const prepared = await post('/jobs',{task:'keyframe',shot_id,prompt_only:true,task_request:'reviewed-request'})
  await background.idle()
  const preparedPlan = state().jobs[prepared.id].result.response
  const media = {task:'keyframe',shot_id,keyframe_prompt_id:prepared.id,keyframe_references:[],prepared_plan:preparedPlan}
  const reviewed = await post('/jobs',{task:'text_review',media})
  await background.idle()
  assert.equal(state().jobs[reviewed.id].state,'succeeded')
  assert.equal(reviewedPromptReviews,2)
  allowReviewedMedia = true
  const generated = await post('/jobs',{task:'keyframe',shot_id,keyframe_prompt_id:prepared.id,keyframe_references:[],
    keyframe_review_id:reviewed.id,prepared_plan:preparedPlan})
  await background.idle()
  const generatedRecord = state().jobs[generated.id]
  assert.equal(generatedRecord.state,'succeeded',JSON.stringify(generatedRecord.error))
  assert.equal(generatedRecord.auto_review.phase,'passed')
  assert.equal(generatedRecord.auto_review.reused_review_id,reviewed.id)
  assert.equal(generatedRecord.provider_receipts.text_check_1.reused_review_id,reviewed.id)
  assert.equal(reviewedPromptReviews,2)
  assert.equal(remoteMediaCalls,3)
  assert.ok(state().assets[generatedRecord.result.asset_ref])

  const stale = await post('/jobs',{task:'keyframe',shot_id,prompt_only:true,task_request:'stale-review-probe'})
  await staleReview.promise
  await post('/text-review-rules',{rules:[{id:'SET-1',version:'1',source:'项目规则',scope:'本项目',text:'保持已选场景。'}]},
    'workbench=' + store.login('op_lin'))
  allowStaleReview.resolve()
  await background.idle()
  assert.equal(state().jobs[stale.id].state,'superseded')
  assert.equal(state().jobs[stale.id].result,null)
})
