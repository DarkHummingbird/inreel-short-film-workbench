import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clone,fixture} from '../src/common.ts'
import {contracts,schema,storyboardIssues,validateScript} from '../src/contracts.ts'
import {directorBatch,directorSchema} from '../src/director-handoff.ts'
import {ratings} from './promo-fixtures.ts'
import {audienceInput,validateQuality} from '../src/promo-audience.ts'
import {directorEdits} from '../src/promo-revision.ts'
import {promotionSchema} from '../src/promotion-contract.ts'
import {protectStoryboardDialogue} from '../src/jobs.ts'
import {indexReviewEvidence,reviewReport} from '../src/text-review.ts'
import {tickets} from '../src/review-policy.ts'
import {writerStructureIssues} from '../src/writer-repair.ts'

const base=contracts.director.outputSchema
const beats=[7,6,5,8,10,8,6,4,6].map((n,i)=>({beat_id:'B'+(i+1),budget_ms:n*1000,dialogue:[]}))
const original={id:'B8',operation:'content',target_ids:['B8','B9'],change:'限制画面可见范围',acceptance:'空座位不入画'}
const material={automatic_revision:true,beats,previous_changes:[original]}
const input={next_checkpoint:2,review_material:material,artifact_refs:[],target_language:null}
const reply=(result:any)=>({status:'ok',issues:[],result:{deliverable:'复核',...result}})

test('第十三轮复核仅核销 B8 与 B9，不派发 B4 和 B5 的一秒调动',()=>{
  const first=directorSchema(base,{...material,previous_changes:[]}).properties.result.anyOf[0]
  assert.ok(first.properties.quality.properties.pace)
  assert.doesNotMatch(JSON.stringify(first.properties.changes),/timing|pace|allow_more|remove_line_ids/)
  const follow=directorSchema(base,material).properties.result.anyOf[0]
  assert.deepEqual(follow.required,['deliverable','checks'])
  assert.deepEqual(follow.properties.checks.required,['C1'])
  const batch=directorBatch(base,input)
  const changes=[{operation:'timing',target_ids:['B5'],change:'增加一秒表演',acceptance:'交票后保留反应',pace:{direction:'extend',preferred_seconds:11}},
    {operation:'timing',target_ids:['B4'],change:'收紧一秒',acceptance:'保留三句',pace:{direction:'shorten',preferred_seconds:7}}]
  const firstMaterial={automatic_revision:true,beats,first_view:{risks:[]}}
  const reading=ratings('B5')
  reading.quality.pace.decision='revise'
  const full=directorBatch(base,{...input,review_material:firstMaterial}).read(reply({...reading,changes}))
  assert.deepEqual(full.result.revision_ids,[])
  assert.match(full.result.deliverable,/仅供人工参考/)
  validateQuality(firstMaterial,full.result,[])
  assert.equal(reading.quality.pace.decision,'revise')
  const answer=batch.read(reply({changes}))
  schema('director','output',answer)
  assert.match(answer.result.human_decision,/B8、B9.*待人确认/)
  assert.deepEqual(directorEdits(material,answer.result),[])
  assert.deepEqual(beats.slice(3,5).map(b=>b.budget_ms),[8000,10000])
  const C1={resolved:true,note:'只取银幕，座位不入画'}
  for(const checks of [{},{C1,C2:C1},{C1:{resolved:true,note:' '}}])
    assert.throws(()=>batch.read(reply({checks})),/审稿字段错误/)
  const checked=batch.read(reply({checks:{C1}})).result
  assert.deepEqual(checked.revision_ids,[])
  assert.match(checked.actions[0],/B8、B9.*已落实/)
  assert.throws(()=>batch.read(reply({checks:{C1},changes})),/审稿字段错误/)
})

test('剧本不填估时也能交付，首读只取开场，保留声音与来源检查',()=>{
  const script=clone(fixture.script)
  const row=promotionSchema(contracts.writer.outputSchema,'promotion-writer',{}).properties.result.anyOf[0].properties.beats.items
  assert.ok(!row.required.includes('budget_ms'))
  for(const beat of script.beats){
    delete beat.budget_ms
    Object.assign(beat,{sound:'脚步',reveal:'来迟',source_event:'原文',audience_arc:{dramatic_function:'冲突',audience_question:'走吗',emotional_shift:'不舍',transition_intent:'告别'}})
    for(const line of beat.dialogue)line.audio_source='live'
  }
  validateScript(script,script.characters,60000)
  assert.deepEqual(writerStructureIssues({brief:{target_duration_ms:60000}},script.beats),[])
  const visible=audienceInput(script)
  assert.deepEqual(visible.opening_ids,[script.beats[0].beat_id])
  assert.ok(visible.rows.every(row=>!Object.hasOwn(row,'start_ms')))
  script.beats[0].sound=''
  assert.throws(()=>validateScript(script),/声音/)
})

test('分镜按表演排成 23、18、21 秒可超过 60 秒参考值，仍拒绝镜数超限、时间断裂及遗漏无声段落',()=>{
  const script={characters:fixture.script.characters,beats}
  const shots=[23,18,21].map((seconds,i)=>({...clone(fixture.shots[0]),shot_id:'SG'+i,
    beat_ids:beats.slice(3*i,3*i+3).map(b=>b.beat_id),duration_ms:seconds*1000,dialogue:[],
    start_state:'宋宁手握车票。',segments:[{description:'她看向门外。',end_s:5},{transition:'切镜',description:'对方望向她。'}]}))
  const {response:{result}}=protectStoryboardDialogue(reply({shots}),{approved_script:script},true)
  assert.equal(result.total_duration_ms,62000)
  assert.deepEqual(storyboardIssues(result,script,6,true),[])
  assert.ok(storyboardIssues(result,script,5,true).some(e=>e.expected.includes('上限')))
  result.shots[0].action=result.shots[0].action.replace('[5-','[6-')
  result.shots[1].beat_ids.pop()
  const errors=storyboardIssues(result,script,6,true)
  assert.ok(errors.some(e=>e.expected.includes('连续')))
  assert.ok(errors.some(e=>e.expected.includes('遗漏')))
})

test('P3 即使误标 review 也只提醒，已验证的冲突和合规仍阻断',()=>{
  const request={target_key:'demo',review_type:'script',documents:{target:{beats:[{action:'交票'}]}},
    rules:[{id:'baseline'}],contract:{state:'checked'}}
  const key=[...indexReviewEvidence(request).evidence].find(([,v])=>v.source==='target')![0]
  const item={category:'production',severity:'review',priority:'P3',message:'表演可略松',impact:'节奏',suggestion:'留出反应',rule_ids:[],evidence:[{evidence_id:key}]}
  const report=reviewReport(request,{status:'ok',result:{target_key:'demo',coverage:{production:'checked',compliance:'checked'}},
    issues:[item,{...item,priority:'P1',message:'交票人写反'},{...item,category:'compliance',rule_ids:['baseline']}],missing:[]},true)
  assert.deepEqual(tickets(report.issues,'writer').map(t=>t.priority),['P3','P1','P0'])
})
