import {test} from 'node:test'
import assert from 'node:assert/strict'
import {actor,op,memory,sample} from './task-fixture.ts'
import {queue,worker,applyTextRevision,revisionPreferences,cancelPreference} from '../src/jobs.ts'
import {put,apply} from '../src/workflow.ts'
import {readPreferences} from '../src/preference-scope.ts'

function fixture(){
  const {p,board}=sample()
  const target=(field='action')=>({ref:p.current.storyboard,path:['shots',0,field]})
  async function draft(instruction:string,value:string|null='快',parent_id?:string){
    const job=queue(p,actor,{task:'text_revision',target:target(),instruction,parent_id})
    await worker(memory(p),()=>({value:instruction,note:'试改',requirement:{key:'pace',value}})).start(p.id,job.id)
    assert.equal(p.jobs[job.id].state,'succeeded',JSON.stringify(p.jobs[job.id].error))
    return p.jobs[job.id]
  }
  const peek=()=>revisionPreferences(p,actor,target())
  return {p,board,target,draft,peek}
}
test('E14 两轮未采用只在本对话，采用后按版本、实体和字段继承',async()=>{
  const {p,draft,target,peek}=fixture()
  const a=await draft('迈出一步。')
  assert.deepEqual(peek().values,{})
  const b=await draft('迈出两步。','更快',a.id)
  assert.deepEqual(b.plan.input.requirements,{pace:'快'})
  applyTextRevision(p,actor,b.id)
  applyTextRevision(p,actor,b.id)
  assert.equal(p.preference_events.length,1)
  assert.deepEqual(peek().values,{pace:'更快'})
  assert.deepEqual(revisionPreferences(p,actor,target('camera')).values,{})
  const board=p.artifacts[p.current.storyboard]
  apply(p,actor,'shot.edit',{board_ref:board.ref,shot_id:board.data.shots[0].shot_id,changes:{camera:'平视缓推。'}})
  assert.deepEqual(peek().values,{pace:'更快'})
  assert.throws(()=>applyTextRevision(p,actor,a.id))
  assert.throws(()=>revisionPreferences(p,op,target()),{status:403})
})
test('E14 用户取消留下事件，不能用旧候选或清理后的记录复活',async()=>{
  const {p,draft,target,peek}=fixture()
  const a=await draft('慢慢走到门外。')
  applyTextRevision(p,actor,a.id)
  const b=await draft('快步来到门口。')
  const req={target:target(),key:'pace',token:peek().token}
  assert.throws(()=>cancelPreference(p,op,req))
  cancelPreference(p,actor,req)
  assert.throws(()=>cancelPreference(p,actor,req))
  assert.throws(()=>applyTextRevision(p,actor,b.id))
  assert.throws(()=>queue(p,actor,{task:'text_revision',target:target(),instruction:'再次修改',parent_id:b.id}))
  assert.deepEqual(p.preference_events.at(-1).cancelled,['pace'])
  delete p.jobs[b.id]
  delete p.jobs[a.id]
  assert.deepEqual(peek().values,{})
  assert.deepEqual(peek().candidates,[])
})
test('E14 取消提议未采用不生效，采用后删除键并持久化',async()=>{
  const {p,draft,peek}=fixture()
  const a=await draft('放下箱子。')
  applyTextRevision(p,actor,a.id)
  const b=await draft('拿起箱子。',null)
  assert.deepEqual(peek().values,{pace:'快'})
  applyTextRevision(p,actor,b.id)
  assert.deepEqual(peek().values,{})
  assert.deepEqual(p.preference_events.at(-1).cancelled,['pace'])
})
test('E14 无明确继承的旧偏好只作候选，换故事、账号、语种或实体不得串用',async()=>{
  const {p,draft,target,peek,board}=fixture()
  const a=await draft('关上车门。')
  applyTextRevision(p,actor,a.id)
  const scope=a.plan.revision.scope
  const fresh=put(p,actor,'storyboard',structuredClone(board.data),board.upstream)
  assert.deepEqual(peek().values,{})
  assert.deepEqual(peek().candidates,[])
  delete p.preference_events
  delete a.plan.revision.preference
  assert.equal(peek().candidates[0].job_id,a.id)
  const job=queue(p,actor,{task:'text_revision',instruction:'走开',target:target(),preference_candidate:a.id})
  assert.deepEqual(job.plan.input.requirements,{pace:'快'})
  assert.deepEqual(peek().values,{})
  const state={target:target(),scope,language:null,item:fresh}
  for(const t of [{...state,language:'th'},{...state,scope:scope+'2'}])assert.deepEqual(readPreferences(p,actor,t).candidates,[])
  assert.deepEqual(readPreferences(p,'someone',state).candidates,[])
  put(p,actor,'brief',{raw:'新剧情'},null)
  assert.deepEqual(peek().candidates,[])
})
test('E14 镜头重排按原对象沿用，删除后复用镜号不得追溯原偏好',async()=>{
  const {p,draft}=fixture()
  applyTextRevision(p,actor,(await draft('向前跑。')).id)
  const before=p.artifacts[p.current.storyboard]
  const data=structuredClone(before.data)
  const [a,b]=data.shots
  data.shots=[b,a]
  const next=put(p,actor,'storyboard',data,before.upstream)
  next.shot_structure_revision={previous_board_ref:before.ref,added:[],deleted:[],modified:[],reordered:[a.shot_id,b.shot_id],keyframes_invalidated:[],videos_need_regeneration:[],joins_changed:[]}
  const peek=(ref:string,i:number)=>revisionPreferences(p,actor,{ref,path:['shots',i,'action']}).values
  assert.deepEqual(peek(next.ref,1),{pace:'快'})
  assert.deepEqual(peek(next.ref,0),{})
  const removed=put(p,actor,'storyboard',{...data,shots:[b]},before.upstream)
  removed.shot_structure_revision={...next.shot_structure_revision,previous_board_ref:next.ref,deleted:[a.shot_id]}
  const recycled=put(p,actor,'storyboard',data,before.upstream)
  recycled.shot_structure_revision={...next.shot_structure_revision,previous_board_ref:removed.ref,added:[a.shot_id]}
  assert.deepEqual(peek(recycled.ref,1),{})
})
test('E14 同镜两行字幕独立，语言和字段不能共用偏好',()=>{
  const {p}=sample()
  const segment=(line_id:string)=>({shot_id:'S01',line_id,target_text:'abc',subtitle_text:'abc'})
  const cut=put(p,actor,'cut',{},null)
  p.active['4']='C4'
  p.confirmations.C4={ref:'C4',artifact_ref:cut.ref}
  const lang=put(p,actor,'language',{lines:[segment('L1'),segment('L2')]},'C4','en')
  const peek=(i:number,field='subtitle_text')=>revisionPreferences(p,actor,{ref:lang.ref,path:['lines',i,field]})
  const state=peek(0)
  p.preference_events=[{id:'event',scope:state.scope,job_id:null,source:lang.ref,output:lang.ref,at:'',previous:null,values:{style:'简短'},cancelled:[]}]
  assert.deepEqual(peek(0).values,{style:'简短'})
  assert.deepEqual(peek(1).values,{})
  assert.deepEqual(peek(0,'target_text').values,{})
})
