import {test} from 'node:test'
import assert from 'node:assert/strict'
import {unlinkSync} from 'node:fs'
import {arbitrate,arbitrationPrompt} from '../src/review-arbitration.ts'
import {requestConfig,saveProviderConfig,providerConfigStatus,providerConfigPath} from '../src/dashscope.ts'

const input={review_type:'script',documents:{target:{turn:'周砚说钱归你，债归我。'},brief:{premise:'沈禾与周砚争着替对方承担债务。',goal:'series_promotion'}}}
const issue={category:'production',severity:'review',message:'两人的责任方向写反了',suggestion:'改写提议',
  evidence:[{source:'target',path:'/turn'},{source:'brief',path:'/premise'}]}
const report=()=>({status:'ok',coverage:{contract:'checked',production:'checked',compliance:'checked'},missing:[],issues:[issue]})
const row=(decision:string)=>({id:'R1',decision,reason:'周砚说的我指周砚',change:'只补说话人',evidence_ids:['E1','E2']})
const noop=()=>{}
test('散伙面同一句话随说话人改变指向，允许否决误判，只返工被采纳的部分',async()=>{
  assert.match(arbitrationPrompt(),/review_arbitration/)
  const data=report()
  data.issues.push({...issue,message:'指代不清'},{...issue,category:'compliance'})
  const out=await arbitrate(input,data,1,async(_,req)=>{
    assert.equal(req.disputes.length,2)
    return {decisions:[{...row('partial'),id:'R2'},row('dismiss')]}
  },noop,async()=>assert.fail(),noop)
  assert.equal(out.issues[0].severity,'suggestion')
  assert.equal(out.issues[1].suggestion,'只补说话人')
  assert.equal(out.issues[2].category,'compliance')
  assert.equal(out.issues[2].severity,'review')
})
test('明确原作校验与未完成审核不可被导演放行',async()=>{
  for(const data of [{...report(),fact_checks:[{path:'/turn',origin:'source_check'}]},{...report(),missing:['未核对']}])
    assert.equal(await arbitrate(input,data,1,async()=>assert.fail(),noop,async()=>assert.fail(),noop),data)
})
test('导演只能要求一次复核，收到复核结果后必须明确裁决',async()=>{
  for(const again of [false,true]){
    let count=0
    const task=arbitrate(input,report(),1,async(_,req)=>{
      if(req.previous_recheck)assert.equal(req.clarification.issues.length,0)
      return {decisions:[row(req.previous_recheck&&!again?'accept':'recheck')]}
    },noop,async qs=>{count++;assert.equal(qs[0].id,'R1');return {...report(),issues:[]}},noop)
    if(again)await assert.rejects(task,{code:'director_dispute_pending'})
    else assert.equal((await task).issues[0].severity,'review')
    assert.equal(count,1)
  }
})
test('裁决漏项、无关证据与虚构编号只补一次且不会放行',async()=>{
  for(const decisions of [[],...['E3','E999','E1'].map(id=>[{...row('dismiss'),evidence_ids:['E1',id]}])]){
    let count=0
    await assert.rejects(arbitrate(input,report(),1,async()=>{count++;return {decisions}},noop,async()=>assert.fail(),noop),{code:'director_invalid_ruling'})
    assert.equal(count,2)
  }
})
test('项目按岗位配置，单次修改美术文字不影响审核与导演，本地后期无模型',()=>{
  const id='p-arbitration-'+process.pid
  const base={workspace:'demo',region:'cn-beijing',text:'qwen3.8-flash'}
  try{
    const agent_models={art:'qwen4-max',director:'qwen4-max',text_review:'qwen3.8-flash'}
    saveProviderConfig({...base,agent_models},id)
    saveProviderConfig(base,id)
    assert.deepEqual(providerConfigStatus(id).agent_models,agent_models)
    assert.equal(requestConfig(id,undefined,'image','art').text,'qwen4-max')
    const config=requestConfig(id,{text:'qwen3.8-flash'},'image','art')
    assert.equal(config.text,'qwen3.8-flash')
    assert.equal(config.directorText,'qwen4-max')
    assert.equal(config.reviewText,'qwen3.8-flash')
    assert.throws(()=>saveProviderConfig({...base,agent_models:{post:'qwen4-max'}},id))
    saveProviderConfig({...base,agent_models:{}},id)
    assert.equal(requestConfig(id,undefined).directorText,base.text)
  }finally{try{unlinkSync(providerConfigPath(id))}catch{}}
})

test('裁决补正明确告知缺哪份候选依据，不能替导演决定',async()=>{
  const hints:string[]=[]
  const result=await arbitrate(input,report(),1,async(stage,data,hint)=>{
    hints.push(hint)
    return {decisions:[hint?row('dismiss'):{...row('dismiss'),evidence_ids:['E2']}]}
  },noop,async()=>assert.fail(),noop)
  assert.equal(hints.length,2)
  assert.match(hints[1],/R1.*候选证据.*E1/)
  assert.equal(result.issues[0].severity,'suggestion')
})

test('明确选取本条证据组后展开为原编号，其他组不得替用',async()=>{
  let audit
  const decide=(id:string)=>arbitrate(input,report(),1,async(stage,req)=>{
    assert.deepEqual(req.evidence_bundles.R1,['E1','E2','E2P1'])
    return {decisions:[{...row('dismiss'),evidence_ids:[id]}]}
  },(_,data)=>audit=data,async()=>assert.fail(),noop)
  assert.equal((await decide('R1')).issues[0].severity,'suggestion')
  assert.deepEqual(audit.report.decisions[0].evidence_ids,['E1','E2','E2P1'])
  await assert.rejects(decide('R2'),{code:'director_invalid_ruling'})
})

test('分镜争议只提供当前镜关联的已确认剧本动作及对白',async()=>{
  const board={review_type:'storyboard',documents:{target:{shots:[{beat_ids:['B2'],action:'隔桌说话'}]},
    upstream:{beats:[{beat_id:'B1',action:'离开'},{beat_id:'B2',action:'招手',dialogue:[{text:'请坐'}]}]}}}
  const result=await arbitrate(board,{...report(),issues:[{...issue,evidence:[{source:'target',path:'/shots/0/action'}]}]},1,
    async(_,request)=>{
      assert.deepEqual(request.disputes[0].source_ids,['E6','E7'])
      assert.deepEqual(request.evidence_bundles.R1,['E2','E6','E7'])
      return {decisions:[{...row('partial'),evidence_ids:['R1']}]}
    },noop,async()=>assert.fail(),noop)
  assert.equal(result.issues[0].severity,'review')
})
test('一次反馈所有裁决缺项，补正无需重写作品',async()=>{
  const data=report()
  data.issues.push({...issue,message:'第二条'})
  let calls=0
  await arbitrate(input,data,1,async(_,req,hint)=>{
    calls++
    if(!hint)return {decisions:[{id:'R1',decision:'accept'},{id:'R2',decision:'dismiss',reason:'误读'}]}
    assert.match(hint,/R1 缺少 reason/)
    assert.match(hint,/R1 必须提供具体 change/)
    assert.match(hint,/R2 缺少本条候选证据/)
    assert.match(hint,/R2 此裁决需引用上游证据/)
    return {decisions:[row('accept'),{...row('dismiss'),id:'R2'}]}
  },noop,async()=>assert.fail(),noop)
  assert.equal(calls,2)
})

import {indexReviewEvidence} from '../src/text-review.ts'
import {repairComparison} from '../src/review-policy.ts'
import {paceWindows} from '../src/promo-continuity.ts'

test('视频接镜归入上游，导演看到修改前后，证据组可核销过期意见',async()=>{
  const joins={incoming:{end_state:'两人视线分散'},outgoing:{start_state:'两人望向窗外'}}
  const target={prompt:'光线一闪，两人同时转头。',joins}
  const scope=[{id:'item',paths:['/prompt']}]
  const comparison=repairComparison(scope,{prompt:'两人同时转头。'},target)
  const data={review_type:'video_prompt',documents:{target,shot:{joins}},repair_scope:scope,repair_comparison:comparison}
  const indexed=indexReviewEvidence(data)
  assert.equal(indexed.input.documents.target.joins,undefined)
  assert.equal(indexed.evidence.get('E2')?.source,'shot')
  assert.equal(indexed.evidence.get('E3')?.path,'/joins/outgoing/start_state')
  const audit=report()
  audit.issues[0]={...issue,message:'上一组转头缺过渡',evidence:[{source:'target',path:'/prompt'},{source:'shot',path:'/joins/incoming/end_state'}]}
  const result=await arbitrate(data,audit,2,async(_,req)=>{
    assert.equal(req.repair_comparison[0].current,target.prompt)
    assert.equal(req.repair_comparison[0].previous,'两人同时转头。')
    assert.deepEqual(req.evidence_bundles.R1,['E1','E2'])
    return {decisions:[{...row('dismiss'),reason:'已有光线变化',evidence_ids:['R1']}]}
  },noop,async()=>assert.fail(),noop)
  assert.equal(result.issues[0].severity,'suggestion')
  const changed=structuredClone(data)
  changed.documents.target.joins={...joins,incoming:{end_state:'目光一致'}}
  assert.ok(indexReviewEvidence(changed).input.documents.target.joins)
})
test('审核误用上一组落幅时，导演能选中同一事件的回接依据，只核销对应争议',async()=>{
  const data={review_type:'video_prompt',documents:{
    target:{prompt:'两人各捏着票根一端，何秀松手。'},
    shot:{joins:{incoming:{end_state:'何秀刚抬手。'}}},
    production:{scene_context:{return_cuts:[{segment:1,source_id:'S1',source_end:'两人共持票根。'}]}}
  }}
  const indexed=indexReviewEvidence(data)
  const id=indexed.input.documents.production.scene_context.return_cuts[0].source_end.evidence_id
  for(const citesJoin of [false,true]){
    const audit=report()
    audit.issues[0]={...issue,message:'上一组未接触，本组不能共持',evidence:[{source:'target',path:'/prompt'},
      ...(citesJoin?[{source:'shot',path:'/joins/incoming/end_state'}]:[])]}
    const result=await arbitrate(data,audit,1,async(_,req)=>{
      const dispute=req.disputes[0]
      assert.ok(dispute.choices.includes(id))
      if(!citesJoin)assert.deepEqual(dispute.source_ids,[])
      return {decisions:[{...row('dismiss'),reason:'从共持落幅回接，上一组是更早的事',evidence_ids:[dispute.target_ids[0],id]}]}
    },noop,async()=>assert.fail(),noop)
    assert.equal(result.issues[0].severity,'suggestion')
  }
})
test('节奏提示累计延续时段，遇切镜重算，长镜仅提示',()=>{
  const shot={shot_id:'G',duration_ms:30000,action:'[0-4s] 起幅 [4-12s] 切镜 [12-20s] 切镜 [20-30s] 延续'}
  const notes=paceWindows([shot,{duration_ms:30000,action:'[0-30s] 起幅'}])
  assert.ok(notes.some(v=>v.includes('12–30')&&v.includes('18 秒')))
  assert.ok(!notes.some(v=>v.includes('4–30')))
})

test('分镜裁决不能删改已确认对白，审核建议不能自行生效',async()=>{
  const board={review_type:'storyboard',documents:{target:{shots:[
    {shot_id:'A',action:'甲说话',dialogue:[{line_id:'L1',text:'请坐。'}]},
    {shot_id:'B',action:'乙说话',dialogue:[{line_id:'L2',text:'慢走。'}]}]},brief:{must_keep:[]}}}
  const finding={...issue,suggestion:'删除 L1 台词。',evidence:[{source:'target',path:'/shots/0/action'}]}
  const run=(change:string,remove_line_ids?:string[])=>arbitrate(board,{...report(),issues:[finding]},1,
    async()=>({decisions:[{...row('accept'),change,remove_line_ids,evidence_ids:['R1']}]}),noop,async()=>assert.fail(),noop)
  assert.equal((await run('调整停顿。')).arbitration[0].remove_line_ids,undefined)
  await assert.rejects(run('用手势承接。',['L1']),/已确认对白锁定/)
  await assert.rejects(run('删除 L2 台词。',['L2']),/已确认对白锁定/)
  board.documents.brief.must_keep.push('请坐。')
  await assert.rejects(run('删除 L1 台词。',['L1']),/已确认对白锁定/)
})

test('第24轮递票冲突，首次采纳漏改法只补裁决，补正结果成为返工指令',async()=>{
  const shot={beat_ids:['b1'],start_state:'票根按在宋宁胸口',action:'票根按在宋宁手中'}
  const data={review_type:'storyboard',documents:{target:{shots:[shot]},upstream:{beats:[{beat_id:'b1',action:shot.start_state}]}}}
  const review={...report(),issues:[{...issue,message:'票根交接位置冲突',evidence:['action','start_state'].map(k=>({source:'target',path:'/shots/0/'+k}))}]}
  const change='首段改为先按在宋宁胸口，宋宁接稳后何秀松手'
  let calls=0
  const result=await arbitrate(data,review,1,async(stage,req,hint)=>{
    calls++
    assert.equal(req.disputes.length,1)
    const decision={id:'R1',decision:'accept',reason:'同一时刻接触位置冲突',evidence_ids:['R1']}
    if(calls===1)return {decisions:[decision]}
    assert.match(stage,/format_retry$/)
    assert.match(hint,/单列非空 change/)
    return {decisions:[{...decision,change}]}
  },noop,async()=>assert.fail(),noop)
  assert.equal(calls,2)
  assert.equal(result.issues[0].suggestion,change)
})

test('E09 裁决给出相反的删留指令，停止自动修改',async()=>{
  const target={beats:[{action:'问谁买的',dialogue:[{line_id:'L1',text:'谁买的'}]}]}
  const finding={...issue,evidence:[{source:'target',path:'/beats/0/action'}]}
  await assert.rejects(arbitrate({...input,documents:{target}},{...report(),issues:[finding,{...finding,message:'预叙回接'}]},1,
    async(_,data)=>({decisions:data.disputes.map((d,i)=>({id:d.id,decision:'accept',change:i?'删除 L1':'保留 L1',
      reason:'重新核对',evidence_ids:d.target_ids}))}),noop,async()=>assert.fail(),noop),{code:'director_dispute_pending'})
})
test('E09 硬规则、合规、引用不实均不能用创作否决放行',async()=>{
  const issues=[{...issue,source_rule:'locked'},{...issue,category:'compliance'},
    {...issue,evidence:issue.evidence.map(e=>({...e,unverified:true}))}]
  const out=await arbitrate(input,{...report(),issues},1,async()=>assert.fail(),noop,async()=>assert.fail(),noop)
  assert.ok(out.issues.every(i=>i.severity==='review'))
})
