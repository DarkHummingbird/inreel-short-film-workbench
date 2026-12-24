import {masterFixture} from './task-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {catalogSnapshot,checkFragment,sectionText,taskSpec,callSpec} from '../src/task-spec.ts'
import {contracts} from '../src/contracts.ts'
import {productionSkill} from '../src/production-skills.ts'
import {firstViewPrompt} from '../src/promo-audience.ts'
import {reviewGuide} from '../src/review-policy.ts'
import {sample,actor,offlineText,memory} from './task-fixture.ts'
import {queue,previewJob,worker} from '../src/jobs.ts'

import {apply,put,buildDeliveryManifest} from '../src/workflow.ts'
import {revisionMemory,revisionArtifact} from '../src/text-revision.ts'
import {reviseBeats} from '../src/promo-revision.ts'
import {fixture,hash} from '../src/common.ts'
import {setupControl} from './control-fixture.ts'

test('E17 十岗和方法目录快照分离，28 种组合、26 个 ID',()=>{
  const catalog=catalogSnapshot()
  assert.deepEqual(catalog.map(r=>r.methods.length),[1,1,1,1,4,11,2,7,0,0])
  assert.deepEqual(catalog.map(r=>[r.agent,r.methods.map(m=>m.task+'='+m.id).join(' ')]),[
    ['producer','producer=promotion-producer'],['creative','creative=promotion-creative'],
    ['writer','writer=promotion-writer'],['director','director=promotion-director'],
    ['storyboard','storyboard=video-storyboard-adapted storyboard=promotion-storyboard storyboard=video-segment-planning storyboard=promotion-storyboard'],
    ['art','reference=character-design prop_plan=prop-planning prop_reference=prop-design keyframe=first-frame-design visual_board=storyboard-visualization '+
      'location_reference=scene-package-adapted location_view=scene-package-adapted layout_plan=spatial-planning blocking_plan=spatial-blocking repaint=image-editing layout_render=scene-view-planner-and-director-blocking'],
    ['vfx','video=visual-video-adapted video=happywan-video'],
    ['text_review','text_review=promo-evidence-review facts=review-facts story=review-story board=review-board art=review-art video=review-video recheck=review-recheck'],
    ['text_revision',''],['post','']
  ])
  const methods=catalog.flatMap(r=>r.methods)
  assert.equal(new Set(methods.map(m=>m.id)).size,26)
  assert.equal(new Set(methods.map(m=>m.fingerprint)).size,28)
  for(const row of catalog){
    assert.equal(row.system,contracts[row.agent].fingerprint)
    for(const item of row.methods){
      assert.ok(item.acceptance.length&&item.source&&item.fingerprint)
      assert.ok(!('instruction' in item))
    }
  }
})
test('缺失、重复或空标题和未展开的模板不能发出',()=>{
  for(const source of ['无此标题','## 检查\n\n## 结束','## 检查\nA\n## 检查\nB\n## 结束'])
    assert.throws(()=>sectionText(source,'## 检查','## 结束'),{code:'rule_incomplete'})
  assert.equal(sectionText('## 检查\n局部\n## 结束','## 检查','## 结束'),'局部')
  for(const text of [' ','{{SHOT_ID}}','未填 $'+'{ROLE}'])assert.throws(()=>checkFragment(text,'测试'),{code:'rule_incomplete'})
})
test('运行快照绑定项目任务、分组和实际交付，不覆写目录',()=>{
  const {p}=sample()
  const first=previewJob(p,actor,{task:'storyboard',models:{video:'wan2.7-i2v'}})
  const next=queue(p,actor,{task:'storyboard',models:{video:'happywan'}})
  assert.notEqual(first.task_spec.key,next.task_spec.key)
  assert.notEqual(first.task_spec.output,next.task_spec.output)
  assert.equal(next.task_spec.prompt,next.rule_manifest.prompt)
  assert.equal(next.catalog_snapshot.agent,'storyboard')
  assert.ok(next.task_spec.allowed.length&&next.task_spec.evidence.length&&next.task_spec.stop.length)
})
test('首次观看只能读可见材料，禁止原作或首审答案',()=>{
  const input={task:'first_view',opening_ids:[],rows:[]}
  const first=callSpec('director','director_first_view_1',firstViewPrompt,input)
  assert.equal(first.stage,'first_view')
  assert.throws(()=>callSpec('director','director_first_view_1',firstViewPrompt,{...input,source_script:'答案'}))
  assert.throws(()=>callSpec('director','director_first_view_1',firstViewPrompt,
    {...input,rows:[{id:'S1',dialogue:[{text:'走',speaker_id:'主角'}]}]}))
  const guide=reviewGuide('script')
  const review=callSpec('text_review','text_reviewer_1',guide,{review_type:'script'})
  const check=callSpec('text_review','text_reviewer_2',reviewGuide('script',true),{review_type:'script',repair_scope:[{}]})
  assert.deepEqual(review.fragments.map(f=>f.id),['review-facts','review-story'])
  assert.ok(check.fragments.some(f=>f.id==='review-recheck'))
  assert.notEqual(review.key,check.key)
})
test('无独立 Skill 与本地执行不虚构模型调用',()=>{
  for(const task of ['text_revision','preview','assemble','layout_render']){
    const agent=task==='text_revision'?task:task==='layout_render'?null:'post'
    const skill=productionSkill(agent??task,task)
    const spec=taskSpec({task,agent,input:{}},skill,agent?contracts[agent].prompt:null,agent?contracts[agent].outputSchema:null)
    if(task!=='layout_render')assert.equal(spec.skill,null)
    if(task!=='text_revision')assert.equal(spec.capability,'local')
    if(task==='layout_render')assert.equal(spec.agent,'art')
  }
})

test('E01/E02 角色只采用所选差异，旧稿、外来人和过期底稿拒绝写入',async t=>{
  const {p,brief,store,reply}=setupControl(t)
  const proposed=fixture.script.characters
  const cards=put(p,actor,'characters',[{...proposed[0],description:'编导设定',goal:'旧动机'},
    {character_id:'Extra',name:'小赵',description:'乘务员',goal:'检票'}],brief.ref)
  const job=queue(p,actor,{task:'producer',use_submitted_brief:true})
  store.save(p)
  await worker(store,undefined,async(_,opts)=>reply(opts!)).start(p.id,job.id)
  const state=store.get(p.id)
  const save=(fields:string[])=>apply(state,actor,'characters',{producer_patch:{job_id:job.id,base_ref:cards.ref,fields}})
  assert.throws(()=>save(['Alien/add']))
  assert.throws(()=>save([proposed[0].character_id+'/character_id']))
  const patch=[proposed[0].character_id+'/goal',proposed[1].character_id+'/add']
  const saved=save(patch)
  assert.equal(saved.data[0].goal,proposed[0].goal)
  assert.equal(saved.data[0].description,'编导设定')
  assert.deepEqual(saved.data[1],cards.data[1])
  assert.equal(saved.data[2].name,proposed[1].name)
  assert.equal(state.artifacts[cards.ref].data[0].goal,'旧动机')
  assert.throws(()=>save(patch),/草稿已变化/)
})
test('E04 只调时长保持剧情和对白，局部预算守恒',()=>{
  const before=['B1','B2'].map(beat_id=>({beat_id,budget_ms:3000,dialogue:[],action:'抓住衣领'}))
  const rows=before.map((b,i)=>({...b,action:'放开衣领',budget_ms:i?2000:4000}))
  const order=[{operation:'timing',id:'B1',target_ids:['B1','B2'],change:'调整时长'}]
  assert.deepEqual(reviseBeats(before,rows,order).map(r=>[r.action,r.budget_ms]),[['抓住衣领',4000],['抓住衣领',2000]])
  rows[1].budget_ms++
  assert.throws(()=>reviseBeats(before,rows,order),/总时长/)
})
test('E14 偏好可取消，越界身份字段与空正文不能通过',()=>{
  const {p,script}=sample()
  assert.throws(()=>revisionArtifact(p,script.ref,['beats',0,'beat_id']))
  const old={pace:'慢',tone:'冷'}
  for(const value of [null,' '])assert.deepEqual(revisionMemory(old,'正文',{value:'原文',requirement:{key:'pace',value}}),{tone:'冷'})
  assert.throws(()=>revisionMemory(old,'正文',{value:''}))
  assert.deepEqual(old,{pace:'慢',tone:'冷'})
})
test('E15 本地交付只核对清单与既有素材元数据，不运行渲染器或申请模型',()=>{
  const {p}=sample()
  const line={line_id:'L1',speaker_id:'P1',text:'别走'}
  const cut=[{shot_id:'S01',video_ref:'V@v1',start_ms:0,duration_ms:3000,dialogue:[line]}]
  p.assets['V@v1']={kind:'video',ref:'V@v1',audio:true,language:'zh-CN',spoken_dialogue:[line],duration_ms:3000,sha256:'immutable'}
  const item=put(p,actor,'cut',{cut},null)
  p.active['4']='check4@v1'
  p.confirmations[p.active['4']]={ref:p.active['4'],artifact_ref:item.ref}
  const lines=[{shot_id:'S01',line_id:'L1',speaker_id:'P1',source_text:'别走',target_text:'别走',
    audio_ref:null,audio_start_ms:null,audio_duration_ms:null,subtitle_text:'别走',subtitle_start_ms:0,subtitle_end_ms:1500}]
  const lang=put(p,actor,'language',{reviewed:true,lines},p.active['4'],'zh-CN')
  const build=()=>buildDeliveryManifest(p,lang,null)
  assert.equal(build().audio_modes.S01,'native')
  assert.throws(()=>buildDeliveryManifest(p,lang,'missing@v1'),/背景音乐/)
  const original=previewJob(p,actor,{task:'preview',language:'zh-CN'})
  lines[0].subtitle_text='请别走'
  assert.throws(()=>queue(p,actor,{task:'preview',language:'zh-CN',preview_token:original.preview_token}),{code:'preview_changed'})
  lines[0].subtitle_end_ms=4000
  assert.throws(build,/字幕时间轴/)
  lines[0].subtitle_end_ms=1500
  p.assets['V@v1'].spoken_dialogue=[]
  assert.throws(build,/原生台词/)
  p.assets['V@v1'].spoken_dialogue=[line]
  const job=queue(p,actor,{task:'preview',language:'zh-CN'})
  assert.deepEqual(job.stages,[])
  assert.deepEqual(job.provider_receipts,{})
  assert.equal(job.task_spec.capability,'local')
})

test('E17 同岗位的目录版本和发给模型的分段规则分别核验',()=>{
  const method=productionSkill('director','director','series_promotion')!
  const part=sectionText(method.instruction,'## 返工核对','## 审核裁决')
  const follow=sectionText(contracts.director.prompt,'## 返工核对','## 审核裁决')
  const input={review_material:{previous_changes:[{id:'B1'}]}}
  const spec=callSpec('director','director_review_2',follow+'\n'+part,input)
  assert.equal(spec.stage,'follow_up')
  assert.equal(spec.fragments[1].fingerprint,hash(part))
  assert.notEqual(spec.fragments[1].fingerprint,method.fingerprint)
  assert.throws(()=>callSpec('director','director_review_2',follow,input),{code:'rule_incomplete'})
})

for(const same of [true,false])test('E03 两案事件'+(same?'重复时阻止通过':'不同仍交给人选版'),async t=>{
  const {p,brief,store,reply}=setupControl(t,false,'series_promotion')
  put(p,actor,'characters',fixture.script.characters,brief.ref)
  const job=queue(p,actor,{task:'creative'})
  store.save(p)
  await worker(store,undefined,async(_,opts)=>{
    const out=await reply(opts!).json()
    const message=out.choices[0].message
    const content=JSON.parse(message.content)
    if(same&&content.result.concepts){
      const [a,b]=content.result.concepts
      for(const key of ['hook','conflict','turn','ending'])b[key]=a[key]+'。'
      message.content=JSON.stringify(content)
    }
    return Response.json(out)
  }).start(p.id,job.id)
  const state=store.get(p.id),record=state.jobs[job.id]
  assert.equal(state.active['1']??null,null)
  if(same){
    assert.equal(record.state,'failed')
    assert.match(JSON.stringify(record.error),/事件完全相同/)
  }else assert.equal(record.state,'succeeded',JSON.stringify(record.error))
})
test('D01 没有主视实图时只提供文字空间草案，空文件引用不得进入传输',async t=>{
  offlineText(t)
  const {p,shots}=sample()
  const request={task:'layout_plan',shot_id:shots[0].shot_id}
  const draft=queue(p,actor,request)
  assert.match(draft.agent_prompt,/禁止声称已读图/)
  assert.equal(draft.task_spec.capability,'text')
  const ref='room@v1'
  p.assets[ref]={ref,kind:'image',source:'upload'}
  p.artifacts[p.current.storyboard].data.production[shots[0].shot_id]={location:ref}
  const job=queue(p,actor,{...request,main_ref:ref})
  assert.equal(job.task_spec.capability,'vision')
  let calls=0
  await worker(memory(p),undefined,async()=>{calls++;throw Error('unexpected')}).start(p.id,job.id)
  assert.equal(calls,0)
  assert.equal(p.jobs[job.id].error?.code,'missing_vision_input')
})
test('E17 目录完整但实际装配片段不全，发送前拒绝',()=>{
  const method=productionSkill('writer','writer','series_promotion')!
  const plan={agent:'writer',task:'writer',input:{brief:{goal:'series_promotion'}}}
  const name=method.id+'@'+method.version
  for(const [skill,prompt] of [[null,name],[method,name],[{...method,instruction:'其他'},name+'其他']])
    assert.throws(()=>taskSpec(plan,skill,prompt,{}),{code:'rule_incomplete'})
})

test('E01 导演派工隔离首次观看、宣推审读、复核、争议裁决',t=>{
  const {p,brief}=setupControl(t,false,'series_promotion')
  const job=queue(p,actor,{task:'director',ref:brief.ref})
  assert.equal(job.task_spec.stage,'dispatch')
  assert.equal(job.task_spec.skill,null)
  assert.doesNotMatch(job.agent_prompt,/promotion-director@|## 返工核对|## 审核裁决/)
  assert.ok(job.catalog_snapshot.methods.length)
})
test('E16 后期翻译按行号生成独立输出契约，中文沿用原稿',t=>{
  offlineText(t)
  const {p}=sample()
  p.languages=['zh-CN','en']
  const cut=put(p,actor,'cut',{cut:[{shot_id:'S01',start_ms:0,duration_ms:3000,
    dialogue:[{line_id:'L1',speaker_id:'P1',text:'别走'}]}]},null)
  for(const [slot,ref] of [['4',cut.ref]]){
    const id='check'+slot
    p.active[slot]=id
    p.confirmations[id]={ref:id,artifact_ref:ref}
  }
  masterFixture(p)
  const zh=previewJob(p,actor,{task:'translate',language:'zh-CN'})
  assert.equal(zh.task_spec.capability,'local')
  assert.deepEqual(zh.stages,[])
  const en=previewJob(p,actor,{task:'translate',language:'en'})
  assert.equal(en.task_spec.agent,'post')
  assert.equal(en.task_spec.prompt,hash(en.agent_prompt))
  assert.ok(en.task_spec.output)
  assert.equal(en.stages[0].kind,'text')
  cut.data.cut[0].dialogue[0].line_id='L2'
  assert.throws(()=>previewJob(p,actor,{task:'translate',language:'en'}))
  masterFixture(p)
  assert.notEqual(en.task_spec.output,previewJob(p,actor,{task:'translate',language:'en'}).task_spec.output)
})

test('E14 已采用的偏好限当前底稿，同名段落重新创作不自动继承',()=>{
  const {p,script,brief}=sample()
  const target={ref:script.ref,path:['beats',0,'action']}
  const request={task:'text_revision',target,instruction:'加快动作'}
  const first=previewJob(p,actor,request)
  p.jobs.history={id:'history',actor,state:'succeeded',plan:first.plan,
    revision_applied:{artifact_ref:script.ref},result:{data:{requirements:{pace:'慢'}}}}
  assert.deepEqual(previewJob(p,actor,request).plan.input.requirements,{pace:'慢'})
  const other=put(p,actor,'script',structuredClone(script.data),script.upstream)
  assert.deepEqual(previewJob(p,actor,{...request,target:{...target,ref:other.ref}}).plan.input.requirements,{})
  assert.throws(()=>previewJob(p,actor,request),/底稿已更新/)
  p.jobs.history.revision_applied.artifact_ref=other.ref
  put(p,actor,'brief',{...brief.data,raw:'新故事'},null)
  assert.deepEqual(previewJob(p,actor,{...request,target:{...target,ref:other.ref}}).plan.input.requirements,{})
})
