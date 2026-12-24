import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clone,fixture} from '../src/common.ts'
import {boardFeedback,validateStoryboard} from '../src/contracts.ts'
import {writerFaults,standaloneTitles,unknownDates} from '../src/writer-repair.ts'
import {retainReviewFindings} from '../src/text-review.ts'

test('首组连字符和 96 位编号可用，整稿一次返回顺序、时长、时间线与格式问题',()=>{
  const shots=clone(fixture.shots)
  const board={shots,total_duration_ms:shots.reduce((n,s)=>n+s.duration_ms,0)}
  shots[0].shot_id='S-'+'A'.repeat(94)
  validateStoryboard(board,fixture.script)
  shots[0].order=4
  shots[1].duration_ms=-100
  shots[1].shot_id=shots[0].shot_id+'Z'
  shots[2].action='[1-4s] 时间错误'
  shots[3].beat_ids=['bad']
  delete shots[4].purpose
  const problems=boardFeedback({status:'ok',result:board,issues:[]},{approved_script:fixture.script},true)
  for(const field of ['shots/0/order','shots/1/duration_ms','shots/1/shot_id','shots/2/action','shots/3/beat_ids','shots/4/purpose','total_duration_ms'])
    assert.ok(problems.some(p=>p.field===field),field)
  assert.equal(problems.find(p=>p.field==='shots/0/order').actual,4)
  assert.equal(problems.find(p=>p.field==='shots/1/duration_ms').actual,-100)
  assert.equal(problems.some(p=>p.field==='shots/0/shot_id'),false)
})

test('完整复审不能用一致覆盖初审已取证的冲突，不保留无法核验的状态',()=>{
  const path='/concepts/0/hook'
  const issue={severity:'review',category:'production',evidence:[{source:'target',path}],message:'责任方向写反'}
  const initial={status:'ok',coverage:{production:'missing'},missing:['缺少证据'],issues:[issue],fact_checks:[{path,verdict:'conflict'}]}
  const repeat={status:'ok',coverage:{production:'checked'},missing:[],issues:[],fact_checks:[{path,verdict:'consistent'}]}
  const r=retainReviewFindings(initial,repeat)
  assert.deepEqual(r.issues,[issue])
  assert.deepEqual(r.fact_checks,initial.fact_checks)
  assert.deepEqual(r.missing,[])
  assert.equal(retainReviewFindings(initial,r).issues.length,1)
})

test('日期限制识别只报月份、保留原作已有日期并允许等价写法',()=>{
  const text='第一年三月，第二年九月，第三年六月。'
  const beat={beat_id:'B07',dialogue:[{line_id:'L07',text}]}
  const input={brief:{premise:'不加新事件、新人物或新证据。她错过三次。'}}
  assert.equal(writerFaults(input,[beat])[0].offending,'三月、九月、六月')
  assert.deepEqual(unknownDates('9月1日，11月8日。','九月，九月一号，1月8日，三个月，月光'),['1月8日'])
  assert.deepEqual(unknownDates('三月开学','3月1日'),['3月1日'])
  assert.equal(writerFaults({brief:{premise:'不新增角色'}},[beat]).length,0)
})

test('末问后允许有效留白和片名叠画，独立标题与类型卡一起退回，尊重指定尾卡',()=>{
  const beats=['她合上盒子，手仍在颤抖。片名叠在手上。','画面全黑，出现片名《散伙面》。','片名下方出现一行小字：都市婚姻轻喜剧。'].map((action,i)=>({beat_id:'B'+i,action,dialogue:[]}))
  assert.deepEqual(standaloneTitles({brief:{}},beats),['B1','B2'])
  assert.deepEqual(standaloneTitles({brief:{ending_constraint:'要求独立片名尾卡'}},beats),[])
})

import {reviewReport,indexReviewEvidence} from '../src/text-review.ts'
test('创意时间核对读取原始需求及独立限制，缺失的月份不因声明拟写而放行',()=>{
  const input={target_key:'trial',review_type:'creative',contract:{state:'checked'},rules:[{id:'baseline'}],
    documents:{brief:{goal:'series_promotion',raw:'两次开学，第一次九月一日。',ending_constraint:'禁止新增月份。'},
      target:{concepts:[{hook:'第一次9月，第二次三月。',alternate_hook:'第一次九月一号。'}]}}}
  const {fact_targets,fact_passages}=indexReviewEvidence(input).input
  const report=reviewReport(input,{status:'ok',result:{target_key:'trial',
    coverage:{production:'checked',compliance:'checked'},fact_checks:fact_targets.map(target_id=>({
      target_id,source_id:fact_passages[0].source_id,finding:'开学时间是拟写细节',verdict:'consistent'}))},issues:[],missing:[]},true,true)
  assert.equal(report.issues.length,1)
  assert.match(report.issues[0].message,/三月/)
  assert.equal(report.issues[0].evidence[1].path,'/ending_constraint')
})
