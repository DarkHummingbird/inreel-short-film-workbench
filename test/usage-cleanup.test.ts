import {memberPasswords} from './login-fixture.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {Readable} from 'node:stream'
import {op,actor} from './task-fixture.ts'
import {accounting} from './ledger-fixture.ts'
import {cleanupPreview,cleanupJobs} from '../src/usage-cleanup.ts'
import {createApp} from '../src/server.ts'
import {usage} from '../src/store.ts'

test('7.3 E19 清理后独立用量、回执估值、未知、双币账单均一致',t=>{
  const {store,update,get,report,reserve,receipt}=accounting(t)
  reserve('known',6);receipt('known',5,1,{state:'failed'})
  reserve('unknown',2)
  update(p=>{
    p.jobs.unknown.state='awaiting_query'
    p.billing=[{currency:'USD',amount:8},{currency:'CNY',amount:10}]
  })
  const before=report()
  const plan=cleanupPreview(get(),op,store.book)
  assert.deepEqual(plan.counts,{keep:1,missing:0,removable:1})
  assert.throws(()=>update(p=>cleanupJobs(p,op,store.book,undefined,'bad')),{code:'preview_changed'})
  assert.deepEqual(update(p=>cleanupJobs(p,op,store.book,undefined,plan.token)).deleted,['known'])
  assert.equal(usage(get(),null).totals.input_tokens,undefined)
  assert.equal(usage(get()).totals.input_tokens,5)
  assert.equal(usage(get(),store.book).totals.input_tokens,5)
  assert.deepEqual(report().money,before.money)
  assert.equal(report().money.USD.billed,8)
  assert.equal(report().money.CNY.billed,10)
  assert.equal(report().money.CNY.settled,5)
  assert.equal(report().unknown,1)
  assert.equal(report().inconsistent,false)
  assert.equal(store.book.history(get().id).at(-1)?.detail.job,'known')
})
test('7.3 递归保护恢复链、作品、采用偏好、账目、重绘及旧证据缺失',t=>{
  const {get,store,update}=accounting(t)
  update(p=>{
    for(const id of ['a','b','c','d','e','f','g','h'])p.jobs[id]={id,plan:{task:'producer'},actor,state:'failed',config:{adapter:'mock'}}
    p.jobs.b.retry_of='a';p.jobs.c.resume_review='b';p.jobs.c.auto_review={can_resume:true}
    p.artifacts.art={text_review:{job_id:'d'}}
    p.preference_events=[{job_id:'e'}];p.billing=[{job_id:'f',currency:'CNY',amount:2}]
    p.jobs.g.config.adapter=p.jobs.h.config.adapter='remote'
    p.jobs.g.plan.task='repaint';p.jobs.g.provider_job_id='ext'
  })
  assert.deepEqual(cleanupPreview(get(),op,store.book).counts,{keep:7,missing:1,removable:0})
  assert.throws(()=>cleanupPreview(get(),actor,store.book),{code:'forbidden'})
})
test('7.3 账目不一致，保留两套只读统计，停止新增和清理',t=>{
  const {store,update,reserve,receipt,report}=accounting(t)
  reserve('a',3);receipt('a',3,1,{state:'failed'})
  update(p=>p.jobs.a.usage[0].quantity=9)
  assert.equal(report().inconsistent,true)
  assert.deepEqual([report().totals.input_tokens,report().job_only.input_tokens],[3,9])
  assert.throws(()=>reserve('b'),{code:'ledger_mismatch'})
  assert.throws(()=>update(p=>cleanupJobs(p,op,store.book)),{code:'ledger_mismatch'})
})
function routes(t:any){
  const a=accounting(t)
  const {store,get}=a
  const {app}=createApp(store,memberPasswords(),undefined,async()=>assert.fail('意外网络请求'))
  assert.equal(app.listening,false)
  const handle=app.listeners('request')[0] as any
  const req=async(account:string,path:string,body?:any)=>{
    const input=Object.assign(Readable.from([Buffer.from(JSON.stringify(body??{}))]),{
      method:body?'POST':'GET',url:'/api/projects/'+get().id+path,headers:{cookie:'workbench='+store.login(account),'idempotency-key':'cleanup'}})
    let status=0,data:any
    await handle(input,{writeHead(s){status=s},setHeader(){},end(txt){data=JSON.parse(txt)}})
    return {status,data}
  }
  return {...a,req}
}
test('7.3 项目、单任务、用量、账单按成员裁剪，原始回执、签名和密钥均不可见',async t=>{
  const {req,update}=routes(t)
  update(p=>{
    p.billing=[{amount:10,currency:'CNY',note:'private-bill'}]
    const j=p.jobs.a={id:'a',actor,plan:{task:'producer',input:{raw:'private-input'}},config:{apiKey:'secret-key'},
      review_checkpoint:{secret:'secret-check'},pending_result:{data:'private-raw'},state:'failed',provider_receipts:{
        agent:{raw_content:'private-raw',result_url:'https://test/file?sign=token',plan:{raw:'secret-plan'},request_id:'req'},
        compiled_request:{prompt:'https://test/file?sign=token'}}}
    p.jobs.mine={...j,id:'mine',plan:{task:'text_revision'}}
  })
  assert.equal((await req('outside_team','/jobs/a')).status,403)
  assert.equal((await req(op,'/jobs/mine')).status,404)
  assert.equal((await req(actor,'/billing')).status,403)
  for(const path of ['','/jobs/a','/usage']){
    for(const who of [op,actor,'owner_chen']){
      const {status,data}=await req(who,path)
      assert.equal(status,200)
      assert.doesNotMatch(JSON.stringify(data),/secret-|private-raw|sign=token/)
      if(who!==actor)assert.doesNotMatch(JSON.stringify(data),/private-input/)
      if(who!==op)assert.doesNotMatch(JSON.stringify(data),/private-bill/)
    }
  }
})
test('7.3 清理路由预览、拒绝越权、幂等回放均不监听端口',async t=>{
  const {req,reserve,receipt,get}=routes(t)
  reserve('a');receipt('a',1,1,{state:'failed'})
  assert.equal((await req(actor,'/jobs/cleanup/preview')).status,403)
  const {data}=await req(op,'/jobs/cleanup/preview')
  const body={states:['failed','awaiting_query','superseded'],token:data.token,expected_version:get().version}
  assert.equal((await req(actor,'/jobs/cleanup',body)).status,403)
  assert.equal((await req(op,'/jobs/cleanup',body)).data.result.count,1)
  assert.equal((await req(op,'/jobs/cleanup',body)).data.replay,true)
  assert.equal((await req(op,'/usage')).data.totals.input_tokens,1)
})
test('7.3 E10 编导可查看素材错误来源与前后差异，无需原稿回执',async t=>{
  const {req,update}=routes(t)
  update(p=>{
    p.jobs.video={id:'video',plan:{task:'video',prompt_only:true},actor,state:'failed',provider_receipts:{
      work_order_1:{report:{baseline:'private',items:[{id:'order',route:{owner:'binding',sources:[{path:'/video_references/0/role',ref:'room@v1'}]}}],
        comparison:[{path:'/prompt',previous:'影院',current:'裁缝铺'}]}}}}
  })
  const src=readFileSync('public/app.js','utf8')
  const view=runInNewContext(src.slice(src.indexOf('function sourceTrace'),src.indexOf('function textReviewHistory'))+';sourceTrace',{x:String})
  const job=(await req(actor,'/jobs/video')).data
  assert.match(view(job),/素材绑定.*room@v1.*role.*影院 → 裁缝铺/)
  assert.doesNotMatch(JSON.stringify(job),/private/)
  assert.equal(view((await req(op,'/jobs/video')).data),'')
})
