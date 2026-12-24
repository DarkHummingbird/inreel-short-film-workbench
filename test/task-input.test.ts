import assert from 'node:assert/strict'
import test from 'node:test'
import {sample,actor,op,memory} from './task-fixture.ts'
import {previewJob,queue,worker} from '../src/jobs.ts'
import {apply,put,inferSceneGroupId} from '../src/workflow.ts'
import {createProject,openStore} from '../src/store.ts'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

test('E20 草稿和提交稿来源分别锁定，历史 false 保留草稿优先',()=>{
 const p=createProject('来源',op)
 const draft=apply(p,op,'brief.save',{data:{raw:'草稿 A'}})
 const read=(args={})=>queue(p,actor,{task:'producer',...args})
 assert.equal(read().plan.input.raw_brief,'草稿 A')
 const brief=apply(p,op,'brief.submit',{data:{raw:'提交 B'}})
 assert.equal(read().plan.input.raw_brief,'提交 B')
 assert.equal(read({use_submitted_brief:true}).plan.input.sources[0].ref,brief.ref)
 assert.equal(read({use_submitted_brief:false}).plan.input.sources[0].ref,draft.ref)
 assert.equal(read({brief_source:{kind:'draft',ref:draft.ref}}).plan.context.brief_draft,draft.ref)
 assert.throws(()=>read({brief_source:{kind:'submitted',ref:draft.ref}}),/来源/)
})
for(const task of ['layout_plan','prop_plan','location_reference','keyframe','visual_board','video']){
 test('E06 预览、排队与派发都核对同一次批准 '+task,async()=>{
   const {p,board,approve,portrait}=sample()
   p.assets['frame@v1']={kind:'image'}
   board.data.keyframes.S01='frame@v1'
   const body={task,shot_id:'S01',...(!task.endsWith('_plan')?{prompt_only:true}:{})}
   const before=previewJob(p,actor,body)
   const j=queue(p,actor,body)
   assert.deepEqual(before.plan.input_snapshot,j.plan.input_snapshot)
   assert.equal(j.plan.input_snapshot.approval_refs.check2,board.upstream)
   approve()
   for(const fn of [previewJob,queue])assert.throws(()=>fn(p,actor,body),{code:'stale_board'})
   assert.equal(Object.keys(p.jobs).length,1)
   await worker(memory(p),undefined,async()=>assert.fail()).start(p.id,j.id)
   assert.equal(j.state,'superseded')
   assert.equal(j.result,null)
   assert.ok(previewJob(p,actor,portrait))
   assert.equal(before.plan.shot_id,'S01')
 })
}
test('E08 显式错误、别组主图和同名镜头换版不得回落',()=>{
 const {p,board,shots}=sample()
 const body={task:'layout_plan'}
 const run=(extra={})=>queue(p,actor,{...body,...extra})
 for(const shot_id of ['','expired-id',null]) assert.throws(()=>run({shot_id}),{code:'target_invalid'})
 assert.equal(run().plan.shot_id,'S01')
 const target={shot_id:'S02'}
 assert.equal(run(target).plan.shot_id,'S02')
 p.assets.main={kind:'image',reference_kind:'location',scene_view_role:'primary',scene_group_id:'other'}
 assert.throws(()=>run({...target,main_ref:'main'}),{code:'target_invalid'})
 p.assets.main.scene_group_id=inferSceneGroupId(shots[1])
 assert.equal(run({...target,main_ref:'main'}).plan.input.layout_context.primary_view.asset_ref,'main')
 put(p,actor,'storyboard',board.data,board.upstream)
 assert.throws(()=>run({...target,board_ref:board.ref}),{code:'stale_board'})
})

test('E08/E20 工作台锁定来源、审核目标和旧分镜，禁止把另一份稿的建议混进来',()=>{
 const {p,brief,board}=sample()
 const draft=apply(p,op,'brief.save',{data:{raw:'草稿 A'}})
 const job=queue(p,actor,{task:'producer',use_submitted_brief:false})
 const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
 const values=runInNewContext(src+`;project=data
 const target=pinJobTarget('text_review',{media:{task:'layout_plan',shot_id:'S02',task_request:'保持原说明'}})
 project.current.storyboard='future'
 ;[pinJobTarget('producer',{}).brief_source.ref,pinJobTarget('producer',{use_submitted_brief:false}).brief_source.ref,
 producerMatches(oldJob,cur('brief').ref),pinJobTarget('text_review',target).media.board_ref,target.media.task_request,
 videoDependencyNotice({ref:'old'})]`,
 {data:{...p,current:{...p.current},video_changes:{old:['master_camera']}},oldJob:job,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
 assert.deepEqual([...values].slice(0,5),[brief.ref,draft.ref,false,board.ref,'保持原说明'])
 assert.match(values[5],/主镜机位/)
})

test('E20 自动派工只依据提交 B，保存新草稿不会改变 B 或把 A 的结果带入',async t=>{
 const store=openStore(':memory:')
 t.after(()=>store.close())
 const p=createProject('派工来源',op)
 const draft=apply(p,op,'brief.save',{data:{raw:'A 车站重逢'}})
 const brief=apply(p,op,'brief.submit',{data:{raw:'《末班车之后》阿哲和小林在车站分别。'}})
 const a=queue(p,actor,{task:'producer',brief_source:{kind:'draft',ref:draft.ref}})
 p.brief_dispatch={brief_ref:brief.ref,status:'running',offer_concepts:true,jobs:{},step:'director'}
 apply(p,op,'brief.save',{data:{raw:'A 第二稿'}})
 store.save(p)
 const backend=worker(store,undefined,async()=>assert.fail('禁止外部请求'))
 await backend.start(p.id,a.id)
 await backend.startBriefDispatch(p.id)
 const q=store.get(p.id)
 assert.equal(q.jobs[a.id].state,'superseded')
 assert.equal(q.current.brief,brief.ref)
 assert.equal(q.brief_dispatch.status,'completed',q.brief_dispatch.error)
 const producer=q.jobs[q.brief_dispatch.jobs.producer]
 assert.equal(producer.plan.input.sources[0].ref,brief.ref)
 assert.equal(producer.plan.input.raw_brief,brief.data.raw)
 assert.equal(q.artifacts[q.current.characters].upstream,brief.ref)
 assert.equal(q.active['1'],undefined)
})
test('E08 主视角项目、用途、来源不符，均在预览和排队前拒绝',()=>{
 const {p,shots}=sample()
 const shot_id=shots[1].shot_id
 const body={task:'layout_plan',shot_id,main_ref:'main'}
 p.jobs.wrong={plan:{task:'location_view'}}
 for(const bad of [{project_id:'foreign'},{reference_kind:'prop'},{scene_view_role:'reverse'},{job_id:'wrong'}]){
   p.assets.main={kind:'image',reference_kind:'location',scene_view_role:'primary',scene_group_id:inferSceneGroupId(shots[1]),...bad}
   for(const fn of [previewJob,queue]) assert.throws(()=>fn(p,actor,body),{code:'target_invalid'})
 }
 assert.deepEqual(Object.keys(p.jobs),['wrong'])
})
