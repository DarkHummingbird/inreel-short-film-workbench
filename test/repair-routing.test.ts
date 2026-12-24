import test from 'node:test'
import assert from 'node:assert/strict'
import {repairSources,routeRepair} from '../src/repair-routing.ts'
import {renderSheet} from '../src/shot-timeline.ts'

const shot={shot_id:'G1',duration_ms:3000,dialogue:[],action:'[0-3s] 抓住衣领'}
const sheet={limits:'无字幕',visual:'竖版',title:'交接',scene:'裁缝铺',cast:'甲乙',props:'票',lines:[],
  shots:[{transition:'起幅',size:'中景',angle:'平视',movement:'固定',composition:'只见头部',depth:'浅',light:'窗光',blocking:'门口',action:'抓住衣领',sound:'雨声'}]}
function route(quote:string,locked=false,scene='裁缝铺',role='影院',path='/prompt'){
  const segments:any[]=[]
  const video_prompt=renderSheet({...sheet,scene},shot,{},'',segments)
  const plan={task:'video',input:{approved_shot:{...shot,camera_locked:locked}},video_references:[{role,ref:'R'}]}
  const target={prompt:video_prompt+'\n素材用途：图1为'+role+'。',references:plan.video_references}
  const sources=repairSources(plan,{video_prompt},target,segments)
  return routeRepair(plan,{evidence:[{source:'target',path,quote}]},sources)
}
test('E10 标签归绑定入口，正文只写场景，证据重叠不猜',()=>{
  for(const path of ['/prompt','/references/0/role']){
    const binding=route('影院',false,'裁缝铺','影院',path)
    assert.equal(binding.owner,'binding')
    assert.deepEqual(binding.writable,[])
  }
  assert.deepEqual(route('影院',false,'影院','裁缝铺').writable,['/video_prompt/scene'])
  assert.equal(route('影院',false,'影院').owner,'human')
  assert.equal(route('不存在').owner,'human')
})
test('E11 可调构图与锁定机位分流，组、时段、镜号可追溯',()=>{
  const open=route('只见头部')
  assert.equal(open.owner,'vfx')
  assert.deepEqual(open.writable,['/video_prompt/shots/0/composition'])
  assert.deepEqual(open.sources.map(s=>[s.group,s.shot,s.window]),[['G1','01','[0-3s]']])
  assert.equal(route('只见头部',true).owner,'storyboard_director')
  assert.deepEqual(route('只见头部',true).writable,[])
})

import {sample,actor,memory,offlineText} from './task-fixture.ts'
import {queue,worker} from '../src/jobs.ts'

for(const mode of ['binding','body','blocked','frame','escape','hard','repeat','optional','partial','unknown','reopened','manual'])test('后台审核与重编译 '+mode,async t=>{
  offlineText(t)
  if(mode==='manual')process.env.INREEL_AUTO_REPAIR='0'
  const {p,shots}=sample()
  const s=shots[0]
  Object.assign(s,{action:'[0-'+s.duration_ms/1000+'s] 起幅 抓住衣领',dialogue:[],camera:mode==='blocked'?'锁定机位':'平视'})
  p.assets['room@v1']={ref:'room@v1',kind:'image',placeholder:true}
  const job=queue(p,actor,{task:'video',prompt_only:true,shot_id:s.shot_id,models:{video:'happywan',text:'qwen4-max'},
    video_mode:'references',reference_images:[{ref:'room@v1',role:mode==='binding'?'影院':'裁缝铺'}]})
  let drafts=0,reviews=0
  const bg=worker(memory(p),undefined,async(url,opts)=>{
    assert.match(String(url),/chat\/completions$/)
    const payload=JSON.parse(JSON.parse(String(opts.body)).messages[1].content)
    const answer=(result,extra={})=>Response.json({id:'offline',choices:[{message:{content:JSON.stringify({status:'ok',result,issues:[],...extra})}}]})
    if(payload.review_type){
      reviews++
      const target=payload.documents.target
      const finding=(quote,message='构图遮挡',priority='P2')=>({category:'production',severity:'review',priority,message,
        impact:'无法核对动作',suggestion:'只修正原字段',rule_ids:[],evidence:[{evidence_id:target.prompt.evidence_id,quote}]})
      const issues=reviews===1||mode==='repeat'?[finding(mode==='unknown'?'无此依据':['body','binding'].includes(mode)?'影院':'只见头部',
        '构图遮挡',mode==='optional'?'P3':'P2')]:[]
      if(reviews===3&&mode==='frame')issues.push(finding('手和衣领入画'))
      if(reviews===1&&['hard','partial','reopened'].includes(mode))issues.push(finding('雨声','声音错误'))
      if(reviews===2&&mode==='reopened')issues.push(finding('雨声','声音错误'))
      if(reviews===3&&mode==='reopened')issues.push(finding('手和衣领入画','构图仍有遮挡'))
      if(reviews===2&&mode==='hard')issues.push(finding('甲乙','错误人物身份','P1'))
      return answer({target_key:payload.target_key,coverage:{production:'checked',compliance:'checked'}},{issues,missing:[]})
    }
    if(payload.task==='review_arbitration')return Response.json({id:'offline',choices:[{message:{content:JSON.stringify({decisions:payload.disputes.map(d=>({id:d.id,decision:'accept',reason:d.message,change:d.suggestion,evidence_ids:[d.target_ids[0]]}))})}}]})
    drafts++
    const data=structuredClone(sheet)
    if(mode==='body'&&drafts===1)data.scene='影院'
    if(drafts>1&&!['body','repeat'].includes(mode))data.shots[0].composition='手和衣领入画'
    if(mode==='escape'&&drafts>1)data.shots[0].action='放开衣领'
    if(mode==='hard'&&drafts>1||mode==='reopened'&&drafts===3)data.shots[0].sound='风声'
    return answer({video_prompt:data,avoid:[]})
  })
  await bg.start(p.id,job.id)
  const record=p.jobs[job.id],meta=record.auto_review
  const debug=JSON.stringify([record.error,drafts,reviews,meta?.repair_stop])
  assert.equal(drafts,['binding','blocked','optional','unknown','manual'].includes(mode)?1:['repeat','reopened'].includes(mode)?3:2,debug)
  assert.equal(reviews,mode==='escape'?1:drafts,debug)
  if(['frame','body','optional'].includes(mode)){
    assert.equal(record.state,'succeeded',debug)
    const text=record.result.response.result.video_prompt
    assert.match(text,/抓住衣领/)
    if(mode==='body')assert.doesNotMatch(text,/影院/)
    if(mode==='frame'){
      assert.match(text,/手和衣领入画/)
      const [field]=meta.repairs[1].fields
      assert.deepEqual(field,{path:'/video_prompt/shots/0/composition',changed:true,before:4,after:6})
      const media={task:'video',shot_id:s.shot_id,video_mode:'references',reference_images:job.plan.video_references,
        video_prompt_id:job.id,prepared_plan:record.result.response}
      const manual=queue(p,actor,{task:'text_review',media,models:{video:'happywan',text:'qwen4-max'}})
      await bg.start(p.id,manual.id)
      const review=p.jobs[manual.id]
      assert.equal(review.state,'succeeded',JSON.stringify(review.error))
      assert.deepEqual(review.provider_receipts.manual_sources.report.routes[0].writable,['/video_prompt/shots/0/composition'])
      assert.equal(drafts,2)
    }
    if(mode!=='optional')assert.equal(meta.repairs[1].resolved.length,1)
  }else{
    assert.equal(record.state,'failed',debug)
    assert.equal(record.result,null)
    assert.equal(meta.summary.best_attempt,mode==='reopened'?2:1,debug)
    if(mode==='reopened'){
      assert.equal(meta.repairs[2].selection.reason,'reopened')
      assert.equal(meta.repairs[2].lifecycle[0].state,'reopened')
      assert.equal(meta.repairs[2].lifecycle[0].count,1)
    }
    assert.equal(meta.review_stage,'human',debug)
    if(mode==='manual'){
      assert.equal(meta.repair_stop.decision.reason,'manual_repair')
      assert.ok(record.provider_receipts.work_order_1.report.baseline)
      assert.equal(record.provider_receipts.director_arbitration_1_1,undefined)
    }
    if(mode==='partial')assert.deepEqual(meta.repairs[1].incomplete,['/video_prompt/shots/0/sound'])
    if(mode==='hard')assert.equal(meta.repairs[1].selection.reason,'hard_regression')
    if(mode==='repeat')assert.deepEqual(meta.repairs.map(r=>r.lifecycle[0].count),[1,2,3])
    if(mode==='escape')assert.deepEqual(meta.repair_stop.fields,['/video_prompt/shots/0/action'])
  }
})

test('美术与对话修改只获得当前正文写权限，模板和相邻字段转人',()=>{
  const plan={task:'keyframe',agent:'art'},result={image_prompt:'站台',composition:'中景'}
  const map=repairSources(plan,result,{model:'offline',prompt:'参考用途\n站台\n构图：中景'})
  const finding=(path:string,quote:string)=>({evidence:[{source:'target',path,quote}]})
  const route=(quote:string)=>routeRepair(plan,finding('/prompt',quote),map)
  assert.deepEqual(route('中景').writable,['/composition'])
  assert.deepEqual(route('站台').writable,['/image_prompt'])
  assert.equal(route('参考用途').owner,'human')
  assert.equal(route('用途\n站台').owner,'human')
  const revision={task:'text_revision',revision:{target:{path:['beats',0,'action']}}}
  const target={beats:[{action:'回头',sound:'安静'}]}
  const m=repairSources(revision,{value:'回头'},target)
  assert.deepEqual(routeRepair(revision,finding('/beats/0/action','回头'),m).writable,['/value'])
  assert.deepEqual(routeRepair(revision,finding('/beats/0/sound','安静'),m).writable,[])
})
import cases from './fixtures/e10-routing.json' with {type:'json'}
import {caseAdvice} from '../src/agent-cases.ts'
test('R18 合成 E10 先查证再查方法，不授权、不越权、不携带项目原文',()=>{
  const approved={version:1,status:'approved',reviewed:true,authorized:true} as const
  for(const c of cases){
    const result=route(c.quote,false,c.scene,c.role)
    assert.equal(result.owner,c.owner)
    assert.deepEqual(result.writable,c.writable)
    assert.ok(!('advisory' in result))
    const paths=result.sources.map(s=>s.path)
    const lookup=(history:any[],task='video')=>caseAdvice(task,result.owner,paths,history)
    assert.equal(lookup([{...approved,reviewed:false}]),undefined)
    assert.equal(lookup([{...approved,authorized:false}]),undefined)
    assert.equal(lookup([approved],'keyframe'),undefined)
    const snapshot=lookup([approved])
    if(c.owner==='human')assert.equal(snapshot,undefined)
    else {
      assert.equal(snapshot?.owner,c.owner)
      assert.doesNotMatch(JSON.stringify(snapshot),/地点[甲乙]/)
    }
  }
  assert.equal(caseAdvice('video','vfx',['/video_prompt/shots/0/action'],[approved]),undefined)
})
test('R18 撤回后新任务不回读旧建议，已记录的方法快照保留版本与摘要',()=>{
  const history:any[]=[{version:1,status:'approved',reviewed:true,authorized:true}]
  const lookup=()=>caseAdvice('video','binding',['/video_references/0/role'],history)
  const receipt=lookup()!
  history.push({version:2,status:'withdrawn',reason:'字段映射升级'})
  assert.equal(lookup(),undefined)
  assert.equal(receipt.version,1)
  assert.ok(receipt.advice&&receipt.digest)
})
