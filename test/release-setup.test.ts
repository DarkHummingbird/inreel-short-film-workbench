import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync,readdirSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {Readable} from 'node:stream'
import {parseEnv} from 'node:util'
import {createApp,demoPasswords} from '../src/server.ts'
import {createProject,openStore} from '../src/store.ts'
import {voiceChoices} from '../src/local-voices.ts'
import {startupConfig} from '../src/startup-config.ts'
import {loginPolicy} from '../src/login-policy.ts'
import {memberPasswords} from './login-fixture.ts'
import {skillCatalog} from '../src/skill-catalog.ts'
import {releaseId} from '../src/agent-ops.ts'
import {externalModels,modelPrices} from '../src/model-router.ts'
import {outputLimit} from '../src/text-budget.ts'

const read=(path:string)=>readFileSync(path,'utf8')
function isolated(t:any) {
  const saved=process.env
  process.env={MODEL_MODE:'mock'}
  t.after(()=>{ process.env=saved })
  const db=openStore(':memory:')
  t.after(()=>db.close())
  function api(overrides?:Record<string,string>) {
    const {app}=createApp(db,overrides,undefined,async()=>assert.fail('unexpected network request'))
    assert.equal(app.listening,false)
    const handle=app.listeners('request')[0] as any
    return async (url:string,body?:any,cookie='')=>{
      const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),
        {url:'/api/'+url,method:body?'POST':'GET',headers:{cookie}})
      const out:any={}
      await handle(req,{
        setHeader(k:string,v:string){if(k.toLowerCase()==='set-cookie')out.cookie=v.split(';')[0]},
        writeHead(code:number){out.status=code},end(value:string){out.body=JSON.parse(value)}
      })
      return out
    }
  }
  return {db,api}
}

test('模拟演示账号只提示当前可用的密码，退出后会话失效', async t=>{
  const {api}=isolated(t)
  const call=api()
  assert.deepEqual((await call('login-options')).body.demo_accounts,Object.keys(demoPasswords))
  for(const [account,password] of Object.entries(demoPasswords)){
    const login=await call('login',{account,password})
    assert.equal(login.status,200)
    assert.equal((await call('me',undefined,login.cookie)).body.account,account)
    assert.equal((await call('logout',{},login.cookie)).status,200)
    assert.equal((await call('me',undefined,login.cookie)).status,401)
  }
  process.env.WORKBENCH_PASSWORD_OP=memberPasswords().op_lin
  assert.deepEqual((await api()('login-options')).body.demo_accounts,['dir_zhou','owner_chen'])
})

test('旧审核账号禁止登录、注册、恢复会话与成员分配，旧项目保留原身份',async t=>{
  const {db,api}=isolated(t)
  const project=createProject('历史项目','op_lin',{reviewer:'reviewer_wu'})
  db.save(project)
  const old={account:'reviewer_wu',name:'历史成员',password:'disabled-test-only'}
  process.env.WORKBENCH_PASSWORD_REVIEWER=old.password
  for (const call of [api(),api({...demoPasswords,reviewer_wu:old.password})]){
    assert.equal((await call('login',old)).status,401)
    assert.equal((await call('register',old)).status,409)
    assert.equal((await call('me',undefined,'workbench='+db.login(old.account))).status,401)
    const {cookie}=await call('login',{account:'op_lin',password:demoPasswords.op_lin})
    assert.equal((await call('projects',{title:'测试',members:{director:old}},cookie)).status,422)
  }
  assert.equal(db.get(project.id).members.reviewer,old.account)
})

test('真实模式拒绝演示密码和模拟会话，兼容别名与私有内置成员',async t=>{
  const {api}=isolated(t)
  const known={account:'op_lin',password:demoPasswords.op_lin}
  const {cookie}=await api()('login',known)
  for(const mode of ['remote','dashscope']){
    process.env.MODEL_MODE=mode
    const call=api()
    assert.deepEqual((await call('login-options')).body.demo_accounts,[])
    for(const [account,password] of Object.entries(demoPasswords)){
      assert.equal((await call('login',{account,password})).status,401)
      assert.equal((await call('register',{account,password,name:'预留'})).status,409)
    }
    assert.equal((await call('me',undefined,cookie)).status,401)
    const passwords=memberPasswords()
    const restored=api(passwords)
    assert.equal((await restored('me',undefined,cookie)).status,401)
    assert.equal((await restored('login',known)).status,401)
    const login=await restored('login',{...known,password:passwords.op_lin})
    assert.equal((await restored('me',undefined,login.cookie)).body.account,known.account)
    assert.throws(()=>loginPolicy({op_lin:passwords.op_lin}),/三组/)
    assert.throws(()=>loginPolicy({...passwords,dir_zhou:passwords.op_lin}),/三组/)
    assert.throws(()=>loginPolicy(demoPasswords),/演示密码/)
  }
})

test('真实模式可建立独立团队，不能冒用已禁用的内置成员',async t=>{
  const {api}=isolated(t)
  process.env.MODEL_MODE='remote'
  const call=api()
  const member=(account:string)=>({account,name:account,password:memberPasswords().op_lin})
  const op=await call('register',member('new_ops'))
  assert.equal(op.status,201)
  assert.equal((await call('projects',{title:'测试',members:{director:member('dir_zhou'),owner:member('new_owner')}},op.cookie)).status,422)
  assert.equal((await call('projects',{title:'测试',members:{director:member('new_director'),owner:member('new_owner')}},op.cookie)).status,201)
})

test('专用账号仅在显式配置后启用，记住登录不影响普通团队',async t=>{
  const {api}=isolated(t)
  const credentials={account:'local_fixture',password:memberPasswords().op_lin}
  assert.equal((await api()('login',credentials)).status,401)
  Object.assign(process.env,{MODEL_MODE:'remote',WORKBENCH_INSPECTION_MODE:'1',WORKBENCH_INSPECTION_ACCOUNT:credentials.account,
    WORKBENCH_INSPECTION_PASSWORD:credentials.password,WORKBENCH_INSPECTION_REMEMBER_LOGIN:'1'})
  const call=api()
  const login=await call('login',{...credentials,remember:'on'})
  assert.match(login.cookie,/^workbench=remember-/)
  assert.equal((await call('me',undefined,login.cookie)).body.account,'inspector')
  delete process.env.WORKBENCH_INSPECTION_MODE
  assert.equal((await api()('me',undefined,login.cookie)).status,401)
})

test('按语种选择系统音色，缺失时不会误选其他语种',()=>{
  const list='Tingting (中文（中国大陆）)  zh_CN  # sample\nSamantha (English)   en_US # sample\nKanya   th_TH # sample'
  assert.deepEqual(voiceChoices(list),{Tingting:'Tingting',Samantha:'Samantha',Kanya:'Kanya',Alex:'Samantha'})
  assert.equal(voiceChoices(list+'\nAlex  en_US # sample').Alex,'Alex')
  assert.equal(voiceChoices('Daniel en_GB # sample').Alex,'Daniel')
  assert.equal(voiceChoices('Mei-Jia zh_TW # sample').Tingting,undefined)
  assert.equal(voiceChoices('').Kanya,undefined)
})

test('模板和 README 示例按 Node 环境规则加载，区分零额度与关闭单项限制',t=>{
  isolated(t)
  Object.assign(process.env,parseEnv(read('.env.example')))
  assert.deepEqual(startupConfig(),{mode:'mock',limits:{operation:0,project:0},models:0,job:5})
  const lines=read('README.md').split('\n').filter(s=>s.startsWith('export INREEL_'))
  assert.equal(lines.length,4)
  Object.assign(process.env,parseEnv(lines.join('\n')))
  assert.equal(startupConfig().models,2)
  assert.equal(externalModels()['ark:ep-demo'],'json_schema')
  assert.deepEqual(modelPrices(['ark:ep-demo'],'',{})['ark:ep-demo'],[.01,.02])
  assert.equal(outputLimit('ark:ep-demo'),16384)
  process.env.INREEL_TEXT_JOB_MAX_CNY='0'
  assert.equal(startupConfig().job,0)
})
test('错误的模型、额度或价格配置在启动前报错',t=>{
  isolated(t)
  for(const [key,value] of Object.entries({MODEL_MODE:'typo',INREEL_TEXT_JOB_MAX_CNY:' ',INREEL_PROJECT_MAX_CNY:'-1',
    INREEL_OPERATION_MAX_CNY:'NaN',INREEL_CHAT_MODELS:'[]',INREEL_TEXT_PRICES:'{"a":[-1,0]}',
    INREEL_TEXT_OUTPUT_LIMITS:'{"a":0}',INREEL_PROVIDER_CONCURRENCY:'1.5'})){
    process.env[key]=value
    assert.throws(()=>startupConfig(),key)
    delete process.env[key]
  }
})

test('随包说明及契约的本地链接可解析，保留第三方许可和十岗运行版本',()=>{
  const files=['README.md','THIRD_PARTY_NOTICES.md',...readdirSync('contracts',{recursive:true,encoding:'utf8'})
    .filter(f=>f.endsWith('.md')).map(f=>'contracts/'+f)]
  for(const file of files) for(const [,url] of read(file).matchAll(/\]\(([^ )\n]+)\)/g)){
    if(/^(?:https?:|#)/.test(url)) continue
    const path=resolve(dirname(file),decodeURIComponent(url.split('#')[0]))
    assert.ok(existsSync(path),file+' → '+url)
  }
  for(const dir of ['director-agent','scene-view-planner','video-storyboard']){
    assert.match(read('contracts/skill-sources/'+dir+'/LICENSE'),/MIT License[\s\S]*Copyright[\s\S]*Permission is hereby granted/)
  }
  assert.match(read('THIRD_PARTY_NOTICES.md'),/Serge Shima[\s\S]*CC BY 4.0/)
  assert.equal(Object.keys(skillCatalog()).length,10)
  assert.match(releaseId(),/^[a-f0-9]{64}$/)
})
