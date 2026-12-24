import test from 'node:test'
import assert from 'node:assert/strict'
import {queue,previewJob,promptRequests} from '../src/jobs.ts'
import {actor,sample} from './task-fixture.ts'
import {apply,put,shotInputChanges} from '../src/workflow.ts'
import {clone} from '../src/common.ts'
import {promptReviewTypes} from '../src/text-review.ts'

test('4.1 4.2 4.4 T10 组镜与调度图实装规则，准备仅文字',()=>{
 const {p,board,shots}=sample(),shot_id=shots[0].shot_id
 const requests=promptRequests(p)
 assert.ok(requests.length&&requests.every(r=>r.prompt_only))
 assert.equal(promptReviewTypes.blocking_plan,'blocking_prompt')
 p.assets['image@v1']={ref:'image@v1',kind:'image',reference_kind:'location',sha256:'mock'}
 board.data.production[shot_id]={location:'image@v1'}
 const j=queue(p,actor,{task:'blocking_plan',shot_id,main_ref:'image@v1',task_request:'走位',prompt_only:true})
 assert.ok(j.plan.automatic_review_fingerprint)
 assert.ok(j.agent_prompt.includes('调度'))
 assert.equal(j.plan.production.references.location,'image@v1')
 assert.equal(j.plan.input_snapshot.manifest.refs.some(r=>r.ref==='image@v1'),true)
 assert.throws(()=>queue(p,actor,{task:'blocking_plan',shot_id,main_ref:'other',task_request:'反打',prompt_only:true}))
})
for(const change of ['retain','omit','false','removeProduction'])test('4.5 T11 保护接镜 '+change,()=>{
 const {p,board}=sample()
 const data=clone(apply(p,actor,'artifact',{type:'storyboard',data:{...board.data,join_checks:true}}).data)
 if(change==='omit')delete data.join_checks
 if(change==='false')data.join_checks=false
 if(change==='removeProduction')delete data.production
 const save=()=>apply(p,actor,'artifact',{type:'storyboard',data})
 if(['false','removeProduction'].includes(change))assert.throws(save)
 else assert.equal(save().data.join_checks,true)
})
test('4.6 T10 只编译试做和正式请求，引用边界与次序',()=>{
 const {p,board,shots}=sample(),shot_id=shots[0].shot_id
 const images=Array.from({length:11},(_,i)=>{const ref='ref_'+i+'@v1';p.assets[ref]={kind:'image',ref,sha256:ref};return {ref,role:'场景'+i}})
 const build=(refs,purpose='trial')=>queue(clone(p),actor,{task:'video',purpose,board_ref:board.ref,shot_id,prompt_only:true,video_mode:'references',reference_images:refs})
 for(const invalid of [[],images,[images[0],images[0]],[{ref:images[0].ref}]])assert.throws(()=>build(invalid))
 assert.throws(()=>build(images.slice(0,1),'formal'))
 const a=build(images.slice(0,10))
 assert.equal(a.plan.purpose,'trial')
 assert.notEqual(a.identity,build(images.slice(0,10).reverse()).identity)
 apply(p,actor,'decide',{ref:board.ref,decision:'approve'})
 assert.equal(build(images.slice(0,1),'formal').plan.context.check3,p.active[3])
})
test('4.3 4.7 共享场景仅影响实际引用镜头',()=>{
 const {p,board,shots}=sample()
 for(const s of shots.slice(0,2))board.data.production[s.shot_id]={location:'a'}
 const next=put(p,actor,'storyboard',clone(board.data),board.upstream)
 for(const s of shots.slice(0,2))next.data.production[s.shot_id].location='b'
 assert.deepEqual(shots.filter(s=>shotInputChanges(p,board.ref,next.ref,s.shot_id).length).map(s=>s.shot_id),shots.slice(0,2).map(s=>s.shot_id))
})

test('4.1 F14 道具清单以整版为依赖，指定焦点也不缩小范围',()=>{
 const {p,board}=sample()
 assert.throws(()=>previewJob(p,actor,{task:'prop_plan',shot_id:'INVALID'}),{code:'target_invalid'})
 for(const shot_id of [undefined,'S01']){
   const {plan}=previewJob(p,actor,shot_id?{task:'prop_plan',shot_id}:{task:'prop_plan'})
   assert.deepEqual(plan.input_snapshot.manifest.target,{type:'board',ref:board.ref})
   assert.equal(plan.shot_id??null,shot_id??null)
 }
})
