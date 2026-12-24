import { test } from 'node:test'
import assert from 'node:assert/strict'
import { portraitLayout, portraitLayoutConflict } from '../src/portrait-layout.ts'
import { visiblePairIssue, ambiguousMasterLight, openingConflict, openingFacts, holdingConflict } from '../src/production-skills.ts'

test('四视图的三栏全身与旧版三栏定妆板可区分',()=>{
  assert.equal(portraitLayoutConflict('four',portraitLayout('four')),false)
  assert.equal(portraitLayoutConflict('four',portraitLayout('three')),true)
  assert.equal(portraitLayoutConflict(undefined,portraitLayout('four')),true)
  assert.equal(portraitLayoutConflict(undefined,portraitLayout()),false)
})
test('主光源只能有一个确定方案，允许同时描述补光',()=>{
  assert.ok(ambiguousMasterLight('顶灯或角落光源'))
  assert.ok(!ambiguousMasterLight('左侧窗光，台灯补光'))
})

test('首帧检查可见范围和标记位置，反打对面人物可有表情',()=>{
  assert.ok(openingConflict('过肩近景','前景为他的背影，他身穿围裙，眉头紧锁。'))
  assert.equal(openingConflict('过肩近景','前景为他的背影，对面的她眉头紧锁。'),'')
  assert.ok(openingConflict('桌面特写，随后拉远','双手放在膝上'))
  assert.ok(openingConflict('特写','碗沿清晰可见黑色手写汉字','碗底分别写着禾和砚。'))
  assert.equal(openingConflict('特写','碗底被遮住，碗沿无字','碗底分别写着禾和砚。'),'')
})

test('首帧不能把明确排在靠拢之后的覆盖动作提前',()=>{
  const check=(body:string)=>openingConflict('特写',body,'','捧着两只碗缓缓靠拢','随后伸手覆盖在她握碗的手背上')
  assert.ok(check('他的手正覆盖在她握碗的手背上'))
  assert.equal(check('手尚未覆盖在她的手背上'),'')
  assert.ok(openingConflict('过肩','前景是他的背影和肩膀，他穿着立领衬衫，身体微微前倾，双手撑在桌边，眉头紧锁。'))
})
test('空间备选位置须收敛，明确单一位置时通过',()=>{
  assert.ok(openingConflict('手部特写','人物位于画面一侧（或前景虚化处）'))
  assert.equal(openingConflict('手部特写','前景虚化，手从右侧入画'),'')
})

test('首帧限定手的位置，允许否定句与物件清单',()=>{
  for (const text of ['双手似乎正准备撑向桌面或刚离开椅背','她的双手垂在身体两侧或轻搭在桌沿'])
    assert.match(openingConflict('过肩',text),/可见姿态/)
  for (const text of ['双手并未碰到卡片或纸张','不出现手部或身体','双手紧握，眼神略显疑惑'])
    assert.equal(openingConflict('特写',text),'')
})

test('起幅持物归属以主语和数量为准，不能按物件上的名字重新分配',()=>{
  const names=['沈禾','周砚'], people=names.map(name=>({name}))
  const facts=openingFacts('沈禾未回答问题，拿起两只写着“禾”和“砚”的碗缓缓靠拢。',people)
  assert.deepEqual(facts,[{holder:'沈禾',quantity:'两只',object:'碗',separate:true}])
  const issue=(s:string)=>holdingConflict(facts,s,names)
  assert.match(issue('画面右侧是一只代表周砚的白瓷碗，由周砚的手握持。'),/单独/)
  assert.match(issue('周砚右手握住另一只碗。'),/单独/)
  assert.match(issue('两只碗沿刚刚接触。'),/间隙/)
  assert.equal(issue('沈禾独自握住两只碗，碗沿尚未接触。周砚双手在画外。'),'')
  for(const state of ['沈禾和周砚一起拿起两只碗。','沈禾没有拿起两只碗。','桌上放着两只碗。'])
    assert.deepEqual(openingFacts(state,people),[])
})

test('可见的双件特写要交代全部持物，检查构图和正文，画外不强制展示',()=>{
  const facts=openingFacts('小林拿起两只杯慢慢靠拢。',[{name:'小林'}])
  const check=(body:string,composition='',framing='大特写两只杯')=>visiblePairIssue(facts,framing,body,composition,'随后来人伸手覆盖在小林的手背')
  assert.match(check('两只杯。小林双手握着左侧的杯。'),/完整|全部/)
  const body='小林双手分别握着两只杯，杯沿尚未接触。'
  assert.match(check(body,'交叠的手部'),/随后/)
  assert.equal(check(body,'双手未交叠'),'')
  assert.equal(check('小林低头。','','眼部特写'),'')
})
