import {deliveryFixture} from './task-fixture.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createProject, current, openStore } from '../src/store.ts'
import { apply, put } from '../src/workflow.ts'
import { contracts, validateAgent, validateScript } from '../src/contracts.ts'
import { clone, fixture } from '../src/common.ts'
import { queue } from '../src/jobs.ts'

test('人物结构未指定时按故事需要，旧搭档选项仍保留', () => {
  const p = createProject('新人需求校验', 'op_lin')
  const data = {
    raw:'两位成年女性在咖啡店重逢。', goal:'series_promotion', theme:'',
    target_duration_ms:30000, target_languages:['zh-CN'], planned_shot_count:5,
  }
  apply(p, 'op_lin', 'brief.save', { data })
  assert.equal(current(p, 'brief_draft')?.data.theme, null)
  assert.equal(apply(structuredClone(p), 'op_lin', 'brief.submit', { data }).data.theme, 'AUTO')
  assert.throws(() => apply(structuredClone(p), 'op_lin', 'brief.submit', { data:{...data,theme:'unknown'} }), /人物结构/)
  const submitted = apply(p, 'op_lin', 'brief.submit', { data:{ ...data, theme:'GL' } })
  assert.equal(submitted.data.theme, 'GL')
  assert.equal(submitted.status, 'approved')
})

test('BG 男女主 Brief 可从制片、创意、剧本流转到分镜和导演建议', () => {
  const op = 'op_lin', director = 'dir_zhou'
  const p = createProject('男女主工作台验收', op)
  const facts = '许言和程远是同事，一起寻找遗失的车票。'
  const data = { raw:facts, theme:'BG', target_languages:['zh-CN'], planned_shot_count:1, must_keep:[facts] }
  assert.equal(apply(p, op, 'brief.save', { data }).data.theme, 'BG')
  const brief = apply(p, op, 'brief.submit', { data })
  assert.equal(brief.data.theme, 'BG')

  const characters = [
    { character_id:'xu_yan', name:'许言', description:'成年女性，程远的同事。', goal:'找到遗失的车票' },
    { character_id:'cheng_yuan', name:'程远', description:'成年男性，许言的同事。', goal:'帮许言找到车票' },
  ]
  const response = (result: any) => ({ status:'ok', result, issues:[] })
  const producer = queue(p, op, { task:'producer', use_submitted_brief:true }).plan.input
  const prepared = clone(contracts.producer.examples[0].output.result)
  Object.assign(prepared, { proposed_characters:characters, facts:[], missing_fields:[] })
  Object.assign(prepared.normalized_brief, { theme:'BG', premise:facts, must_keep:[facts] })
  assert.equal(producer.project_settings.theme, 'BG')
  validateAgent('producer', producer, response(prepared), p)
  assert.throws(() => validateAgent('producer', producer, response({
    ...prepared, normalized_brief:{ ...prepared.normalized_brief, theme:'BL' },
  }), p), /须保留运营选择的人物结构/)
  apply(p, director, 'characters', { data:prepared.proposed_characters })

  const creative = queue(p, director, { task:'creative' }).plan.input
  const concepts = clone(contracts.creative.examples[0].output.result)
  for (const [index, concept] of concepts.concepts.entries()) Object.assign(concept, {
    title:['站台上的车票','失物招领处'][index],
    hook:'许言发现车票不见了。', conflict:'许言记不清在哪儿丢的。', turn:'程远在长椅下发现车票。', ending:'程远把车票交还给许言。',
    character_goals:characters.map(({character_id,goal}) => ({character_id,goal})), preserved_facts:[facts], new_elements:[],
  })
  assert.equal(creative.brief.theme, 'BG')
  validateAgent('creative', creative, response(concepts), p)
  const concept = put(p, director, 'concept', concepts, brief.ref)
  apply(p, director, 'submit', { ref:concept.ref })
  const check1 = apply(p, op, 'decide', { ref:concept.ref, decision:'approve', candidate:concepts.concepts[0].concept_key })

  const writer = queue(p, director, { task:'writer' }).plan.input
  const script = {
    ...clone(fixture.script), title:concepts.concepts[0].title, logline:facts, hook:concepts.concepts[0].hook,
    conflict:concepts.concepts[0].conflict, turn:concepts.concepts[0].turn, ending:concepts.concepts[0].ending, characters,
    beats:[{ beat_id:'b1_ticket', scene:'车站', action:'程远从长椅下取出票递给许言。', emotion:'松了一口气',
      dialogue:[{ line_id:'L01',speaker_id:'xu_yan',text:'谢谢你帮我找到车票。' }] }],
    preserved_facts:[facts], new_elements:[],
  }
  assert.equal(writer.brief.theme, 'BG')
  assert.deepEqual(writer.characters, characters)
  validateAgent('writer', writer, response(script), p)
  const authored = put(p, director, 'script', script, check1.ref)
  apply(p, director, 'submit', { ref:authored.ref })
  apply(p, op, 'decide', { ref:authored.ref, decision:'approve' })

  const storyboard = queue(p, director, { task:'storyboard' }).plan.input
  const shot = { ...clone(fixture.shots[0]), scene:'车站', beat_ids:['b1_ticket'], action:script.beats[0].action,
    character_ids:characters.map(person => person.character_id), dialogue:script.beats[0].dialogue }
  const board = { total_duration_ms:shot.duration_ms, shots:[shot] }
  assert.equal(storyboard.brief.theme, 'BG')
  assert.equal(storyboard.max_shot_count, null)
  assert.equal(Object.hasOwn(storyboard, 'planned_shot_count'), false)
  assert.deepEqual(storyboard.approved_script.characters, characters)
  validateAgent('storyboard', storyboard, response(board), p)
  const saved = apply(p, director, 'artifact', { type:'storyboard', data:board })
  assert.deepEqual(saved.data.shots[0].dialogue, script.beats[0].dialogue)
  const advice = queue(p, director, { task:'director', ref:saved.ref }).plan.input
  assert.equal(advice.brief.theme, 'BG')
})

test('镜头预算可留空，显式上限约束 AI 拆镜和编导保存', () => {
  const op = 'op_lin', director = 'dir_zhou'
  const p = createProject('镜头预算', op)
  const data = { ...fixture.brief, raw:'按剧本拆镜。', theme:'BG' }
  const original = apply(p, op, 'brief.submit', { data })
  delete original.data.max_shot_count
  original.data.planned_shot_count = 5
  assert.equal(apply(p, op, 'brief.submit', { data }).ref, original.ref)
  assert.throws(() => apply(p, op, 'brief.save', { data:{ ...data, max_shot_count:1.5 } }), /大于 0 的整数/)
  assert.equal(apply(p, op, 'brief.save', { data:{ ...data, max_shot_count:2 } }).data.max_shot_count, 2)
  assert.equal(apply(p, op, 'brief.submit', { data:{ ...data, max_shot_count:2 } }).data.max_shot_count, 2)

  const script = clone(fixture.script)
  script.beats = script.beats.slice(0,2)
  const authored = put(p, director, 'script', script, null)
  p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:authored.ref }
  p.active['2'] = 'check2@v1'

  const base = { ...clone(fixture.shots[0]), beat_ids:script.beats.map(beat => beat.beat_id), dialogue:script.beats.flatMap(beat => beat.dialogue) }
  const draft = { total_duration_ms:base.duration_ms, shots:[base] }
  const requested = queue(p, director, { task:'storyboard' }).plan.input
  assert.equal(requested.max_shot_count, 2)
  const reply = (result: any) => ({ status:'ok', result, issues:[] })
  validateAgent('storyboard', requested, reply(draft), p)
  const board = apply(p, director, 'artifact', { type:'storyboard', data:draft })
  const insert = (order: number) => ({ ...base, shot_id:'S0' + order, order, dialogue:[] })
  const shots = [base, insert(2), insert(3)]
  const overLimit = { shots, total_duration_ms:base.duration_ms * shots.length }
  assert.throws(() => validateAgent('storyboard', requested, reply(overLimit), p), /超过 Brief 的镜头数上限 2 镜/)
  assert.throws(() => apply(p, director, 'artifact', { type:'storyboard', data:overLimit }), /镜头数上限 2 镜/)
  assert.throws(() => apply(p, director, 'storyboard.arrange', { board_ref:board.ref, shots }), /镜头数上限 2 镜/)
  assert.equal(current(p, 'storyboard')?.ref, board.ref)
  const split = apply(p, director, 'storyboard.arrange', { board_ref:board.ref, shots:[base, insert(2)] })
  assert.deepEqual(split.data.shots.map(shot => shot.dialogue), [base.dialogue, []])
  assert.equal(split.data.shots.length, 2)
})

test('历史剧本可恢复成新草稿并重开下游确认', () => {
  const p = createProject('历史恢复', 'op_lin')
  p.active['1'] = 'check1@v1'
  p.confirmations['check1@v1'] = { ref:'check1@v1', artifact_ref:'concept@v1' }
  const original = put(p, 'dir_zhou', 'script', clone(fixture.script), 'check1@v1')
  const revised = clone(fixture.script)
  revised.logline += ' 修订版。'
  const latest = put(p, 'dir_zhou', 'script', revised, 'check1@v1')
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:latest.ref }
  const restored = apply(p, 'dir_zhou', 'restore', { ref:original.ref })
  assert.equal(restored.type, 'script')
  assert.equal(restored.status, 'draft')
  assert.equal(restored.data.logline, fixture.script.logline)
  assert.notEqual(restored.ref, latest.ref)
  assert.equal(p.active['2'], undefined)
  assert.equal(p.artifacts[original.ref].data.logline, fixture.script.logline)
})

test('历史成片可恢复为待提交草稿并重开验收', () => {
  const p = createProject('成片恢复', 'op_lin')
  p.languages = ['zh-CN']
  p.active['5:zh-CN'] = 'zh_check5@v1'
  p.confirmations['zh_check5@v1'] = { ref:'zh_check5@v1' }
  p.assets['file@v1'] = { kind:'delivery', duration_ms:30000 }
  p.assets['file@v2'] = { kind:'delivery', duration_ms:30000 }
  const first = put(p, 'dir_zhou', 'delivery', { file_ref:'file@v1', language_confirmation_ref:'zh_check5@v1' }, 'zh_check5@v1', 'zh-CN')
  const second = put(p, 'dir_zhou', 'delivery', { file_ref:'file@v2', language_confirmation_ref:'zh_check5@v1' }, 'zh_check5@v1', 'zh-CN')
  p.active['6:zh-CN'] = 'zh_check6@v1'
  p.confirmations['zh_check6@v1'] = { ref:'zh_check6@v1', artifact_ref:second.ref, file_ref:'file@v2' }
  const restored = apply(p, 'dir_zhou', 'restore', { ref:first.ref })
  assert.equal(restored.type, 'delivery')
  assert.equal(restored.status, 'draft')
  assert.equal(restored.data.file_ref, 'file@v1')
  assert.equal(p.active['6:zh-CN'], undefined)
  assert.equal(p.assets['file@v2'].kind, 'delivery')
})

test('导演建议按产物类型映射正确确认节点和责任人', () => {
  const p = createProject('导演节点映射', 'op_lin')
  p.languages = ['zh-CN']
  const brief = put(p, 'op_lin', 'brief', { ...clone(fixture.brief), theme:'BL', target_languages:['zh-CN'] }, null)
  p.current.brief = brief.ref
  const targets = [
    ['concept',null,1], ['script',null,2], ['storyboard',null,3],
    ['cut',null,4], ['language','zh-CN',5], ['delivery','zh-CN',6],
  ] as const
  for (const [type, language, checkpoint] of targets) {
    const ref = type + '_advice@v1'
    p.artifacts[ref] = { ref, type, language, status:'draft', data:{ shots:[], lines:[] }, upstream:null, author:'dir_zhou', at:new Date().toISOString() }
    const job = queue(p, 'dir_zhou', { task:'director', ref, language })
    assert.equal(job.plan.input.next_checkpoint, checkpoint)
    assert.equal(job.plan.input.target_language, checkpoint >= 5 ? 'zh-CN' : null)
    assert.ok(Array.isArray(job.plan.input.blocking_issues))
  }
})

test('新项目只有运营、编导、负责人，确认节点 6 由运营验收', () => {
  const p = createProject('三岗位验收', 'op_lin')
  assert.deepEqual(Object.keys(p.members).sort(), ['director','operations','owner'])
  assert.equal(p.members.reviewer, undefined)
  assert.throws(() => apply(p, 'reviewer_wu', 'read', { id:'x' }), /只有项目成员可访问/)
  p.languages = ['zh-CN']
  const delivery = deliveryFixture(p)('zh_file@v1')
  apply(p, 'dir_zhou', 'submit', { ref:delivery.ref })
  assert.equal(p.notifications.at(-1).to, 'op_lin')
  const record = apply(p, 'op_lin', 'decide', {
    step:6, ref:delivery.ref, file_ref:'zh_file@v1', decision:'approve', content_checked:true,
  })
  assert.equal(record.actor, 'op_lin')
  assert.equal(record.delivery_review.actor, 'op_lin')
})

test('表单草稿保存在 SQLite，按项目和账号隔离且不推进项目版本', () => {
  const store = openStore(':memory:')
  try {
    const p = createProject('跨设备草稿', 'op_lin')
    store.save(p)
    const before = p.version
    const saved = store.saveDraft(p.id, 'op_lin', p.id + ':operations:brief:zh-CN:brief-editor',
      { values:[{ name:'raw', type:'textarea', value:'另一台电脑也能恢复', checked:false }] })
    assert.ok(saved.at > 0)
    const own = store.drafts(p.id, 'op_lin')
    assert.equal(own[p.id + ':operations:brief:zh-CN:brief-editor'].values[0].value, '另一台电脑也能恢复')
    assert.deepEqual(store.drafts(p.id, 'dir_zhou'), {})
    assert.equal(store.get(p.id).version, before)
    store.clearDraft(p.id, 'op_lin', p.id + ':operations:brief:zh-CN:brief-editor')
    assert.deepEqual(store.drafts(p.id, 'op_lin'), {})
  } finally { store.close() }
})

test('完整剧情剧本不能写入景别、机位或运镜', () => {
  const script = clone(fixture.script)
  script.beats[0].action = '特写推近纸袋提绳。'
  assert.throws(() => validateScript(script), /剧情剧本不要写景别/)
})

test('模拟媒体在素材页有显式占位标注，避免冒充真实结果', () => {
  const frontend = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  assert.match(frontend, /当前是模拟模式/)
  assert.match(frontend, /模拟占位图/)
  assert.match(frontend, /不作为真实人物参考/)
})

test('字幕波形选区在起止滑杆输入时实时更新，无需保存或整页重绘', () => {
  const frontend = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  assert.match(frontend, /function updateSubtitleRange\(control\)/)
  assert.match(frontend, /event\.target\.matches\('\.timeline-controls input\[type="range"\]'\)\) updateSubtitleRange\(event\.target\)/)
  assert.match(frontend, /range\.style\.left = left \+ '%'/)
  assert.match(frontend, /range\.style\.width = width \+ '%'/)
  const updater = frontend.match(/function updateSubtitleRange\(control\)[\s\S]*?\n\}\nfunction mountVisualData/)?.[0]
  assert.ok(updater)
  assert.doesNotMatch(updater,/render\(\)/)
})

test('后台生图完成后自动展示最新候选，但不会自动绑定', () => {
  const frontend = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  assert.match(frontend, /watchBackgroundJob\(request\.id, task\)/)
  assert.match(frontend, /\['layout_plan','prop_plan'\]\.includes\(task\)/)
  assert.match(frontend, /使用已有布局生成技术坐标图/)
  assert.doesNotMatch(frontend, /ensureSceneLayoutRender/)
  assert.match(frontend, /result\?\.response\?\.result\?\.layout/)
  assert.match(frontend, /result\?\.response\?\.result/)
  assert.match(frontend, /retry_of:latestLayoutAttempt\.id/)
  assert.match(frontend, /sectionButton\('props','道具',propCount,independentProps\.length,[^\n]*'待分析'/)
  assert.match(frontend, /主视角参考 · 仅制作补充视角时必选/)
  assert.match(frontend, /preparePromptButton\('location_view',viewArgs/)
  assert.doesNotMatch(frontend, /需要先完成主视角、俯视场景图和技术俯视坐标图/)
  assert.match(frontend, /layoutIsCalibrated\(asset,scenePrimaryRef\)/)
  assert.match(frontend, /camera_target_conflict/)
  assert.match(frontend, /vision_calibrated/)
  assert.match(frontend, /用视觉模型重新读取主视角/)
  assert.match(frontend, /技术图可生成，但空间方案还有/)
  assert.match(frontend, /layoutTaskRunning/)
  assert.match(frontend, /查看上一版空间方案/)
  assert.match(frontend, /布局正在校准中/)
  assert.match(frontend, /无需填写坐标或修改说明/)
  assert.match(frontend, /补充说明（可选）/)
  assert.doesNotMatch(frontend, /需要修改的地方：/)
  assert.match(frontend, /分镜脚本这一步只生成镜头结构/)
  assert.match(frontend, /当前项目已绑定，但分镜脚本步骤不发送/)
  assert.match(frontend, /class="shot-plan-item"/)
  assert.match(frontend, /forceShotOpen/)
  assert.match(frontend, /shot-plan-summary/)
  assert.match(frontend, /async function selectShotCandidate/)
  assert.match(frontend, /noteField\?\.value/)
  assert.match(frontend, /看片通过并采用：/)
  assert.doesNotMatch(frontend, /select.*note:getForm\(el\)\.get\('note'\)/)
  assert.match(frontend, /function planReferenceItems/)
  assert.match(frontend, /keyframeReferenceEditor\(prepared\.plan\)/)
  assert.match(frontend, /本次参考素材/)
  assert.match(frontend, /plan\?\.task === 'video' && input\.keyframe_ref/)
  assert.match(frontend, /本次关键帧参考图/)
  assert.match(frontend, /准备.*逐镜视频提示词/)
  assert.match(frontend, /本镜首帧与接镜连续性 · 仅用于核对/)
  assert.match(frontend, /不作为本镜的首帧或生成参考/)
  assert.doesNotMatch(frontend, /generateVideo/)
  assert.match(frontend, /旧技术图不会作为关键帧或新视角的有效参考/)
  assert.match(frontend, /覆盖完整房间边界、地面、四向墙面、门窗、主要通道/)
  assert.match(frontend, /不得另造房间，不得重复规划剧情道具/)
  assert.match(frontend, /通用道具参考图/)
  assert.match(frontend, /不要拼贴、分屏或多阶段状态对比/)
  assert.match(frontend, /relevantShotChanged/)
  assert.match(frontend, /task_request:generationRequest/)
  assert.match(frontend, /更新.*提示词/)
  assert.match(frontend, /仍按当前提示词生成/)
  assert.doesNotMatch(frontend, /button\(generationLabel/)
  assert.doesNotMatch(frontend, /const generateAction/)
  assert.match(frontend, /queryable=pending\.filter\(j => j\.state === 'awaiting_query' && j\.query_available\)/)
  assert.match(frontend, /if \(!visible\.length\) return ''/)
  assert.match(frontend, /当前没有可查询的服务商任务号/)
  assert.doesNotMatch(frontend, /上一项操作仍在处理/)
  assert.doesNotMatch(frontend, /if \(busy\)/)
  assert.match(frontend, /activeInvocations/)
  assert.match(frontend, /可继续生成其他素材或切换页面/)
  assert.match(frontend, /generationProgress\(previous,'道具图生成中'\)/)
  assert.match(frontend, /withPropBinding/)
  assert.match(frontend, /binding\.props\?\.\[propId\]/)
  assert.match(frontend, /withoutPropBinding/)
  assert.match(frontend, /name="target_shot"/)
  assert.match(frontend, /Agent 建议参考镜头/)
  assert.match(frontend, /只勾选真正需要这张道具参考的镜头/)
  assert.match(frontend, /当前已绑定的场景主视角/)
  assert.match(frontend, /确认绑定到本组/)
  assert.match(frontend, /已绑定到 '\+groupShots\.length\+' 个分镜/)
  assert.match(frontend, /function suggestSceneViews\(shots\)/)
  assert.match(frontend, /只有一条场景镜头.*主视角足够/)
  assert.match(frontend, /外景的空间边界通常不需要室内矩形俯视图/)
  assert.match(frontend, /viewPlan\.needsOverhead/)
  assert.match(frontend, /scene-package-slots.*single/)
  assert.match(frontend, /layoutForm=director && viewPlan\.needsTechnicalLayout \? aiLayoutForm : ''/)
  assert.doesNotMatch(frontend, /俯视调度示意 ·/)
  assert.match(frontend, /preview\.hidden = !ref/)
  assert.match(frontend, /updateImagePickerPreview\(picker,picker\.querySelector/)
  assert.match(frontend, /updateImagePickerPreview\(event\.target\.closest/)
  assert.match(frontend, /network_interrupted/)
  assert.match(frontend, /for \(let attempt = 0; attempt < 2; attempt\+\+\)/)
  assert.match(frontend, /usageJobsNewestFirst/)
  assert.match(frontend, /最近更新优先/)
  assert.match(frontend, /reused_job/)
  assert.match(frontend, /本次操作复用了已有任务/)
  assert.match(frontend, /没有重复提交模型请求/)
  assert.doesNotMatch(frontend, /本次将调用百炼|实际费用以百炼账单为准/)
  assert.match(frontend, /视觉模型原始返回/)
  assert.match(frontend, /function watchPendingProjectJobs/)
  assert.match(frontend, /watchPendingProjectJobs\(\)/)
  assert.match(frontend, /item\.state === 'awaiting_query' && item\.query_available/)
  assert.match(frontend, /result\.state === 'awaiting_query' && result\.query_available/)
  assert.match(frontend, /keyframeProductionChanged/)
  assert.match(frontend, /approved_shot\?\.character_ids/)
  assert.match(frontend, /task === 'video'/)
  assert.match(frontend, /job\.plan\.task === 'blocking_plan'/)
  assert.match(frontend, /准备.*关键帧提示词/)
  assert.match(frontend, /已上传并采用.*关键帧/)
  assert.match(frontend, /\['succeeded','superseded'\]\.includes\(job\.state\)/)
  assert.match(frontend, /已恢复最近返回版本/)
  assert.match(frontend, /不会重新调用模型/)
  assert.match(frontend, /自动显示最新生成候选/)
  assert.match(frontend, /确认后请点击保存或绑定/)
  assert.match(frontend, /视觉读图模型/)
  assert.match(frontend, /qwen3-vl-plus/)
  assert.match(frontend, /背景音乐 · 可选/)
  assert.match(frontend, /未选择背景音乐时，保留各镜头对白、环境声和动作声/)
  assert.doesNotMatch(frontend, /mountLayoutEditors|svg\.layout-editor|quality:'历史质检/)
  assert.match(frontend, /服务站立区和通行区/)
  assert.match(frontend, /L 形内凹处必须是连续/)
  assert.match(frontend, /clearance_zones/)
})

test('拍摄单编辑器区分先入声、错镜、时长差和字速提醒',()=>{
  const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
  const analyze=Function(source.slice(source.indexOf('function dialoguePacing'),source.indexOf('function updateVideoReview'))+';return dialoguePacing')()
  const durations=(seconds:number[])=>seconds.map((s,i)=>'【镜头0'+(i+1)+'】｜时长：'+s+'秒｜').join('\n')
  const first=analyze('时长 / 28秒 台词字数 / 17字\n'+durations([4,4.5,3,6,4.5,3])+'\n【对白01】甲｜对应镜头04｜出现时间：第14秒 - 第17秒（3秒）｜“一二三四五六七八九十”')
  assert.match(first,/25 秒/)
  assert.match(first,/10 字/)
  assert.doesNotMatch(first,/没有重叠/)
  const next=analyze(durations([3,3,4,3,5,5,5])+'\n【对白04】甲｜对应镜头04｜出现时间：9.5-10.5秒｜“你好。”\n【对白09】乙｜对应镜头06｜出现时间：23-24秒｜“一二三四五六七八”')
  assert.match(next,/提前 0.5 秒/)
  assert.match(next,/对白09 与镜头06 没有重叠/)
  assert.match(next,/8.0 个汉字/)
  assert.equal(analyze('[0-3s]【镜头01】｜起幅｜3秒\n[3-5s]【镜头02】｜切镜｜2秒\n【对白01】甲｜对应镜头01｜第2-4秒（2秒）｜“等一下。”'),'')
})
import {runInNewContext} from 'node:vm'
test('第五批 工作台能按字段查看并取消偏好，续集展示视图和异常，首帧排除晚出现的道具',async()=>{
  const app=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const result=await runInNewContext(app+`
    session={role:'director'}
    project={id:'P',jobs:{}}
    ;(async ()=>{
      const calls=[]
      api=async()=>({values:{pace:'<慢>'},candidates:[],token:'tok'})
      write=async(path,body)=>{calls.push([path,body])}
      flash=()=>{}
      getForm=()=>({get:()=>0})
      const ui=revisionPanel({ref:'S'},[{label:'动作',path:['shots',0,'action']}])
      const click=(html,label)=>actions.get(html.split(label)[0].split('data-action="').at(-1).split('"')[0])
      const panel={},form={isConnected:true,querySelector:()=>panel}
      await click(ui,'查看或取消当前字段偏好')({closest:()=>form})
      await click(panel.innerHTML,'取消这条偏好')()
      const view={ref:'T',view:'背面',start_ms:1000,end_ms:2000,prop_id:'ticket'}
      const summary=episodeImports({characters:[],import_summary:{candidates:[
        {confirm:true,kind:'prop',version:'T',local:'L',occurrences:[view]}],
        issues:[{kind:'prop',version:'X',reason:'<不可用>'}]}})
      return {summary,html:panel.innerHTML,calls,first:propSources({props:{ticket:'S'},prop_views:[view]},true)}
    })()`,{document:{querySelector:()=>null},setInterval:()=>{},matchMedia:()=>({matches:true})})
  assert.match(result.html,/动作.*&lt;慢&gt;/)
  assert.equal(result.calls[0][0],'text-preferences/cancel')
  assert.equal(result.calls[0][1].token,'tok')
  assert.equal(result.calls[0][1].target.path.join('/'),'shots/0/action')
  assert.match(result.summary,/需确认 1 项.*T → L.*背面.*&lt;不可用&gt;/)
  assert.equal(result.first.length,0)
})
