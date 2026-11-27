import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createProject, current, openStore } from '../src/store.ts'
import { apply, put } from '../src/workflow.ts'
import { validateScript } from '../src/contracts.ts'
import { clone, fixture } from '../src/common.ts'
import { queue } from '../src/jobs.ts'

test('首次提交需求必须明确故事关系，不再静默默认 BL', () => {
  const p = createProject('新人需求校验', 'op_lin')
  const data = {
    raw:'两位成年女性在咖啡店重逢。', goal:'series_promotion', theme:'',
    target_duration_ms:30000, target_languages:['zh-CN'], planned_shot_count:5,
  }
  apply(p, 'op_lin', 'brief.save', { data })
  assert.equal(current(p, 'brief_draft')?.data.theme, null)
  assert.throws(() => apply(p, 'op_lin', 'brief.submit', { data }), /请选择故事关系/)
  const submitted = apply(p, 'op_lin', 'brief.submit', { data:{ ...data, theme:'GL' } })
  assert.equal(submitted.data.theme, 'GL')
  assert.equal(submitted.status, 'approved')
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
  p.active['5:zh-CN'] = 'zh_check5@v1'
  p.confirmations['zh_check5@v1'] = { ref:'zh_check5@v1' }
  p.assets['zh_file@v1'] = { kind:'delivery', duration_ms:30000, sha256:'file' }
  const delivery = put(p, 'dir_zhou', 'delivery', {
    file_ref:'zh_file@v1', language_confirmation_ref:'zh_check5@v1',
  }, 'zh_check5@v1', 'zh-CN')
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

test('后台生图完成后自动展示最新候选，但不会自动绑定', () => {
  const frontend = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  assert.match(frontend, /watchBackgroundJob\(request\.id, task\)/)
  assert.match(frontend, /\['layout_plan','prop_plan'\]\.includes\(task\)/)
  assert.match(frontend, /ensureSceneLayoutRender\(latestLayoutPlan,layoutPlan\)/)
  assert.match(frontend, /result\?\.response\?\.result\?\.layout/)
  assert.match(frontend, /result\?\.response\?\.result/)
  assert.match(frontend, /retry_of:latestLayoutAttempt\.id/)
  assert.match(frontend, /sectionButton\('props','道具',propCount,independentProps\.length\)/)
  assert.match(frontend, /主视角参考 · 必选/)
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
  assert.match(frontend, /referenceSummaryHtml\(prepared\.plan,task==='keyframe'/)
  assert.match(frontend, /本次参考素材/)
  assert.match(frontend, /plan\?\.task === 'video' && input\.keyframe_ref/)
  assert.match(frontend, /关键帧生成参考 · 人物、场景、道具/)
  assert.match(frontend, /准备.*逐镜视频提示词/)
  assert.match(frontend, /本镜首帧与接镜连续性 · 仅用于核对/)
  assert.match(frontend, /不作为本镜的首帧或生成参考/)
  assert.doesNotMatch(frontend, /generateVideo/)
  assert.match(frontend, /旧技术图不会作为关键帧或新视角的有效参考/)
  assert.match(frontend, /覆盖完整房间边界、地面、四向墙面、门窗、主要通道/)
  assert.match(frontend, /不得另造房间，不得重复规划剧情道具/)
  assert.match(frontend, /单一道具规范参考图/)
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
  assert.match(frontend, /preview\.hidden=!selected/)
  assert.match(frontend, /preview\.hidden=!event\.target\.value/)
  assert.match(frontend, /network_interrupted/)
  assert.match(frontend, /for \(let attempt = 0; attempt < 2; attempt\+\+\)/)
  assert.match(frontend, /usageJobsNewestFirst/)
  assert.match(frontend, /最近更新优先/)
  assert.match(frontend, /reused_job/)
  assert.match(frontend, /本次操作复用了已有任务/)
  assert.match(frontend, /没有新增百炼申请/)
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
  assert.match(frontend, /背景音乐不是必选项/)
  assert.doesNotMatch(frontend, /mountLayoutEditors|svg\.layout-editor|quality:'历史质检/)
  assert.match(frontend, /服务站立区和通行区/)
  assert.match(frontend, /L 形内凹处必须是连续/)
  assert.match(frontend, /clearance_zones/)
})
