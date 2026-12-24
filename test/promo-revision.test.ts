import {test} from 'node:test'
import assert from 'node:assert/strict'
import {directorEdits} from '../src/promo-revision.ts'
import {scopedRewrite} from '../src/promo-continuity.ts'
import {indexReviewEvidence} from '../src/text-review.ts'
const beats=['B12','B13','B14','B15','B16'].map((beat_id,i)=>({beat_id,budget_ms:3000,action:'动作'+i,dialogue:[]}))
const base={result:{beats}}
const order=(operation:string,target_ids:string[],change:string)=>directorEdits({beats},{
  revision_ids:[target_ids[0]],actions:[change],edit_plan:[{operation,target_ids}]})
const rewrite=(rows:any[],changes:any)=>scopedRewrite(base,{status:'ok',result:{beats:rows}},changes).result.beats
test('删除 B15 并重排预算，保留范围外原稿与首段长镜',()=>{
  const changes=order('structure',['B14','B15','B16'],'删除 B15 并把预算给 B14')
  const rows=structuredClone(beats)
  rows.splice(3,1);rows[2].budget_ms=6000;rows[0].action='越界'
  const result=rewrite(rows,changes)
  assert.deepEqual(result.map(b=>b.beat_id),['B12','B13','B14','B16'])
  assert.equal(result[0].action,beats[0].action)
  rows[2].budget_ms=5000
  assert.equal(rewrite(rows,changes)[2].budget_ms,5000)
})
test('退改主编号错误、操作重叠、删段未指定承接段应拒绝',()=>{
  assert.throws(()=>order('content',['B16'],'B12 强化对白'))
  assert.throws(()=>order('structure',['B15'],'删除 B15'))
  assert.throws(()=>order('timing',['B14','B14'],'调时'))
  assert.throws(()=>order('structure',['B12','B14'],'重组'))
  assert.throws(()=>order('content',['B14'],'删除B14'))
})
test('重排、调时与新增段不影响其他区域',()=>{
  const rows=structuredClone(beats)
  rows[0].budget_ms=4500;rows[1].budget_ms=1500;rows[0].action='改写'
  const timed=rewrite(rows,order('timing',['B12','B13'],'调整两段时长'))
  assert.equal(timed[0].action,beats[0].action)
  assert.equal(timed[0].budget_ms,4500)
  const moved=rewrite([beats[1],beats[0],...beats.slice(2)],order('narrative',['B12','B13'],'先交代代价'))
  assert.equal(moved[0].beat_id,'B13')
  rows[0].budget_ms=1500
  rows.splice(1,0,{...beats[0],beat_id:'B17',budget_ms:1500})
  assert.equal(rewrite(rows,order('structure',['B12'],'拆分'))[1].beat_id,'B17')
})
test('约定对白纳入逐句事实核对',()=>{
  const {input,evidence}=indexReviewEvidence({review_type:'script',documents:{brief:{goal:'series_promotion',premise:'一人拿走全部钱。'},target:{beats:[{dialogue:[{text:'当初说一人一半。'}]}]}}})
  assert.equal(evidence.get(input.fact_targets[0])?.path,'/beats/0/dialogue/0/text')
})

import {dashscope,dashscopeConfig} from '../src/dashscope.ts'
import {arbitrationPrompt} from '../src/review-arbitration.ts'
import {standaloneTitles} from '../src/writer-repair.ts'
import {reviewReport} from '../src/text-review.ts'

test('裁决独立提示与缺关键词的 JSON 请求均满足百炼格式',async()=>{
  const adapter=dashscope({...dashscopeConfig(),textStream:false},()=>{},async(_,opts)=>{
    const request=JSON.parse(String(opts.body))
    assert.equal(request.response_format.type,'json_object')
    assert.match(request.messages[0].content,/\bJSON\b/i)
    return Response.json({id:'test',choices:[{message:{content:'{"decisions":[]}'}}]})
  })
  assert.match(arbitrationPrompt(),/\bJSON\b/i)
  for(const prompt of [arbitrationPrompt(),'请逐项裁决'])await adapter.json(prompt,{task:'review_arbitration'})
})
test('黑场与片尾组合写法不可独占时长，剧情落幅可叠名',()=>{
  const input={brief:{premise:'打烊后'}}
  const end={beat_id:'B11',scene:'黑场/片尾',action:'画面渐暗，浮现剧名《散伙面》及宣传语。',dialogue:[]}
  assert.deepEqual(standaloneTitles(input,[end]),['B11'])
  assert.deepEqual(standaloneTitles(input,[{...end,scene:'店里',action:'两只碗并拢，浮现剧名。'}]),[])
})
test('发言人错配时只向审核方补证，不采信误判',()=>{
  const input={review_type:'script',target_key:'sample',contract:{state:'checked'},rules:[{id:'test'}],
    documents:{brief:{goal:'series_promotion',premise:'周砚提出自己还债。'},target:{beats:[{dialogue:[{speaker_id:'zhou',text:'我来还。'}]}]}}}
  const {fact_targets,fact_passages}=indexReviewEvidence(input).input
  const report=(speaker_id:string)=>reviewReport(input,{status:'ok',result:{target_key:'sample',coverage:{production:'checked',compliance:'checked'},
    fact_checks:[{speaker_id,target_id:fact_targets[0],source_id:fact_passages[0].source_id,verdict:'consistent',finding:'周砚愿意还债。'}]},issues:[],missing:[]},true,true)
  assert.match(report('shen').fact_errors[0].reason,/zhou/)
  assert.equal(report('zhou').coverage.production,'checked')
})

import {resolveDirectorIds} from '../src/promo-audience.ts'
test('导演多段调时与结构调整按已有范围归序，缺项和越界仍拒绝',()=>{
  function edit(operation:string,targets:string[]){
    const r={revision_ids:['B15'],actions:['调整段内节奏'],edit_plan:[{operation,target_ids:targets}]}
    resolveDirectorIds({beats},r)
    return directorEdits({beats},r)[0]
  }
  assert.deepEqual(edit('timing',['B14','B15']).target_ids,['B15','B14'])
  assert.equal(edit('structure',['B14','B15']).id,'B14')
  assert.throws(()=>edit('timing',['B14','B16']),/未匹配目标/)
  assert.throws(()=>edit('timing',['B15','B99']),/不存在的编号 B99/)
  assert.throws(()=>edit('structure',['B15','B13']),/连续范围/)
})
