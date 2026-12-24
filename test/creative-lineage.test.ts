import {memberPasswords} from './login-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {setupControl} from './control-fixture.ts'
import {worker,queue,previewJob,enqueueOperation,previewBatch,confirmedDispatch} from '../src/jobs.ts'
import {actor,op} from './task-fixture.ts'
import {contracts} from '../src/contracts.ts'
import {apply,put} from '../src/workflow.ts'
import {fixture,clone} from '../src/common.ts'
import {Readable} from 'node:stream'
import {createApp} from '../src/server.ts'

for(const variant of ['normal','delete','append'])for(const goal of ['original_validation','series_promotion'])for(const policy of ['fixed','director'])
test('2.1 2.5 2.6 T01 '+[variant,goal,policy].join(' '),async t=>{
const {p,store,calls,reply}=setupControl(t,false,goal);
const b={task:'dispatch',dispatch_policy:policy,auto_dispatch:true};
confirmedDispatch(p,actor,{...b,preview_token:previewBatch(p,actor,b).preview_token});store.save(p);
let input
const bg=worker(store,undefined,async(_,o)=>{const result=reply(o);if(calls.at(-1)==='creative')input=JSON.parse(JSON.parse(o.body).messages[1].content);return result})
await bg.startBriefDispatch(p.id);await bg.idle();const q=store.get(p.id)
const c=q.artifacts[q.current.concept],chars=q.artifacts[q.current.characters]

assert.ok(c,q.brief_dispatch.error);assert.equal(calls.length,policy==='fixed'?4:5)
apply(q,actor,'submit',{ref:c.ref});apply(q,op,'decide',{ref:c.ref,decision:'approve',candidate:c.data.concepts[0].concept_key})
const decision=q.active['1'];const newcards=structuredClone(chars.data);if(variant==='delete')newcards.shift();if(variant==='append')newcards.push({...newcards[0],character_id:'person_123',name:'阿豪'})
apply(q,actor,'characters',{data:newcards})
const b2={task:'writer'}
const job=enqueueOperation(q,actor,{...b2,preview_token:previewJob(q,actor,b2).preview_token}).job

assert.deepEqual(job.plan.input.characters,chars.data)
assert.deepEqual(job.plan.input.selected_concept.character_goals.map(x=>x.character_id),chars.data.map(x=>x.character_id))
assert.equal(q.active['1'],decision)
assert.equal(!!input.promotion_analysis,goal==='series_promotion')
assert.equal(!!input.fact_table,goal==='series_promotion')
t.diagnostic('evidence '+JSON.stringify({test:'T01',variant,goal,policy,calls,decision,
  cast:chars.ref,draft:q.current.characters,creative:c.ref,writer:job.state,
  received:job.plan.input.characters.map(c=>c.character_id),goals:job.plan.input.selected_concept.character_goals.map(c=>c.character_id)}))
})

test('2.2 2.3 2.4 T02 制片重做仅为候选，单独采用分析',async t=>{
const {p,store,calls,reply}=setupControl(t,false,'series_promotion')
let version=1,seen=[]
const bg=worker(store,undefined,async(_,o)=>{
const r=reply(o)
if(calls.at(-1)==='creative'){const x=JSON.parse(JSON.parse(o.body).messages[1].content);seen.push({role:x.characters[0].name,analysis:x.promotion_analysis.core_promise})}
if(calls.at(-1)==='producer'&&version===2){const j=await r.json(),msg=j.choices[0].message;const out=JSON.parse(msg.content);out.result.promotion_analysis.core_promise='错过末班车';out.result.proposed_characters[0].name='阿新';msg.content=JSON.stringify(out);return Response.json(j)}
return r
})
const send=async (z,b)=>{const {job}=enqueueOperation(z,actor,{...b,preview_token:previewJob(z,actor,b).preview_token});store.save(z);await bg.start(z.id,job.id);await bg.idle();return store.get(z.id).jobs[job.id]}
let j=await send(p,{task:'producer'});let z=store.get(p.id)
const cards=apply(z,actor,'characters',{data:j.result.data.proposed_characters})
let first=await send(z,{task:'creative'})
version=2
let j2=await send(store.get(p.id),{task:'producer',use_submitted_brief:true,retry_of:j.id})
z=store.get(p.id)

assert.equal(j2.state,'succeeded')
await send(z,{task:'creative',retry_of:first.id})
assert.deepEqual(seen,[{role:'阿哲',analysis:'分别'},{role:'阿哲',analysis:'分别'}])
z=store.get(p.id)
const choice={brief:z.current.brief,part:'analysis',job_id:j2.id,base_ref:j.id}
assert.throws(()=>apply(z,op,'producer.choose',choice))
apply(z,actor,'producer.choose',choice)
assert.throws(()=>apply(z,actor,'producer.choose',choice))
const newer=await send(z,{task:'creative'})
assert.equal(newer.state,'succeeded')
assert.deepEqual(seen.at(-1),{role:'阿哲',analysis:'错过末班车'})
t.diagnostic('evidence '+JSON.stringify({test:'T02',seen,calls}))
const latest=store.get(p.id)
const field=cards.data[0].character_id+'/name'
const patch={producer_patch:{job_id:j2.id,base_ref:cards.ref,fields:[field]}}
assert.throws(()=>apply(latest,op,'characters',patch))
const changed=apply(latest,actor,'characters',patch)
assert.deepEqual(changed.data[0],{...cards.data[0],name:'阿新'})
assert.throws(()=>apply(latest,actor,'characters',patch))
const group={producer_group:{job_id:j.id,base_ref:changed.ref}}
assert.deepEqual(apply(latest,actor,'characters',group).data,cards.data)
assert.throws(()=>apply(latest,actor,'characters',group))
})

function routes(t:any,mode?:string){
  const c=setupControl(t)
  if(mode==='mock')process.env.MODEL_MODE='mock'
  const {store,p,reply}=c
  store.save(p)
  const {app,background}=createApp(store,memberPasswords(),undefined,async(_,opts)=>reply(opts!))
  assert.equal(app.listening,false)
  const route=app.listeners('request')[0] as any
  let key=0
  async function post(path:string,body:any,account=actor){
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({expected_version:store.get(p.id).version,...body}))]),
      {method:'POST',url:'/api/projects/'+p.id+'/'+path,headers:{cookie:'workbench='+store.login(account),'idempotency-key':'offline-'+(++key)}})
    let status=0,result:any
    await route(req,{setHeader(){},writeHead(code:number){status=code},end(s:string){result=JSON.parse(s)}})
    return {status,...result}
  }
  async function get(account:string){
    const req=Object.assign(Readable.from([]),{method:'GET',url:'/api/projects/'+p.id,headers:{cookie:'workbench='+store.login(account)}})
    let status=0,result:any
    await route(req,{setHeader(){},writeHead(code:number){status=code},end(s:string){result=JSON.parse(s)}})
    return {status,...result}
  }
  return {...c,post,get,background}
}

for(const mode of ['mock','remote'])test('2.1 只提交零工单 '+mode,async t=>{
 const {p,store,post,calls,background}=routes(t,mode)
 const result=await post('brief/submit',{data:{raw:'只提交新版需求'},submit_only:true,auto_dispatch:false},op)
 assert.equal(result.status,200)
 await background.idle()
 assert.deepEqual(calls,[])
 assert.deepEqual(store.get(p.id).jobs,{})
})
test('2.5 同名候选送审后另存和撤回',t=>{
 const {p}=setupControl(t)
 apply(p,actor,'characters',{data:fixture.script.characters})
 const data=clone(contracts.creative.examples[0].output.result)
 for(const c of data.concepts)c.character_goals=fixture.script.characters.map(({character_id,goal})=>({character_id,goal}))
 const a=put(p,actor,'concept',data,p.current.brief)
 apply(p,actor,'submit',{ref:a.ref})
 const b=apply(p,actor,'artifact',{type:'concept',data:clone(data)})
 assert.notEqual(a.manifest,b.manifest)
 assert.throws(()=>apply(p,actor,'submit',{ref:b.ref}))
 const approve=(q,who=op)=>apply(q,who,'decide',{ref:a.ref,decision:'approve',candidate:data.concepts[0].concept_key})
 assert.equal(approve(clone(p)).artifact_ref,a.ref)
 assert.throws(()=>approve(p,actor))
 apply(p,actor,'withdraw',{ref:a.ref})
 assert.throws(()=>approve(p))
})

test('2.8 T14 F11 F12 团队可见性和脱敏占位往返',async t=>{
 const {post,get,p,store,calls,background}=routes(t)
 const text='普通链接 https://example.org/?topic=story 和签名 https://example.org/?sign=private123'
 const res=await post('brief/submit',{data:{raw:text},submit_only:true},op)
 assert.equal(res.status,200)
 assert.ok(!JSON.stringify(res).includes('private123'))
 const a=await get(op), b=await get(actor), owner=await get(p.members.owner)
 assert.deepEqual([a.status,b.status,owner.status],[200,200,200])
 assert.ok(a.brief.raw.includes('?topic=story'))
 assert.ok(a.brief.raw.includes('[已隐藏]'))
 assert.deepEqual(a.producer_candidates,b.producer_candidates)
 assert.ok(Array.isArray(b.producer_candidates))
 assert.equal(owner.producer_candidates,undefined)
 assert.ok(!JSON.stringify([a,b,owner]).includes('private123'))
 const save=await post('brief',{data:a.brief},op)
 assert.equal(save.status,200)
 assert.equal(store.get(p.id).brief.raw,text)
 assert.equal((await post('brief',{data:{raw:a.brief.raw+'x'}},op)).status,409)
 assert.equal((await get('outside_team')).status,403)
 assert.deepEqual(calls,[])
 // Use the known synthetic brief for a real, non-empty handoff through the request handler.
 const live=store.get(p.id)
 apply(live,op,'brief.submit',{data:clone(p.artifacts[p.current.brief].data)})
 const job=queue(live,actor,{task:'producer'})
 store.save(live)
 await background.start(p.id,job.id)
 await background.idle()
 const handed=await get(op)
 assert.equal(handed.producer_candidates.length,1)
 assert.equal(handed.producer_candidates[0].id,job.id)
 assert.deepEqual(handed.producer_candidates,(await get(actor)).producer_candidates)
 assert.equal((await get(p.members.owner)).producer_candidates,undefined)
 assert.equal(handed.dependencies,undefined)
 assert.ok(!JSON.stringify(handed.producer_candidates).includes('raw_response'))
})

for(const intent of ['roles','facts','analysis'])test('2.2 T02 限定重做范围 '+intent,async t=>{
  const {p,store,reply}=setupControl(t,false,'series_promotion')
  const bg=worker(store,undefined,async(_,o)=>reply(o))
  const j=queue(p,actor,{task:'producer',intent})
  store.save(p)
  await bg.start(p.id,j.id)
  await bg.idle()
  const q=store.get(p.id)
  assert.equal(q.jobs[j.id].state,'succeeded')
  assert.equal(q.dependencies.parts[j.id].intent,intent)
  assert.equal(q.dependencies.choices[q.current.brief],undefined)
  for(const part of ['roles','facts','analysis']){
    const accept=()=>part==='roles'
      ?apply(q,actor,'characters',{producer_group:{job_id:j.id,base_ref:null}})
      :apply(q,actor,'producer.choose',{job_id:j.id,part,brief:q.current.brief,base_ref:null})
    if(part===intent)assert.ok(accept())
    else assert.throws(accept)
  }
})

test('2.1 F01 新派工要求明确策略与空白填充，不能更换目标',t=>{
 const {p}=setupControl(t)
 const request={task:'dispatch',dispatch_version:2,initial_scope:'empty',dispatch_policy:'fixed'}
 for(const change of [{dispatch_policy:undefined},{initial_scope:'replace'},{dispatch_policy:'director'}])
   assert.throws(()=>previewBatch(p,actor,{...request,...change}),{code:'preview_changed'})
 const preview=previewBatch(p,actor,request)
 assert.throws(()=>confirmedDispatch(p,actor,{...request,initial_scope:'replace',preview_token:preview.preview_token}),{code:'preview_changed'})
 assert.deepEqual(p.jobs,{})
})
