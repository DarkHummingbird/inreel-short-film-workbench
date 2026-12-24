import {test} from 'node:test'
import assert from 'node:assert/strict'
import {arbitrationPrompt} from '../src/review-arbitration.ts'
import {skillCatalog} from '../src/skill-catalog.ts'

test('项目实际注入的审核、导演、分镜和拍摄单方法使用同一套交接规则',()=>{
  const catalog=skillCatalog()
  const agent=name=>catalog.find(a=>a.agent===name)!
  assert.match(agent('text_review').system,/handoff.required/)
  assert.match(agent('director').arbitration,/180 字/)
  assert.ok(arbitrationPrompt().length<1400)
  assert.ok(!arbitrationPrompt().includes('## 返工核对'))
  assert.ok(agent('producer').methods.some(s=>s.version==='4.4.0'&&s.injected_to_model))
  for(const a of ['writer','storyboard','director','text_review','art','creative','vfx']){
    const updated=agent(a).methods.filter(s=>!s.id.startsWith('review-')&&(a!=='art'||
      ['reference','prop_plan','prop_reference','keyframe','visual_board'].includes(s.task)))
    assert.ok(updated.length && updated.every(s=>s.version===(['promo-evidence-review','happywan-video'].includes(s.id)?'4.6.1':'4.6.0')&&s.injected_to_model),a)
    if(['writer','storyboard','director','text_review'].includes(a))assert.match(agent(a).system,/完整段号|完整 beat_id/)
  }
  assert.ok(agent('vfx').methods.some(s=>s.id==='happywan-video'))
  assert.deepEqual(agent('text_review').methods.filter(m=>m.version==='1.1.0').map(m=>m.key),['facts'])
  assert.deepEqual(agent('text_review').methods.filter(m=>m.version==='1.3.0').map(m=>m.key),['story','board','art','video','recheck'])
})
