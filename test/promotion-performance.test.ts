import assert from 'node:assert/strict'
import {test} from 'node:test'
import {audienceInput,validateView} from '../src/promo-audience.ts'
import {compileSegments,returnCuts,sceneContext} from '../src/promo-continuity.ts'
import {promotionReadback,productionSkill} from '../src/production-skills.ts'
import {suggestGroups} from '../src/shot-timeline.ts'
import {sameShotInputs} from '../src/workflow.ts'

test('开场证据区分起声、跨界和后段揭晓，不能拿后段答案证明钩子',()=>{
  const dialogue=['这张票。','谁买的？','你自己啊。'].map((text,i)=>({line_id:'L'+(i+1),speaker_id:'A',text}))
  const parts=[
    {description:'伸手。',end_s:2,line_ids:['L1']},
    {description:'停在半空，等回答。',transition:'延续',end_s:5.6,line_ids:['L2']},
    {description:'指认。',transition:'切镜',end_s:8,line_ids:['L3']},
  ]
  const {action}=compileSegments(parts,8000,'G1')
  const shots=[{shot_id:'G1',duration_ms:8000,action,dialogue}]
  const first=audienceInput({shots})
  const win=first.rows[0].opening_window
  assert.deepEqual(win.before,['L1'])
  assert.deepEqual(win.crossing,['L2'])
  assert.deepEqual(win.later,['L3'])
  const result=validateView(first,{opening:'你自己啊。',interpretation:'争票',turn:'指认',next_question:'谁买的？',risks:[]})
  assert.doesNotMatch(result.opening,/指认|你自己|L3|等回答/)
  const notes=promotionReadback({shots}).join('\n')
  assert.match(notes,/起声窗口跨过第3秒.*L2/)
  assert.match(notes,/排除为开场依据 L3/)
  assert.doesNotMatch(notes,/未列对白/)
})

test('开场按全片时钟而非每组重算，括号起声编号优先于描述中的提及',()=>{
  const shots=[
    {shot_id:'A',duration_ms:2000,action:'[0-2s] 起幅 机器停转，银幕还亮。'},
    {shot_id:'B',duration_ms:4000,action:'[0-1s] 起幅 未提及 L2（L1）\n[1-4s] 切镜 指认（L2）',
      dialogue:[{line_id:'L1'},{line_id:'L2'}]},
    {shot_id:'C',duration_ms:4000,action:'[0-4s] 回答'},
  ]
  const input=audienceInput({shots})
  assert.deepEqual(input.opening_ids,['A','B'])
  assert.deepEqual(input.rows[1].opening_window.before,['L1'])
  assert.deepEqual(input.rows[1].opening_window.later,['L2'])
  assert.equal(input.rows[2].opening_window,undefined)
  assert.ok(audienceInput({beats:[{beat_id:'b1',action:'一声响。'}]}).rows[0].opening_window.estimated)
})

test('分组保留跨段表演，碰到时间跳转或上限仍然拆开',()=>{
  const beats=[8,5,2,8].map((s,i)=>({beat_id:'b'+i,scene:'夜，放映室',budget_ms:s*1000}))
  const plan=()=>suggestGroups(beats,null,15).map(g=>g.beat_ids)
  const link={audience_arc:{transition_intent:'连续表演，停顿后松手'}}
  assert.deepEqual(plan(),[['b0','b1'],['b2','b3']])
  Object.assign(beats[1],link)
  assert.ok(plan().some(group=>group.includes('b1')&&group.includes('b2')))
  beats[2].scene+='（闪回）'
  assert.ok(!plan().some(group=>group.includes('b1')&&group.includes('b2')))
  const long=beats.slice(0,2).map(b=>({...b,...link,budget_ms:24000}))
  assert.equal(suggestGroups(long,null,45).length,2)
  assert.deepEqual(suggestGroups([{...long[0],budget_ms:undefined}]),[])
})

const origin={shot_id:'S1_hook',beat_ids:['b1_hook'],scene:'过道',start_state:'指尖还未接触',
  end_state:'两人各捏票根一角',camera:'沿过道看向银幕'}
const previous={shot_id:'S5',beat_ids:['b5'],scene:'过道',end_state:'何秀抬手'}
const returning={shot_id:'S6',beat_ids:['b6'],scene:'过道',continuity:'本组从S1的同一手位、同一张票根接起。',
  start_state:'共持',end_state:'宋宁独持',action:'[0-9s] 起幅 何秀松手。'}

test('预叙回接按早先的落幅，保留场景机位，旧稿简写只认唯一来源',()=>{
  const shots=[origin,previous,returning]
  const context=sceneContext(shots,returning)
  assert.equal(context.master_camera,origin.camera)
  assert.equal(context.previous_end,previous.end_state)
  assert.ok(!Object.hasOwn(context,'master_pose'))
  assert.deepEqual(context.return_cuts,[{segment:1,window:'[0-9s]',source_id:'S1_hook',source_end:origin.end_state}])
  assert.deepEqual(returnCuts([{...origin,shot_id:'S1_other'},...shots],returning),[])
  assert.deepEqual(returnCuts([{...origin,shot_id:'S10_hook'},previous,returning],returning),[])
  assert.equal(sceneContext(shots,previous).master_pose,origin.start_state)
})

test('组合后回接在指定段生效，延续也计段，不提前到组首，源落幅改变时旧视频待核对',()=>{
  const group={...returning,shot_id:'G3',beat_ids:['b5','b6','b7'],character_ids:[],duration_ms:28000,
    start_state:'何秀抬手',continuity:'第3段回接 b1_hook 落幅。',
    action:'[0-4s] 起幅 杜平摊手。\n[4-8s] 延续 何秀上前。\n[8-17s] 切镜 共持，何秀松手。\n[17-28s] 切镜 银幕内椅面落下。'}
  const shots=[origin,{...previous,shot_id:'G2',beat_ids:['b2','b3','b4']},group]
  assert.deepEqual(returnCuts(shots,group),[{segment:3,window:'[8-17s]',source_id:'S1_hook',source_end:origin.end_state}])
  assert.match(promotionReadback({shots}).join('\n'),/第3段接续 S1_hook 落幅.*各捏/)
  for(const continuity of ['第0段回接 b1_hook 落幅','第2段回接 b1 落幅','第5段回接 b1_hook 落幅',
    '第1段回接 b2 落幅','第2段回接 b7 落幅','第3段回接 b1_hook 落幅，第3段回接 b4 落幅']){
    assert.deepEqual(returnCuts(shots,{...group,continuity}),[])
  }
  const data={shots,keyframes:{},references:{}}
  const other=structuredClone(data)
  const project={artifacts:{a:{data},b:{data:other}}}
  assert.ok(sameShotInputs(project,'a','b','G3'))
  other.shots[0].end_state='已经松手'
  assert.ok(!sameShotInputs(project,'a','b','G3'))
})

test('各阶段加载对应方法，分组标记只交给宣推多镜头模式',()=>{
  const skill=(agent,model='happywan')=>productionSkill(agent,agent,'series_promotion',60000,model)!.instruction
  assert.match(skill('writer'),/连续表演，/)
  assert.match(skill('creative'),/视觉反差可以独立成立/)
  assert.match(skill('director'),/叙事回接/)
  for(const model of ['happywan','happywan-prime']){
    assert.match(skill('storyboard',model),/第N段回接/)
    assert.match(skill('vfx',model),/return_cuts/)
    assert.match(skill('vfx',model),/手部特写看接触点与力度/)
  }
  assert.doesNotMatch(skill('storyboard','wan2.7-i2v'),/第N段回接/)
})

test('第24轮全片与单组分开核算，末镜检查实际落幅',async()=>{
  const {promotionClock,promotionReadback}=await import('../src/production-skills.ts')
  const beats=[8,7,6,9,10,10].map(n=>({budget_ms:n*1000}))
  assert.match(promotionClock(beats,60000),/9.6,18,25.2,36,48,60/)
  assert.doesNotMatch(promotionClock([{}],60000),/累计|NaN/)
  const shots=[7,6,10,10].map((n,i)=>({shot_id:'s'+i,duration_ms:n*1000,action:'切回手部特写',end_state:'手握票根'}))
  const notes=promotionReadback({shots},beats,{target_duration_ms:60000,ending_constraint:'椅面放下收尾'}).join(' ')
  assert.match(notes,/60 秒，分镜合计 33 秒/)
  assert.match(notes,/椅面放下收尾.*手握票根/)
})
