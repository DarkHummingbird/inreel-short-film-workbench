import {memberPasswords} from './login-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {sample,actor,op,masterFixture} from './task-fixture.ts'
import {setupControl} from './control-fixture.ts'
import {apply,put} from '../src/workflow.ts'
import {createSequel,sequelBindings} from '../src/episodes.ts'
import {current,active,openStore} from '../src/store.ts'
import {clone,fixture,hash,canonical} from '../src/common.ts'
import {previewJob,previewBatch,queue,worker,confirmedDispatch,promptRequests,checkDataPolicy} from '../src/jobs.ts'
import {sourceProblems} from '../src/result-policy.ts'

test('R20 同一③下用途、时段与顺序变更阻断，单独改路径不影响相同摘要',()=>{
 const {p,board,shots}=sample(),shot_id=shots[0].shot_id
 const views=['a','b'].map((ref,i)=>{
   p.assets[ref]={ref,kind:'image',reference_kind:'prop',prop_id:'bag',sha256:'sha'+i,file:ref}
   return {ref,prop_id:'bag',view:'面'+i,start_ms:i*500,end_ms:(i+1)*500}
 })
 const b=put(p,actor,'storyboard',{...board.data,production:{[shot_id]:{prop_views:views}}},board.upstream)
 apply(p,actor,'decide',{ref:b.ref,decision:'approve'})
 const check=()=>sourceProblems(p,{shot_id,context:{board:b.ref,check3:p.active[3]},input_snapshot:{manifest:{refs:[{ref:'a',digest:'sha0'}]}}})
 p.assets.a.file='moved'
 assert.deepEqual(check(),[])
 views.reverse()
 assert.ok(check().length)
 views.reverse()
 views[0].end_ms--
 assert.ok(check().length)
 views[0].end_ms++
 p.assets.a.reference_kind='location'
 assert.ok(check().length)
})
test('R30 源集权限被撤销后，跨两集授权失效，不能自动绑定或继续消费',t=>{
 const store=openStore(':memory:')
 t.after(()=>store.close())
 const {p,board,script,shots}=sample(),id=script.data.characters[0].character_id
 p.assets.face={ref:'face',kind:'image',character_id:id,file:'virtual',sha256:'known'}
 const approved=put(p,actor,'storyboard',{...board.data,references:{[id]:'face'}},board.upstream)
 apply(p,actor,'decide',{ref:approved.ref,decision:'approve'})
 store.save(p)
 const next=createSequel(store.get(p.id),op,'二',2,()=>null)
 const {p:base,board:b}=sample()
 base.episode=next.episode
 base.assets=next.assets
 store.save(base)
 const q=store.get(base.id)
 const two=put(q,actor,'storyboard',{...b.data,references:next.episode.references},b.upstream)
 apply(q,actor,'decide',{ref:two.ref,decision:'approve'})
 store.save(q)
 const third=createSequel(store.get(q.id),op,'三',3,()=>null)
 store.save(third)
 const ref=third.episode.references[id]
 assert.ok(ref)
 const read=()=>sequelBindings(store.get(third.id),shots,script.data.characters).references[id]
 const noProof=store.get(third.id)
 delete noProof.assets[ref].sha256
 assert.equal(sequelBindings(noProof,shots,script.data.characters).references[id],undefined)
 assert.equal(read(),ref)
 store.update(p.id,z=>z.members.operations='other')
 assert.equal(read(),undefined)
 assert.equal(importedImpact(store.get(third.id)).find(i=>i.ref===ref).verified,false)
 assert.ok(sourceProblems(store.get(third.id),{input_snapshot:{manifest:{refs:[{ref}]}}}).length)
})
test('R10 换少量正文不能独立，完整重写以有效①为依据',()=>{
 const {p,script}=sample()
 const data=clone(script.data)
 const first=active(p,1)
 const cards=apply(p,actor,'characters',{data:clone(data.characters)})
 first.basis={brief:p.current.brief,cast:cards.ref}
 script.basis={...first.basis,origin:['frozen-writer']}
 const save=()=>apply(p,actor,'artifact',{type:'script',data,independent:{parent:script.ref,approval:first.ref,confirmed:true}})
 data.title='重写'
 assert.throws(save,/独立/)
 for(const b of data.beats){
   b.action='重新写过的动作 '+b.beat_id
   for(const l of b.dialogue)l.text='新对白'+l.line_id
 }
 data.logline='独立记录新故事'
 data.ending='车站空了'
 data.hook='有人走来';data.conflict='门即将关闭';data.turn='两人都停下'
 const fresh=save()
 assert.equal(fresh.parent_ref,script.ref)
 assert.deepEqual(fresh.basis,first.basis)
 assert.ok(apply(p,actor,'submit',{ref:fresh.ref}))
})

import {checkWire,categories} from '../src/wire-scope.ts'
import {routeFor} from '../src/model-router.ts'

test('R08 最终传输的正文、文件顺序、配音及目的地均受原预览限制',()=>{
 const config={workspace:'offline',region:'cn',text:'qwen-plus'}
 const dest=routeFor(config.text,config).endpoint
 const chat=(stage,data,declared,extra={})=>checkWire({input_snapshot:{categories:declared}},config,
   {provider:'dashscope',model:config.text,stage} as any,
   {destination:dest,refs:[],body:{model:config.text,messages:[{role:'system',content:'x'},{role:'user',content:JSON.stringify(data)}]},...extra})
 for(const stage of ['review','agent_rework_1']){
   const data={documents:{brief:{raw:'合成文本'}}}
   chat(stage,data,['text','source'])
   assert.throws(()=>chat(stage,data,['text']),{code:'provider_scope'})
   assert.throws(()=>chat(stage,{documents:{target:{authorization:'test'}}},['text','source']),{code:'provider_scope'})
   assert.throws(()=>chat(stage,{...data,unexpected:'x'},['text','source']),{code:'provider_scope'})
   assert.throws(()=>chat(stage,data,['text','source'],{destination:'https://invalid.example'}),{code:'provider_scope'})
 }
 const media=(stage,input,refs,extra)=>checkWire({line:{target_text:'hello'},video_mode:'references',
   video_references:[{ref:'a'},{ref:'b'}],input_snapshot:{categories:['text',...extra],
   manifest:{refs:[{ref:'a',digest:'A'},{ref:'b',digest:'B'}]}}},config,{stage,provider:'dashscope'} as any,
   {body:{input},refs,destination:new URL('/api/v1/services/'+(stage==='speech'?'audio/tts/SpeechSynthesizer':'aigc/video-generation/video-synthesis'),dest).href},
   {references:[{ref:'a'},{ref:'b'}]})
 media('speech',{text:'hello'},[],['excerpt'])
 assert.throws(()=>media('speech',{text:'different'},[],['excerpt']))
 assert.throws(()=>media('speech',{text:'hello'},[],[]))
 media('video',{media:[{type:'reference_image',url:'data:image/fixture'},{type:'reference_image',url:'data:image/fixture'}]},['a','b'],['reference'])
 assert.throws(()=>media('video',{media:[{type:'reference_image',url:'data:image/fixture'},{type:'reference_image',url:'data:image/fixture'}]},['b','a'],['reference']))
 assert.throws(()=>media('video',{media:[{type:'reference_image',url:'data:image/fixture'},{type:'reference_image',url:'data:image/fixture'}]},['a','b'],[]))
})
test('R08 翻译含原台词，策略收紧后传输和预留为零',async t=>{
 const {store}=setupControl(t)
 const {p}=sample()
 p.languages=['zh-CN','en']
 const cut=put(p,actor,'cut',{cut:[{shot_id:'S01',dialogue:[{line_id:'L1',speaker_id:'azhe',text:'末班车到了。'}],duration_ms:30000}]},null)
 p.active[4]='check4';p.confirmations.check4={ref:'check4',artifact_ref:cut.ref,step:4}
 masterFixture(p)
 const body={task:'translate',language:'en'}
 p.provider_policy={dashscope:['text']}
 assert.throws(()=>previewJob(p,actor,body),{code:'provider_scope'})
 p.provider_policy.dashscope.push('excerpt')
 const j=queue(p,actor,{...body,preview_token:previewJob(p,actor,body).preview_token})
 const granted=clone(p)
 p.provider_policy.dashscope=['text']
 store.save(p)
 let count=0
 await worker(store,undefined,async()=>{count++;throw Error('unexpected')}).start(p.id,j.id)
 assert.equal(count,0)
 assert.equal(store.book.calls(p.id).length,0)
 const allowed=openStore(':memory:');t.after(()=>allowed.close())
 allowed.save(granted)
 await worker(allowed,undefined,async(_,o)=>{
   const input=JSON.parse(JSON.parse(String(o.body)).messages[1].content)
   assert.equal(input.lines[0].source_text,'末班车到了。')
   count++
   return Response.json({id:'offline',usage:{prompt_tokens:8,completion_tokens:6},choices:[{message:{content:JSON.stringify({lines:[{line_id:'L1',target_text:'The last bus is here.'}]})}}]})
 }).start(p.id,j.id)
 const done=allowed.get(p.id).jobs[j.id]
 assert.equal(count,1,done.error?.message)
 assert.equal(done.state,'succeeded',done.error?.message)
 assert.equal(allowed.book.calls(p.id).length,1)
})
test('R02 交接中编辑角色，再撤回分析，按当前角色和事实重新授权只建一次创意',async t=>{
 const {p,store,calls,reply}=setupControl(t,false,'series_promotion')
 const body={task:'dispatch',dispatch_version:2,initial_scope:'empty',dispatch_policy:'fixed',auto_dispatch:true}
 const f=confirmedDispatch(p,actor,{...body,preview_token:previewBatch(p,actor,body).preview_token})
 store.save(p)
 const bg=worker(store,undefined,async(_,o)=>{
   const r=reply(o)
   if(calls.length===2)store.update(p.id,q=>apply(q,actor,'characters',{data:clone(fixture.script.characters)}))
   return r
 })
 await bg.startBriefDispatch(p.id);await bg.idle()
 const q=store.get(p.id)
 assert.equal(calls.length,2)
 assert.equal(q.brief_dispatch.handoff_changed,true)
 const next={task:'creative',handoff_id:f.operation_id}
 const old=previewJob(q,actor,next).preview_token
 apply(q,actor,'producer.choose',{brief:q.current.brief,part:'analysis',base_ref:q.dependencies.choices[q.current.brief].analysis,job_id:null})
 assert.throws(()=>queue(q,actor,{...next,preview_token:old}),{code:'preview_changed'})
 const grant={...next,preview_token:previewJob(q,actor,next).preview_token}
 const j=queue(q,actor,grant)
 assert.equal(j.plan.basis.analysis,undefined)
 assert.throws(()=>queue(q,actor,grant))
 store.save(q)
 await bg.startBriefDispatch(p.id);await bg.idle()
 assert.equal(store.get(p.id).brief_dispatch.status,'completed')
 assert.equal(calls.filter(c=>c==='creative').length,1)
})

import {publicPreview,masked,editableData,jobActions} from '../src/server.ts'
import {sceneInventory} from '../src/jobs.ts'
import {referenceBytes} from '../src/model-client.ts'
import {mediaPath} from '../src/media.ts'
import {mkdirSync,writeFileSync,unlinkSync} from 'node:fs'
import {dirname} from 'node:path'
import {contracts} from '../src/contracts.ts'
import {verifyDownload} from '../src/workflow.ts'

test('R20 校准撤销与相同长度字节替换',async t=>{
 const {p,board,shots}=sample()
 p.jobs.layout={id:'layout',state:'succeeded',plan:{task:'layout_plan'},vision_calibrated:true}
 p.assets.map={kind:'image',reference_kind:'layout',ref:'map',layout_plan_job_id:'layout',sha256:'s'}
 const shot_id=shots[0].shot_id
 const b=put(p,actor,'storyboard',{...board.data,production:{[shot_id]:{layout:'map'}}},board.upstream)
 apply(p,actor,'decide',{ref:b.ref,decision:'approve'})
 const check=()=>sourceProblems(p,{shot_id,context:{board:b.ref,check3:p.active[3]}})
 assert.deepEqual(check(),[])
 p.jobs.layout.vision_calibrated=false
 assert.ok(check().length)
 const file='bytes-'+process.pid+'.txt',path=mediaPath(file)
 mkdirSync(dirname(path),{recursive:true})
 writeFileSync(path,'test',{flag:'wx'});t.after(()=>unlinkSync(path))
 const a={file,bytes:4,sha256:hash(Buffer.from('test'))}
 const bytes=await referenceBytes(a)
 writeFileSync(path,'swap')
 await assert.rejects(()=>referenceBytes(a),{code:'source_changed'})
 assert.equal(bytes.toString(),'test')
})
test('R09 字段与版本隔离，预览只保留公开摘要',()=>{
 const raw='https://foo.org/?sign=private123',data={raw,title:'好'}
 const old=masked(data,'v1')
 assert.equal(editableData({...old,title:'另一个标题'},data,'v1').raw,raw)
 assert.throws(()=>editableData(old,data,'v2'),{code:'hidden_value'})
 assert.throws(()=>editableData({title:old.raw},{title:raw},'v1'),{code:'hidden_value'})
 const v=publicPreview({agent_prompt:raw,extra:raw,plan:{input:{secret:raw,raw_brief:'全文',reference_assets:[{asset_ref:'OK',private:raw}]}},stages:[{model:'test',auth:raw}]})
 assert.doesNotMatch(JSON.stringify(v),/private123|全文|已隐藏/)
 assert.equal(v.plan.input.reference_assets[0].asset_ref,'OK')
})
test('R13 R27 待核、可查、换人、未发及历史回看',()=>{
 const {p,script}=sample()
 const j={actor,state:'awaiting_query',scenario:'timeout',plan:{task:'writer',context:{}},config:{adapter:'mock'},result:{artifact_ref:script.ref}}
 const get=()=>jobActions(p,j,actor)
 assert.equal(get().next,'query')
 assert.equal(jobActions(p,j,op).next,'reconcile')
 j.scenario='none';assert.equal(get().next,'reconcile')
 assert.equal(get().preview,false)
 j.state='failed';assert.equal(get().next,'new_request')
 j.state='succeeded'
 put(p,actor,'script',clone(script.data),script.upstream)
 assert.equal(get().readable,true);assert.equal(get().current,false);assert.equal(get().adopt,false)
 p.members.director='other';assert.equal(get().preview,false)
})
test('R18 首中末镜复用同组视角，冲突、冻结及用途不符均等待选择',t=>{
 const {p,board,shots}=sample()
 for(const s of shots)s.scene_group_id='room'
 for(const ref of ['a','b'])p.assets[ref]={ref,sha256:ref,kind:'image',reference_kind:'location'}
 const state=()=>{assert.ok(!promptRequests(p).some(r=>r.task==='location_reference'));return sceneInventory(p)[0].status}
 for(const i of [0,2,4]){
   board.data.production={[shots[i].shot_id]:{location:'a'}}
   assert.equal(state(),'reuse')
 }
 board.data.production[shots[0].shot_id]={location:'b'}
 assert.equal(state(),'blocked')
 delete board.data.production[shots[0].shot_id]
 p.assets.a.scene_view_role='entrance';assert.equal(state(),'blocked')
 p.assets.a.scene_view_role='primary';p.assets.a.job_id='old'
 p.jobs.old={state:'succeeded',release_id:'hold'}
 const prior=process.env.INREEL_FROZEN_RELEASES
 t.after(()=>{if(prior)process.env.INREEL_FROZEN_RELEASES=prior;else delete process.env.INREEL_FROZEN_RELEASES})
 process.env.INREEL_FROZEN_RELEASES='hold';assert.equal(state(),'blocked')
})
test('R31 单文件撤回、增减语言不恢复授权，再次授权须验证摘要',()=>{
 const {p}=sample('下一站',{target_languages:['zh-CN','en','th']})
 const approval=masterFixture(p),item=p.artifacts[approval.artifact_ref]
 const body={ref:item.ref,file_ref:approval.file_ref}
 assert.throws(()=>apply(p,actor,'delivery.revoke',body))
 apply(p,op,'delivery.revoke',body)
 apply(p,op,'brief.submit',{data:{raw:'下一站',target_languages:['en']},replace_delivery_scope:true})
 assert.deepEqual(p.languages,['en'])
 assert.throws(()=>apply(p,op,'delivery.grant',body))
 apply(p,op,'languages',{languages:['zh-CN']})
 assert.throws(()=>verifyDownload(p,op,item),{code:'delivery_revoked'})
 assert.throws(()=>apply(p,op,'delivery.grant',{...body,file_ref:'other'}))
 apply(p,op,'delivery.grant',body)
 assert.equal(verifyDownload(p,op,item).file.ref,body.file_ref)
})
test('R12 R28 旧①重绑不覆盖原选案，重新送审后编剧可预览',t=>{
 const {p}=setupControl(t)
 const data=clone(contracts.creative.examples[0].output.result)
 for(const c of data.concepts)c.character_goals=fixture.script.characters.map(({character_id,goal})=>({character_id,goal}))
 const old=put(p,actor,'concept',data,p.current.brief)
 p.active[1]='check1';p.confirmations.check1={ref:'check1',artifact_ref:old.ref,step:1,candidate:data.concepts[0].concept_key}
 const cards=apply(p,actor,'characters',{data:clone(fixture.script.characters)})
 const rebind=cast=>apply(p,actor,'concept.rebind',{ref:old.ref,cast,confirmed:true})
 assert.throws(()=>rebind('wrong'))
 assert.throws(()=>previewJob(p,actor,{task:'writer'}))
 const copy=rebind(cards.ref)
 assert.equal(active(p,1).artifact_ref,old.ref)
 assert.equal(old.basis.cast,undefined)
 apply(p,actor,'submit',{ref:copy.ref})
 apply(p,op,'decide',{ref:copy.ref,decision:'approve',candidate:data.concepts[0].concept_key})
 assert.equal(previewJob(p,actor,{task:'writer'}).plan.basis.cast,cards.ref)
})

import {createProject} from '../src/store.ts'
import {evidenceIndex,quoteEvidence} from '../src/evidence-index.ts'
import {recordParts} from '../src/producer-parts.ts'
import {tickets} from '../src/review-policy.ts'
import {register,event} from '../src/dependency-model.ts'
import {impact,scopeDiff} from '../src/dependency-impact.ts'
import {manifest} from '../src/dependency-manifest.ts'
import {monitor,importedImpact,releaseImpact} from '../src/agent-ops.ts'
import {setPaused} from '../src/operations.ts'
import {evaluate,receipt,verifyExport} from '../scripts/agent-eval/runner.ts'

test('R02 R28 暂停后撤分析，原操作不可续发创意',async t=>{
 const {p,store,reply,calls}=setupControl(t,false,'series_promotion')
 const j=queue(p,actor,{task:'producer'})
 store.save(p)
 const bg=worker(store,undefined,async(_,o)=>reply(o))
 await bg.start(p.id,j.id);await bg.idle()
 const q=store.get(p.id),b={task:'dispatch',dispatch_version:2,initial_scope:'empty',dispatch_policy:'fixed',auto_dispatch:true}
 const request={...b,preview_token:previewBatch(q,actor,b).preview_token}
 const f=confirmedDispatch(q,actor,request)
 assert.equal(confirmedDispatch(q,actor,request).operation_id,f.operation_id)
 setPaused(q,actor,f.operation_id,true)
 apply(q,actor,'producer.choose',{brief:q.current.brief,part:'analysis',base_ref:j.id,job_id:null})
 setPaused(q,actor,f.operation_id,false)
 store.save(q)
 await bg.startBriefDispatch(q.id);await bg.idle()
 assert.equal(calls.includes('creative'),false)
 assert.equal(store.get(q.id).brief_dispatch.handoff_changed,true)
})

test('R14 原文条件、否定、传闻、跨来源冲突追到创意输入',async t=>{
 const {p,brief,reply,store}=setupControl(t,false,'series_promotion')
 const j=queue(p,actor,{task:'producer'})
 store.save(p)
 await worker(store,undefined,async(_,o)=>reply(o)).start(p.id,j.id)
 const q=store.get(p.id),job=q.jobs[j.id]
 apply(q,actor,'characters',{data:clone(fixture.script.characters)})
 for(const [raw,quote,ok,other] of [['他没去。','他没去',false],['他去了是谣言。','他去了',false],['如果他去。','他去',false],['他去了。','他去了',true],['他去了。','他去了',false,'他没去。']] as const){
   const source=q.artifacts[brief.ref]
   source.data.raw=raw;source.data.source_script=other??null
   job.result.data.facts=[{origin:'provided',source_quote:quote}]
   recordParts(q,job)
   assert.equal(quoteEvidence(evidenceIndex(q,source),quote).reason==='verified',ok)
   const input=previewJob(q,actor,{task:'creative'}).plan.input
   assert.equal(input.canon_facts.includes(quote),ok)
   assert.equal(input.fact_table.source.includes(quote),ok)
 }
})
test('R15 不同实体编号与未知锚点不可强行合并',()=>{
 const finding=(id,message)=>({prop_id:id,message,category:'production'})
 const [a,b,c,d]=tickets([finding('x','衬衣颜色'),finding('y','衬衣颜色'),finding('x','衬衫颜色'),finding(null,'颜色')],'art',{},
   {routes:[null,null,null,{owner:'art',writable:['/x']}]})
 assert.notEqual(a.root_id,b.root_id)
 assert.equal(a.root_id,c.root_id)
 assert.equal(d.needs_disambiguation,true)
 assert.deepEqual(d.route.writable,[])
})
test('R16 五镜布局、单镜影响、旧索引差异分开记录',()=>{
 const {p,shots,board}=sample()
 const make=rows=>manifest(p,{task:'layout_plan',context:{board:board.ref},input:{layout_context:{shots:rows}}},{})
 const a=make(shots)
 assert.equal(a.target.refs.length,5)
 register(p,'all',a);register(p,'other',make(shots.slice(1)))
 const rows=impact(p,[{ref:board.ref,fields:['shots'],shot_ids:[shots[0].shot_id]}])
 assert.ok(rows.some(r=>r.ref==='all'));assert.ok(!rows.some(r=>r.ref==='other'))
 assert.deepEqual(scopeDiff({manifest:a,source_refs:['old']}),{added:[board.ref],removed:['old']})
})
test('R25 撤回后历史采用仍可追溯，归档任务保留来源版本',()=>{
 const {p}=sample()
 p.jobs.a={id:'a',plan:{task:'producer'},state:'succeeded',release_id:'v1'}
 p.dependencies.choices[p.current.brief]={brief:p.current.brief,facts:'a'}
 event(p,actor,'initial',p.current.brief,{facts:'a'})
 const read=()=>monitor(p,[]).find(g=>g.task==='producer')
 assert.equal(read().adopted,1)
 delete p.dependencies.choices[p.current.brief].facts
 assert.equal(read().adopted,0);assert.equal(read().adopted_ever,1)
 p.archived_jobs={b:{id:'b',state:'failed',plan:{task:'creative',basis:{facts:'a'}},archived:true}}
 assert.equal(releaseImpact(p,'v1').find(s=>s.job==='b').status,'archive')
})
test('R26 独立回执查验、改费用、删除筛查或换批均阻断',async()=>{
 const r=await evaluate(),h=receipt(r)
 assert.equal(verifyExport({...r,display_note:'备注'},h),true)
 assert.equal(verifyExport(r,null),false)
 assert.throws(()=>receipt(clone(r)))
 for(const change of [z=>z.run_id='other',z=>z.metrics.cost=0,z=>delete z.reviewer,z=>z.rows[0].variant='other',z=>z.rows.pop()]){
  const z=clone(r);change(z)
  assert.equal(verifyExport(z,h),false)
 }
})
test('R37 历史正文压缩及幂等回放，原件清理后拒绝重执行',t=>{
 const store=openStore(':memory:'),p=createProject('receipt',op)
 t.after(()=>store.close());store.save(p)
 const request={expected_version:p.version,data:{raw:'x'.repeat(2048)}}
 let calls=0
 const repeat=()=>store.mutate(p.id,op,'brief.save',request,'k',q=>{calls++;return apply(q,op,'brief.save',request)})
 const first=repeat().result
 store.update(p.id,q=>Object.values(q.requests)[0].result=clone(first))
 const pack=()=>store.compactReceipts(p.id,op,store.get(p.id).version)
 assert.equal(pack().changed,1);assert.equal(pack().changed,0)
 assert.deepEqual(repeat().result,first)
 store.update(p.id,q=>delete q.artifacts[first.ref])
 assert.throws(repeat,/历史结果不可用/)
 assert.equal(calls,1)
})

import {createApp} from '../src/server.ts'
import {Readable} from 'node:stream'
test('R37 30、300、1000 次草稿与五次换岗的回执增量和耗时',async t=>{
 const db=openStore(':memory:'),p=createProject('receipt-budget',op)
 t.after(()=>db.close());db.save(p)
 const {app}=createApp(db,memberPasswords(),undefined,async()=>assert.fail('unexpected transport'))
 assert.equal(app.listening,false)
 const cookie='workbench='+db.login(op),size=q=>Buffer.byteLength(JSON.stringify(q.requests))
 let version=p.version,teamBytes=0,previous=size(p)
 const times=[]
 const draft=(i,v)=>db.mutate(p.id,op,'brief.save',{expected_version:v,data:{raw:'v'+i}},'d'+i,q=>apply(q,op,'brief.save',{data:{raw:'v'+i}}))
 for(let i=1;i<=1000;i++){
   const start=performance.now()
   version=draft(i,version).version
   times.push(performance.now()-start)
   if(![30,300,1000].includes(i))continue
   const before=size(db.get(p.id))
   if(i===30){
     for(let k=0;k<5;k++){
       const body={expected_version:version,members:{director:{account:'dir_budget'+k,name:'新编导',password:'offline-team-test'}}}
       const input=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{
         method:'POST',url:'/api/projects/'+p.id+'/team',headers:{cookie,'idempotency-key':'team'+k}})
       let status,response
       await app.listeners('request')[0](input,{writeHead(s){status=s},setHeader(){},end(txt){response=JSON.parse(txt)}})
       assert.equal(status,200)
       version=response.version
     }
     teamBytes=size(db.get(p.id))-before
     assert.ok(teamBytes<2048)
   }
   const q=db.get(p.id)
   assert.doesNotMatch(JSON.stringify(q.requests),/artifacts|password|notifications/)
   assert.equal(draft(1,p.version).result.data.raw,'v1')
   assert.equal(Object.keys(q.requests).length,i+5)
   t.diagnostic(JSON.stringify({drafts:i,teamBytes,receipt_bytes:size(q),delta:size(q)-previous,
      p95_ms:+times.slice().sort((a,b)=>a-b)[Math.ceil(.95*i)-1].toFixed(3)}))
   previous=size(q)
 }
})

import {partCounts} from '../src/agent-ops.ts'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
test('R30 无定妆图的独立服装同样核对原项目，撤权后仍允许本地独立上传',t=>{
 const db=openStore(':memory:')
 t.after(()=>db.close())
 const {p,board,script,shots}=sample(),key=shots[0].character_ids[0]
 p.wardrobes={coat:{ref:'coat',character_id:key,description:'旧大衣'}}
 const b=put(p,actor,'storyboard',{...board.data,production:{[shots[0].shot_id]:{wardrobe:{[key]:'coat'}}}},board.upstream)
 apply(p,actor,'decide',{ref:b.ref,decision:'approve'});db.save(p)
 const q=createSequel(db.get(p.id),op,'下一集',2,()=>null)
 db.save(q)
 const read=()=>sequelBindings(db.get(q.id),shots,script.data.characters).production[shots[0].shot_id].wardrobe[key]
 const ref=read()
 assert.ok(ref)
 const check=()=>sourceProblems(db.get(q.id),{production:{wardrobe:[q.wardrobes[ref]]}})
 assert.deepEqual(check(),[])
 db.update(p.id,v=>v.members.operations='different')
 assert.equal(read(),undefined)
 assert.ok(check().length)
 const local=db.get(q.id)
 local.wardrobes.own={ref:'own',character_id:key,description:'自行确认'}
 assert.deepEqual(sourceProblems(local,{production:{wardrobe:[local.wardrobes.own]}}),[])
})
test('R02 R25 非本次派工的结果不能抢占空位，采用事件去重',t=>{
 const {p}=setupControl(t,false,'series_promotion')
 const b={task:'dispatch',dispatch_version:2,initial_scope:'empty',dispatch_policy:'fixed',auto_dispatch:true}
 const f=confirmedDispatch(p,actor,{...b,preview_token:previewBatch(p,actor,b).preview_token})
 const brief=p.current.brief
 const part={id:'external',actor,state:'succeeded',plan:{input:{},context:{brief}},result:{data:{facts:[],promotion_analysis:{}}},auto_review:{phase:'passed'}}
 recordParts(p,part)
 assert.equal(p.dependencies.choices[brief],undefined)
 f.jobs.producer='owned'
 recordParts(p,{...part,id:'owned'})
 recordParts(p,part)
 const counts=partCounts(p)
 assert.deepEqual(counts.facts.current,['owned'])
 assert.equal(counts.analysis.adoptions,1)
 assert.equal(p.operations[f.operation_id].initial_selection.fillable.includes('facts'),true)
})
test('R27 R28 运行前台选择差异和未决按钮，核对入口不会新建任务',()=>{
 const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
 const fn=(start,end,ctx={})=>runInNewContext('('+source.slice(source.indexOf('function '+start+'('),source.indexOf('function '+end+'(')).trim()+')',ctx)
 const changes=fn('selectionChanges','storyPage')
 const original={cast:'c',analysis:'a',facts:'f'}
 const check=selection=>Array.from(changes(original,'c',selection,'series_promotion'))
 assert.deepEqual(check(original),[])
 assert.deepEqual(check({...original,analysis:'x'}),['宣推分析'])
 assert.deepEqual(check({...original,facts:null}),['原作事实'])
 const notice=fn('recoveryNotice','usageTaskCard',{x:v=>v})
 let fired,tab
 const generate=fn('generation','jsonEditor',{button:(title,action)=>{fired=action;return title},switchTab:name=>tab=name,
   job:()=>assert.fail('unexpected generation'),recoveryNotice:notice})
 for(const action of ['query','reconcile']){
   const view=generate('writer',{},'重新生成',{state:'awaiting_query',recovery_action:action})
   assert.doesNotMatch(view,/重新生成/);assert.match(view,/核对原任务/)
   fired();assert.equal(tab,'jobs')
 }
})
test('R08 检查真实翻译请求结构、图像引用顺序与指定路径，只用字符串',()=>{
 const config={workspace:'offline',region:'cn',text:'qwen-plus'}
 const dest=routeFor(config.text,config).endpoint
 const line={line_id:'l',speaker_id:'p',text:'你好'}
 const plan={language:'en',cut:[{shot_id:'s',dialogue:[line]}],input_snapshot:{categories:['text','excerpt']}}
 const send=text=>checkWire(plan,config,{stage:'translation',model:config.text,provider:'dashscope'} as any,
   {destination:dest,refs:[],body:{model:config.text,messages:[{role:'system'},{role:'user',content:JSON.stringify({
    target_language:'en',lines:[{shot_id:'s',line_id:'l',speaker_id:'p',source_text:text}]})}]}})
 assert.ok(send('你好'));assert.throws(()=>send('其他'),{code:'provider_scope'})
 const compiled={references:[{ref:'a'},{ref:'b'}],model:'offline',parameters:{},prompt:'test'}
 const check=(refs,path='/api/v1/services/aigc/image-generation/generation')=>checkWire({
    input_snapshot:{categories:['text','reference'],manifest:{refs:compiled.references.map(a=>({...a,digest:'test'}))}}},
    config,{stage:'image',model:'offline',provider:'dashscope'} as any,{destination:new URL(path,dest).href,refs,
    body:{model:'offline',parameters:{},input:{messages:[{role:'user',content:[{image:'data:image/test'},{image:'data:image/test'},{text:'test'}]}]}}},compiled)
 assert.ok(check(['a','b']))
 assert.throws(()=>check(['b','a']),{code:'provider_scope'})
 assert.throws(()=>check(['a','b'],'/api/v1/other'),{code:'provider_scope'})
})
