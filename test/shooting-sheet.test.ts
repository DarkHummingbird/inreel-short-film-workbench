import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boardCutIssues, checkOpeningContinuity, checkShootingSheet, renderSheet, timeline } from '../src/shot-timeline.ts'

const sample = `视听限制：现场声
画面描述：走廊
【片段标题】相见
场景 / 楼道
时长 / 7秒
【人物】甲乙
【道具】无
[0-4.5s]【镜头01】｜起幅｜近景｜平视｜固定｜窗光｜甲抬手｜脚步（对白01插入）
[4.5-7s]【镜头02】｜切镜｜特写｜侧面｜固定｜窗光｜乙停步｜静默（无对白）
【对白01】甲｜现场对白｜轻声｜对应镜头01｜第1-3秒｜“回来！”`
const shot={duration_ms:7000,dialogue:[{speaker_id:'chen',text:'回来！'}]}
test('fractional cuts preserve a whole group duration and timed dialogue',()=>{
  assert.deepEqual(timeline(sample,7000,'action'),['[0-4.5s]','[4.5-7s]'])
  checkShootingSheet(sample,shot)
  checkShootingSheet(sample.replace('02】｜切镜','01】｜延续'),shot)
})
test('reject mismatched timing, media aliases, missing lines and stray cuts',()=>{
  for(const [a,b] of [['4.5-7','4-7'],['7秒','8秒'],['1-3秒','5-6秒'],['1-3秒','1-8秒'],['回来！','回来'],['楼道','{{Mixed 1}}'],['镜头02','镜头03'],['对白01插入','无对白']])
    assert.throws(()=>checkShootingSheet(sample.replace(a,b),shot),/./)
  assert.throws(()=>timeline('[0-4.5s] A [4.5-25s] B',28000,'action'))
})

test('compile from confirmed text, place cross-cut audio only once',()=>{
  const s={transition:'起幅',size:'近景',angle:'平视',movement:'固定',focus_light:'日光',action:'抬手',sound:'脚步（无对白）“回来！”'}
  const data={limits:'无字幕',visual:'竖版',title:'重逢',scene:'门口',cast:'陈',props:'无',shots:[s,{...s,transition:'切镜'}],
    lines:[{speaker:'chen',performance:'低声',start_s:3,end_s:5}]}
  const input={...shot,action:'[0-4.5s] 抬手 [4.5-7s] 停下'}
  assert.throws(()=>renderSheet({...data,limits:'无新增配乐',shots:[s,{...s,transition:'切镜',sound:'背景音乐渐弱'}]},input,{chen:'陈'}),/无配乐/)
  const text=renderSheet(data,input,{chen:'陈'})
  assert.match(text,/【对白01】陈｜/)
  checkShootingSheet(text,input)
  assert.match(text,/对白01延续/)
  assert.match(text,/台词字数 \/ 2字/)
  assert.match(text,/第3-5秒（2秒）/)
  assert.doesNotMatch(text,/无对白/)
  const camera={...s,composition:'中心构图',depth:'浅景深',light:'窗光',blocking:'甲左乙右'}
  const render=(movement:string)=>renderSheet({...data,shots:[{...camera,movement},{...camera,transition:'延续'}]},input)
  const split=render('固定')
  assert.match(split,/4.5秒｜近景｜平视｜固定｜中心构图｜浅景深｜窗光｜甲左乙右/)
  assert.match(split,/镜头01】｜延续｜2.5秒/)
  checkShootingSheet(split,input)
  assert.throws(()=>render('缓慢拉远或保持静止'),/唯一方案/)
  const quoted={...input,dialogue:[{...input.dialogue[0],text:'“回来！”'}]}
  const cleaned=renderSheet(data,quoted)
  assert.doesNotMatch(cleaned,/““|””/)
  checkShootingSheet(cleaned,quoted)
  assert.equal(text.split('回来！').length,2)
  assert.throws(()=>renderSheet({...data,shots:[s]},input))
  assert.throws(()=>renderSheet({...data,lines:[]},input))
})

test('道具起始方向与严格首帧相符，调度不同时要求靠拢与静止',()=>{
  const opening='碗底朝向桌面不可见'
  assert.throws(()=>checkOpeningContinuity(opening,'两只白瓷碗（底部朝上）','固定'),/朝下/)
  assert.throws(()=>checkOpeningContinuity(opening,'两只碗','双手向中心靠拢，保持静止姿态直到碰撞发生'),/相向移动/)
  checkOpeningContinuity(opening,'两只碗，底部朝下；玻璃杯底部朝上','双手向中心靠拢，接触后静止')
  checkOpeningContinuity('','两只碗底朝上','固定')
})

test('分镜起声段按完整编号匹配，允许尾音跨切，切点属于下一段',()=>{
  const s={transition:'起幅',size:'中景',angle:'平视',movement:'固定',composition:'居中',depth:'浅景深',light:'窗光',blocking:'画面左侧',action:'停住',sound:'脚步'}
  const data={limits:'无字幕',visual:'竖版',title:'重逢',scene:'门口',cast:'陈',props:'无',shots:[s,{...s,transition:'切镜'}],
    lines:[{speaker:'陈',performance:'轻声',start_s:3,end_s:5}]}
  const input={...shot,dialogue:[{...shot.dialogue[0],line_id:'L1'}],action:'[0-3s] 起幅 L10 [3-7s] 切镜 L1'}
  checkShootingSheet(renderSheet(data,input),input)
  assert.throws(()=>renderSheet({...data,lines:[{...data.lines[0],start_s:2}]},input),/起声/)
  assert.throws(()=>renderSheet({...data,shots:[s,{...s,transition:'延续'}]},input),/切镜/)
  assert.throws(()=>renderSheet({...data,shots:[{...s,blocking:'从上方\/侧方入画'},data.shots[1]]},input),/方向/)
  const bridge={...input,action:'[0-3s] 起幅 L1 [3-7s] 切镜 L1延续'}
  const split=renderSheet({...data,lines:[{...data.lines[0],start_s:2}]},bridge)
  assert.match(split,/对白01延续/)
})

test('导演复核一次指出多个起幅和段内换镜问题',()=>{
  const list=boardCutIssues([{shot_id:'A',start_state:'他站起又坐下',action:'[0-4s] 特写（或过肩），随后切回全景'}])
  assert.match(list.join(''),/他站起又坐下.*动作发生前.*唯一方案.*独立时间标签/)
  assert.deepEqual(boardCutIssues([{shot_id:'B',start_state:'身体前倾，准备猛地站起',action:'[0-2s] 起幅 起身'}]),[])
  assert.deepEqual(boardCutIssues([{shot_id:'B',start_state:'站在窗前',action:'[0-2s] 起幅 近景 [2-4s] 切镜 中景'}]),[])
})

import {bindTransitions,suggestGroups} from '../src/shot-timeline.ts'
test('分镜已标切点优先，原候选不被覆写',()=>{
  const sheet={shots:[{transition:'切镜'},{transition:'起幅'},{transition:'切镜'}]}
  const shot={duration_ms:8000,action:'[0-2s]起幅 门响。\n[2-5s]切镜 回头。\n[5-8s]延续 停住。'}
  assert.deepEqual(bindTransitions(sheet,shot).shots.map(s=>s.transition),['起幅','切镜','延续'])
  assert.equal(sheet.shots[1].transition,'起幅')
})
test('同一地点换机位可以合组，保留时段与时长上限',()=>{
  const beats=['大厅','大厅，反打','大厅门边','大厅，次日'].map((scene,i)=>({scene,beat_id:'B'+i,budget_ms:6000}))
  assert.deepEqual(suggestGroups(beats,null,15).map(g=>g.beat_ids),[['B0','B1'],['B2'],['B3']])
})

const fixed='现场对白仅发言者嘴部可见时同步，切至听者时保留画外现场声，听者不动嘴。'
const one={transition:'起幅',size:'近景',angle:'平视',movement:'固定',focus_light:'日光',action:'抬手',sound:'风声'}
const speech={speaker_id:'chen',line_id:'L1',text:'回来！',audio_source:'live'}
const delivery={speaker:'陈',performance:'哽咽，尾音发颤',start_s:0,end_s:2,line_id:'L1'}
const data={limits:'无字幕。'+fixed+fixed,visual:'竖版',title:'重逢',scene:'门口',cast:'陈',props:'无',shots:[one],lines:[delivery]}
for(const [audio_source,expected] of Object.entries({live:'现场对白',offscreen:'画外音',playback:'设备回放',voiceover:'旁白或内心声'}))
  test('E12 固定说明只按批准声源编译一次 '+audio_source,()=>{
    const input={...shot,action:'抬手',dialogue:[{...speech,audio_source}]}
    const text=renderSheet(data,input)
    assert.equal(renderSheet(data,input),text)
    assert.equal(text.split(fixed).length-1,audio_source==='live'?1:0)
    assert.ok(text.includes('｜'+expected+'｜哽咽，尾音发颤｜'))
    checkShootingSheet(text,input)
  })
test('E04 同文不同事件保留行号，无对白不补回旧行，错绑拒绝',()=>{
  const lines=[delivery,{...delivery,line_id:'L2',start_s:3,end_s:4}]
  const input={...shot,action:'抬手',dialogue:[speech,{...speech,line_id:'L2'}]}
  const spans:any[]=[]
  const text=renderSheet({...data,lines},input,{},'',spans)
  assert.equal(text.split('“回来！”').length-1,2)
  assert.deepEqual(spans.filter(s=>s.path.endsWith('/text')).map(s=>s.line_id),['L1','L2'])
  assert.throws(()=>renderSheet({...data,lines:[delivery,delivery]},input),/编号/)
  const silent=renderSheet({...data,lines:[]},{...input,dialogue:[]})
  assert.doesNotMatch(silent,/回来|【对白|听者不动嘴/)
})

test('E12 旧行头只去除本次发言的固定部分，保留特殊表演',()=>{
  const input={...shot,action:'抬手',dialogue:[speech]}
  const performance='【对白01】陈｜现场对白｜压住哭腔，提到“等一等”微微停顿。'
  const text=renderSheet({...data,lines:[{...delivery,performance}]},input)
  assert.equal(text.split('【对白01】').length-1,1)
  assert.match(text,/压住哭腔，提到“等一等”微微停顿。/)
})
