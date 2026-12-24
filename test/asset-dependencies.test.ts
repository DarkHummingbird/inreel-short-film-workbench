import assert from 'node:assert/strict'
import test from 'node:test'
import {actor,sample} from './task-fixture.ts'
import {put,sameShotInputs,fitsBoard,reviewFitsBoard,videoChanges} from '../src/workflow.ts'
import {clone} from '../src/common.ts'
import {queue} from '../src/jobs.ts'
import {sceneContext} from '../src/promo-continuity.ts'

test('E16 主机位、无关地点、排序、多参考首帧分别比较',()=>{
 const {p,board,shots}=sample()
 const next=put(p,actor,'storyboard',clone(board.data),board.upstream)
 const same=(ignore=false)=>sameShotInputs(p,board.ref,next.ref,shots[1].shot_id,ignore)
 assert.equal(shots[0].scene,shots[1].scene)
 next.data.shots[0].camera+='推进'
 assert.equal(same(),false)
 next.data.shots[0].camera=shots[0].camera
 next.data.shots.at(-1).camera+='无关'
 next.data.shots[1].order++
 assert.equal(same(),true)
 next.data.keyframes[shots[1].shot_id]='new'
 assert.equal(same(),false)
 assert.equal(same(true),true)
})


test('E16 主镜生成依据、相邻镜头复核与同一文件替换分别处理',()=>{
 const {p,board,shots}=sample()
 const shot=shots[1],shot_id=shot.shot_id
 p.assets['image@v1']={kind:'image',sha256:'v1'}
 board.data.keyframes[shot_id]='image@v1'
 const job=queue(p,actor,{task:'video',shot_id,prompt_only:true})
 const asset={kind:'video',board_ref:board.ref,shot_id,job_id:job.id,human_review:{decision:'accept',board_ref:board.ref}}
 const next=put(p,actor,'storyboard',clone(board.data),board.upstream)
 const changes=()=>videoChanges(p,asset,board.ref,next.ref,shot_id)
 const review=()=>reviewFitsBoard(p,asset,next.ref,shot_id)
 assert.equal(review(),true)
 next.data.shots[2].continuity+='变化'
 assert.equal(fitsBoard(p,asset,next.ref,shot_id),true)
 assert.equal(review(),false)
 next.data.shots[2].continuity=shots[2].continuity
 job.plan.input.scene_context=sceneContext(shots,shot)
 next.data.shots[0].camera+='摇镜'
 assert.deepEqual(changes(),['master_camera'])
 assert.equal(review(),false)
 next.data.shots[0].camera=shots[0].camera
 assert.equal(review(),true)
 p.assets['image@v1'].sha256='v2'
 assert.deepEqual(changes(),['media'])
 assert.equal(review(),false)
 assert.equal(Object.keys(p.jobs).length,1)
})
test('E16 即使分镜版本相同也要比对服装、校准空间和道具时段的原始快照',()=>{
 const {p,board,shots}=sample()
 const shot_id=shots[1].shot_id
 const asset={kind:'video',board_ref:board.ref,shot_id,job_id:'frozen'}
 p.jobs.frozen={plan:{task:'video',production:{references:{},wardrobe:['旧装'],layout:{ref:'layout'},prop_views:[{ref:'prop',start_ms:0}]}}}
 const changes=videoChanges(p,asset,board.ref,board.ref,shot_id)
 for(const field of ['wardrobe','layout','prop_views'])assert.ok(changes.includes(field),field)
})
