import {test} from 'node:test'
import assert from 'node:assert/strict'
import {packBoard,applyGroupChoice,groupChoices} from '../src/video-groups.ts'
import {groupParts,mergeVideoGroups,splitVideoGroup,cueOwners} from '../public/video-groups.js'
import {shootingNotes} from '../src/shot-timeline.ts'
import {boardFeedback} from '../src/contracts.ts'

function sample(lengths=[9,11,12,12],estimates=[12,18,15,15]){
  const beats=lengths.map((_,i)=>({beat_id:'B'+i,budget_ms:estimates[i]*1000,dialogue:[]}))
  const shots=lengths.map((s,i)=>({shot_id:'S'+i,order:i+1,beat_ids:['B'+i],purpose:'测试',
    character_ids:[],scene:'夜/影院',scene_group_id:'hall',framing:'远景',camera:'固定',
    start_state:'开场',end_state:'落幅',continuity:i===2?'票根交接':'顺接',duration_ms:s*1000,dialogue:[],
    action:'[0-2s] 起幅 影院\n[2-4s] 切镜 银幕\n[4-6s] 切镜 座位\n[6-'+s+'s] '+(i%2?'延续':'切镜')+' 空座'}))
  return {board:{status:'ok',result:{shots,total_duration_ms:lengths.reduce((a,b)=>a+b)*1000},issues:[]},
    input:{approved_script:{beats,characters:[]},brief:{goal:'series_promotion'}}}
}
test('第25轮节奏，五个剧情段四个候选组，合并不丢镜头或重置对白',()=>{
  const {board,input}=sample()
  input.approved_script.beats[3].budget_ms=10000
  input.approved_script.beats.push({beat_id:'B4',budget_ms:5000,dialogue:[]})
  board.result.shots[3].beat_ids.push('B4')
  assert.deepEqual(boardFeedback(board,input,true),[])
  const out=packBoard(board,input)
  assert.deepEqual(out.result.shots.map(s=>s.duration_ms),[20000,24000])
  assert.deepEqual(out.result.shots.map(s=>groupParts(s).at(-1).number),[7,7])
  assert.equal(board.result.shots.length,4)
  const options=groupChoices(out.result.shots)
  assert.ok(options.includes('拆分/S0/9'))
  const split=applyGroupChoice(out,input,'拆分/S0/9')
  assert.deepEqual(split.result.shots.map(s=>s.duration_ms),[9000,11000,24000])
  assert.deepEqual(applyGroupChoice(split,input,'合并/S0/G3').result.shots.map(s=>s.action),out.result.shots.map(s=>s.action))
  assert.equal(applyGroupChoice(out,input,'拆分/S0/1'),out)
})
test('连续60秒可分两条，不跨硬边界，不改时间，单条不超过45秒',()=>{
  const {board,input}=sample([15,15,15,15],[15,15,15,15])
  assert.deepEqual(packBoard(board,input).result.shots.map(s=>s.duration_ms),[30000,30000])
  const [a,b,c,d]=board.result.shots
  b.continuity='独立生成，造型重置'
  c.scene_group_id='street'
  assert.equal(packBoard(board,input),board)
  assert.equal(mergeVideoGroups(a,{...d,duration_ms:40000,action:'[0-40s] 起幅 远景'}),null)
})
test('拆分对应起声标签，延续不能拆，重新合并还原时间和对白',()=>{
  const line={line_id:'L1',text:'谁？'}
  const s={...sample().board.result.shots[0],dialogue:[line],action:'[0-2s] 起幅 远景\n[2-4s] 延续 推近\n[4-9s] 切镜 回答（L1）'}
  assert.equal(splitVideoGroup(s,2000,'N'),null)
  const pair=splitVideoGroup(s,4000,'N')
  assert.equal(cueOwners(pair,new Map([['B0',{dialogue:[line]}]])).get('L1'),'N')
  assert.equal(mergeVideoGroups(pair[0],pair[1]).action,s.action)
})
test('第25轮声画与延续编号，只将有明确执行依据的细化要求转为建议',()=>{
  const issue={category:'production',severity:'review',evidence:[{source:'target',path:'/prompt'}]}
  const timing={...issue,message:'镜头04未明确口型转画外音的具体时间点',suggestion:'细化到10.5秒'}
  const index={...issue,message:'推近后停稳重复编号',suggestion:'将prompt中[8-12s]部分的【镜头03】修改为【镜头04】'}
  const report={status:'ok',issues:[timing,index,{...timing,priority:'P1'},{...timing,category:'compliance'},{...timing,message:'镜头04明确要求听者动嘴，口型未明确'}]}
  const shot={action:'[8-12s] 延续 银幕'}
  const prompt='切至听者时保留画外现场声，听者不动嘴\n[8-12s]【镜头03】｜延续｜停稳\n[9-12s]【镜头04】先拍说话人再切至听者，声音转为画外音'
  assert.deepEqual(shootingNotes(report,prompt,shot).issues.map(x=>x.severity),['suggestion','suggestion','review','review','review'])
  assert.ok(shootingNotes(report,'',{action:''}).issues.every(x=>x.severity==='review'))
})
