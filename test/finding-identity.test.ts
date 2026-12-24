import test from 'node:test'
import assert from 'node:assert/strict'
import {tickets,recordOccurrences} from '../src/review-policy.ts'

const target={shots:[{shot_id:'A',action:'夹克与眼镜'},{shot_id:'B',action:'说话'}]}
function issue(message:string,index=0,quote='夹克与眼镜'){
  return {category:'production',severity:'review',message,suggestion:'按原稿恢复',
    evidence:[{source:'target',path:'/shots/'+index+'/action',quote}]}
}
test('E13 同一动作三种属性分别计数，措辞、级别和数组位置不改变眼镜身份',()=>{
  const all=tickets(['缺夹克','眼镜缺失','颜色冲突'].map(m=>issue(m)),'storyboard',target)
  assert.equal(new Set(all.map(i=>i.id)).size,3)
  const seen=new Map(),history=new Set()
  const again=tickets([{...issue('未佩戴镜框',1),priority:'P1'}],'storyboard',{shots:[...target.shots].reverse()})[0]
  assert.equal(again.id,all[1].id)
  const keys=[all[1],again,tickets([issue('漏了眼镜')],'storyboard',target)[0]]
  assert.deepEqual(keys.map(i=>recordOccurrences(seen,[i.id,i.id],history)),[1,2,3])
  recordOccurrences(seen,[],history)
  assert.ok(history.has(again.id))
  assert.equal(recordOccurrences(seen,[again.id],history),1)
})
test('未知属性保留证据差异，时段、版本族与约束各自隔离',()=>{
  const id=(q:string,family='a',rule='R1')=>tickets([{...issue('核对',0,q),rule_ids:[rule]}],'video',target,{family})[0].id
  assert.equal(new Set([id('抬头'),id('停步'),id('抬头','b'),id('抬头','a','R2')]).size,4)
  assert.notEqual(id('[0-3s] 眼镜'),id('[3-6s] 眼镜'))
})

test('相同未知证据无法可靠归并，保留两份观察并撤销自动修改权',()=>{
  const route={owner:'storyboard',writable:['/shots/0/action'],sources:[]}
  const items=tickets([issue('核对甲',0,'走路'),issue('核对乙',0,'走路')],'storyboard',target,{routes:[route,route]})
  assert.notEqual(items[0].id,items[1].id)
  assert.ok(items.every(i=>i.route.owner==='human'&&!i.route.writable.length))
})
test('目标和上游数组一同换序，行号与来源稳定，改写不降级',()=>{
  const rows=[{beat_id:'B1',dialogue:[{line_id:'L1'},{line_id:'L2'}]},{beat_id:'B2'}]
  function at(i:number,j:number,beats:any[]){
    const item=issue(i?'未见镜架':'镜框不见了')
    item.evidence=['target','upstream'].map(source=>({source,path:'/beats/'+i+'/dialogue/'+j+'/text',quote:'看清楚'}))
    return tickets([item],'writer',{beats},{documents:{upstream:{beats}}})[0]
  }
  const first=at(0,0,rows),next=at(1,1,[rows[1],{...rows[0],dialogue:[...rows[0].dialogue].reverse()}])
  assert.equal(first.id,next.id)
  assert.equal(first.priority,next.priority)
  assert.notEqual(at(0,1,rows).id,first.id)
})
