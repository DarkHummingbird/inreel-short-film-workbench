import {test} from 'node:test'
import assert from 'node:assert/strict'
import {applyStoryboardFields,storyboardFields} from '../src/storyboard-fields.ts'
import {protectStoryboardDialogue} from '../src/jobs.ts'
import {suggestGroups,dialogueWindows,sheetSchema,bindTransitions} from '../src/shot-timeline.ts'
import {productionSkill} from '../src/production-skills.ts'

test('第十八轮场景名，预叙独立，连续空间合并，给演员交接和尾声留整组',()=>{
  const scenes=['夜，老影院放映厅过道（预叙，取自今晚稍后的一刻）','夜，同一晚更早，放映室与相连的放映厅（正叙起点）',
    '夜，放映厅（接上一段）','夜，放映厅过道（接上一段）','夜，放映厅过道（接上一段）',
    '夜，放映厅过道（接上一段，回到开场那一刻并从其后接起）','夜，放映厅过道与银幕（接上一段，全片收尾）']
  const beats=[10,7,8,7,8,9,11].map((s,i)=>({scene:scenes[i],budget_ms:s*1000,beat_id:'b'+(i+1)}))
  const groups=suggestGroups(beats,null,30)
  assert.deepEqual(groups.map(s=>s.duration_ms),[10000,22000,28000])
  assert.deepEqual(groups.flatMap(s=>s.beat_ids),beats.map(b=>b.beat_id))
  const same=beats.map(b=>({...b,scene:'夜，会议室'}))
  assert.deepEqual(suggestGroups(same,null,45).map(g=>g.duration_ms),[32000,28000])
  assert.equal(suggestGroups(same.slice(0,3),null,45).length,1)
  assert.equal(suggestGroups(same.slice(0,3),null,15).length,2)
  const tail=[{...same[0],budget_ms:29000},{...same[1],budget_ms:3000}]
  assert.deepEqual(suggestGroups(tail,null,30).map(g=>g.duration_ms),[32000])
  assert.equal(suggestGroups([{...tail[0],budget_ms:43000},tail[1]],null,45).length,2)
  for(const scene of ['次日，会议室','清晨，会议室','夜，会议室（闪回）','夜，火车站']){
    assert.equal(suggestGroups([same[0],{...same[1],scene}]).length,2)
  }
})

const script={beats:[{beat_id:'b1',dialogue:[{line_id:'L1',text:'谁买的？'},{line_id:'L2',text:'你自己啊。'}]},
  {beat_id:'b2',dialogue:[]}]}
const raw={status:'ok',result:{shots:[
  {shot_id:'A',beat_ids:['b1'],scene:'影院',segments:[
    {transition:'起幅',description:'她问。',line_ids:['L1']},
    {transition:'切镜',description:'回答 L2。',end_s:5.6},
    {transition:'切镜',description:'听者一怔。',end_s:9}]},
  {shot_id:'B',beat_ids:['b2'],scene:'影院',segments:[{transition:'起幅',description:'空座。',end_s:5}]}
]}}
test('定位遗漏后只补数字，部分有效也保留，不允许重写整稿或改动现有切点',()=>{
  const f=storyboardFields(raw,script)!
  assert.deepEqual(f.input.groups.map(g=>g.shot_id),['A'])
  assert.deepEqual(f.input.targets.map(t=>t.field),['end_s','line_id'])
  assert.equal(f.input.targets[0].before,5.6)
  assert.throws(()=>applyStoryboardFields(f,{F1:2,F2:2,result:{shots:[]}}),/仅补交/)
  const partial=applyStoryboardFields(f,{F1:5.6,F2:2})
  const next=storyboardFields(partial,script)!
  assert.deepEqual(next.input.targets.map(t=>t.field),['end_s'])
  const done=applyStoryboardFields(next,{F1:3.2})
  assert.equal(storyboardFields(done,script),undefined)
  assert.deepEqual(done.result.shots[1],raw.result.shots[1])
  assert.equal(raw.result.shots[0].segments[0].end_s,undefined)
  const {response}=protectStoryboardDialogue(done,{approved_script:script},true)
  assert.equal(response.result.total_duration_ms,14000)
  assert.deepEqual(dialogueWindows(response.result.shots[0]),[
    {line_id:'L1',start:0,end:3.2},{line_id:'L2',start:3.2,end:5.6}])
  assert.equal(storyboardFields({...raw,result:{shots:raw.result.shots.slice(0,1)}},script),undefined)
})

test('兼容旧稿的末段省略，连续缺失切点不能凭猜测或拿别稿时间补写',()=>{
  const old=structuredClone(raw)
  const a=old.result.shots[0]
  a.duration_ms=9000
  delete a.segments[2].end_s
  delete a.segments[1].end_s
  const fix=storyboardFields(old,script)!
  assert.deepEqual(fix.input.targets.slice(0,2).map(t=>t.before),[9,9])
  const partial=applyStoryboardFields(fix,{F1:2,F2:1,F3:2})
  const left=storyboardFields(partial,script)!
  assert.equal(left.input.targets.length,1)
  assert.equal(left.input.targets[0].after,2)
  const done=applyStoryboardFields(left,{F1:5.6})
  assert.equal(storyboardFields(done,script),undefined)
  assert.match(protectStoryboardDialogue(done,{approved_script:script},true).response.result.shots[0].action,/\[5\.6-9s\]/)
})

test('已知的切镜和角色由程序填回，旧稿无标记时仍接受拍摄单决定',()=>{
  const shot={duration_ms:6000,action:'[0-3s] 起幅 甲在等 L2。\n[3-6s] 切镜 乙开口。（L2）',dialogue:[{line_id:'L2',speaker_id:'B'}]}
  const schema=sheetSchema(shot,{B:'乙'})
  assert.equal(schema.properties.shots.items.properties.transition,undefined)
  assert.equal(schema.properties.lines.items.properties.speaker,undefined)
  assert.deepEqual(bindTransitions({shots:[{},{}]},shot).shots.map(s=>s.transition),['起幅','切镜'])
  assert.deepEqual(dialogueWindows(shot),[{line_id:'L2',start:3,end:6}])
  const legacy=sheetSchema({...shot,action:shot.action.replace('切镜','')})
  assert.ok(legacy.properties.shots.items.required.includes('transition'))
  assert.ok(legacy.properties.lines.items.required.includes('speaker'))
  for(const goal of ['series_promotion','original_validation']){
    const skill=productionSkill('storyboard','storyboard',goal,60000,'happywan')!
    assert.doesNotMatch(skill.instruction,/每组 2–4 镜|省略 end_s|每组提供 duration_ms/)
    assert.match(skill.instruction,/末段 end_s/)
  }
})
