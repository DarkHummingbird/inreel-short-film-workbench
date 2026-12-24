import assert from 'node:assert/strict'
import { test } from 'node:test'
import { protectStoryboardDialogue } from '../src/jobs.ts'

test('分镜 Agent 不能改写已确认对白', () => {
  const source = { line_id: 'L01', speaker_id: 'person_1', text: '我以为你早扔了。' }
  const input = { approved_script: { beats: [{ beat_id: 'B01', dialogue: [source] }] } }
  const response = { status: 'ok', issues: [], result: {
    total_duration_ms: 3000,
    shots: [{ shot_id: 'S01', beat_ids: ['B01'], dialogue: [{ ...source, speaker_id: 'person_2', text: '改成别的台词。' }] }],
  } }
  const protectedResult = protectStoryboardDialogue(response, input)
  assert.deepEqual(protectedResult.response.result.shots[0].dialogue[0], source)
  assert.equal(protectedResult.changes.length, 1)
  assert.equal(response.result.shots[0].dialogue[0].text, '改成别的台词。')
})

test('回放台词在分镜交付时恢复已确认的声音来源', () => {
  const source = { line_id:'L1', speaker_id:'C1', text:'解除警报。', audio_source:'playback' }
  const input = {approved_script:{beats:[{beat_id:'B1',dialogue:[source]}]}}
  const response = {result:{shots:[{shot_id:'S2',beat_ids:['B1'],dialogue:[{...source,audio_source:'live'}]}]}}
  const checked = protectStoryboardDialogue(response,input)
  assert.equal(checked.response.result.shots[0].dialogue[0].audio_source,'playback')
  assert.equal(checked.changes.length,1)
})

import {compileSegments,groupedSchema} from '../src/promo-continuity.ts'
import {contracts,validateStoryboard} from '../src/contracts.ts'
import {fixture} from '../src/common.ts'
import Ajv from 'ajv/dist/2020.js'

test('HappyWan 分镜只交一套切点，程序推算组长、实际时长，回填对白、场景及排序',()=>{
  const script=structuredClone(fixture.script)
  const shots=fixture.shots.map((s,i)=>{
    if(i>0)script.beats[i].budget_ms=s.duration_ms+2000
    const {order,dialogue,duration_ms,scene_group_id,action,...rest}=s
    return {...rest,...(i===0?{scene_group_id:'station'}:{}),
      segments:[{description:action,transition:'起幅',line_ids:dialogue.map(l=>l.line_id),end_s:2.5},
        {transition:'切镜',description:'听者的反应。',line_ids:[],end_s:duration_ms/1000}]}
  })
  const raw={status:'ok',result:{shots}}
  const schema=groupedSchema(contracts.storyboard.outputSchema)
  const validate=new Ajv({strict:false}).compile(schema)
  assert.ok(validate(raw),JSON.stringify(validate.errors))
  for(const i of [0,1])for(const key of ['end_s','transition','line_ids']){
    const invalid=structuredClone(raw)
    delete invalid.result.shots[0].segments[i][key]
    assert.equal(validate(invalid),false)
  }
  for(const ms of [undefined,1000,2200,46000]){
    const invalid=structuredClone(raw)
    invalid.result.shots[0].segments[1].end_s=ms==null?undefined:ms/1000
    assert.throws(()=>protectStoryboardDialogue(invalid,{approved_script:script},true),/组尾|组长/)
  }
  assert.equal(validate({status:'needs_input',result:null}),false)
  const {response,changes}=protectStoryboardDialogue(raw,{approved_script:script},true)
  assert.deepEqual(response.issues,[])
  assert.deepEqual(changes,[])
  assert.equal(response.result.total_duration_ms,36000)
  assert.equal(response.result.shots[1].order,2)
  assert.equal(response.result.shots[1].scene_group_id,'station')
  assert.match(response.result.shots[1].action,/\[2\.5-7s\] 切镜/)
  assert.deepEqual(response.result.shots[1].dialogue,script.beats[1].dialogue)
  assert.ok(contracts.storyboard.output(response))
  validateStoryboard(response.result,script)
  assert.ok(!Object.hasOwn(raw.result.shots[0],'order'))
  assert.throws(()=>compileSegments([{end_s:18,description:'拉扯停止。'}],26000,'SG3'),/承接声画/)
  assert.throws(()=>compileSegments([{end_s:1,description:'问',line_ids:['L1']},
    {transition:'延续',description:'答',line_ids:['L1']}],5000,'SG2'),/未重复/)
})
