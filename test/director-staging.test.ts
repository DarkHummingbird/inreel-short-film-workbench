import {test} from 'node:test'
import assert from 'node:assert/strict'
import {stageRecords,stagedScript,crossScriptWrite} from '../src/director-staging.ts'
import {suggestGroups} from '../src/shot-timeline.ts'

test('跨组持物调度只影响选中动作，保留剧本、对白及其他段落',()=>{
  const beats=['B1','B2','B3'].map(beat_id=>({beat_id,action:'右手握票根，向前走',dialogue:[{text:'到站了。'}]}))
  const shots=beats.map((b,i)=>({shot_id:'S'+i,beat_ids:[b.beat_id]}))
  const input={review_material:{shots,script_beats:beats}}
  const edits=beats.slice(0,2).map((b,i)=>({kind:'持物',beat_id:b.beat_id,shot_id:shots[i].shot_id,
    from:'右手握票根',to:'左手握票根',reason:'保持持物连续'}))
  const before=structuredClone(beats)
  const after=stagedScript({beats},stageRecords(input,edits))
  assert.deepEqual(after.beats,before.map((b,i)=>i===2?b:{...b,action:'左手握票根，向前走'}))
  assert.deepEqual(beats,before)
  assert.throws(()=>stageRecords(input,[{...edits[0],to:'右手揭晓身份'}]),/硬事实/)
  assert.ok(crossScriptWrite('修改已确认的剧本'))
})

test('自动分组可保留 35 秒的连续调度，时间跳跃与 45 秒上限仍有效',()=>{
  const run=(beats,n?)=>suggestGroups(beats,null,n).map(t=>t.duration_ms/1000)
  const seq=[18,17].map((s,i)=>({budget_ms:s*1000,beat_id:'b'+i,scene:'夜，放映厅'}))
  assert.deepEqual(run(seq),[35])
  assert.deepEqual(run(seq,30),[18,17])
  const named=seq.map((b,i)=>({...b,scene_group_id:'hall',scene:i?'夜，厅内侧门':'夜，走道'}))
  assert.deepEqual(run(named),[35])
  assert.deepEqual(run([named[0],{...named[1],scene:'次日，厅内'}]),[18,17])
  assert.deepEqual(run([named[0],{...named[1],budget_ms:28000}]),[18,28])
})

