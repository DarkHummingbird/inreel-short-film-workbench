import {test} from 'node:test'
import assert from 'node:assert/strict'
import {audienceInput,validateView,validateQuality} from '../src/promo-audience.ts'
import {firstViewing,ratings} from './promo-fixtures.ts'
const beat={beat_id:'B02',budget_ms:4000,action:'周砚把卡推回。',sound:'碗响',reveal:'隐藏动机',
  dialogue:[{line_id:'L1',speaker_id:'private_id',text:'这债我不认！'}],audience_arc:{dramatic_function:'隐藏意图'}}
const input=audienceInput({brief:'秘密',previous_changes:['秘密'],beats:[beat,{...beat,beat_id:'B03'}]})
const risk={id:'B02',cue:'这债我不认！',reading:'他拒绝担债，还是在质疑协议？'}
test('首次观看只传声画和编号，使用稳定的匿名声部，分镜包含起落幅',()=>{
  assert.doesNotMatch(JSON.stringify(input),/秘密|隐藏|private_id/)
  assert.equal(input.rows[1].start_ms,4000)
  assert.equal(input.rows[1].dialogue[0].voice,1)
  const shots=audienceInput({shots:[{shot_id:'G1',duration_ms:8000,start_state:'卡在桌上',end_state:'卡在手中',purpose:'秘密'}]})
  assert.equal(shots.rows[0].end_state,'卡在手中')
  assert.doesNotMatch(JSON.stringify(shots),/秘密/)
})
test('不能用梗概、未出现的动作或错误编号代替观看依据',()=>{
  for(const item of [{...risk,cue:'隐藏动机'},{...risk,id:'B04'},{...risk,cue:'这是反话'}])
    assert.throws(()=>validateView(input,{...firstViewing,risks:[item]}))
})
test('七项完整，观看疑问逐条回应，导演退改与操作一致',()=>{
  const material={beats:[beat],first_view:validateView(input,{...firstViewing,risks:[risk]})}
  const result=ratings('B02',true)
  const edits=[{id:'B02',change:'明确谁还债'}]
  assert.throws(()=>validateQuality(material,result,edits))
  const reply={...result,risk_responses:[{id:'B02',decision:'revise',reason:'看不出他愿意承担'}]}
  validateQuality(material,reply,edits)
  assert.throws(()=>validateQuality(material,reply,[]))
  assert.throws(()=>validateQuality(material,reply,[{...edits[0],operation:'upstream'}]))
  assert.throws(()=>validateQuality(material,{...reply,quality:{opening:result.quality.opening}},edits))
  validateQuality(material,{...ratings('B02'),risk_responses:[{id:'B02',decision:'keep',reason:'拒绝的就是眼前的协议'}]},[])
})

import {apply,put} from '../src/workflow.ts'
import {createProject} from '../src/store.ts'
import {queue} from '../src/jobs.ts'
import {clone,fixture} from '../src/common.ts'
import {contracts} from '../src/contracts.ts'

test('同一份需求从草稿到提交不默认采用未审核分析，保留策略与段落意图，更换原作后隔离',()=>{
  const p=createProject('宣推','op_lin'),actor='dir_zhou'
  const data={goal:'series_promotion',raw:'末班车之后',theme:'BG',target_languages:['zh-CN']}
  apply(p,'op_lin','brief.save',{data})
  const pre=queue(p,actor,{task:'producer'})
  const analysis={core_promise:'留下',difference:'车票',audience:'旅客',emotional_path:'期待',watch_reason:'去留',withhold:'结果',highlights:[{quote:data.raw,purpose:'悬念'}]}
  Object.assign(p.jobs[pre.id],{state:'succeeded',result:{response:{result:{promotion_analysis:analysis}}}})
  const brief=apply(p,'op_lin','brief.submit',{data})
  put(p,actor,'characters',clone(fixture.script.characters),brief.ref)
  assert.deepEqual(queue(p,actor,{task:'creative'}).plan.input.promotion_analysis,undefined)
  const ideas=clone(contracts.creative.examples[0].output.result)
  const strategy={angle:'告别',viewer_expectation:'错过',reveal_order:'先给车票',emotional_turn:'重逢',next_question:'谁留下'}
  ideas.concepts[0].strategy=strategy
  ideas.concepts[0].character_goals=fixture.script.characters.map(({character_id,goal})=>({character_id,goal}))
  const idea=put(p,actor,'concept',ideas,brief.ref)
  p.active['1']='check1@v1'
  p.confirmations[p.active['1']]={ref:p.active['1'],artifact_ref:idea.ref,candidate:ideas.concepts[0].concept_key}
  const writer=queue(p,actor,{task:'writer'}).plan.input
  assert.deepEqual(writer.selected_concept.strategy,strategy)
  assert.deepEqual(writer.promotion_analysis,undefined)
  const draft=clone(fixture.script)
  const arc={dramatic_function:'告别',audience_question:'谁走',emotional_shift:'紧张',transition_intent:'看车票'}
  draft.beats[0].audience_arc=arc
  const script=put(p,actor,'script',draft,p.active['1'])
  p.active['2']='check2@v1'
  p.confirmations[p.active['2']]={ref:p.active['2'],artifact_ref:script.ref}
  const board=queue(p,actor,{task:'storyboard'}).plan.input
  assert.deepEqual(board.approved_script.beats[0].audience_arc,arc)
  assert.deepEqual(board.promotion_analysis,undefined)
  const next=apply(p,'op_lin','brief.submit',{data:{...data,raw:'另一部剧'}})
  put(p,actor,'characters',clone(fixture.script.characters),next.ref)
  assert.equal(queue(p,actor,{task:'creative'}).plan.input.promotion_analysis,undefined)
})

import {resolveDirectorIds} from '../src/promo-audience.ts'
test('前三秒与引用仅取本行已提供的可见证据',()=>{
  assert.deepEqual(input.opening_ids,['B02'])
  const read=(cue:string)=>validateView(input,{...firstViewing,risks:[{...risk,cue}]})
  assert.equal(read('B02.1').risks[0].cue,beat.action)
  assert.throws(()=>read('B03.1'))
})
test('导演台词编号只映射唯一所属段，保留原裁定',()=>{
  const result={revision_ids:['L1'],edit_plan:[{target_ids:['L1']}],quality:{opening:{id:'L1'}},
    risk_responses:[{id:'B03',decision:'keep'},{id:'L1',decision:'revise'}]}
  resolveDirectorIds({beats:[beat,{beat_id:'B03'}],first_view:{risks:[risk,{id:'B03'}]}},result)
  assert.deepEqual(result.revision_ids,['B02'])
  assert.deepEqual(result.edit_plan[0].target_ids,['B02'])
  assert.equal(result.quality.opening.id,'B02')
  assert.deepEqual(result.risk_responses.map(r=>r.decision),['revise','keep'])
  const ambiguous={revision_ids:['L1']}
  resolveDirectorIds({beats:[beat,{...beat,beat_id:'B03'}]},ambiguous)
  assert.deepEqual(ambiguous.revision_ids,['L1'])
})

test('单个证据键还原真实段号与原句，错误引用不会默认为通过',()=>{
  const read=(cue:string)=>validateView(input,{...firstViewing,risks:[{cue,reading:'此时为何改变主意？'}]})
  assert.deepEqual(read('B03.1').risks[0],{id:'B03',cue:beat.action,reading:'此时为何改变主意？'})
  assert.throws(()=>read('B09.1'),/引用编号不存在.*B03.1/)
  assert.throws(()=>read('自造一句话'))
})

test('无编号引文仅接受唯一原句，同次补正列全无效引用',()=>{
  const visible=audienceInput({beats:[beat,{...beat,beat_id:'B03',action:'她拿起车票。'}]})
  const read=(...cues:string[])=>validateView(visible,{...firstViewing,risks:cues.map(cue=>({cue,reading:'为何换票？'}))})
  assert.equal(read('她拿起车票。').risks[0].id,'B03')
  assert.throws(()=>read('这债我不认！','B03.999'),/第1条风险.*第2条风险/)
})
test('同段多条风险按原序绑定，不补猜缺少的判断',()=>{
  const material={beats:[beat],first_view:{risks:[risk,risk]}}
  const answers=[{decision:'keep',reason:'听清了'},{decision:'revise',reason:'动作不明确'}]
  const short={risk_responses:structuredClone(answers.slice(0,1))}
  resolveDirectorIds(material,short)
  assert.equal(short.risk_responses[0].id,undefined)
  resolveDirectorIds(material,{risk_responses:answers,dispatch:[]})
  assert.deepEqual(answers.map(a=>a.id),['B02','B02'])
  assert.deepEqual(answers.map(a=>a.decision),['keep','revise'])
})
