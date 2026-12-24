import {memberPasswords} from './login-fixture.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import {actor,op,sample} from './task-fixture.ts'
import {openStore,createProject} from '../src/store.ts'
import {queue} from '../src/jobs.ts'
import {decideNext} from '../src/control-policy.ts'
import {evidenceTrial} from '../src/read-only-tools.ts'
import {runInNewContext} from 'node:vm'
import {readFileSync} from 'node:fs'
import {createApp} from '../src/server.ts'
import {Readable} from 'node:stream'
import {raw} from './control-fixture.ts'

test('2.1 同键回放、复用链接与原操作的执行权互相独立',t=>{
  const {p}=sample()
  const store=openStore(':memory:')
  t.after(()=>store.close())
  store.save(p)
  const submit=(key:string)=>store.mutate(p.id,actor,'jobs',{expected_version:store.get(p.id).version,task:'producer'},key,
    state=>queue(state,actor,{task:'producer'}).id)
  const first=submit('click1')
  assert.ok(submit('click1').replay)
  assert.equal(submit('click2').result,first.result)
  const saved=store.get(p.id),job=saved.jobs[first.result]
  assert.ok(job.operation_id)
  const ops=Object.values(saved.operations!)
  assert.equal(ops.length,2)
  assert.equal(ops[0].id,job.operation_id)
  assert.equal(ops[0].initiator,actor)
  assert.equal(ops[1].links[0].relation,'linked')
  assert.equal(ops[1].decisions.at(-1).action,'wait')
  assert.throws(()=>queue(saved,op,{task:'writer'}),{code:'forbidden'})
  assert.equal(Object.keys(saved.operations!).length,2)
})

const ready={authorized:true,inScope:true}
for(const [reason,state,observation,policy,action] of [
  ['权限优先',{authorized:false},{unknown:true},{},'deny'],
  ['不可扩权',{inScope:false},{reusable:true},{},'deny'],
  ['未知且换模',{}, {unknown:true,reusable:true},{budget:false},'reconcile'],
  ['在途',{}, {inFlight:true,invalid:true},{},'wait'],
  ['错版',{}, {invalid:true,reusable:true},{},'repair_input'],
  ['硬冲突',{}, {conflict:true,localRepair:true},{},'repair_input'],
  ['额度耗尽仍可复用',{}, {reusable:true},{budget:false},'reuse'],
  ['确定性回填不消费额度',{}, {localRepair:true,stalled:true},{budget:false},'repair_local'],
  ['无进展',{}, {stalled:true,localEdit:true},{},'human'],
  ['互斥',{}, {contradictory:true,disagreement:true},{},'human'],
  ['耗尽',{}, {exhausted:true,missingEvidence:true},{tools:true},'human'],
  ['查证',{}, {missingEvidence:true},{tools:true},'lookup'],
  ['工具默认关',{}, {missingEvidence:true},{},'human'],
  ['字段负责人',{}, {localEdit:true},{},'assign'],
  ['导演裁决',{}, {disagreement:true},{},'director'],
  ['预算禁止外发',{}, {disagreement:true},{budget:false},'human'],
  ['等待并发',{}, {localEdit:true},{capacity:false},'wait'],
  ['已验仅建议',{}, {verified:true,suggestionsOnly:true},{budget:false},'deliver'],
  ['暂停',{paused:true},{},{},'wait'],
  ['可执行',{}, {},{},'execute'],
] as const)test('2.1 动作优先级 '+reason,()=>{
  const obs={...observation,bestCandidate:'draft1'}
  const decision=decideNext({...ready,...state},obs,policy)
  assert.equal(decision.action,action)
  assert.ok(decision.reason&&decision.next_check&&decision.authorization)
  assert.equal(decision.stop_reason!==null,['human','deny','wait','reconcile','repair_input'].includes(action))
  if(decision.action==='human')assert.equal(decision.candidate,'draft1')
  assert.deepEqual(decision,decideNext({...ready,...state},obs,policy))
})

function tools(){
  const {p,brief,board,shots}=sample()
  const shot_id=shots[0].shot_id,project_id=p.id
  const scope={brief_ref:brief.ref,board_ref:board.ref,missing:'缺少场景出处',repetitions:2,id:'scene-1',shot_id}
  const source={tool:'source',ref:brief.ref,project_id,term:'阿哲'}
  const scene={tool:'scene',ref:board.ref,project_id,shot_id}
  const bindings={...scene,tool:'bindings',at_ms:0,purpose:'location'}
  const capability={tool:'capability',ref:board.ref,project_id,mode:'first_frame',duration_ms:shots[0].duration_ms,resolution:'720P'}
  p.assets.station={ref:'station',source:'upload',file:'/hidden',kind:'image'}
  board.data.production[shot_id]={location:'station'}
  return {p,scope,source,scene,bindings,capability}
}
test('2.4 默认禁用、非重复问题和无证据缺口均不请求工具',()=>{
  const {p,scope}=tools()
  assert.equal(evidenceTrial(p,actor,scope,()=>assert.fail()).reason,'disabled')
  for(const extra of [{missing:''},{repetitions:1}])assert.equal(evidenceTrial(p,actor,{...scope,...extra},()=>assert.fail(),true).reason,'disabled')
})
test('2.4 四种查询均只读、裁剪返回值，最多两次',()=>{
  const {p,scope,source,scene,bindings,capability}=tools()
  const before=structuredClone(p)
  const run=(list:any[])=>evidenceTrial(p,actor,scope,()=>list.shift(),true)
  const requests=[source,scene,capability]
  const first=run(requests)
  assert.equal(requests.length,1)
  assert.equal(first.reason,'limit')
  assert.match(first.evidence[0].result.text,/阿哲/)
  assert.equal(first.evidence[1].result.master,'S01')
  const other=run([bindings,capability])
  assert.equal(other.evidence[0].result.items[0].ref,'station')
  assert.equal(other.evidence[0].result.image_observed,false)
  assert.equal(other.evidence[1].result.authorization,false)
  assert.ok(other.evidence[1].result.models.length)
  assert.doesNotMatch(JSON.stringify(other),/hidden|apiKey|workspace/)
  assert.deepEqual(p,before)
})
test('2.4 重复查询、同一证据、未知证据都停止，不补造原文',()=>{
  const {p,scope,source}=tools()
  const run=(list:any[])=>evidenceTrial(p,actor,scope,()=>list.shift(),true)
  assert.equal(run([source,source]).reason,'repeated')
  assert.equal(run([source,{...source,term:'小林'}]).reason,'no_evidence')
  assert.deepEqual(run([{...source,term:'不存在'}]).evidence,[])
})
test('2.4 拒绝越权、越界、任意路径和写操作',()=>{
  const {p,scope,source,scene,bindings}=tools()
  for(const input of [{...source,project_id:'other'},{...source,path:'../data'},{...source,tool:'write'},
    {...source,tool:'__proto__'},{...scene,ref:'stale'},{...scene,shot_id:'S02'},{...bindings,at_ms:-1}]){
    assert.throws(()=>evidenceTrial(p,actor,scope,()=>input,true))
  }
  assert.throws(()=>evidenceTrial(p,op,scope,()=>source,true),{code:'forbidden'})
})
test('2.3 页面仅对发起人显示控制入口，三种恢复语义分开，兼容旧项目',()=>{
  const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const actual=runInNewContext(src+`;project={id:'p'};session={account:'a'}
    const spec={id:'x',project_id:'p',initiator:'a'}
    ;[operationControl(),operationControl({...spec,initiator:'b'}),operationControl(spec),operationControl({...spec,paused:true}),
    ...['query','continue','new_request','reconcile'].map(recovery_action=>recoveryNotice({recovery_action}))]`,
    {setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.equal(actual[0]+actual[1],'')
  for(const [i,label] of ['暂停本次操作','继续本次操作','查询原任务','从已收答复继续','新建请求','重复计费'].entries())assert.ok(actual[i+2].includes(label))
})

test('2.1/2.3 内存路由验证提交、操作追踪、暂停、越权、重复回放与旧入口',async t=>{
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('内存路由',op)
  store.save(p)
  const {app,background}=createApp(store,memberPasswords(),undefined,async()=>assert.fail('禁止网络'))
  assert.equal(app.listening,false)
  const route=app.listeners('request')[0] as any
  async function request(actor:string,path:string,key:string,body?:any){
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body??{}))]),{
      method:body?'POST':'GET',url:'/api/projects/'+p.id+path,headers:{cookie:'workbench='+store.login(actor),'idempotency-key':key}})
    let status=0,result:any
    await route(req,{setHeader(){},writeHead(code:number){status=code},end(text:string){result=JSON.parse(text)}})
    return {status,...result}
  }
  const data={raw}
  const submit={data,offer_concepts:true,dispatch_policy:'fixed',dispatch_version:2,initial_scope:'empty',expected_version:0}
  const first=await request(op,'/brief/submit','create',submit)
  assert.equal(first.status,200)
  await background.idle()
  assert.equal((await request(op,'/brief/submit','create',submit)).replay,true)
  const state=store.get(p.id),flow=state.brief_dispatch!
  assert.equal(flow.dispatch_policy,'fixed')
  assert.equal(flow.status,'completed')
  assert.equal(Object.keys(state.operations!).length,1)
  assert.equal(state.operations![flow.operation_id!].initiator,op)
  assert.equal(state.operations![flow.operation_id!].executor,actor)
  const version=()=>store.get(p.id).version
  const extra=queue(state,actor,{task:'producer',task_request:'保持人物称呼'})
  store.save(state)
  const base='/operations/'+extra.operation_id
  const pause={expected_version:version()}
  assert.equal((await request(op,base+'/pause','bad',pause)).status,403)
  assert.equal((await request(actor,base+'/pause','pause',pause)).result.paused,true)
  await background.start(p.id,extra.id)
  assert.equal(store.get(p.id).jobs[extra.id].state,'queued')
  const resume=await request(actor,base+'/resume','continue',{expected_version:version()})
  assert.equal(resume.result.paused,false)
  await background.idle()
  assert.equal(store.get(p.id).jobs[extra.id].state,'succeeded')
  assert.equal((await request(actor,base+'/pause','pause',pause)).replay,true)
  assert.equal(store.get(p.id).operations![extra.operation_id].paused,false)
  const args={task:'producer',task_request:'保持人物称呼',expected_version:version()}
  const linked=await request(actor,'/jobs','producer',args)
  assert.equal(linked.result.id,extra.id)
  assert.notEqual(linked.operation_id,extra.operation_id)
  assert.equal((await request(actor,'/jobs','producer',args)).operation_id,linked.operation_id)
  const view=await request(op,'','')
  assert.equal(view.operations[extra.operation_id],undefined)
  assert.equal(view.jobs[extra.id].pending_result,undefined)
  assert.equal(view.jobs[extra.id].review_checkpoint,undefined)
  const again=await request(actor,'/brief-dispatch','regen',{regenerate:true,expected_version:version()})
  assert.equal(again.status,409)
  await background.idle()
  assert.equal(store.get(p.id).brief_dispatch?.jobs.director,undefined)
  assert.equal(app.listening,false)
})

test('2.1 任务页按操作展示决定与请求号，转义不可信数据，不展示其他项目',()=>{
  const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const op={id:'o1',project_id:'project1',initiator:'<input>',executor:actor,
    decisions:[{job_id:'j1',stage:'agent',action:'execute',reason:'ready',call_id:'call1'},
      {job_id:'j2',stage:'other',reason:'other'}]}
  const entry={id:'j1',operation_id:'o1',call_history:[{call_id:'call1',request_id:'req-1'}]}
  const values=runInNewContext(src+";project={id:'project1',operations:{o1:op}};const html=operationTrace(entry);project.id='p2';[html,operationTrace(entry)]",
    {op,entry,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.match(values[0],/req-1/)
  assert.match(values[0],/&lt;input&gt;/)
  assert.doesNotMatch(values[0],/other|<input>/)
  assert.equal(values[1],'')
})
