import {memberPasswords} from './login-fixture.ts'
import {sample,actor,op,masterFixture} from './task-fixture.ts'
import {finished} from 'node:stream/promises'
import {Writable} from 'node:stream'
import {writeFileSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createApp,verifiedDownload} from '../src/server.ts'
import {createProject,openStore,role} from '../src/store.ts'
import {apply,put} from '../src/workflow.ts'
import {previewBatch,planLocalizedVideos,queue,worker} from '../src/jobs.ts'
import {createSequel,sequelBindings} from '../src/episodes.ts'
import {accounting} from './ledger-fixture.ts'
import {Readable} from 'node:stream'
import test from 'node:test'
import assert from 'node:assert/strict'
import {incident,monitor,operationsView} from '../src/agent-ops.ts'
import {producerStatus} from '../src/producer-parts.ts'
import {jobAvailability,promptRequests,previewContinuation,previewJob,confirmedDispatch,checkDataPolicy} from '../src/jobs.ts'
import {setupControl} from './control-fixture.ts'
import {linkJob,setPaused} from '../src/operations.ts'
import {pendingJob} from '../src/task-identity.ts'
import {verifyDownload} from '../src/workflow.ts'
import {fixture,clone,hash,id} from '../src/common.ts'
import {auditHistory} from '../src/dependency-impact.ts'
import {quoteEvidence,evidenceIndex} from '../src/evidence-index.ts'
import {tickets} from '../src/review-policy.ts'

// Drive the HTTP handler directly. No listening socket or external transport.
function handler(db){
  const {app}=createApp(db,memberPasswords(),undefined,async()=>assert.fail('unexpected transport'))
  assert.equal(app.listening,false)
  return async function req(who,url,body?,key='x'){
    const input=Object.assign(Readable.from([Buffer.from(JSON.stringify(body??{}))]),{
      method:body?'POST':'GET',url:'/api/projects'+url,
      headers:{cookie:'workbench='+db.login(who),'idempotency-key':key}
    })
    let status,data
    await app.listeners('request')[0](input,{writeHead(s){status=s},setHeader(){},end(txt){data=JSON.parse(txt)}})
    return {status,data}
  }
}

test('R35 清理须有凭证',async t=>{
 const {store,get,reserve,receipt}=accounting(t)
 const req=handler(store)
 reserve('known',6);receipt('known',5,1,{state:'failed'})
 const url='/'+get().id+'/jobs/cleanup'
 for(const [key,token] of [['wrong','bad'],['omitted',undefined]]){
  const before=get()
  const res=await req(op,url,{expected_version:before.version,token},key)
  assert.equal(res.status,409)
  assert.deepEqual(Object.keys(get().jobs),['known'])
 }
})

test('R36 兼任待办',async t=>{
 const db=openStore(':memory:'),req=handler(db)
 t.after(()=>db.close())
 for(const director of [op,actor]){
  const p=createProject('offline',op,{director})
  apply(p,op,'brief.submit',{data:{raw:'两个朋友在车站道别。'}})
  db.save(p)
  const list=(await req(director,'')).data
  const row=list.find(x=>x.id===p.id)
  assert.equal(role(p,director,'director'),'director')
  assert.equal(row.task_state.my_turn,true)
 }
})

test('R30 续集不能自动采用冻结文件',async t=>{
 t.after(()=>{delete process.env.INREEL_FROZEN_RELEASES})
 const {p,board,script}=sample(),id=script.data.characters[0].character_id
 const ref='portrait@v1'
 p.assets[ref]={kind:'image',file:'metadata-only',ref,character_id:id,sha256:'sim',bytes:22,job_id:'src'}
 p.jobs.src={id:'src',state:'succeeded',release_id:'old',plan:{task:'reference',character_id:id}}
 board.data.references={[id]:ref}
 apply(p,actor,'decide',{step:3,ref:board.ref,decision:'approve'})
 process.env.INREEL_FROZEN_RELEASES='old'
 const next=createSequel(p,op,'下一集',2,()=>null)
 assert.ok(next.episode.import_summary.issues.length)
 assert.equal(sequelBindings(next,board.data.shots,script.data.characters).references[id],undefined)
 delete process.env.INREEL_FROZEN_RELEASES
})

test('R32 批次登记真实候选',async t=>{
 t.after(()=>{delete process.env.INREEL_FROZEN_RELEASES})
 for(const condition of ['usable','frozen','rejected','noCandidate','changed']){
  const {p,board,shots}=sample()
  p.languages=['zh-CN','en']
  const {shot_id}=shots[0]
  const cut=put(p,actor,'cut',{cut:[{shot_id,dialogue:[]}]},null)
  for(const [slot,ref] of [['3',board.ref],['4',cut.ref]]){
     const id='check'+slot;p.active[slot]=id;p.confirmations[id]={ref:id,artifact_ref:ref}
  }
  masterFixture(p)
  const frame='room@v1';p.assets[frame]={kind:'image',ref:frame,placeholder:true}
  board.data.keyframes[shot_id]=frame
  const lang=put(p,actor,'language',{reviewed:true,lines:[]},p.active['4'],'en')
  const body={task:'video',localized_batch:true,language:'en',models:{video:'wan2.7-i2v'}}
  const j=p.jobs.v1={id:'v1',state:'succeeded',plan:{task:'video',shot_id,language:'en',context:{language:lang.ref}},release_id:'old'}
  if(condition==='frozen')process.env.INREEL_FROZEN_RELEASES='old'
  const a={ref:'en1',kind:'video',language:'en',localized:true,shot_id,board_ref:board.ref,spoken_dialogue:[],duration_ms:5000,sha256:'aaa',job_id:'v1'}
  if(condition==='rejected')a.human_review={decision:'reject'}
  if(condition!=='noCandidate')p.assets.en1=a
  const pv=()=>previewBatch(p,actor,body)
  const first=pv()
  if(condition==='changed'){delete p.assets.en1;p.assets.en2={...a,ref:'en2',sha256:'bbb'}}
  const second=pv()
  const id=planLocalizedVideos(p,actor,'en',body.models,second.preview_token)
  const o=p.operations[id]
  const item=o.items[0]
  if(condition==='changed'){
    assert.notEqual(first.preview_token,second.preview_token)
    assert.equal(item.candidates[0].ref,'en2')
  }else if(condition==='usable'){
    assert.equal(item.state,'awaiting_selection')
    assert.equal(item.candidates[0].ref,'en1')
  }else if(condition==='frozen'){
    assert.equal(item.state,'needs_confirmation')
    assert.equal(first.stages.length,0)
  }else assert.equal(item.state,'planned')
  delete process.env.INREEL_FROZEN_RELEASES
 }
})

test('R31 内部母版不可自动转交付',async t=>{
 const {p}=sample('下一站',{target_languages:['en']})
 const approval=masterFixture(p)
 const item=p.artifacts[approval.artifact_ref]
 const verify=()=>{try{return verifyDownload(p,op,item).historical?'historical':'current'}catch(e){return e.code}}
 assert.equal(verify(),'internal_master')
 apply(p,op,'languages',{languages:['zh-CN']})
 assert.equal(verify(),'internal_master')
 delete approval.delivery_allowed
 assert.equal(verify(),'internal_master')
 apply(p,op,'brief.submit',{data:clone(p.artifacts[p.current.brief].data),replace_delivery_scope:true})
 assert.deepEqual(p.languages,['en'])
 apply(p,op,'brief.submit',{data:{raw:'第二份需求仅做英文',target_languages:['en']}})
 assert.equal(verify(),'internal_master')
})

test('R33 R34 换岗原子性和通知',async t=>{
 const db=openStore(':memory:'),req=handler(db)
 t.after(()=>db.close())
 const p=createProject('handoff',op)
 apply(p,op,'brief.submit',{data:{raw:'夜里，两位朋友在车站告别。'}})
 db.save(p)
 const reqTeam=(name,v)=>req(op,'/'+p.id+'/team',{expected_version:v,members:{director:{account:name,name:'新编导',password:'offline-team-test'}}},name)
 const old=db.get(p.id).version
 db.update(p.id,project=>{project.title='换名'})
 const out=await reqTeam('dir_synthetic',old)
 assert.equal(out.status,409)
 assert.ok(!db.user('dir_synthetic'))
 const ok=await reqTeam('dir_fresh',db.get(p.id).version)
 const q=db.get(p.id)
 assert.equal(ok.status,200)
 assert.equal(q.members.director,'dir_fresh')
 assert.equal((await req(actor,'/'+p.id)).status,403)
 assert.equal((await req('dir_fresh','/'+p.id)).data.notifications.length,1)
 assert.ok((await req('dir_fresh','')).data[0].task_state.my_turn)
})

test('R29 查询拒绝保留未决',async t=>{
 const {store,get,update,reserve,report,operation}=accounting(t)
 const req=handler(store)
 reserve('old',4)
 update(p=>{
  const j=p.jobs.old, o=p.operations[operation.id]
  o.kind='video';o.tasks=['video'];o.scope='media'
  Object.assign(j,{plan:{task:'video',agent:'vfx',context:{},shot_id:'S01'},state:'awaiting_query',operation_key:'op-key',identity:'same',provider_job_id:'fake-task-id',provider_receipts:{}})
  linkJob(o,j,false)
})
 const show=key=>{const p=get(), j=p.jobs.old
  assert.equal(j.state,'awaiting_query',key)
  assert.equal(pendingJob(p,'next_dir',{},j.plan,j.operation_key,j.identity,true)?.id,'old',key)
  assert.equal(report().unknown,1)
  assert.equal(report().calls.length,1)
  assert.equal(report().money.CNY.reserved,4)
 }
 show('before')
 const jobUrl='/'+get().id+'/jobs/old'
 assert.equal((await req(actor,jobUrl)).data.recovery_action,'query')
 const res=await req(op,'/'+get().id+'/team',{expected_version:get().version,members:{director:{account:'next_dir',name:'新编导',password:'offline-team-test'}}})
 assert.equal(res.status,200)
 assert.equal(get().members.director,'next_dir')
 show('beforeWorker')
 const observed=await req('next_dir',jobUrl)
 assert.equal(observed.data.query_available,false)
 assert.equal(observed.data.recovery_action,'reconcile')
 assert.equal((await req('next_dir',jobUrl+'/query',{})).status,403)
 await worker(store,undefined,async()=>{throw Error('no outbound')}).start(get().id,'old',true)
 show('after')
})

test('R03 预览后目标另存',()=>{
 const {p}=sample()
 apply(p,actor,'characters',{data:clone(fixture.script.characters)})
 const body={task:'creative'}
 const a=previewJob(p,actor,body)
 const previous=p.current.concept
 p.notifications.push({id:'unrelated'})
 assert.equal(previewJob(p,actor,body).preview_token,a.preview_token)
 put(p,actor,'concept',{manual:true},p.current.brief)
 assert.throws(()=>queue(p,actor,{...body,preview_token:a.preview_token}),{code:'preview_changed'})
 p.current.concept=previous
 assert.throws(()=>queue(p,actor,{...body,preview_token:a.preview_token}),{code:'preview_changed'})
})
test('R05 恢复保留预算原因',()=>{
 const {p}=sample(),j=queue(p,actor,{task:'producer'}),o=p.operations[j.operation_id]
 o.holds={budget_exhausted:{reason:'预算不足'}}
 setPaused(p,actor,o.id,true)
 assert.ok(setPaused(p,actor,o.id,false).paused)
})
test('R06 R16 R17 整版身份、需求与历史批准',()=>{
 const {p,shots}=sample()
 const make=i=>queue(p,actor,{task:'prop_plan',shot_id:shots[i].shot_id})
 const j=make(0)
 assert.equal(make(1).id,j.id)
 assert.ok(j.plan.input_snapshot.manifest.reads[p.current.brief].includes('requirements'))
 assert.equal(auditHistory(p)[0].evidence,'verified')
 const copy=clone(p);delete copy.confirmations[p.active[2]]
 assert.equal(auditHistory(copy)[0].evidence,'incomplete')
 const replaced=clone(p)
 replaced.confirmations[replaced.active[2]].artifact_ref=p.current.brief
 assert.equal(auditHistory(replaced)[0].evidence,'conflict')
 j.plan.input_snapshot.dependency_digest='x'
 assert.equal(auditHistory(p)[0].evidence,'conflict')
})
test('R14 R15 条件、否定与实体',()=>{
 for(const sentence of ['他去上海的传闻是假的。','如果他去上海，就会错过末班车。']){
 const {p,brief}=sample(sentence)
 assert.notEqual(quoteEvidence(evidenceIndex(p,brief),'去上海').reason,'verified')
 }
 const key=message=>tickets([{message,category:'production'}],'creative')[0].root_id
 assert.notEqual(key('皮包颜色'),key('围巾颜色'))
 assert.equal(key('衬衣颜色'),key('衬衫颜色'))
})
for(const mode of ['pause','edit','replace'])test('R02 R04 交接与最终回包 '+mode,async t=>{
 const {p,store,calls,reply}=setupControl(t)
 const b={task:'dispatch',dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty',auto_dispatch:true}
 const f=confirmedDispatch(p,actor,{...b,preview_token:previewBatch(p,actor,b).preview_token})
 store.save(p)
 const bg=worker(store,undefined,async(_,o)=>{
  const result=reply(o)
  if(mode!=='edit'&&calls.length===4)store.update(p.id,q=>setPaused(q,actor,f.operation_id,true))
  if(mode==='edit'&&calls.length===2)store.update(p.id,q=>apply(q,actor,'characters',{data:clone(fixture.script.characters)}))
  return result
 })
 await bg.startBriefDispatch(p.id);await bg.idle()
 assert.equal(store.get(p.id).current.concept,undefined)
 if(mode==='edit')assert.equal(calls.length,2)
 else{
  bg.recover();await bg.idle()
  assert.equal(store.get(p.id).current.concept,undefined)
  if(mode==='replace')store.update(p.id,q=>put(q,actor,'concept',{manual:true},q.current.brief))
  store.update(p.id,q=>setPaused(q,actor,f.operation_id,false))
  bg.wake(p.id,f.operation_id);await bg.idle()
  bg.wake(p.id,f.operation_id);await bg.idle()
  const q=store.get(p.id)
  assert.equal(q.current.concept,'concept@v1')
  assert.equal(calls.length,4)
  const job=q.jobs[q.brief_dispatch.jobs.creative]
  if(mode==='replace'){
    assert.equal(job.state,'superseded')
    assert.equal(q.artifacts[q.current.concept].data.manual,true)
  }else{
    assert.equal(jobAvailability(q,job).available,true)
    put(q,actor,'concept',{manual:true},q.current.brief)
    assert.equal(jobAvailability(q,job).available,false)
    assert.ok(jobAvailability(q,job).readable)
  }
 }
})

test('R08 翻译原对白不能仅凭 text 授权发送，旧计划同样拒绝',()=>{
 const {p}=sample()
 p.languages=['zh-CN','en']
 masterFixture(p)
 const plan=previewJob(p,actor,{task:'translate',language:'en'}).plan
 p.provider_policy={fake:['text']}
 assert.throws(()=>checkDataPolicy(p,plan,'fake','cn'),{code:'provider_scope'})
 p.provider_policy.fake.push('excerpt')
 checkDataPolicy(p,plan,'fake','cn')
 plan.input_snapshot.categories=['text']
 assert.throws(()=>checkDataPolicy(p,plan,'fake','cn'),{code:'provider_scope'})
})
test('R37 新草稿只存指针，连续编辑后原键重放返回原稿',async t=>{
 const db=openStore(':memory:'),req=handler(db),p=createProject('draft',op)
 t.after(()=>db.close())
 db.save(p)
 const draft={expected_version:p.version,data:{raw:'A'.repeat(8192)}}
 const saved=await req(op,'/'+p.id+'/brief',draft,'first')
 assert.equal(saved.status,200)
 await req(op,'/'+p.id+'/brief',{...draft,expected_version:saved.data.version,data:{raw:'second'}},'second')
 const replay=await req(op,'/'+p.id+'/brief',draft,'first')
 assert.equal(replay.data.replay,true)
 assert.deepEqual(replay.data.result,saved.data.result)
 assert.equal(Object.keys(db.get(p.id).requests).length,2)
 assert.ok(JSON.stringify(db.get(p.id).requests).length<1024)
})
test('R29 工单误标为终态时独立账本继续查重',t=>{
 const {get,reserve,update}=accounting(t)
 reserve('unknown')
 update(p=>Object.assign(p.jobs.unknown,{state:'failed',operation_key:'same'}))
 assert.throws(()=>pendingJob(get(),actor,{},{task:'producer'},'same','new',true),{code:'unknown_confirmation_required'})
})

test('R11 制片审核规则改变，仅复审原答复，旧选择不自动替换',async t=>{
 const {p,store,calls,reply}=setupControl(t,false,'series_promotion')
 const bg=worker(store,undefined,async(_,o)=>reply(o))
 const original=queue(p,actor,{task:'producer'})
 store.save(p)
 await bg.start(p.id,original.id)
 const q=store.get(p.id)
 assert.equal(producerStatus(q,original.id),'current')
 assert.equal(monitor(q,[])[0].adopted,1)
 assert.equal(monitor(q,[])[0].confirmed,0)
 const cast=apply(q,actor,'characters',{producer_group:{job_id:original.id,base_ref:null}})
 const edited=clone(cast.data)
 edited[0].name='改名'
 const partial=apply(q,actor,'characters',{data:edited})
 assert.ok(partial.basis.roles.includes(original.id))
 assert.deepEqual(partial.role_sources[edited[0].character_id+'/name'],[])
 q.text_review_rules=[{id:'check',source:'测试',version:'2',scope:'制片',text:'核对原作'}]
 assert.equal(producerStatus(q,original.id),'review_required')
 const body={task:'producer',resume_review:original.id,refresh_review:true}
 const retry=queue(q,actor,{...body,preview_token:previewContinuation(q,actor,body).preview_token})
 store.save(q)
 await bg.start(p.id,retry.id)
 const final=store.get(p.id)
 assert.equal(final.jobs[retry.id].state,'succeeded',JSON.stringify(final.jobs[retry.id].error))
 assert.equal(producerStatus(final,retry.id),'current')
 assert.equal(final.dependencies.choices[final.current.brief].facts,original.id)
 assert.deepEqual(calls,['producer','review:brief_preparation','review:brief_preparation'])
 const replacement=apply(final,actor,'characters',{producer_group:{job_id:retry.id,base_ref:partial.ref}})
 assert.deepEqual(replacement.basis.roles,[retry.id])
 assert.equal(replacement.parent_ref,partial.ref)
})
test('R01 R09 预览隐藏带凭证链接，拒绝策略缺失和隐式重制',async t=>{
 const db=openStore(':memory:'),req=handler(db)
 t.after(()=>db.close())
 const {p}=sample('在车站等她 https://example.invalid/abc?token=DO_NOT_EXPOSE')
 db.save(p)
 const url='/'+p.id+'/jobs/preview'
 const result=await req(actor,url,{task:'producer',use_submitted_brief:true})
 assert.equal(result.status,200)
 assert.doesNotMatch(JSON.stringify(result.data),/DO_NOT_EXPOSE|"agent_prompt":/)
 for(const extra of [{},{retry:true},{dispatch_policy:'fixed',initial_scope:'empty',dispatch_version:2,regenerate:true}]){
   assert.equal((await req(actor,url,{task:'dispatch',...extra})).status,409)
 }
})
test('R27 事故解除需要单独资格和对应时点，保留人工暂停',async t=>{
 const {store,get,update,operation}=accounting(t),req=handler(store)
 update(p=>{incident(p,'producer','unknown_resend');setPaused(p,actor,operation.id,true)})
 const at=get().action_holds.producer.at
 const prior=process.env.INREEL_INCIDENT_REVIEWER
 t.after(()=>{if(prior)process.env.INREEL_INCIDENT_REVIEWER=prior;else delete process.env.INREEL_INCIDENT_REVIEWER})
 delete process.env.INREEL_INCIDENT_REVIEWER
 const clear=(stamp:string)=>req(op,'/'+get().id+'/operations/producer/clear-incident',{note:'测试证据',expected_version:get().version,at:stamp})
 assert.equal((await clear(at)).status,403)
 process.env.INREEL_INCIDENT_REVIEWER=op
 assert.equal((await clear('earlier')).status,409)
 assert.equal((await clear(at)).status,200)
 assert.equal(get().action_holds.producer,undefined)
 assert.equal(get().operations[operation.id].paused,true)
 assert.equal(store.book.calls(get().id).length,0)
})

test('R19 试做选片不能自动进入正式版，升为正式后冻结也须停止',()=>{
 const {p,board,shots}=sample()
 const first=shots[0].shot_id
 p.jobs.test={id:'test',state:'succeeded',release_id:'trial-v1',plan:{task:'video',purpose:'trial'}}
 const select=(shot_id,ref)=>apply(p,actor,'select',{shot_id,ref,decision:'accept',note:'仅检查元数据'})
 for(const shot of shots){
   const ref=shot.shot_id+'@v1'
   p.assets[ref]={kind:'video',board_ref:board.ref,ref,sha256:ref,shot_id:shot.shot_id,duration_ms:shot.duration_ms,
     ...(first===shot.shot_id?{job_id:'test'}:{})}
   select(shot.shot_id,ref)
 }
 const ref=p.selected[first]
 assert.ok(ref)
 apply(p,actor,'decide',{ref:board.ref,decision:'approve'})
 assert.equal(p.selected[first],undefined)
 const cut=()=>apply(p,actor,'artifact',{type:'cut',data:{}})
 p.selected[first]=ref
 assert.throws(cut,{code:'trial_review'})
 delete p.selected[first]
 select(first,ref)
 assert.equal(p.assets[ref].promoted.approval,p.active[3])
 assert.ok(cut().ref)
 const prior=process.env.INREEL_FROZEN_RELEASES
 try{
   process.env.INREEL_FROZEN_RELEASES='trial-v1'
   assert.throws(cut,{code:'source_changed'})
 }finally{if(prior)process.env.INREEL_FROZEN_RELEASES=prior;else delete process.env.INREEL_FROZEN_RELEASES}
})
test('R18 R20 已绑定主场景无重复提示，分镜确认前后都核对文件摘要',()=>{
 const {p,board,shots}=sample(),shot_id=shots[0].shot_id
 const ref='scene@v1'
 p.assets[ref]={ref,sha256:'valid',kind:'image',reference_kind:'location'}
 const saved=apply(p,actor,'artifact',{type:'storyboard',data:{...board.data,production:{[shot_id]:{location:ref}}}})
 assert.ok(!promptRequests(p).some(r=>r.task==='location_reference'&&r.shot_id===shot_id))
 const decide=()=>apply(p,actor,'decide',{ref:saved.ref,decision:'approve'})
 p.assets[ref].sha256='changed'
 assert.throws(decide,/参考文件已变化/)
 p.assets[ref].sha256='valid'
 decide()
 const plan=()=>previewJob(p,actor,{task:'video',purpose:'formal',board_ref:saved.ref,shot_id,prompt_only:true,
   video_mode:'references',reference_images:[{ref,role:'场景'}]})
 assert.ok(plan().preview_token)
 p.assets[ref].sha256='changed'
 assert.throws(decide,/参考文件已变化/)
 assert.throws(plan,{code:'source_changed'})
})
test('R07 旧分镜的道具规划不能按同镜号在新分镜上采用',()=>{
 const {p,shots}=sample(),shot_id=shots[0].shot_id
 const old=queue(p,actor,{task:'prop_plan',shot_id})
 old.state='succeeded'
 old.result={data:{props:[{prop_id:'bag',shot_ids:[shot_id]}]}}
 const body={task:'prop_reference',shot_id,prop_id:'bag',prop_plan_job_id:old.id,prop_shot_ids:[shot_id],task_request:'手提包',prompt_only:true}
 assert.ok(previewJob(p,actor,body).preview_token)
 const data=clone(p.artifacts[p.current.storyboard].data)
 apply(p,actor,'artifact',{type:'storyboard',data})
 assert.throws(()=>previewJob(p,actor,body),{code:'source_changed'})
})
test('R25 已归档任务仍能按冻结版本定位',t=>{
 const {get,store}=accounting(t),p=get()
 const prior=process.env.INREEL_FROZEN_RELEASES
 t.after(()=>{if(prior)process.env.INREEL_FROZEN_RELEASES=prior;else delete process.env.INREEL_FROZEN_RELEASES})
 process.env.INREEL_FROZEN_RELEASES='blocked'
 p.archived_jobs={j:{id:'j',release_id:'blocked',state:'failed',plan:{task:'producer'},archived:true}}
 assert.equal(operationsView(p,store.book,op).impact[0].job,'j')
})

test('R12 旧创意缺少锁定角色时不能通过①，新需求只检查本版角色',()=>{
 const {p,brief}=sample()
 const legacy=put(p,actor,'concept',{concepts:[]},brief.ref)
 assert.throws(()=>apply(p,actor,'submit',{ref:legacy.ref}),/历史创意缺少角色依据/)
 apply(p,actor,'characters',{data:clone(fixture.script.characters)})
 assert.throws(()=>apply(p,actor,'submit',{ref:legacy.ref}),/历史创意缺少角色依据/)
 const b={task:'dispatch',dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty'}
 assert.throws(()=>previewBatch(p,actor,b),{code:'preview_changed'})
 apply(p,op,'brief.submit',{data:{raw:'全新的需求'}})
 const token=previewBatch(p,actor,b).preview_token
 assert.equal(confirmedDispatch(p,actor,{...b,preview_token:token}).step,'producer')
})

test('R23 文件校验后同名替换，范围读取仍来自已验证的文件句柄',async t=>{
 const path=join(process.env.DATA_DIR??tmpdir(),id()+'.txt')
 writeFileSync(path,'original',{flag:'wx'})
 t.after(()=>unlinkSync(path))
 let content='',status
 const response=Object.assign(new Writable({write(chunk,_,done){content+=chunk.toString();done()}}),{
   writeHead(s){status=s}
 })
 const request={method:'GET',headers:{range:'bytes=1-4'}}
 const download=(cb)=>verifiedDownload(request as any,response as any,path,'text/plain','example.txt',{sha256:hash('original')},cb)
 await assert.rejects(download(()=>{throw Error('access revoked')}),/access revoked/)
 assert.equal(status,undefined)
 await download(()=>{
   unlinkSync(path)
   writeFileSync(path,'replaced',{flag:'wx'})
 })
 await finished(response)
 assert.equal(status,206)
 assert.equal(content,'rigi')
 await assert.rejects(download(()=>assert.fail()),{code:'delivery_changed'})
})
