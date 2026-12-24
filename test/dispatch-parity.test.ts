import assert from 'node:assert/strict'
import test from 'node:test'
import {actor,op} from './task-fixture.ts'
import {createProject,openStore} from '../src/store.ts'
import {apply,put} from '../src/workflow.ts'
import {worker} from '../src/jobs.ts'
import {setupControl,raw} from './control-fixture.ts'
import {beginDispatch,setPaused} from '../src/operations.ts'

for(const personal of [true,false])test('E01 程序派工从制片开始，不创建虚构导演答复 '+personal,async t=>{
  const p=createProject('派工',op,personal?{director:op}:{})
  const brief=apply(p,op,'brief.submit',{data:{raw:'《末班车之后》阿哲和小林在车站分别。'}})
  p.brief_dispatch={brief_ref:brief.ref,dispatch_policy:'fixed',status:'running',step:'producer',jobs:{},offer_concepts:personal}
  const store=openStore(':memory:')
  t.after(()=>store.close())
  store.save(p)
  await worker(store,undefined,async()=>assert.fail()).startBriefDispatch(p.id)
  const q=store.get(p.id),flow=q.brief_dispatch!
  assert.equal(flow.status,'completed',flow.error)
  assert.ok(flow.operation_id)
  assert.equal(flow.jobs.director,undefined)
  assert.ok(Object.values(flow.jobs).every(id=>q.jobs[id].operation_id===flow.operation_id))
  assert.equal(q.artifacts[q.current.concept].status,personal?'pending_review':'draft')
  assert.equal(q.active['1'],undefined)
})

for(const goal of ['original_validation','series_promotion'])for(const personal of [true,false])
test('E01/E20 同一份模拟答复只少一次导演请求 '+goal+' '+personal,async t=>{
  const {p,store,calls,reply}=setupControl(t,personal,goal)
  const results=[]
  for(const policy of ['director','fixed']){
    const state=structuredClone(p)
    apply(state,op,'brief.save',{data:{raw:'一个更新的未提交草稿'}})
    const flow=beginDispatch(state,op,{auto_dispatch:true,offer_concepts:true,...(policy==='fixed'?{dispatch_policy:policy}:{})},true)
    assert.equal(flow.dispatch_policy,policy)
    assert.equal(beginDispatch(state,state.members.director,{auto_dispatch:true,dispatch_policy:'director'}).operation_id,flow.operation_id)
    store.save(state)
    const bg=worker(store,undefined,async(_,opts)=>reply(opts!))
    await Promise.all([bg.startBriefDispatch(p.id),bg.startBriefDispatch(p.id)])
    const q=store.get(p.id),done=q.brief_dispatch!
    assert.equal(done.status,'completed',JSON.stringify([calls,done.error]))
    assert.equal(q.jobs[done.jobs.producer].plan.input.raw_brief,raw)
    assert.equal(q.active['1'],undefined)
    const concept=q.artifacts[q.current.concept]
    assert.equal(concept.status,personal?'pending_review':'draft')
    const stages=['producer','review:brief_preparation','creative','review:creative']
    assert.deepEqual(calls.splice(0),policy==='fixed'?stages:['director',...stages])
    results.push([q.artifacts[q.current.characters].data,concept.data,concept.status,done.step])
  }
  assert.deepEqual(results[0],results[1])
})

for(const policy of ['director','fixed'])for(const change of ['brief','characters','concept','pause','failure','unknown'])
test('E20 派工边界 '+policy+' '+change,async t=>{
  const {p,store,calls,reply}=setupControl(t)
  const flow=beginDispatch(p,op,{dispatch_policy:policy,auto_dispatch:true},true)
  const source=flow.brief_ref
  if(change==='characters')flow.replace_characters_ref=null
  if(change==='concept')flow.expected_concept_ref=null
  store.save(p)
  let intercepted=false
  const bg=worker(store,undefined,async(_,opts)=>{
    const input=JSON.parse(JSON.parse(String(opts!.body)).messages[1].content)
    if(input.raw_brief&&!intercepted){
      intercepted=true
      if(change==='unknown')throw new TypeError('offline',{cause:{code:'ECONNRESET'}})
      if(change==='failure')return Response.json({message:'denied'},{status:401})
      store.update(p.id,q=>{
        if(change==='brief')apply(q,op,'brief.submit',{data:{raw:'新的需求'}})
        if(change==='pause')setPaused(q,op,flow.operation_id!,true)
        if(change==='characters')apply(q,actor,'characters',{data:[{character_id:'manual',name:'人工',description:'保留',goal:'保留做法'}]})
        if(change==='concept')put(q,actor,'concept',{manual:true},source)
      })
    }
    return reply(opts!)
  })
  await bg.startBriefDispatch(p.id)
  const q=store.get(p.id)
  assert.ok(intercepted)
  assert.ok(!calls.includes('creative'))
  assert.equal(q.active['1'],undefined)
  if(change==='brief'){
    assert.notEqual(q.current.brief,source)
    assert.equal(q.current.characters,undefined)
  }
  if(change==='characters')assert.equal(q.artifacts[q.current.characters].data[0].name,'人工')
  if(change==='concept')assert.equal(q.artifacts[q.current.concept].data.manual,true)
  if(change==='pause'){
    assert.equal(q.operations![flow.operation_id!].paused,true)
    store.update(p.id,q=>setPaused(q,op,flow.operation_id!,false))
    bg.wake(p.id,flow.operation_id!)
    await bg.idle()
    assert.equal(store.get(p.id).brief_dispatch?.status,'completed')
  }
  if(change==='failure'){
    assert.equal(q.brief_dispatch?.status,'failed')
    store.update(p.id,q=>beginDispatch(q,actor,{auto_dispatch:true,retry:true,dispatch_policy:policy==='fixed'?'director':'fixed'}))
    await bg.startBriefDispatch(p.id)
    const retry=store.get(p.id)
    assert.equal(retry.brief_dispatch?.dispatch_policy,policy)
    assert.equal(retry.brief_dispatch?.status,'completed')
    assert.equal(retry.jobs[retry.brief_dispatch!.jobs.producer].retry_of,q.brief_dispatch!.jobs.producer)
  }
  if(change==='unknown'){
    assert.equal(q.brief_dispatch?.status,'awaiting_query')
    assert.throws(()=>beginDispatch(q,actor,{auto_dispatch:true,retry:true}))
    assert.equal(q.brief_dispatch?.operation_id,flow.operation_id)
  }
})

test('E20 存量导演派工不随新策略切换，执行权限按原角色核对',async t=>{
  const {p,brief,store,calls,reply}=setupControl(t)
  p.brief_dispatch={brief_ref:brief.ref,step:'director',status:'running',jobs:{}}
  const flow=beginDispatch(p,actor,{auto_dispatch:true,dispatch_policy:'fixed'})
  assert.equal(flow.step,'director')
  store.save(p)
  const bg=worker(store,undefined,async(_,opts)=>reply(opts!))
  bg.recover()
  await bg.idle()
  assert.equal(calls[0],'director')
  const q=store.get(p.id)
  assert.equal(q.brief_dispatch?.status,'completed')
  const operation=q.operations![q.brief_dispatch!.operation_id!]
  assert.equal(operation.decisions[0].changed,false)
})
