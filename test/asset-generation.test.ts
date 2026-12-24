import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clone, fixture } from '../src/common.ts'
import { createProject, openStore } from '../src/store.ts'
import { apply, put } from '../src/workflow.ts'
import { previewJob, queue, sceneViewPlan, worker } from '../src/jobs.ts'
import { validateAgent } from '../src/contracts.ts'
import { renderSceneLayout } from '../src/media.ts'
import { composeSkillPrompt, productionSkill } from '../src/production-skills.ts'
import { clearancePromptConstraint, layoutClearanceProblems } from '../src/scene-layout.ts'
import { existsSync } from 'node:fs'

test('场景、道具和场景新视角生成使用当前分镜与已绑定场景', () => {
  const p = createProject('素材生成', 'op_lin'), actor = 'dir_zhou'
  const brief = put(p, actor, 'brief', { ...clone(fixture.brief), raw:'咖啡馆', planned_shot_count:5 }, null)
  p.current.brief = brief.ref
  const script = put(p, actor, 'script', {...clone(fixture.script),new_elements:['窗边有一盆绿植']}, null)
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:script.ref }
  const shots=clone(fixture.shots), shot=shots[0]
  p.assets['scene@v1'] = { kind:'image', reference_kind:'location' }
  p.assets['prop@v1'] = { kind:'image', reference_kind:'prop' }
  const board=apply(p,actor,'artifact',{type:'storyboard',data:{shots,total_duration_ms:shots.reduce((n,s)=>n+s.duration_ms,0),references:{},keyframes:{},production:{[shot.shot_id]:{location:'scene@v1'}}}})
  const scene=queue(p,actor,{task:'location_reference',shot_id:shot.shot_id})
  const storyboardJob=queue(p,actor,{task:'storyboard'})
  const storyboardPreview=previewJob(p,actor,{task:'storyboard'})
  assert.deepEqual(scene.plan.input.approved_additions,script.data.new_elements)
  assert.deepEqual(storyboardJob.plan.input.approved_script.new_elements,script.data.new_elements)
  assert.equal(storyboardJob.skill.mode,'prompt_injection')
  assert.equal(storyboardJob.skill.injected_to_model,true)
  assert.equal(storyboardJob.skill.id,'promotion-storyboard')
  assert.match(storyboardJob.skill.source,/video-storyboard\/SKILL\.md/)
  assert.match(storyboardJob.skill.instruction,/相邻镜头/)
  assert.match(storyboardJob.skill.instruction,/不要创建或声称已生成/)
  assert.deepEqual(storyboardJob.skill.not_executed,['scene-XX.png 图片表格','scene-XX.md 文件导出','九宫格图片生成'])
  assert.match(composeSkillPrompt(storyboardJob.skill),/本次任务工作方法（promotion-storyboard@4\.6\.0）/)
  assert.match(storyboardPreview.agent_prompt,/已删原句不写进画外声/)
  assert.match(storyboardPreview.note,/只显示将使用的素材/)
  assert.match(storyboardPreview.agent_prompt,/promotion-storyboard/)
  assert.equal(storyboardJob.agent_prompt, storyboardPreview.agent_prompt)
  assert.equal(scene.plan.input.mode,'location')
  assert.equal(scene.plan.input.shot,null)
  assert.ok(scene.plan.input.scene_context.spatial_cues[0].includes(shot.shot_id))
  assert.ok(!scene.plan.input.scene_context.spatial_cues[0].includes(shot.action))
  assert.ok(scene.plan.input.scene_context.master_views.includes('primary'))
  assert.equal(scene.skill.id,'scene-package-adapted')
  assert.match(scene.skill.instruction,/每个视角独立生成/)
  assert.deepEqual(scene.plan.production.references,{})
  assert.throws(()=>queue(p,actor,{task:'prop_reference',shot_id:shot.shot_id}),/描述要生成的道具/)
  const prop=queue(p,actor,{task:'prop_reference',shot_id:shot.shot_id,task_request:'一只纸袋'})
  assert.equal(prop.plan.input.mode,'prop')
  const view=queue(p,actor,{task:'location_view',shot_id:shot.shot_id,task_request:'反打'})
  assert.equal(view.plan.input.mode,'location_view')
  assert.deepEqual(view.plan.production.references,{location:'scene@v1'})
  const viewPrompt=queue(p,actor,{task:'location_view',shot_id:shot.shot_id,task_request:'反打',prompt_only:true})
  viewPrompt.state='awaiting_query'
  const retriedViewPrompt=queue(p,actor,{task:'location_view',shot_id:shot.shot_id,task_request:'反打',prompt_only:true,retry_of:viewPrompt.id})
  assert.notEqual(retriedViewPrompt.id,viewPrompt.id)
  const layout=queue(p,actor,{task:'blocking_plan',shot_id:shot.shot_id,task_request:'画出人物路线和机位'})
  assert.equal(layout.plan.input.mode,'location_view')
  assert.deepEqual(layout.plan.production.references,{location:'scene@v1'})
  const layoutPlan=queue(p,actor,{task:'layout_plan',shot_id:shot.shot_id,task_request:'按全部分镜整理空间'})
  assert.equal(layoutPlan.plan.input.mode,'layout')
  assert.equal(layoutPlan.plan.input.characters.length,2)
  assert.equal(layoutPlan.plan.input.layout_context.primary_view.asset_ref,'scene@v1')
  assert.match(layoutPlan.plan.input.layout_context.coordinate_system,/N=\+y/)
  const conflictingInput=structuredClone(layoutPlan.plan.input)
  conflictingInput.layout_context.shots[0].camera='固定朝门口'
  const conflictingOutput={
    status:'ok',
    result:{ mode:'layout', layout:{ room:{ width:10,height:8,note:'按主视角校准' },
      objects:[{ object_id:'main_door',name:'店门',kind:'door',x:5,y:7.8,w:2,h:.2 }],
      clearance_zones:[{ zone_id:'entry_walkway',name:'入口通行区',kind:'walkway',x:5,y:6.8,w:1.4,h:1.4,attached_object_id:null,requirement:'门口前保持连续通道' }],
      shots:conflictingInput.layout_context.shots.map((entry:any)=>({ shot_id:entry.shot_id,camera:{x:5,y:1,facing:'S' },characters:[] })) } },
    issues:[],
  }
  validateAgent('art',conflictingInput,conflictingOutput,p)
  assert.ok(conflictingOutput.issues.some(issue=>issue.code==='camera_target_conflict'))
  const missingServiceArea = structuredClone(conflictingOutput)
  missingServiceArea.result.layout.objects.push({
    object_id:'counter_without_service',name:'无净空柜台',kind:'counter',x:2,y:2,w:2,h:1,
  })
  assert.throws(() => validateAgent('art', conflictingInput, missingServiceArea, p), /没有对应的 service_area/)
  layoutPlan.state='awaiting_query'
  const retriedLayout=queue(p,actor,{task:'layout_plan',shot_id:shot.shot_id,task_request:'按全部分镜整理空间',retry_of:layoutPlan.id})
  assert.notEqual(retriedLayout.id,layoutPlan.id)
  const propPlan=queue(p,actor,{task:'prop_plan',shot_id:shot.shot_id,task_request:'从剧本整理唯一道具'})
  assert.equal(propPlan.plan.input.mode,'prop_plan')
  assert.equal(propPlan.plan.input.characters.length,2)
  propPlan.state='awaiting_query'
  const retriedProps=queue(p,actor,{task:'prop_plan',shot_id:shot.shot_id,task_request:'从剧本整理唯一道具',retry_of:propPlan.id})
  assert.notEqual(retriedProps.id,propPlan.id)
  const coordinates={confirmed:true,note:'画外区域按示意假设',objects:[{object_id:'counter_main',name:'柜台',x:4,y:5,w:4,h:1}],
    clearance_zones:[{zone_id:'counter_service',name:'柜台内侧站立区',kind:'service_area',x:4,y:6,w:2,h:.8,attached_object_id:'counter_main',requirement:'柜台内侧必须可站人'}],
    people:[{name:'乔宁',start_x:3,start_y:6,via_x:7,via_y:6,end_x:7,end_y:3,facing:'E'}],camera:{x:5,y:1,facing:'N'}}
  const floor=queue(p,actor,{task:'layout_render',shot_id:shot.shot_id,layout:coordinates})
  assert.equal(floor.skill.id,'scene-view-planner-and-director-blocking')
  assert.equal(floor.skill.mode,'renderer_only')
  assert.equal(floor.skill.injected_to_model,false)
  assert.deepEqual(floor.skill.executed_steps,['floorplan.py'])
  assert.equal(floor.plan.source_location,'scene@v1')
  assert.throws(()=>queue(p,actor,{task:'layout_render',shot_id:shot.shot_id,layout:{...coordinates,confirmed:false}}),/确认布局/)
  assert.throws(()=>queue(p,actor,{task:'layout_render',shot_id:shot.shot_id,layout:{...coordinates,people:[{name:'乔宁',start_x:3,start_y:6,end_x:7,end_y:3,facing:'E'}]}}),/穿过固定物/)
  assert.throws(()=>apply(p,actor,'shot.edit',{board_ref:board.ref,shot_id:shot.shot_id,changes:{location:'prop@v1'}}),/对应类型/)
  board.data.keyframes[shot.shot_id]='scene@v1'
  p.active['3']='check3@v1';p.confirmations['check3@v1']={ref:'check3@v1',artifact_ref:board.ref}
  const repaint=queue(p,actor,{task:'repaint',shot_id:shot.shot_id,task_request:'只修正前景多出来的一只手，其余保持不变'})
  assert.equal(repaint.plan.agent,'art')
  assert.equal(repaint.plan.production.edit_base,'scene@v1')
  assert.match(repaint.agent_prompt,/本次是局部重绘/)
  assert.match(repaint.agent_prompt,/不得改变的人物身份、手部数量、服装、构图、背景、道具和光线/)
  const multi=queue(p,actor,{task:'video',shot_id:shot.shot_id,video_mode:'references',reference_images:[{ref:'scene@v1',role:'场景'},{ref:'prop@v1',role:'道具'}]})
  const videoPreview=previewJob(p,actor,{task:'video',shot_id:shot.shot_id,video_mode:'references',reference_images:[{ref:'scene@v1',role:'场景'},{ref:'prop@v1',role:'道具'}]})
  assert.equal(multi.plan.video_mode,'references')
  assert.equal(multi.plan.video_references.length,2)
  assert.equal(multi.skill.id,'visual-video-adapted')
  assert.match(multi.skill.license,/CC BY 4\.0/)
  assert.match(multi.skill.instruction,/环境压力/)
  assert.match(multi.skill.instruction,/身体微动作/)
  assert.match(multi.skill.instruction,/结尾画面/)
  assert.match(multi.skill.instruction,/一个主要机位运动/)
  assert.match(composeSkillPrompt(multi.skill),/visual-video-adapted@4\.6\.0/)
  assert.equal(multi.agent_prompt, videoPreview.agent_prompt)
  assert.deepEqual(videoPreview.plan.video_references,[{ref:'scene@v1',role:'场景'},{ref:'prop@v1',role:'道具'}])
  assert.throws(()=>queue(p,actor,{task:'video',shot_id:shot.shot_id,video_mode:'references',reference_images:[{ref:'scene@v1',role:'场景'},{ref:'scene@v1',role:'重复'}]}),/不同参考图/)
})

test('场景视角按实际空间连续性分诊，不默认生成四视图', () => {
  const single = sceneViewPlan([{
    scene:'室内咖啡馆', shot_id:'S01', framing:'全景', camera:'固定机位',
    start_state:'人物站在门口', end_state:'人物站在门口', character_ids:['A'],
  }])
  assert.deepEqual(single.master_views,['primary'])
  assert.equal(single.needsTechnicalLayout,false)

  const exterior = sceneViewPlan([
    { scene:'室外草地', shot_id:'S01', framing:'全景', camera:'固定机位', start_state:'A站着', end_state:'A向前走', character_ids:['A','B'] },
    { scene:'室外草地', shot_id:'S02', framing:'近景', camera:'固定机位', start_state:'A走来', end_state:'A停下', character_ids:['A','B'] },
  ])
  assert.deepEqual(exterior.master_views,['primary'])

  const interior = sceneViewPlan([
    { scene:'室内旧照相馆', shot_id:'S01', framing:'中景', camera:'从门口看向室内', start_state:'A在柜台前', end_state:'A走向纸箱', character_ids:['A','B'] },
    { scene:'室内旧照相馆', shot_id:'S02', framing:'近景', camera:'反打', start_state:'A在纸箱边', end_state:'A停下', character_ids:['A','B'] },
  ])
  assert.deepEqual(interior.master_views,['primary','overhead','entrance','reverse'])
})

test('空间布局必须显式保留服务站立区和通行区', () => {
  const layout = {
    objects:[{ object_id:'counter_main',name:'L形柜台',kind:'counter',x:4,y:4,w:3,h:1 }],
    clearance_zones:[{
      zone_id:'counter_service',name:'柜台内侧站立区',kind:'service_area',
      x:4,y:5.2,w:1.2,h:.8,attached_object_id:'counter_main',
      requirement:'柜台内侧和L形内凹处必须保留可站人地面',
    }],
  }
  assert.deepEqual(layoutClearanceProblems(layout),[])
  assert.match(clearancePromptConstraint(layout),/空间负空间硬约束/)
  assert.match(clearancePromptConstraint(layout),/柜台内侧站立区/)
  assert.match(clearancePromptConstraint(layout),/不得被家具/)

  const missing = structuredClone(layout)
  missing.clearance_zones = []
  assert.match(layoutClearanceProblems(missing).join('；'),/缺少 clearance_zones/)

  const overlapping = structuredClone(layout)
  overlapping.clearance_zones[0].x = 4
  overlapping.clearance_zones[0].y = 4
  assert.match(layoutClearanceProblems(overlapping).join('；'),/与固定物实体重叠/)
})

test('空间布局与道具规划保存页面读取的成功数据', async () => {
  const store = openStore(':memory:')
  try {
    const p = createProject('规划结果持久化', 'op_lin'), actor = 'dir_zhou'
    const brief = put(p, actor, 'brief', { ...clone(fixture.brief), raw:'旧照相馆', planned_shot_count:5 }, null)
    p.current.brief = brief.ref
    const script = put(p, actor, 'script', clone(fixture.script), null)
    p.active['2'] = 'check2@v1'
    p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:script.ref }
    const shots = clone(fixture.shots)
    apply(p, actor, 'artifact', { type:'storyboard', data:{
      shots, total_duration_ms:shots.reduce((total, shot)=>total+shot.duration_ms,0),
      references:{}, keyframes:{}, production:{},
    } })
    const layout = queue(p, actor, { task:'layout_plan', shot_id:shots[0].shot_id, task_request:'整理空间布局' })
    const props = queue(p, actor, { task:'prop_plan', shot_id:shots[0].shot_id, task_request:'整理剧情道具' })
    store.save(p)
    const background = worker(store)
    await Promise.all([background.start(p.id, layout.id), background.start(p.id, props.id)])
    await background.idle()
    const state = store.get(p.id)
    assert.ok(state.jobs[layout.id].result.data.layout)
    assert.equal(state.jobs[props.id].auto_review.phase,'passed')
    assert.ok(Array.isArray(state.jobs[props.id].result.data.props))
  } finally {
    store.close()
  }
})

test('同一镜头可分别绑定多个道具且互不覆盖', () => {
  const p = createProject('多道具绑定', 'op_lin'), actor = 'dir_zhou'
  const brief = put(p, actor, 'brief', { ...clone(fixture.brief), raw:'旧照相馆', planned_shot_count:5 }, null)
  p.current.brief = brief.ref
  const script = put(p, actor, 'script', clone(fixture.script), null)
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:script.ref }
  const shots = clone(fixture.shots)
  const shotId = shots[0].shot_id
  p.assets['scene@v1'] = { kind:'image', reference_kind:'location' }
  p.assets['ticket@v1'] = { kind:'image', reference_kind:'prop', prop_id:'pickup_ticket' }
  p.assets['box@v1'] = { kind:'image', reference_kind:'prop', prop_id:'photo_box' }
  const board = apply(p, actor, 'artifact', { type:'storyboard', data:{
    shots, total_duration_ms:shots.reduce((total, shot)=>total+shot.duration_ms,0), references:{}, keyframes:{},
    production:{ [shotId]:{ location:'scene@v1', props:{ pickup_ticket:'ticket@v1', photo_box:'box@v1' } } },
  } })
  assert.deepEqual(board.data.production[shotId].props,{ pickup_ticket:'ticket@v1', photo_box:'box@v1' })
  const keyframe = queue(p, actor, { task:'keyframe', shot_id:shotId })
  assert.deepEqual(keyframe.plan.production.props,['ticket@v1','box@v1'])
  assert.equal(keyframe.plan.production.references.prop,undefined)
})

test('道具提示词不受未校准的布局参考阻断', () => {
  const p = createProject('道具提示词独立', 'op_lin'), actor = 'dir_zhou'
  const brief = put(p, actor, 'brief', { ...clone(fixture.brief), raw:'旧照相馆', planned_shot_count:5 }, null)
  p.current.brief = brief.ref
  const script = put(p, actor, 'script', clone(fixture.script), null)
  p.active['2'] = 'check2@v1'
  p.confirmations['check2@v1'] = { ref:'check2@v1', artifact_ref:script.ref }
  const shots = clone(fixture.shots)
  const shotId = shots[0].shot_id
  p.assets['scene@v1'] = { kind:'image', reference_kind:'location' }
  p.assets['old-layout@v1'] = { kind:'image', reference_kind:'layout', layout_spec:{ confirmed:true }, source_location:'scene@v1' }
  apply(p, actor, 'artifact', { type:'storyboard', data:{
    shots, total_duration_ms:shots.reduce((total, shot)=>total+shot.duration_ms,0), references:{}, keyframes:{},
    production:{ [shotId]:{ location:'scene@v1', layout:'old-layout@v1' } },
  } })
  const prop = queue(p, actor, { task:'prop_reference', shot_id:shotId, prop_id:'pickup_ticket', task_request:'生成一张取件单参考图' })
  assert.deepEqual(prop.plan.context,{ check2:'check2@v1', brief:brief.ref, board:p.current.storyboard })
  assert.equal(prop.plan.input.sources.some(source => source.ref === 'old-layout@v1'),false)
})

test('分镜与镜头 Skill 用可执行改编规则注入并保留来源，质检 Agent 已移除', () => {
  const storyboard=productionSkill('storyboard')
  const vfx=productionSkill('vfx')
  const quality=productionSkill('quality')
  assert.ok(storyboard && vfx)
  assert.equal(quality, undefined)
  assert.equal(storyboard.mode,'prompt_injection')
  assert.equal(vfx.mode,'prompt_injection')
  assert.match(vfx.source,/dramaturgy\.md/)
  assert.match(vfx.source,/universal-rules\.md/)
  assert.match(vfx.instruction,/CC BY 4\.0/)
})

test('可先准备并修改生图提示词，再用修改后的计划生成图片', async () => {
  const store = openStore(':memory:')
  try {
    const p = createProject('可编辑生图提示词', 'op_lin'), actor='dir_zhou'
    const brief = put(p, actor, 'brief', { ...clone(fixture.brief), raw:'咖啡店', theme:'GL' }, null)
    p.current.brief = brief.ref
    const script = put(p, actor, 'script', clone(fixture.script), null)
    p.active['2']='check2@v1'; p.confirmations['check2@v1']={ref:'check2@v1',artifact_ref:script.ref}
    p.assets['scene@v1']={kind:'image'}
    const shots=clone(fixture.shots)
    const board=apply(p,actor,'artifact',{type:'storyboard',data:{shots,total_duration_ms:shots.reduce((sum,shot)=>sum+shot.duration_ms,0),references:{},keyframes:{[shots[0].shot_id]:'scene@v1'},production:{}}})
    p.active['3']='check3@v1'; p.confirmations['check3@v1']={ref:'check3@v1',artifact_ref:board.ref}
    store.save(p)
    const prepare=queue(p,actor,{task:'keyframe',shot_id:shots[0].shot_id,prompt_only:true})
    store.save(p)
    const bg=worker(store)
    await bg.start(p.id,prepare.id); await bg.idle()
    const preparedJob=store.get(p.id).jobs[prepare.id]
    assert.equal(preparedJob.state,'succeeded')
    assert.equal(preparedJob.plan.prompt_only,true)
    assert.equal(preparedJob.result.asset_ref,null)
    const edited=structuredClone(preparedJob.result.response)
    edited.result.image_prompt += ' 人工修改：纸袋提绳保持连续。'
    const next=store.get(p.id)
    const final=queue(next,actor,{task:'keyframe',shot_id:shots[0].shot_id,prepared_plan:edited})
    store.save(next)
    await bg.start(p.id,final.id); await bg.idle()
    const finalJob=store.get(p.id).jobs[final.id]
    assert.equal(finalJob.state,'succeeded')
    assert.equal(finalJob.saved_agent_plan.source,'edited')
    assert.match(finalJob.result.response.result.image_prompt,/人工修改/)
    assert.ok(finalJob.result.asset_ref)
    assert.equal(store.get(p.id).assets[finalJob.result.asset_ref].kind,'image')
  } finally { store.close() }
})

test('场景 Skill 根据确认的坐标绘制可复核的俯视图', {skip:!existsSync('.venv-scene/bin/python')}, async () => {
  const layout={confirmed:true,note:'墙外为假设',objects:[{object_id:'counter_main',name:'柜台',x:3.5,y:5,w:3,h:1}],
    clearance_zones:[{zone_id:'counter_service',name:'柜台内侧站立区',kind:'service_area',x:3.5,y:6,w:2,h:.8,attached_object_id:'counter_main',requirement:'柜台内侧必须可站人'}],
    people:[{name:'乔宁',start_x:3.5,start_y:6,via_x:6,via_y:6,end_x:6,end_y:3,facing:'E'}],camera:{x:5,y:1,facing:'N'}}
  const asset=await renderSceneLayout(layout)
  assert.equal(asset.source,'scene-view-planner')
  assert.equal(asset.reference_kind,'layout')
  assert.deepEqual(asset.layout_spec,layout)
  assert.ok(asset.width>240 && asset.height>240)
})
