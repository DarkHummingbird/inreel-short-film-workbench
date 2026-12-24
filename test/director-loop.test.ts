import {firstViewing,ratings} from './promo-fixtures.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clone,fixture } from '../src/common.ts'
import { contracts } from '../src/contracts.ts'
import { openStore,createProject } from '../src/store.ts'
import { apply,put } from '../src/workflow.ts'
import {artifactReview} from '../src/text-review.ts'
import { queue,worker,previewJob } from '../src/jobs.ts'
import { promotionReadback } from '../src/production-skills.ts'

for (const mode of ['writer','storyboard','limit','invalid','unchanged']) test('宣推导演闭环 '+mode,async t=>{
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('审稿','op_lin'), actor='dir_zhou'
  const brief=apply(p,'op_lin','brief.submit',{data:{goal:'series_promotion',raw:'末班车之后',theme:'BG'}})
  put(p,actor,'characters',clone(fixture.script.characters),brief.ref)
  const ideas=clone(contracts.creative.examples[0].output.result)
  const idea=put(p,actor,'concept',ideas,brief.ref)
  p.active['1']='check1@v1'
  p.confirmations['check1@v1']={ref:'check1@v1',artifact_ref:idea.ref,candidate:ideas.concepts[0].concept_key}
  const board=mode==='storyboard'
  if(board) {
    const script=put(p,actor,'script',clone(fixture.script),p.active['1'])
    p.active['2']='check2@v1'
    p.confirmations['check2@v1']={ref:p.active['2'],artifact_ref:script.ref}
  }
  const task=board?'storyboard':'writer'
  const type=board?'storyboard':'script'
  const job=queue(p,actor,{task})
  store.save(p)
  let count=0, feedbacks:any[]=[]
  const bg=worker(store,(agent,input,feedback)=>{
    if(agent===task) {
      feedbacks.push(feedback)
      if(!feedback || mode==='unchanged') return
      const next=clone(feedback.previous_draft)
      const part=(next.result.shots??next.result.beats)[0]
      part.action+='小林攥紧车票。'
      return next
    }
    if(agent!=='director') return
    count++
    const m=input.review_material
    const id=board?m.shots[0].shot_id:m.beats[0].beat_id
    return {status:'ok',issues:[],result:{stage:board?3:2,next_actor:board?'director':'operations',
      deliverable:'复核开头',required_refs:input.artifact_refs,human_decision:'原台词待人确认',target_language:null,
      revision_ids:mode==='invalid'?['bogus']:count===1||mode==='limit'?[id]:[],actions:['用车票表现选择']}}
  })
  await bg.start(p.id,job.id)
  const q=store.get(p.id),record=q.jobs[job.id]
  if(mode==='invalid') {
    assert.equal(record.error?.code,'director_unverified',JSON.stringify(record.error))
    assert.equal(count,1)
    assert.equal(feedbacks.length,1)
    assert.equal(q.current[type],undefined)
    return
  }
  assert.equal(record.state,'succeeded',JSON.stringify(record.error))
  assert.equal(feedbacks[1].director_changes[0].change,'用车票表现选择')
  assert.equal(count,2)
  assert.equal(q.current[type],type+'@v1')
  const saved=q.artifacts[q.current[type]]
  if(mode==='unchanged')assert.match(saved.text_review.director_reviews[1].human_decision,/未改动/)
  else assert.match((saved.data.shots??saved.data.beats)[0].action,/攥紧车票/)
  if(mode==='limit')assert.match(saved.text_review.director_reviews[1].human_decision,/车票/)
  assert.deepEqual(saved.text_review.director_reviews[1].changes,[])
  assert.equal(saved.text_review.director_reviews.length,2)
  assert.ok(record.provider_receipts.text_check_2)
  if(board) assert.deepEqual(q.artifacts[q.current.script].data,fixture.script)
})

test('短段拥挤与保密字卡回查',()=>{
  assert.match(promotionReadback({shots:[{shot_id:'S02',duration_ms:14000,action:'[0-2.5s] 起身又坐下。\n台词 L02 起。[2.5-14s] 沉默'}]}).join(''),/表演时长/)
  assert.match(promotionReadback({beats:[{beat_id:'B01',budget_ms:3000,action:'片尾小字最终决定保密'}]}).join(''),/保密要求/)
})

for(const scenario of [false,true,'unavailable','regroup','grouped','field-repair','twoGroups','resume-director','resume-twoGroups','verify-fixed','verify-unresolved','link']) test('百炼适配器离线验证：同一模型收取原稿、定点修改与导演复审，整稿反馈 '+scenario, async t=>{
  const resume=scenario==='resume-director'||scenario==='resume-twoGroups'
  const finalTest=scenario==='verify-fixed'||scenario==='verify-unresolved'
  const fieldRepair=scenario==='field-repair'
  const twoGroups=scenario==='twoGroups'||scenario==='resume-twoGroups',grouped=scenario==='grouped'||scenario==='regroup'||twoGroups||fieldRepair,badDraft=grouped||resume||finalTest||scenario==='link'?false:scenario
  const env={MODEL_MODE:'dashscope',DASHSCOPE_API_KEY:'test',DASHSCOPE_WORKSPACE_ID:'test',
    DASHSCOPE_TEXT_STREAM:'0',WORKBENCH_SCRIPT_ONLY:'1'}
  const saved={...process.env}
  Object.assign(process.env,env)
  t.after(()=>{for(const k of Object.keys(env)) if(saved[k]===undefined) delete process.env[k];else process.env[k]=saved[k]})
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('模拟导演','op_lin'), actor='dir_zhou'
  const brief=put(p,actor,'brief',{...clone(fixture.brief),goal:'series_promotion'},null)
  const script=put(p,actor,'script',clone(fixture.script),brief.ref)
  p.active['2']='check2@v1'
  p.confirmations['check2@v1']={ref:p.active['2'],artifact_ref:script.ref}
  const job=queue(p,actor,{task:'storyboard',models:{text:'qwen3.8-flash',video:grouped?'happywan':'wan2.7-i2v'}})
  store.save(p)
  const calls:string[]=[]
  let interrupted='',recovered='',firstDirector=true
  const transport:typeof fetch=async(url,options)=>{
    assert.match(String(url),/chat\/completions$/)
    const {messages,model}=JSON.parse(String(options.body))
    assert.equal(model,'qwen3.8-flash')
    const input=JSON.parse(messages[1].content),prompt=messages[0].content
    const answer=(body:any)=>Response.json({id:'local-test',usage:{prompt_tokens:10,completion_tokens:5},choices:[{message:{content:JSON.stringify(body)}}]})
    if(resume&&!recovered&&interrupted)recovered=String(options.body)
    if(resume&&!interrupted&&((twoGroups&&input.limits)||(!twoGroups&&input.review_material&&prompt.includes('上次指令未执行')))){
      interrupted=String(options.body)
      throw Object.assign(new Error('reset'),{code:'ECONNRESET'})
    }
    if(input.task==='first_view'){
      const first=!calls.includes('viewer')
      calls.push('viewer')
      assert.deepEqual(Object.keys(input),['task','opening_ids','rows'])
      assert.deepEqual(input.opening_ids,input.rows.filter(r=>r.start_ms<3000).map(r=>r.id))
      assert.ok(!prompt.includes('previous_changes'))
      if(badDraft&&(first||badDraft==='unavailable'))return answer({...firstViewing,risks:[{id:input.rows[0].id,cue:'不存在于该镜的对白',reading:'误引'}]})
      return answer(firstViewing)
    }
    if(input.review_type) {
      calls.push('text')
      return answer({status:'ok',result:{target_key:input.target_key,coverage:{production:'checked',compliance:'checked'}},issues:[],missing:[]})
    }
    if(input.review_material) {
      if(fieldRepair && !input.review_material.previous_changes?.length){
        assert.equal(input.review_material.shots.length,fixture.shots.length)
        assert.match(input.review_material.shots[0].action,/^\[0-2s\]/)
        assert.deepEqual(input.review_material.shots[1].dialogue,fixture.shots[1].dialogue)
      }
      if(scenario==='resume-director'&&firstDirector){
        firstDirector=false
        return answer({status:'ok',issues:[],result:{...ratings('S01',true),deliverable:'第一次审读',
          changes:[{operation:'content',target_ids:['S01'],change:'',acceptance:'需补正'}]}})
      }
      calls.push('director')
      const m=input.review_material
      assert.ok(m.automatic_revision)
      if(m.links){
        assert.equal(scenario,'link')
        assert.deepEqual(m.links.questions.map(q=>q.key),['link2'])
        assert.deepEqual(JSON.parse(String(options.body)).response_format.json_schema.schema.required,['link2'])
        return answer({link2:{decision:'suggestion',reason:'表情清楚，供选择'}})
      }
      if(scenario==='resume-director'&&m.fields){
        assert.deepEqual(m.fields.map(f=>f.path),[['changes',0,'change']])
        assert.deepEqual(JSON.parse(String(options.body)).response_format.json_schema.schema.required,['F1'])
        return answer({F1:'攥紧车票'})
      }
      if(scenario==='regroup'){
        const choices=JSON.parse(String(options.body)).response_format.json_schema.schema.properties.result.anyOf[0].properties.group_change.enum
        assert.ok(m.shots.length<fixture.shots.length)
        const choice=choices.find(key=>key.startsWith('拆分/'))
        assert.ok(choice)
        return answer({status:'ok',issues:[],result:{...ratings(m.shots[0].shot_id),deliverable:'在切点拆分',group_change:choice,changes:[]}})
      }
      const fixed=m.shots[0].action.endsWith('攥紧车票。')
      if(fixed){
        assert.ok(prompt.includes('checks'))
        assert.doesNotMatch(prompt,/risk_responses|quality|remove_line_ids|allow_more/)
        assert.equal(m.previous_changes.length,1)
        assert.equal(m.first_view,undefined)
        if(finalTest){
          assert.deepEqual(m.revision_diff.map(d=>d.id),['S01'])
          const resolved=scenario==='verify-fixed'&&m.review_stage==='final'
          return answer({status:'ok',issues:[],result:{deliverable:'核对道具',exceptions:[],
            checks:{C1:{resolved,outcome:resolved?'resolved':'unresolved',note:resolved?'改后车票清晰':'车票仍然被遮住'}}}})
        }
        if(twoGroups)assert.deepEqual(m.shots[1].dialogue,fixture.shots[1].dialogue)
        return answer({status:'ok',issues:[],result:{deliverable:'只核对原意见',checks:{C1:{resolved:!twoGroups,outcome:twoGroups?'uncertain':'resolved',note:'车票仍在手中'}}}})
      }
      assert.match(prompt,/promotion-director@/)
      assert.doesNotMatch(prompt,/remove_line_ids|allow_more/)
      if(!fixed&&badDraft==='unavailable')assert.equal(m.first_view.unavailable,true)
      assert.equal(m.previous_changes.length,fixed?1:0)
      assert.ok(!prompt.includes('revision_ids'))
      return answer({status:'ok',issues:[],result:{...ratings(m.shots[0].shot_id,!fixed),deliverable:'已复核',
        changes:fixed?[]:[{operation:'content',target_ids:twoGroups?['S01','S02']:[m.shots[0].shot_id],
          change:twoGroups?'攥紧车票，听者低头。':'攥紧车票',acceptance:'车票仍在手中'},
          ...(scenario==='link'?[{operation:'content',target_ids:['S02'],change:'多看一眼',acceptance:'表情清楚'}]:[])]}})
    }
    if(input.task==='storyboard_fields'){
      calls.push('fields')
      assert.equal(JSON.parse(String(options.body)).response_format.json_schema.name,'storyboard_fields')
      assert.deepEqual(input.targets.map(t=>t.field),['end_s','line_id'])
      assert.deepEqual(input.groups.map(g=>g.shot_id),['S01','S02'])
      assert.equal(input.targets[1].line_id,'L01')
      assert.equal(input.approved_script,undefined)
      return answer({F1:2,F2:1})
    }
    const shots=clone(fixture.shots)
    // Patch and resume scenarios target the original fixed group IDs.
    if(grouped&&scenario!=='regroup')for(const s of shots)s.continuity='独立生成，主光重置。'+s.continuity
    if(grouped){
      for(const shot of shots)shot.action='[0-2s] 起幅 '+shot.action+' '+shot.dialogue.map(l=>l.line_id).join(' ')+'\n[2-'+shot.duration_ms/1000+'s] 切镜 听者反应。'
      if(input.limits){
        assert.match(prompt,/patches/)
        if(twoGroups){
          const retry=calls.filter(c=>c==='board').length>1
          assert.deepEqual(input.limits.map(x=>x.shot_id),retry?['S02']:['S01','S02'])
          assert.deepEqual(input.limits.at(-1).required_cues,['L01'])
          assert.ok(input.approved_script.beats.flatMap(b=>b.dialogue).some(l=>l.line_id==='L01'))
          calls.push('board')
          return answer({patches:retry?[{shot_id:'S02',segments:[{description:'她望向车窗。',line_ids:['L01'],end_s:2},
            {transition:'切镜',description:'他低下头。'}]}]:[{shot_id:'S01',action:shots[0].action+'攥紧车票。'}]})
        }
        assert.deepEqual(input.limits.map(x=>x.to_s),[6])
        const retry=calls.filter(c=>c==='board').length>1
        if(retry)assert.match(input.feedback.contract.issue,/缺少 \[2-6s\]/)
        calls.push('board')
        return answer({patches:[{shot_id:'S01',action:retry?shots[0].action+'攥紧车票。':'[0-2s] 起幅 看向车票。'}]})
      }
    }
    if((twoGroups||fieldRepair) && !calls.length){
      assert.match(prompt,/segments/)
      assert.doesNotMatch(prompt,/导演要求删台词时保留原句/)
      calls.push('board')
      return answer({status:'ok',result:{shots:fixture.shots.map(s=>{
        const {order,dialogue,action,scene_group_id,duration_ms,...fields}=s
        return {...fields,continuity:'独立生成，主光重置。'+fields.continuity,segments:[{transition:'起幅',description:action,
          line_ids:fieldRepair&&s.shot_id==='S02'?[]:dialogue.map(l=>l.line_id),
          end_s:fieldRepair&&s.shot_id==='S01'?undefined:2},
          {transition:'切镜',description:'听者反应。',line_ids:[],end_s:duration_ms/1000}]}
      })}})
    }
    if(badDraft && calls.length===0) {
      shots[0].order=8
      shots[1].shot_id='-invalid'
      shots[2].duration_ms=-1
    } else if(badDraft && calls.length===1) {
      const feedback=JSON.parse(prompt.split('重新输出完整结果。\n').at(-1))
      const problems=feedback.contract.problems
      for(const [field,value] of [['shots/0/order',8],['shots/1/shot_id','-invalid'],['shots/2/duration_ms',-1]])
        assert.equal(problems.find(p=>p.field===field)?.actual,value)
      assert.equal(feedback.previous_draft.result.shots[0].order,8)
    } else if(calls.length) {
      assert.match(prompt,/director_changes/)
      assert.match(prompt,/previous_draft/)
      assert.deepEqual(input.target_rows.map(r=>r.shot_id),[shots[0].shot_id])
      if(finalTest){
        assert.deepEqual(input.feedback.work_order,[{id:'S01',issues:['C1']}])
        if(calls.filter(c=>c==='board').length>1)shots[0].action+='手边露出车票。'
      }
      shots[0].action+='攥紧车票。'
      shots.splice(1)
    }
    calls.push('board')
    return answer({status:'ok',issues:[],result:{shots,total_duration_ms:shots.reduce((n,s)=>n+s.duration_ms,0)}})
  }
  const bg=worker(store,undefined,transport)
  await bg.start(p.id,job.id)
  let record=store.get(p.id).jobs[job.id]
  if(finalTest){
    assert.equal(record.auto_review.content_revisions,2,JSON.stringify(record.error))
    assert.deepEqual(record.auto_review.director_reviews.map(r=>r.stage),['first','verify','final'])
    assert.deepEqual(calls,['board','text','viewer','director','board','text','director','board','text','director'])
    if(scenario==='verify-fixed')assert.equal(record.state,'succeeded',JSON.stringify(record.error))
    else{
      assert.equal(record.error.code,'director_decision_required')
      assert.ok(record.review_checkpoint.candidate)
      assert.equal(record.auto_review.review_stage,'human')
      assert.equal(store.get(p.id).current.storyboard,undefined)
    }
    return
  }
  if(resume){
    assert.equal(record.state,'awaiting_query',JSON.stringify(record.error))
    assert.equal(record.auto_review.recovery.label,twoGroups?'原稿修订':'导演补正')
    assert.ok(interrupted&&!recovered)
    assert.equal(record.auto_review.recovery.completed,4)
    assert.equal(record.usage[0].quantity,40)
    assert.equal(record.result,null)
    const args={task:'storyboard',resume_review:job.id,confirm_unknown:true}
    assert.throws(()=>queue(store.get(p.id),actor,{...args,confirm_unknown:false}),{code:'unknown_confirmation_required'})
    const stale=store.get(p.id)
    stale.text_review_rules=[{id:'changed'}]
    assert.throws(()=>queue(stale,actor,args),{code:'text_review_superseded'})
    if(!twoGroups){
      const legacy=store.get(p.id)
      const old=legacy.jobs[job.id]
      old.plan.director_fingerprint='previous-director'
      old.plan.automatic_review_fingerprint='previous-review'
      delete old.review_checkpoint.progress
      delete old.auto_review.recovery
      assert.throws(()=>queue(legacy,actor,args),{code:'text_review_superseded'})
      const refreshed=queue(legacy,actor,{...args,refresh_review:true})
      assert.ok(refreshed.refresh_review)
      assert.deepEqual(refreshed.review_checkpoint.seed,old.review_checkpoint.candidate)
      assert.equal(refreshed.recovery_source,undefined)
      assert.equal(refreshed.auto_review.director_reviews,undefined)
    }
    const reboot=worker(store,undefined,transport)
    if(twoGroups)store.update(p.id,q=>{
      const j=q.jobs[job.id]
      j.state='running'
      j.auto_review={phase:'revising',attempt:2}
    })
    reboot.recover()
    await reboot.idle()
    assert.equal(recovered,'')
    const next=store.update(p.id,q=>queue(q,actor,args)).result
    assert.equal(queue(store.get(p.id),actor,args).id,next.id)
    await Promise.all([reboot.start(p.id,next.id),reboot.start(p.id,next.id)])
    record=store.get(p.id).jobs[next.id]
    assert.equal(record.state,'succeeded',JSON.stringify(record.error))
    assert.ok(interrupted===recovered,'仅重发完全相同的中断步骤')
    assert.equal(record.review_checkpoint,undefined)
    assert.equal(record.provider_receipts.agent.reused_from,job.id)
    assert.equal(record.usage[0].quantity,40)
  }
  assert.equal(record.state,'succeeded',JSON.stringify(record.error))
  if(scenario==='regroup'){
    assert.ok(record.provider_receipts.director_grouping_1.report.applied)
    assert.ok(record.provider_receipts.text_check_2)
    assert.equal(record.auto_review.director_reviews.length,1)
    return
  }
  const history=record.auto_review.director_reviews
  assert.ok(history[0].first_view)
  assert.equal(history[1].first_view,undefined)
  assert.equal(history[1].quality,undefined)
  assert.match(history[1].checks[0],/车票仍在手中/)
  if(twoGroups)assert.match(history[1].human_decision,/待人确认/)
  if(twoGroups){
    const saved=store.get(p.id)
    const board=saved.artifacts[record.result.artifact_ref]
    assert.equal(board.director_cut,undefined)
    assert.deepEqual(board.data.shots[1].dialogue,fixture.shots[1].dialogue)
    assert.match(board.data.shots[1].action,/\[2-7s\]/)
    assert.match(board.data.shots[0].action,/攥紧车票/)
    assert.ok(saved.artifacts[script.ref].data.beats.flatMap(b=>b.dialogue).some(l=>l.line_id==='L01'))
    assert.ok(record.plan.input.approved_script.beats.flatMap(b=>b.dialogue).some(l=>l.line_id==='L01'))
    const review=artifactReview(saved,board.ref)
    assert.equal(review.contract.state,'checked')
    assert.ok(review.documents.upstream.beats.flatMap(b=>b.dialogue).some(l=>l.line_id==='L01'))
    const edited=apply(saved,actor,'artifact',{type:'storyboard',data:clone(board.data)})
    assert.deepEqual(edited.director_cut,board.director_cut)
    const restored=apply(saved,actor,'restore',{ref:board.ref})
    assert.deepEqual(restored.director_cut,board.director_cut)
    const invalid=clone(restored.data)
    invalid.shots[1].dialogue=[]
    assert.throws(()=>apply(saved,actor,'artifact',{type:'storyboard',data:invalid}),/对白/)
    const regen=previewJob(saved,actor,{task:'storyboard',models:{video:'happywan'}})
    assert.ok(regen.plan.input.approved_script.beats.flatMap(b=>b.dialogue).some(l=>l.line_id==='L01'))
    saved.assets['room@v1']={ref:'room@v1',kind:'image',reference_kind:'location'}
    const video=previewJob(saved,actor,{task:'video',shot_id:'S02',models:{video:'happywan'},
      prompt_only:true,video_mode:'references',reference_images:[{ref:'room@v1',role:'车站场景'}]})
    assert.deepEqual(video.plan.input.approved_shot.dialogue,fixture.shots[1].dialogue)
    assert.match(JSON.stringify(video.plan.input),/你每次都来晚了/)
  }
  if(badDraft)assert.equal(record.provider_receipts.text_check_1.contract.problems[0].actual,8)
  if(scenario==='link'){
    assert.match(history[0].deliverable,/表情清楚，供选择/)
    assert.equal(record.auto_review.content_revisions,1)
  }
  assert.deepEqual(calls,[...(badDraft?['board']:[]),'board',...(fieldRepair?['fields']:[]),'text','viewer',...(badDraft?['viewer']:[]),'director',...(scenario==='link'?['director']:[]),'board',...(grouped?['board']:[]),'text','director'])
})

import {promoTiming,scopedRewrite,sceneContext} from '../src/promo-continuity.ts'
test('导演局部修订保持段外原文、时长、对白和人物归属',()=>{
  const rows=[{shot_id:'A',duration_ms:3000,action:'甲写字',dialogue:['原话']},{shot_id:'B',action:'乙翻面'}]
  const base={status:'ok',result:{shots:rows}}
  const altered=clone(base)
  Object.assign(altered.result.shots[0],{duration_ms:5000,action:'甲写在方案背面',dialogue:['新话']})
  altered.result.shots[1].action='甲翻面'
  const result=scopedRewrite(base,altered,[{id:'A'}]).result
  assert.deepEqual(result.shots[1],rows[1])
  assert.equal(result.shots[0].duration_ms,3000)
  assert.deepEqual(result.shots[0].dialogue,['原话'])
  assert.equal(result.shots[0].action,'甲写在方案背面')
  assert.throws(()=>scopedRewrite(base,{status:'ok',result:{shots:[]}},[{id:'A'}]),/保留原编号/)
})
test('同场母版跨组复用，不继承异场落幅',()=>{
  const shots=[{shot_id:'A',scene:'店内',start_state:'左甲右乙',end_state:'纸平铺'},{shot_id:'B',scene:'店内'},{shot_id:'C',scene:'街上',start_state:'推车'}]
  const ctx=sceneContext(shots,shots[1])
  assert.equal(ctx.master_pose,'左甲右乙')
  assert.equal(ctx.previous_end,'纸平铺')
  assert.equal(ctx.next_start,null)
})
test('开头仅靠纸面且尾问后空等时提示两处，允许无声动作',()=>{
  const p=[{beat_id:'B1',action:'一张银行卡',dialogue:[]},{beat_id:'B2',dialogue:[{text:'为什么？'}]},{beat_id:'B3',budget_ms:7000,dialogue:[]}]
  assert.equal(promoTiming(p).length,2)
  p[0].action='两人同时抢着付款'
  p[2].budget_ms=2000
  assert.deepEqual(promoTiming(p),[])
})

import {verifyFollowUp,changesSince} from '../src/director-review.ts'

test('E05 两组只完成一组时，复核声称完成仍退回同一工单',()=>{
  const before=['S1','S2'].map(shot_id=>({shot_id,action:'手持票根'}))
  const after=clone(before)
  const order={issue_id:'C8',operation:'content',target_ids:['S1','S2'],change:'两组均左手持票',acceptance:'前后持物一致'}
  function verify(){
    return verifyFollowUp({review_material:{shots:after,previous_changes:[order],review_stage:'verify',
      revision_diff:changesSince(before,after)}},{C8:{resolved:true,note:'完成'}})
  }
  after[0].action='左手持票'
  assert.match(verify().checks[0],/仍未修改 S2/)
  assert.equal(verify().edits[0].issue_id,'C8')
  after[1].action='左手持票'
  assert.deepEqual(verify().edits,[])
})
test('E04 预叙回接中误删指定现场声，不可用同文回放顶替',()=>{
  const before=['live','playback'].map((audio_source,i)=>({beat_id:'B'+i,
    dialogue:[{line_id:'L'+i,audio_source,text:'谁买的？',speaker_id:'甲'}]}))
  const beats=clone(before)
  beats[0].dialogue=[]
  const previous_changes=[{issue_id:'C7',target_ids:['B0','B1'],change:'保留 L0，保留 L1',acceptance:'回接用设备回放'}]
  const result=verifyFollowUp({review_material:{beats,review_stage:'verify',previous_changes,
    revision_diff:changesSince(before,beats)}},{C7:{resolved:true,note:'同文仍在'}})
  assert.equal(result.edits[0].issue_id,'C7')
  assert.match(result.checks[0],/L0 指定保留/)
})
