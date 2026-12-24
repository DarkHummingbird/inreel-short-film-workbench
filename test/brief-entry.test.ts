import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createProject,openStore} from '../src/store.ts'
import {apply} from '../src/workflow.ts'
import {queue,worker} from '../src/jobs.ts'

test('特殊要求不能单独代替故事，备注和剧本能同时到达制片和创意',()=>{
  const p=createProject('上传与说明','op_lin')
  const requirements='必须保留红绳。结尾不能公开寄件人。'
  assert.throws(()=>apply(p,'op_lin','brief.submit',{data:{requirements}}),/想法/)
  const ref='script@v1',text='小琴捡起信封，找到了红绳。'
  p.assets[ref]={ref,kind:'script',text}
  const data={raw:'从信封切入',source_ref:ref,requirements}
  const draft=apply(p,'op_lin','brief.save',{data})
  const brief=apply(p,'op_lin','brief.submit',{data:draft.data})
  assert.equal(brief.data.raw,data.raw)
  assert.equal(brief.data.requirements,requirements)
  const prep=queue(p,'dir_zhou',{task:'producer',use_submitted_brief:true})
  assert.ok(prep.plan.input.raw_brief.includes(requirements))
  assert.equal(prep.plan.input.source_script,text)
  assert.equal(prep.plan.input.project_settings.theme,'AUTO')
  assert.equal(prep.plan.input.project_settings.target_duration_ms,90000)
  assert.deepEqual(prep.plan.input.project_settings.target_languages,['zh-CN'])
  apply(p,'dir_zhou','characters',{data:[{character_id:'qin',name:'小琴',description:'女裁缝',goal:'寻找信件'}]})
  const creative=queue(p,'dir_zhou',{task:'creative'}).plan.input
  for(const t of [text,data.raw,requirements])assert.ok(creative.brief.premise.includes(t))
  assert.ok(creative.fact_table.required.some(t=>t.includes('红绳')))
})
for(const personal of [true,false])test('自动创作保留选择权 '+(personal?'个人':'团队'),async t=>{
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('创意交接','op_lin',personal?{director:'op_lin'}:{})
  const brief=apply(p,'op_lin','brief.submit',{data:{raw:'《末班车之后》阿哲和小林在车站分别。'}})
  p.brief_dispatch={brief_ref:brief.ref,status:'running',offer_concepts:true,jobs:{},step:'director'}
  store.save(p)
  await worker(store,undefined,async()=>{throw Error('禁止外部请求')}).startBriefDispatch(p.id)
  const q=store.get(p.id)
  assert.equal(q.brief_dispatch?.status,'completed',q.brief_dispatch?.error)
  assert.equal(q.artifacts[q.current.concept].status,personal?'pending_review':'draft')
  assert.equal(q.active['1'],undefined)
  assert.deepEqual(Object.keys(q.assets),[])
})
