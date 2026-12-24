import test from 'node:test'
import assert from 'node:assert/strict'
import {passages,sourceQuote} from '../src/fact-evidence.ts'
import {locate,evidenceIndex,narrativeQuote} from '../src/evidence-index.ts'
import {storyConstraints} from '../src/story-constraints.ts'
import {requiredFacts} from '../src/review-coverage.ts'
import {apply} from '../src/workflow.ts'
import {sample,actor,op} from './task-fixture.ts'
import {previewJob,queue} from '../src/jobs.ts'

test('E02 跨段排版只用于定位，返回 UTF-16 原句和段落偏移',()=>{
  const raw='🌱  车票，\r\n  在谁手里？'
  const hit=locate(raw,'车票,在谁手里?')!
  assert.equal(hit.start,4)
  assert.equal(hit.end,raw.length)
  assert.equal(hit.quote,raw.slice(hit.start,hit.end))
  for(const part of passages('X',raw))assert.equal(part.text,raw.slice(part.start,part.end))
  assert.equal(sourceQuote(raw,'车票，在谁手里。'),null)
  for(const q of ['20元','20.50元'])assert.equal(sourceQuote('共120元和120.50元',q),null)
})
test('E04 重复原句需选段，角色疑问和误会不作叙事事实',()=>{
  const text='小林：他死了吗？\n她误以为他死了。\n等车。\n等车。'
  assert.equal(sourceQuote(text,'等车。'),null)
  assert.equal(sourceQuote(passages('E',text)[3].text,'等车。'),'等车。')
  const {p,brief}=sample(text)
  const index=evidenceIndex(p,brief)
  assert.equal(index.fragments[0].speaker,'小林')
  assert.equal(narrativeQuote(index,'他死了'),null)
  assert.equal(narrativeQuote(index,'等车。'),null)
  assert.deepEqual(storyConstraints('小林：椅背放下了吗？'),[])
  assert.deepEqual(requiredFacts({raw:'小林：必须保留车票吗？'},{normalized_brief:{must_keep:['车票']}}),[])
})
test('E02 附件替换改变依赖，原句仍绑定提交版本',()=>{
  const {p,brief}=sample('故事',{},'原句')
  const old=evidenceIndex(p,brief)
  const preview=previewJob(p,actor,{task:'producer'})
  p.assets[brief.data.source_ref].text='替换'
  assert.notEqual(old.digest,evidenceIndex(p,brief).digest)
  assert.equal(old.fragments.find(x=>x.field==='source_script')?.quote,'原句')
  assert.throws(()=>queue(p,actor,{task:'producer',preview_token:preview.preview_token}),/附件|变化/)
})
test('E05 冲突直接指向两条原文，保留草稿，运营修正后才可提交',()=>{
  const {p}=sample()
  const data={raw:'末班车',must_keep:['必须保留票根交接'],requirements:'改编时删除票根交接'}
  apply(p,op,'brief.save',{data})
  assert.throws(()=>apply(p,op,'brief.submit',{data}),/运营.*票根交接.*删除票根交接/)
  assert.ok(apply(p,op,'brief.submit',{data:{...data,requirements:'补充车站远景'}}))
})
test('E04/E05 分镜所用确认和台词可按当次依赖重建，再次确认不覆盖原索引',()=>{
  const {p,brief,script,approve}=sample()
  const plan=queue(p,actor,{task:'storyboard'}).plan
  const stamp=plan.input_snapshot.evidence
  const index=evidenceIndex(p,brief,stamp.approved)
  assert.equal(index.digest,stamp.digest)
  assert.equal(index.decisions[0].artifact,script.ref)
  assert.equal(index.decisions[0].events[0].action,script.data.beats[0].action)
  approve()
  assert.equal(evidenceIndex(p,brief,stamp.approved).digest,stamp.digest)
  assert.notEqual(evidenceIndex(p,brief,{check2:p.active[2]}).digest,stamp.digest)
})
test('E05 明确要求保留，角色台词、否定和猜测不触发删除冲突',()=>{
  const {p}=sample()
  const raw='小林：删除票根交接。她以为要删除票根交接。不要删除票根交接。'
  assert.ok(apply(p,op,'brief.submit',{data:{raw,must_keep:['票根交接']}}))
  assert.deepEqual(requiredFacts({raw:'要求：必须保留车票。'},{normalized_brief:{must_keep:'错误格式'}}),['要求：必须保留车票'])
})
test('E04 多个字段都有同一引文，角色问句和重复段落不能靠另一个字段消歧',()=>{
  for(const raw of ['小林：交出车票？','交出车票。交出车票。']){
    const {p,brief}=sample(raw,{},'交出车票。')
    assert.equal(narrativeQuote(evidenceIndex(p,brief),'交出车票'),null)
  }
})
