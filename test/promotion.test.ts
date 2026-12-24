import {recordParts} from '../src/producer-parts.ts'
import { suggestGroups } from '../src/shot-timeline.ts'
import { inconsistentPromoReview, indexReviewEvidence, reviewReport } from "../src/text-review.ts"
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clone, fixture } from '../src/common.ts'
import { createProject } from '../src/store.ts'
import { apply, put } from '../src/workflow.ts'
import { queue } from '../src/jobs.ts'
import { contracts, validateScript, validateStoryboard } from '../src/contracts.ts'
import { missingPortraitDetails, ambiguousMasterLight, inscriptionFacts, promotionReadback, productionSkill, promotionBudgets } from '../src/production-skills.ts'

test('宣推分流、时长及导演正文，保留原创与用户指定时长',()=>{
  for(const [goal, seconds, expected] of [['series_promotion',0,90],['series_promotion',63,63],['original_validation',0,36]] as const){
    const p = createProject('文字测试','op_lin')
    apply(p,'op_lin','brief.submit',{data:{goal,raw:'旧照还在，约定已过期。',theme:'BG',target_duration_ms:seconds*1000}})
    assert.equal(p.artifacts[p.current.brief].data.target_duration_ms,expected*1000)
    const promo = goal==='series_promotion'
    const script=put(p,'dir_zhou','script',clone(fixture.script),null)
    const director=queue(p,'dir_zhou',{task:'director',ref:script.ref})
    assert.deepEqual(director.plan.input.review_material,promo ? script.data : undefined)
    assert.equal(productionSkill('storyboard','storyboard',goal)?.id,promo ? 'promotion-storyboard':'video-storyboard-adapted')
    for(const agent of ['writer','creative','producer','director','storyboard']){
      if(promo) assert.equal(productionSkill(agent,agent,goal)?.id,'promotion-'+agent)
    }
  }
})

test('视听稿和分镜核对声音、来源、无对白段落与总时长，旧稿兼容',()=>{
  const s=clone(fixture.script)
  const shots=clone(fixture.shots)
  const total_duration_ms=shots.reduce((n,b)=>n+b.duration_ms,0)
  const board={shots,total_duration_ms}
  validateScript(s)
  validateStoryboard(board,s)
  s.beats.forEach((b,i)=>Object.assign(b,{budget_ms:i?1000:total_duration_ms-(s.beats.length-1)*1000,sound:'静默',source_event:'第一集',reveal:'过期'}))
  validateScript(s)
  validateStoryboard(board,s)
  validateScript(s,s.characters,total_duration_ms+1)
  s.beats[0].budget_ms++
  validateStoryboard(board,s)
  s.beats.push({...s.beats[0],beat_id:'silent',dialogue:[]})
  assert.throws(()=>validateStoryboard(board,s),/silent/)
  s.beats[0].sound=' '
  assert.throws(()=>validateScript(s),/原作依据/)
})

test('制片收到运营的剧透边界，创意只复用原作中可回查的摘录',()=>{
  const p=createProject('宣推','op_lin')
  const raw='你每次都来晚了。'
  const brief=apply(p,'op_lin','brief.submit',{data:{goal:'series_promotion',raw,theme:'BG',ending_constraint:'不揭晓离开的原因'}})
  const job=queue(p,'dir_zhou',{task:'producer'})
  assert.equal(job.plan.input.project_settings.ending_constraint,'不揭晓离开的原因')
  job.state='succeeded'
  job.result={data:{facts:[{origin:'provided',source_quote:raw},{origin:'provided',source_quote:'错过了婚礼'},{origin:'proposed',source_quote:'你每次'}]}}
  job.auto_review={phase:'passed'}
  recordParts(p,job)
  put(p,'dir_zhou','characters',clone(fixture.script.characters),brief.ref)
  const creative=queue(p,'dir_zhou',{task:'creative'})
  assert.deepEqual(creative.plan.input.canon_facts,[raw])
  assert.match(creative.agent_prompt,/材料只够单场/)
})

test('宣推节奏建议保留自定义总长，不覆盖原创方法',()=>{
  for(const total of [12000,30000,45000,63200,90000,180000]){
    const durations=promotionBudgets(total)
    assert.deepEqual(durations.slice(0,2),[3000,3000])
    assert.equal(durations.reduce((n,x)=>n+x),total)
    assert.ok(durations.every(t=>t>0))
    assert.ok(!productionSkill('writer','writer','series_promotion',total)?.instruction.includes(JSON.stringify(durations)))
  }
  assert.equal(promotionBudgets(90000).at(-1),3000)
  const beats=[{beat_id:'b1',budget_ms:3000,dialogue:[{text:'你选谁？'}]},{beat_id:'b2',budget_ms:6000,dialogue:[]}]
  assert.match(promotionReadback({beats}).join(' '),/6 秒无对白.*可保留/)
  assert.deepEqual(promotionBudgets(7000),[])
})

test('只对自相矛盾的制作退回申请复审，不能替代合规或其他真实阻塞',()=>{
  const item={category:'production',severity:'review',message:'已符合要求。无违规。'}
  const report={status:'ok',coverage:{production:'checked',compliance:'checked'},missing:[],issues:[item]}
  assert.equal(inconsistentPromoReview(report),true)
  assert.equal(inconsistentPromoReview({...report,issues:[{...item,message:'逻辑上成立，但衔接稍显突兀'}]}),true)
  assert.equal(inconsistentPromoReview({...report,issues:[{...item,category:'compliance'}]}),false)
  assert.equal(inconsistentPromoReview({...report,issues:[item,{...item,message:'原片明确禁止公布答案，当前剧本已公布。'}]}),false)
})

test('导演意见按版本与选择回传，旧稿和绑定素材受保护',()=>{
  const p=createProject('审稿','op_lin'), actor='dir_zhou'
  const brief=apply(p,'op_lin','brief.submit',{data:{goal:'series_promotion',raw:'末班车之后',theme:'BG'}})
  put(p,actor,'characters',clone(fixture.script.characters),brief.ref)
  const ideas=clone(contracts.creative.examples[0].output.result)
  ideas.concepts[0].alternate_hook='你怎么还在这？'
  const idea=put(p,actor,'concept',ideas,brief.ref)
  p.active['1']='check1@v1'
  p.confirmations['check1@v1']={ref:'check1@v1',artifact_ref:idea.ref,candidate:ideas.concepts[0].concept_key}
  const script=put(p,actor,'script',clone(fixture.script),p.active['1'])
  const review=(ref:string,task:string)=>{
    const job=queue(p,actor,{task:'director',ref})
    job.state='succeeded'
    job.result={response:{result:{actions:['换开场','剪短收尾']}}}
    return {task,director_job_id:job.id,action_indexes:[1]}
  }
  const body=review(script.ref,'writer')
  assert.throws(()=>queue(p,actor,{...body,action_indexes:[2]}),/有效的导演意见/)
  const job=queue(p,actor,body)
  assert.deepEqual(job.plan.input.director_revision,{ref:script.ref,draft:script.data,instructions:['剪短收尾']})
  const output=JSON.parse(job.agent_prompt.split('遵循以下 JSON Schema：\n').at(-1))
  assert.ok(output.properties.result.anyOf[0].properties.beats.items.properties.dialogue.items.required.includes('audio_source'))
  const next=put(p,actor,'script',clone(script.data),p.active['1'])
  assert.throws(()=>queue(p,actor,body),/重新审读/)
  p.active['2']='check2@v1'
  p.confirmations['check2@v1']={ref:p.active['2'],artifact_ref:next.ref}
  const shots=clone(fixture.shots)
  const board=put(p,actor,'storyboard',{shots,total_duration_ms:shots.reduce((n,b)=>n+b.duration_ms,0)},p.active['2'])
  const revise=review(board.ref,'storyboard')
  assert.deepEqual(p.jobs[revise.director_job_id].plan.input.review_material.script_beats,next.data.beats)
  assert.equal(queue(p,actor,revise).plan.input.director_revision.ref,board.ref)
  board.data.keyframes={S01:'image@v1'}
  assert.throws(()=>queue(p,actor,revise),/未绑定素材/)
})

test('导演复核定位静默开场、回放口型及多切点，明确现场对白不误报',()=>{
  const shots=[
    {shot_id:'S1',duration_ms:3000,action:'她推来原带。'},
    {shot_id:'S2',duration_ms:5000,action:'他对着话筒说出台词。',dialogue:[{audio_source:'playback'}]},
    {shot_id:'S3',duration_ms:4000,action:'快速闪现三地画面。'},
  ]
  assert.deepEqual(promotionReadback({shots}).map(s=>s.slice(0,2)),['S1','S2','S3'])
  shots[1].dialogue![0].audio_source='live'
  assert.deepEqual(promotionReadback({shots:[shots[1]]}),[])
})

test('HappyWan 分组方法随任务切换，连续切镜按实际镜数检查',()=>{
  const group=productionSkill('storyboard','storyboard','series_promotion',90000,'happywan')
  const single=productionSkill('storyboard','storyboard','series_promotion',90000,'wan2.7-i2v')
  assert.match(group.instruction,/\[0-2s\]/)
  assert.notEqual(group.fingerprint,single.fingerprint)
  assert.doesNotMatch(single.instruction,/HappyWan 多镜头分镜/)
  assert.equal(productionSkill('vfx','video',undefined,undefined,'happywan-prime').id,'happywan-video')
  assert.match(productionSkill('text_review').instruction,/声音衔接/)
  const shots=clone(fixture.shots)
  const board={shots,total_duration_ms:shots.reduce((n,b)=>n+b.duration_ms,0)-shots[0].duration_ms+7000}
  Object.assign(shots[0],{action:'[0-3s] 她问。[3-7s] 反打他低头。',duration_ms:7000})
  validateStoryboard(board,fixture.script,shots.length+1)
  assert.throws(()=>validateStoryboard(board,fixture.script,shots.length),/组内切镜/)
  for (const text of ['[0-2s] 甲[3-7s] 乙','[0-4s] 甲[3-7s] 乙','[0-3s] 甲[3-6s] 乙','[0-3s] 甲[3-7s]']) {
    shots[0].action=text
    assert.throws(()=>validateStoryboard(board,fixture.script),/时间段|逐段/)
  }
})

test('分组时钟只建议同场合并，标出尾问后过长的等待',()=>{
  const beats=[3000,5000,8000,4000].map((budget_ms,i)=>({beat_id:'b'+i,budget_ms,scene:i===3?'外':'内',dialogue:i===1?[{text:'你选谁？'}]:[]}))
  assert.deepEqual(suggestGroups(beats).map(g=>g.duration_ms),[16000,4000])
  assert.deepEqual(suggestGroups(beats,2,15),[])
  assert.deepEqual(suggestGroups(beats,null,15).map(g=>g.duration_ms),[8000,8000,4000])
  assert.match(promotionReadback({beats}).join(' '),/12 秒无对白/)
})

test('定妆、道具与审核按任务区分，标记取自同一件实物',()=>{
  const source='碗底分别写着禾和砚。合照背面写着明天见。'
  assert.deepEqual(inscriptionFacts(source,'生成「白瓷碗」'),[{surface:'底',quote:'碗底分别写着禾和砚'}])
  assert.deepEqual(inscriptionFacts(source,'生成「银行卡」'),[])
  assert.equal(inscriptionFacts(source,'生成「老照片」')[0].surface,'背面')
  assert.notEqual(productionSkill('art','reference').fingerprint, productionSkill('art','prop_reference').fingerprint)
  assert.match(productionSkill('art','prop_plan').instruction,/needs_generation=true/)
  assert.match(productionSkill('text_review').instruction,/标记所在面/)
})

test('场景母版区分备选灯具与主辅光',()=>{
  assert.ok(ambiguousMasterLight('唯一主光来自吊灯或壁灯'))
  assert.ok(ambiguousMasterLight('吊灯或冷色月光'))
  assert.ok(!ambiguousMasterLight('吊灯为主光，窗光补亮背景'))
})

test('宣推审核逐项要求真实原文，候选方向和题字载体独立核对，不改对白',()=>{
  const premise='小安写的是钱归小雨，债归小安。琴盒里放着一张合照，背面是她写的约定。'
  const candidate={conflict:'小雨认为小安拿钱是抛弃。',turn:'拿出旧琴盒，展示背面手写的约定。'}
  const clear={conflict:'小安提议把钱给小雨。',turn:'拿出琴盒里的合照，展示照片背面写的约定。'}
  const input:any={target_key:'demo',review_type:'creative',documents:{brief:{goal:'series_promotion',premise},
    target:{concepts:[candidate,clear]}},contract:{state:'checked'},rules:[{id:'baseline'}]}
  const {fact_targets,fact_sources}=indexReviewEvidence(input).input
  assert.equal(fact_targets.length,4)
  const rows=fact_targets.map((target_id:string)=>({target_id,source_id:fact_sources[0],quote:premise,verdict:'consistent',finding:'未发现矛盾'}))
  const checkRows=(fact_checks:any[])=>reviewReport(input,{status:'ok',result:{target_key:'demo',
    coverage:{production:'checked',compliance:'checked'},fact_checks},missing:[],issues:[]},true,true)
  const report=checkRows(rows)
  assert.deepEqual(report.issues.map(i=>i.evidence[0].path),['/concepts/0/conflict','/concepts/0/turn'])
  assert.equal(report.coverage.compliance,'checked')
  assert.equal(checkRows(rows.slice(0,3)).coverage.production,'missing')
  assert.equal(checkRows([...rows,rows[3]]).coverage.production,'missing')
  assert.equal(checkRows([...rows.slice(0,3),{...rows[3],quote:'编造的原文'}]).coverage.production,'missing')
  input.review_type='script'
  input.documents.target={...clear,beats:[{dialogue:[{text:'你想拿钱买断？'}]}]}
  const indexed=indexReviewEvidence(input).input
  assert.equal(checkRows(indexed.fact_targets.map((target_id:string)=>({...rows[0],target_id,source_id:indexed.fact_sources[0]}))).issues.length,0)
  input.documents.brief.goal='original_validation'
  assert.equal(indexReviewEvidence(input).input.fact_targets,undefined)
})

test('定妆板姿态不能代替正文里的人脸辨识特征',()=>{
  const details=['下颌略方','眉毛平直','鼻梁较高']
  assert.deepEqual(missingPortraitDetails('双眼直视镜头，鼻梁和下巴居中。',details),['脸部轮廓','眉眼','鼻唇'])
  assert.deepEqual(missingPortraitDetails('圆脸，眉形柔和，鼻尖圆润。',details),[])
})

test('导演只依据前三秒可见动作和起声判断开场，兼容小数切点',()=>{
  const first={shot_id:'G1',duration_ms:8000,dialogue:[{line_id:'L01',text:'别签！'}],
    action:'[0-1.5s] 起幅 两人对坐 [1.5-3s] 切镜 纸张近景 [3-8s] 切镜 反打 L01 别签！'}
  const notes=promotionReadback({shots:[first]}).join(' ')
  assert.match(notes,/未列对白/)
  assert.match(notes,/纸张近景/)
  assert.doesNotMatch(notes,/别签/)
  assert.doesNotMatch(promotionReadback({shots:[{...first,action:first.action.replace('纸张近景','纸张近景 L01 起声')}]}).join(' '),/未列对白/)
})

test('导演对照真实场景组、首个时间段的机位和制作说明',()=>{
  const s={shot_id:'G1',duration_ms:7000,scene:'屋内',scene_group_id:'room',framing:'右肩过肩',action:'[0-3s] 俯拍桌面 [3-7s] 切镜 过肩'}
  const notes=promotionReadback({shots:[s,{...s,shot_id:'G2',scene_group_id:'room_close',action:'[0-7s] 显示小字“结局保密”'}]}).join(' ')
  assert.match(notes,/G1 首镜构图/)
  assert.match(notes,/room_close 对应 G2/)
  assert.match(notes,/human_decision/)
  assert.doesNotMatch(promotionReadback({shots:[{...s,action:'[0-3s] 过肩 [3-7s] 切镜 俯拍桌面'}]}).join(' '),/首镜构图/)
})

test('宣推每个开场单独取证，漏审、空结论与有据冲突分别处理',()=>{
  const premise='阿宁误以为方琳想辞职。方琳把钥匙放在信封上。'
  const input:any={target_key:'demo',review_type:'creative',documents:{brief:{goal:'series_promotion',premise},
    target:{concepts:[{hook:'方琳把钥匙放在信封上。',alternate_hook:'阿宁把信封放在钥匙上。'},
      {hook:'阿宁以为方琳想辞职。',alternate_hook:'信封上放着方琳交出的钥匙。'}]}},contract:{state:'checked'},rules:[{id:'baseline'}]}
  const {fact_targets,fact_sources}=indexReviewEvidence(input).input
  assert.equal(fact_targets.length,4)
  const rows=fact_targets.map((target_id:string,i:number)=>({target_id,source_id:fact_sources[0],quote:premise,
    verdict:i===1?'conflict':'consistent',finding:['方琳放钥匙，与原作相同','原作为方琳放钥匙，备选变成阿宁放信封','误解方均为阿宁','两处均为钥匙在信封上'][i]}))
  const review=(fact_checks:any[])=>reviewReport(input,{status:'ok',result:{target_key:'demo',
    coverage:{production:'checked',compliance:'checked'},fact_checks},missing:[],issues:[]},true,true)
  assert.match(review(rows.slice(0,3)).missing.join(' '),/concepts\/1\/alternate_hook/)
  assert.equal(review([{...rows[0],finding:'一致'},...rows.slice(1)]).coverage.production,'missing')
  const report=review(rows)
  assert.equal(report.coverage.production,'checked')
  assert.deepEqual(report.issues.map(i=>i.evidence[0].path),['/concepts/0/alternate_hook'])
})

test('剧本和分镜共用尾问建议，末句已回答时不把早先的问题当作尾问',()=>{
  for(const key of ['beats','shots']){
    const parts=[{beat_id:'b1',budget_ms:3000,dialogue:[{text:'谁寄的？'}]},{beat_id:'b2',budget_ms:6000,action:'信封露出寄件人的印章',dialogue:[]}]
    const data=()=>({[key]:key==='beats'?parts:parts.map(({budget_ms,beat_id,...rest})=>({...rest,shot_id:beat_id,duration_ms:budget_ms}))})
    assert.match(promotionReadback(data()).join(' '),/6 秒无对白.*可保留/)
    parts[0].dialogue.push({text:'我寄的。'})
    assert.doesNotMatch(promotionReadback(data()).join(' '),/尾问/)
  }
})
