import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clone,fixture} from '../src/common.ts'
import {apply,put,fitsBoard} from '../src/workflow.ts'
import {createProject} from '../src/store.ts'
import {previewJob} from '../src/jobs.ts'
import {describeMediaRequest} from '../src/dashscope.ts'
import {contracts,validateAgent} from '../src/contracts.ts'
import {skillCatalog} from '../src/skill-catalog.ts'
import {timeline,shotCount} from '../src/shot-timeline.ts'

function setup(){
  const p=createProject('宣旨','op_lin'), actor='dir_zhou'
  put(p,actor,'brief',{...clone(fixture.brief),raw:'宣旨',planned_shot_count:5},null)
  const script=put(p,actor,'script',clone(fixture.script),null)
  p.active['2']='check2@v1'
  p.confirmations['check2@v1']={ref:'check2@v1',artifact_ref:script.ref}
  const shots=clone(fixture.shots),{shot_id,duration_ms}=shots[0]
  for(const ref of ['front@v1','back@v1','other@v1'])p.assets[ref]={ref,kind:'image',reference_kind:'prop',prop_id:ref==='other@v1'?'book':'edict'}
  p.assets['hall@v1']={ref:'hall@v1',kind:'image',reference_kind:'location'}
  const views=['front@v1','back@v1'].map((ref,i)=>({ref,view:i?'背面':'正面',prop_id:'edict',start_ms:i?1000:0,end_ms:i?duration_ms:1000}))
  const save=prop_views=>apply(p,actor,'artifact',{type:'storyboard',data:{
    shots,total_duration_ms:shots.reduce((n,s)=>n+s.duration_ms,0),references:{},keyframes:{},
    production:{[shot_id]:{location:'hall@v1',props:{edict:'front@v1'},prop_views}},
  }})
  const board=save(views)
  const preview=(task,extra={})=>previewJob(p,actor,{task,shot_id,prompt_only:true,...extra})
  return {p,shot_id,views,save,board,preview}
}
test('同一道具跨面切换，开场只看正面，视觉分镜覆盖全段',()=>{
  const {views,save,preview}=setup()
  assert.throws(()=>save([...views,views[1]]),/重叠/)
  assert.throws(()=>save([{...views[0],ref:'other@v1'}]),/归属/)
  assert.deepEqual(preview('keyframe').plan.production.props,['front@v1'])
  const board=preview('visual_board',{task_request:'3×3 连续动作'})
  assert.equal(board.plan.input.mode,'visual_board')
  assert.deepEqual(board.plan.production.props,['front@v1','back@v1'])
  assert.match(board.agent_prompt,/背面/)
  assert.match(board.agent_prompt,/连续版/)
  const extra={prop_id:'edict',prop_view:'背面',master_ref:'front@v1',task_request:'同一份圣旨背面'}
  assert.deepEqual(preview('prop_reference',extra).plan.production.props,['front@v1'])
  assert.throws(()=>preview('prop_reference',{...extra,master_ref:'other@v1'}),/同一道具/)
})
test('多视图按本次传图顺序标出同一实物，未选图、不同物品和严格首帧不合并',()=>{
  const {p,preview}=setup()
  p.assets['back@v1'].job_id='back'
  delete p.assets['back@v1'].prop_id
  p.jobs.back={plan:{task:'prop_reference',input:{prop_id:'edict'}}}
  const video=(names:string[])=>{
    const {plan,agent_prompt}=preview('video',{video_mode:'references',models:{video:'happywan'},
      reference_images:names.map(name=>({ref:name+'@v1',role:name}))})
    assert.match(agent_prompt,/reference_props/)
    return describeMediaRequest('video',{image:'',video:'happywan'},{...plan,
      video_prompt:'一卷圣旨，正面有字，背面只见织纹。',duration_ms:6000,avoid:[]},p.assets)
  }
  const both=video(['back','other','front'])
  assert.match(both.prompt,/图1、图3是同一道具/)
  assert.doesNotMatch(video(['front','other']).prompt,/同一道具的不同参考/)
  assert.doesNotMatch(video(['back']).prompt,/同一道具的不同参考/)
  const strict=describeMediaRequest('video',{image:'',video:'happywan'},
    {first_frame_ref:'still',video_prompt:'持卷。',avoid:[],duration_ms:6000,video_references:both.references},
    {...p.assets,still:{height:1600,width:900}})
  assert.doesNotMatch(strict.prompt,/同一道具的不同参考/)
})

test('首帧、视觉分镜和合图分别只使用实际传入的图号，成套道具保留数量',()=>{
  const {p,preview}=setup()
  const draw=(task,more=[])=>{
    const {plan}=preview(task)
    return describeMediaRequest('image',{image:'qwen-image-3.0',video:''},{mode:task,reference_map:[],
      image_prompt:'两副餐具。',production:{...plan.production,props:[...plan.production.props,...more]}},p.assets)
  }
  assert.doesNotMatch(draw('keyframe').prompt,/同一道具的不同参考/)
  const board=draw('visual_board')
  assert.match(board.prompt,/图2、图3是同一道具.*成套物件不合并/)
  const packed=draw('visual_board',['other@v1'])
  assert.deepEqual(packed.references[0].ref,['hall@v1','front@v1','back@v1','other@v1'])
  assert.match(packed.prompt,/图1右侧第1项、图1右侧第2项是同一道具/)
  assert.doesNotMatch(packed.prompt,/图2、图3/)
})

test('工作台预览向视效传入当前分镜的组内回接时段与来源，不用同场首姿',()=>{
  const {p,board,preview}=setup()
  const data=clone(board.data)
  const [source,,target]=data.shots
  source.start_state='卷轴尚未展开'
  source.end_state='宣读者双手持展开的卷轴'
  target.continuity='第2段回接 '+source.beat_ids[0]+' 落幅。'
  target.action='[0-3s] 起幅 众人等候。\n[3-8s] 切镜 宣读者合卷。'
  put(p,'dir_zhou','storyboard',data,p.active['2'])
  const {plan,agent_prompt}=preview('video',{shot_id:target.shot_id,video_mode:'references',
    models:{video:'happywan'},reference_images:[{ref:'back@v1',role:'卷轴背面'}]})
  assert.match(agent_prompt,/return_cuts/)
  const context=plan.input.scene_context
  assert.deepEqual(context.return_cuts,[{segment:2,window:'[3-8s]',source_id:source.shot_id,source_end:source.end_state}])
  assert.equal(context.master_pose,undefined)
})
test('无首帧可准备、校验并编译多素材请求，严格模式仍拦截',()=>{
  const {p,preview,shot_id,board}=setup()
  assert.throws(()=>preview('video'),/关键帧/)
  const refs=[{ref:'front@v1',role:'正面'},{ref:'back@v1',role:'背面'}]
  const {plan}=preview('video',{video_mode:'references',reference_images:refs})
  const input=plan.input
  assert.equal(input.keyframe_ref,null)
  const output=clone(contracts.vfx.examples[0].output)
  Object.assign(output.result,{shot_id,first_frame_ref:null,duration_ms:input.approved_shot.duration_ms})
  validateAgent('vfx',input,output,p)
  const compiled=describeMediaRequest('video',{image:'',video:'happywan'},{...output.result,video_mode:plan.video_mode,video_references:plan.video_references},p.assets)
  assert.deepEqual(compiled.references,refs)
  assert.equal(compiled.parameters.reference_task_type,'reference')
  const updated=put(p,'dir_zhou','storyboard',{...board.data,keyframes:{[shot_id]:'hall@v1'}},p.active['2'])
  const asset={kind:'video',shot_id,job_id:'job',board_ref:board.ref}
  p.jobs.job={plan}
  assert.equal(fitsBoard(p,asset,updated.ref,shot_id),true)
  plan.video_mode='first_frame'
  assert.equal(fitsBoard(p,asset,updated.ref,shot_id),false)
})
test('目录覆盖角色、每个美术任务、原创多镜头方法，延续不新增镜号',()=>{
  const roles=skillCatalog()
  assert.deepEqual(roles.map(a=>a.agent).sort(),Object.keys(contracts).sort())
  const art=roles.find(a=>a.agent==='art')
  assert.ok(art.methods.find(m=>m.task==='visual_board').source.includes('storyboard-visualization.md'))
  assert.ok(roles.find(a=>a.agent==='storyboard').methods.some(m=>m.id==='video-segment-planning'))
  const text='[0-1.5s] 起幅 持卷。[1.5-3s] 延续 展开。[3-6s] 切 反打。'
  assert.equal(shotCount(text,timeline(text,6000,'shot')),2)
})

import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
test('编导页面能从无首帧的草稿进入四个面板及 Skill 目录',()=>{
  const {p}=setup()
  const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const html=runInNewContext(src+`
    project=p;session={role:'director'};skillList=catalog;
    ['script','visual','video','join'].map(key=>{shotSection=key;return shotPage()}).concat(skillsPage())
  `,{p,setInterval:()=>{},catalog:skillCatalog(),document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.match(html[0],/文字分镜/)
  assert.match(html[1],/准备视觉分镜提示词/)
  assert.match(html[2],/value="references" selected/)
  assert.match(html[2],/背面/)
  assert.match(html[3],/接镜参考/)
  assert.match(html[4],/storyboard-visualization/)
})

import {openStore} from '../src/store.ts'
import {queue,worker} from '../src/jobs.ts'
test('离线文字队列交付分镜、补面和无首帧视频提示词，全程不新增媒体',async()=>{
  const {p,shot_id}=setup()
  const store=openStore(':memory:')
  try{
    const actor='dir_zhou'
    const before=Object.keys(p.assets)
    const jobs=[
      {task:'visual_board',task_request:'3×3 连续动作'},
      {task:'prop_reference',task_request:'宣旨时的背面',prop_id:'edict',prop_view:'背面',master_ref:'front@v1'},
      {task:'video',video_mode:'references',reference_images:[{ref:'front@v1',role:'正面'},{ref:'back@v1',role:'背面'}]},
    ].map(req=>queue(p,actor,{...req,shot_id,prompt_only:true}))
    store.save(p)
    const bg=worker(store)
    for(const job of jobs){
      await bg.start(p.id,job.id)
      await bg.idle()
      const done=store.get(p.id).jobs[job.id]
      assert.equal(done.state,'succeeded',job.plan.task+JSON.stringify(done.error))
      assert.equal(done.result.asset_ref,null)
      assert.equal(done.auto_review.phase,'passed')
    }
    assert.deepEqual(Object.keys(store.get(p.id).assets),before)
  }finally{store.close()}
})
test('视觉分镜可按本段原图提取一格，不能跨段借用',()=>{
  const {p,preview,shot_id}=setup()
  const asset=p.assets['grid@v1']={ref:'grid@v1',kind:'image',purpose:'visual_board',shot_id}
  const options={panel_source:asset.ref,task_request:'单格重绘第3格'}
  const {plan}=preview('visual_board',options)
  const compiled=describeMediaRequest('image',{image:'qwen-image-3.0-pro',video:''},
    {production:plan.production,mode:'visual_board',image_prompt:'第三格',reference_map:[],avoid:[]},p.assets)
  assert.deepEqual(compiled.references.map(r=>r.ref),[asset.ref])
  asset.shot_id='other'
  assert.throws(()=>preview('visual_board',options),/本段/)
})

import {createSequel} from '../src/episodes.ts'
for (const [theme,count] of [['SOLO',1],['ENSEMBLE',4],['AUTO',3],['BG',2]] as const) {
  test(theme+' 角色数量贯穿制片、创意、编剧、文字分镜和美术，零素材可确认',()=>{
    const actor='dir_zhou', p=createProject('人物结构','op_lin')
    apply(p,'op_lin','brief.submit',{data:{theme,raw:'车站的最后一分钟',target_languages:['zh-CN']}})
    const cast=Array.from({length:count},(_,i)=>({...fixture.script.characters[0],name:'沈'+['禾','秋','夏','冬'][i],character_id:'cast-'+i}))
    assert.throws(()=>apply(p,actor,'characters',{data:[cast[0],cast[0]]}),/唯一/)
    apply(p,actor,'characters',{data:cast})
    const producer=clone(contracts.producer.examples[0])
    producer.input.project_settings.theme=producer.output.result.normalized_brief.theme=theme
    producer.output.result.proposed_characters=cast
    validateAgent('producer',producer.input,producer.output)
    const creative=clone(contracts.creative.examples[0])
    creative.input.brief.theme=theme
    creative.input.characters=cast
    for(const c of creative.output.result.concepts)c.character_goals=cast.map(({character_id,goal})=>({character_id,goal}))
    validateAgent('creative',creative.input,creative.output)
    const writer=clone(contracts.writer.examples[0])
    writer.input.brief.theme=theme
    writer.input.selected_concept=creative.output.result.concepts[0]
    writer.input.characters=writer.output.result.characters=cast
    const script=writer.output.result
    for(const b of script.beats)for(const line of b.dialogue)Object.assign(line,{speaker_id:cast.at(-1).character_id,audio_source:'offscreen'})
    validateAgent('writer',writer.input,writer.output)
    const saved=put(p,actor,'script',script,null)
    p.active['2']='check2@v1'
    p.confirmations['check2@v1']={ref:'check2@v1',artifact_ref:saved.ref}
    const storyboard=clone(contracts.storyboard.examples[0])
    storyboard.input.approved_script=script
    storyboard.input.brief.theme=theme
    const data=storyboard.output.result
    const visible=cast.slice(0,count===4?3:count).map(c=>c.character_id)
    for(const [i,shot] of data.shots.entries()){
      shot.character_ids=i===1?[]:visible
      for(const line of shot.dialogue)Object.assign(line,{speaker_id:cast.at(-1).character_id,audio_source:'offscreen'})
    }
    validateAgent('storyboard',storyboard.input,storyboard.output)
    const board=apply(p,actor,'artifact',{type:'storyboard',data:{...data,production:{}}})
    const {plan}=previewJob(p,actor,{task:'visual_board',shot_id:data.shots[0].shot_id,prompt_only:true})
    assert.deepEqual(plan.input.characters.map(c=>c.character_id),visible)
    assert.deepEqual(plan.input.character_references,[])
    apply(p,actor,'decide',{step:3,ref:board.ref,decision:'approve'})
    const episode=createSequel(p,'op_lin','续集',2)
    assert.deepEqual(episode.episode.references,{})
    assert.deepEqual(episode.wardrobes,{})
    assert.deepEqual(Object.keys(p.assets),[])
    if(count===4){
      const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
      const html=runInNewContext(src+`
        project=p;session={role:'director'};runtime={mode:'mock'};
        [assetsPage(),storyPage(),assetPreparation().onScreen.length]
      `,{p,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
      assert.match(html[0],/未入画，无需定妆 · 沈冬/)
      assert.match(html[0],/已绑定 0\/3 人/)
      assert.match(html[1],/添加角色/)
      assert.equal(html[2],3)
    }
  })
}

test('自动定妆提示词只针对未绑定的入画人物，撤销绑定保留原图和历史版本',async()=>{
  const {p,board}=setup()
  const actor='dir_zhou'
  const [person,voice]=fixture.script.characters
  for(const shot of board.data.shots) shot.character_ids=[person.character_id]
  const ref='portrait@v1'
  p.assets[ref]={ref,kind:'image',character_id:person.character_id}
  const bind=(version,ref)=>apply(p,actor,'character.reference',{board_ref:version.ref,character_id:person.character_id,ref})
  const bound=bind(board,ref)
  const cleared=bind(bound,null)
  assert.equal(bound.data.references[person.character_id],ref)
  assert.deepEqual(cleared.data.references,{})
  assert.equal(p.assets[ref].kind,'image')
  const store=openStore(':memory:')
  try{
    store.save(p)
    const bg=worker(store)
    bg.preparePromptJobs(p.id,'storyboard')
    await bg.idle()
    const jobs=Object.values(store.get(p.id).jobs)
    assert.deepEqual(jobs.filter(j=>j.plan.task==='reference').map(j=>j.plan.character_id),[person.character_id])
    assert.ok(!jobs.some(j=>j.plan.character_id===voice.character_id))
    assert.ok(jobs.every(j=>j.plan.prompt_only && !j.result?.asset_ref))
    assert.deepEqual(Object.keys(store.get(p.id).assets),Object.keys(p.assets))
  }finally{store.close()}
})

test('人物绑定顺序和入画名单相反时，后台按实际图号核验分镜提示词',async()=>{
  const {p,board,shot_id}=setup()
  const ids=fixture.script.characters.map(c=>c.character_id)
  board.data.shots[0].character_ids=ids
  for(const id of [...ids].reverse()){
    const ref=id+'_ref@v1'
    p.assets[ref]={ref,kind:'image',character_id:id}
    board.data.references[id]=ref
  }
  const store=openStore(':memory:')
  try{
    const job=queue(p,'dir_zhou',{task:'visual_board',shot_id,prompt_only:true})
    assert.deepEqual(job.plan.input.character_references.map(r=>r.character_id),[...ids].reverse())
    store.save(p)
    const bg=worker(store)
    await bg.start(p.id,job.id)
    await bg.idle()
    const done=store.get(p.id).jobs[job.id]
    assert.equal(done.state,'succeeded',JSON.stringify(done.error))
    assert.equal(done.result.asset_ref,null)
  }finally{store.close()}
})

import {storyboardIssues} from '../src/contracts.ts'
test('分镜只核对自身总长，剧本预算不参与配平',()=>{
  const beats=[8,7,5,6,8,7,9,10].map((sec,i)=>({beat_id:'B'+i,budget_ms:sec*1000,dialogue:[]}))
  const shots=[[0,1],[2,3],[4,5,6],[7]].map((ids,i)=>({...clone(fixture.shots[0]),shot_id:'S'+i,order:i+1,
    beat_ids:ids.map(id=>beats[id].beat_id),duration_ms:[15000,5000,23000,10000][i],dialogue:[]}))
  const errors=storyboardIssues({shots,total_duration_ms:60000},{...fixture.script,beats},null,true)
    .filter(v=>v.field==='total_duration_ms')
  assert.equal(errors.length,1)
  assert.match(errors[0].expected,/53000/)
})

test('编导可以不填估时，两个页面均展示实际总长、目标和未解决意见',()=>{
  const {p,board}=setup()
  const brief=p.artifacts[p.current.brief]
  Object.assign(brief.data,{goal:'series_promotion',target_duration_ms:60000})
  const script=p.artifacts[p.current.script]
  Object.assign(script.data.beats[0],{sound:'雨点落在窗上',source_event:'第一场',reveal:'已经离开'})
  delete script.data.beats[0].budget_ms
  const note='S01 · 待人确认　画外声是否清楚'
  board.text_review={mode:'automatic',fingerprint:'test',job_id:null,human_notes:['反应可稍停顿'],
    director_reviews:[{attempt:1,deliverable:'首次审读',human_decision:'',changes:[]},
      {attempt:2,deliverable:'核对声音',human_decision:note,checks:[note],changes:[]}]}
  const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const pages=runInNewContext(src+`
    project=p;session={role:'director'};shotSection='script'
    ;[storyPage('script'),shotPage()]
  `,{p,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.match(pages[0],/雨点落在窗上/)
  for(const page of pages){
    assert.match(page,/实际 36 秒（目标 60 秒，供参考）/)
    assert.match(page,/反应可稍停顿/)
    assert.equal(page.split(note).length,2)
  }
})
