import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clone, fixture } from '../src/common.ts'
import { createProject } from '../src/store.ts'
import { put } from '../src/workflow.ts'
import { previewJob, queue } from '../src/jobs.ts'
import { describeMediaRequest, dashscopeConfig, providerConfigStatus, requestConfig } from '../src/dashscope.ts'

test('百炼模型只对本次请求生效，费用、视频能力、去重与任务快照同步', t => {
  const saved = {...process.env}
  t.after(()=>{process.env=saved})
  Object.assign(process.env,{MODEL_MODE:'dashscope',WORKBENCH_TEXT_ONLY:'0',DASHSCOPE_API_KEY:'model-test-only',
    DASHSCOPE_WORKSPACE_ID:'llm-example',DASHSCOPE_REGION:'cn-beijing',DASHSCOPE_VIDEO_MODEL:'wan2.7-i2v',
    DASHSCOPE_IMAGE_MODEL:'qwen-image-3.0-pro',DASHSCOPE_TEXT_MODEL:'qwen3.8-flash'})
  const p=createProject('模型选择','op_lin'), actor='dir_zhou'
  const brief=put(p,actor,'brief',{...clone(fixture.brief),raw:'面馆'},null)
  const script=put(p,actor,'script',clone(fixture.script),brief.ref)
  p.active['2']='check2@v1'
  p.confirmations[p.active['2']]={ref:p.active['2'],artifact_ref:script.ref}
  const shots=clone(fixture.shots), shot=shots[0], shot_id=shot.shot_id
  p.assets['scene@v1']={kind:'image',reference_kind:'location',width:720,height:1280}
  put(p,actor,'storyboard',{shots,references:{},keyframes:{[shot_id]:'scene@v1'},production:{}},p.active['2'])
  brief.data.goal='series_promotion'
  const adapted=previewJob(p,actor,{task:'storyboard',models:{video:'happywan',text:'qwen3.8-flash'}})
  assert.match(adapted.agent_prompt,/HappyWan 多镜头分镜/)
  const original=previewJob(p,actor,{task:'storyboard',segment_seconds:25,models:{video:'happywan'}})
  assert.equal(original.plan.input.segment_seconds,25)
  assert.throws(()=>previewJob(p,actor,{task:'storyboard',segment_seconds:46,models:{video:'happywan'}}))
  const defaults=dashscopeConfig(p.id)
  const portrait={task:'reference',character_id:script.data.characters[0].character_id,portrait_layout:'four',prompt_only:true}
  assert.match(previewJob(p,actor,portrait).agent_prompt,/鼻尖朝画面右方/)
  assert.throws(()=>previewJob(p,actor,{...portrait,portrait_layout:'two'}),/三栏或四视图/)
  const plan={mode:'character',image_prompt:'测试',avoid:[],composition:'平视'}
  assert.match(describeMediaRequest('image',defaults,plan,{}).prompt,/三栏定妆板/)
  const rendered=describeMediaRequest('image',defaults,{...plan,portrait_layout:'four'},{}).prompt
  assert.match(rendered,/四视图/)
  assert.doesNotMatch(rendered,/三栏定妆板/)
  const info=providerConfigStatus(p.id)
  assert.ok(info.choices.text.includes('qwen-plus'))
  const text=queue(p,actor,{task:'storyboard',models:{text:'qwen-plus'}})
  assert.equal(text.model,'qwen-plus')
  assert.equal(text.config.text,'qwen-plus')
  assert.equal(text.config.apiKey,undefined)
  // Switching models cannot silently duplicate work that has not finished.
  assert.equal(queue(p,actor,{task:'storyboard'}).id,text.id)
  text.state='succeeded'
  assert.notEqual(queue(p,actor,{task:'storyboard'}).id,text.id)
  const image={task:'location_reference',shot_id,models:{image:'qwen-image-2.1-pro',text:'qwen-plus'}}
  const generation=queue(p,actor,image)
  assert.equal(generation.model,image.models.image)
  assert.equal(generation.config.text,'qwen-plus')
  assert.equal(generation.price_snapshot.image_each,null)
  assert.equal(queue(p,actor,image).id,generation.id)
  assert.equal(queue(p,actor,{...image,prompt_only:true}).model,'qwen-plus')
  assert.doesNotMatch(previewJob(p,actor,{...image,prompt_only:true}).estimate.note,/图片/)
  const hd={...image,models:{...image.models,resolution:'1440P'}}
  assert.equal(previewJob(p,actor,hd).models.resolution,'1440P')
  assert.notEqual(queue(p,actor,hd).id,generation.id)
  assert.equal(queue(p,actor,{...image,models:{...image.models,resolution:'720P'}}).id,generation.id)
  assert.throws(()=>requestConfig(p.id,{resolution:'1080P'}),/模型/)
  assert.throws(()=>requestConfig(p.id,{resolution:'480P'},'image'),/清晰度/)
  assert.throws(()=>requestConfig(p.id,{resolution:'480P'},'video'),/清晰度/)
  assert.equal(requestConfig(p.id,{resolution:'480P',video:'happywan'},'video').resolution,'480P')
  const video={task:'video',shot_id,models:{video:'wan3.0-video-prime'}}
  shot.duration_ms=8000
  const old=shot.action
  shot.action='[0-3s] 两人对视。[3-8s] 切反打，对方收手。'
  assert.throws(()=>previewJob(p,actor,video),/多镜头组/)
  const multi=previewJob(p,actor,{...video,models:{video:'happywan'},prompt_only:true})
  assert.equal(multi.skill.id,'happywan-video')
  assert.match(multi.agent_prompt,/原样保留时间标签/)
  assert.equal(multi.plan.input.approved_shot.duration_ms,8000)
  assert.equal(multi.plan.input.opening_prompt,undefined)
  p.jobs.frame={plan:{task:'keyframe',shot_id},result:{asset_ref:'scene@v1',response:{result:{image_prompt:'女主坐在窗边'}}}}
  const request={...video,models:{video:'happywan'},prompt_only:true}
  assert.equal(previewJob(p,actor,request).plan.input.opening_prompt,'女主坐在窗边')
  assert.equal(previewJob(p,actor,{...request,video_mode:'references',reference_images:[{ref:'scene@v1',role:'空间'}]}).plan.input.opening_prompt,undefined)
  const prod=p.artifacts[p.current.storyboard].data.production
  prod[shot_id]={location:'location@v2'}
  p.assets['location@v2']={kind:'image',reference_kind:'location',width:720,height:1280}
  p.jobs.master={plan:{task:'location_reference'},result:{asset_ref:'location@v2',response:{result:{image_prompt:'暖黄顶光'}}}}
  assert.equal(previewJob(p,actor,request).plan.input.scene_description,'暖黄顶光')
  const refs={...request,video_mode:'references'}
  assert.equal(previewJob(p,actor,{...refs,reference_images:[{ref:'scene@v1',role:'人物'}]}).plan.input.scene_description,undefined)
  assert.equal(previewJob(p,actor,{...refs,reference_images:[{ref:'location@v2',role:'场景'}]}).plan.input.scene_description,'暖黄顶光')
  delete prod[shot_id]
  delete p.jobs.master
  delete p.jobs.frame
  shot.action=old
  shot.duration_ms=18000
  const preview=previewJob(p,actor,video)
  assert.equal(preview.models.video,video.models.video)
  assert.equal(queue(p,actor,video).model,video.models.video)
  assert.equal(preview.plan.input.capabilities.supported_durations_ms.at(-1),30000)
  assert.throws(()=>queue(p,actor,{task:'video',shot_id}),/时长/)
  assert.throws(()=>queue(p,actor,{task:'video',shot_id,video_mode:'references'}),/多素材/)
  shot.duration_ms=45000
  for (const name of ['happywan','happywan-prime']) {
    const request={...video,models:{video:name,text:'qwen4-max'}}
    assert.equal(info.video_options[name].references,true)
    assert.equal(previewJob(p,actor,request).models.video,name)
    assert.equal(queue(p,actor,request).config.text,'qwen4-max')
    shot.duration_ms=46000
    assert.throws(()=>previewJob(p,actor,request),/时长/)
    shot.duration_ms=45000
  }
  assert.throws(()=>previewJob(p,actor,video),/时长/)
  for(const models of [{apiKey:'x'},{text:'wan3.0-video'},{video:'arbitrary'},{region:'other'},[],null])
    assert.throws(()=>requestConfig(p.id,models,'video'),/模型/)
  assert.throws(()=>previewJob(p,actor,{task:'storyboard',models:{image:'qwen-image-3.0'}}),/模型/)
  assert.deepEqual(dashscopeConfig(p.id),defaults)
  assert.ok(!JSON.stringify([info,preview,generation]).includes('model-test-only'))
})
