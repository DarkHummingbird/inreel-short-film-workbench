import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {tickets,score,better,localEdits,reviewGuide,reviewMethods,lineWindows} from '../src/review-policy.ts'

test('返工范围只包含有依据的目标，合规问题优先，建议不计入退稿',()=>{
  const issue={category:'production',severity:'review',message:'动作',suggestion:'保留原动作',
    evidence:[{source:'target',path:'/shots/1/action'},{source:'upstream',path:'/beats/0/action'}]}
  const items=tickets([{...issue,category:'compliance'},{...issue,priority:'P1'},issue,{...issue,severity:'suggestion'}],'storyboard')
  assert.deepEqual(items.map(i=>i.priority),['P0','P1','P2','P3'])
  assert.deepEqual(score(items),[1,1,1])
  assert.ok(better([0,2,3],score(items)))
  assert.ok(!better([0,1,0],[0,0,4]))
  const draft={result:{shots:[{shot_id:'a'},{shot_id:'b'}]}}
  assert.deepEqual(localEdits('storyboard',draft,items),[])
  assert.deepEqual(localEdits('storyboard',draft,[items[2]]).map(i=>i.id),['b'])
  assert.deepEqual(localEdits('storyboard',draft,[{...items[2],paths:['/shots/1/duration_ms']}]),[])
})
test('审核分工和复审方法按阶段加载',()=>{
  for(const [task,name] of [['storyboard','board'],['video_prompt','video'],['character_prompt','art'],['script','story'],['brief_preparation','facts']]){
    const has=(method:string,repeat=false)=>reviewGuide(task,repeat).includes(reviewMethods.find(m=>m.key===method)!.instruction)
    assert.ok(has(name))
    assert.ok(!has('recheck')&&has('recheck',true))
    if(name!=='board')assert.ok(!has('board'))
  }
})
test('台词可跨切点，按组尾计算余量，缺乏唯一位置时不给推断',()=>{
  const shots=[{shot_id:'g',duration_ms:5000,action:'[0-2s]L10 [2-4s]L1 [4-5s]L10',
    dialogue:[{line_id:'L1',text:'听清楚！'},{line_id:'L10',text:'谁？'}]}]
  assert.deepEqual(lineWindows(shots),[{shot_id:'g',line_id:'L1',start_s:2,remaining_s:3,chars:3}])
})
test('复审按钮仅对本项目原账号显示，历次审核可展开',()=>{
  const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const row={attempt:1,counts:[0,1,0,0],targets:['/shots/0/action']}
  const entry={id:'j',actor:'dir',project_id:'p',auto_review:{attempt:2,failure_kind:'review',can_resume:true,rounds:[row,{...row,attempt:2}]}}
  const html=runInNewContext(src+`
    project={id:'p',jobs:{}};session={account:'dir',role:'director'};
    const paused={...entry,state:'awaiting_query',auto_review:{...entry.auto_review,recovery:{label:'导演补正',completed:4}}}
    ;[reviewStatus(entry),reviewStatus({...entry,actor:'other'}),reviewStatus({...entry,project_id:'other'}),
      reviewStatus(paused),reviewStatus({...paused,needs_director_recheck:true})]
  `,{entry,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.match(html[0],/仅重新审核/)
  assert.match(html[0],/查看历次文字审核/)
  assert.doesNotMatch(html.slice(1).join(''),/仅重新审核/)
  assert.match(html[3],/从导演补正继续/)
  assert.match(html[3],/已保存 4 次文字答复/)
  assert.match(html[3],/未收到请求号/)
  assert.match(html[4],/按新规则复审原稿/)
  assert.doesNotMatch(html[4],/从导演补正继续/)
})
test('导演裁决中断显示实际待补项、停止原因与按原任务继续的入口',()=>{
  const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const stage='director_arbitration_1_1_format_retry'
  const entry={id:'j',project_id:'p',actor:'dir',state:'awaiting_query',plan:{task:'producer'},
    error:{message:'模型连续输出相同内容'},auto_review:{phase:'interrupted',can_resume:true,
      arbitration:{stage,pending:[{id:'R2',priority:'P1'}]},recovery:{stage,label:'导演裁决补正',completed:3}},
    provider_receipts:{[stage]:{request_id:'req-demo',stop_reason:'repeat',output_budget:{totalMs:120000}}}}
  const [html,live]=runInNewContext(src+`
    project={id:'p',jobs:{}};session={account:'dir',role:'director'};
    ;[reviewStatus(entry),directorStage({...entry.auto_review,phase:'directing'})]
  `,{entry,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  assert.match(html,/待裁决 R2（事实或因果）/)
  assert.match(html,/模型连续输出相同内容.*120 秒/)
  assert.match(html,/req-demo/)
  assert.match(html,/从导演裁决补正继续/)
  assert.match(live,/正在补正 1 条裁决/)
})

import {shootingNotes} from '../src/shot-timeline.ts'

test('E13 仅写延续、错镜、未核实引文都不能降级，正确延续保留原报告和依据',()=>{
  const issue={category:'production',severity:'review',message:'延续编号冲突',
    suggestion:'将[2-5s]部分的【镜头01】修改为【镜头02】',evidence:[{source:'target',path:'/prompt'}]}
  const prompt='[0-2s]【镜头01】｜起幅｜开场\n[2-5s]【镜头01】｜延续｜停稳'
  const notes=(action:string,text=prompt,item=issue)=>shootingNotes({status:'ok',issues:[item]},text,{action,duration_ms:5000}).issues[0]
  const action='[0-2s] 起幅 [2-5s] 延续 停稳'
  assert.equal(notes('只说延续').severity,'review')
  assert.equal(notes(action,prompt.replace('镜头01','镜头02')).severity,'review')
  assert.equal(notes(action,prompt,{...issue,evidence:[{...issue.evidence[0],unverified:true}]}).severity,'review')
  const [ticket]=tickets([notes(action)],'video')
  assert.equal(ticket.priority,'P3')
  assert.equal(ticket.reported.severity,'review')
  assert.match(ticket.adjustment,/镜号一致/)
  assert.equal(ticket.problem,issue.message)
})
test('页面展示责任、依据与字段变化，未通过的保留稿不显示为通过',()=>{
  const src=readFileSync('public/app.js','utf8').split("root.addEventListener('input'")[0]
  const row={attempt:2,base_attempt:1,decision:{action:'human'},selection:{reason:'tradeoff'},lifecycle:[],resolved:[],
    fields:[{path:'/video_prompt/scene',changed:true,before:2,after:3}],
    findings:[{id:'i',problem:'场景有误<script>',priority:'P2',writable:[],owner:'binding',reason:'只读绑定',adjustment:'需核对',
      basis:[{source:'target',path:'/references/0/role',verified:true},{source:'production',path:'/scene',verified:true}]}]}
  const entry={id:'j',auto_review:{review_stage:'human',phase:'blocked',repairs:[row],repair_stop:{decision:row.decision,fields:[]}}}
  const html=runInNewContext(src+';reviewStatus(entry)',{entry,setInterval:()=>{},document:{querySelector:()=>null},matchMedia:()=>({matches:true}),CSS:{escape:x=>x}})
  for(const label of ['场景有误','素材绑定或导入','无修改权限','target/references/0/role','production/scene','2 字 → 3 字','转人工核对','尚未交付'])assert.ok(html.includes(label),label)
  assert.doesNotMatch(html,/<script>|文字审核已通过/)
})
