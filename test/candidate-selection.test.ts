import test from 'node:test'
import assert from 'node:assert/strict'
import {selectCandidate,fieldDiff} from '../src/repair-routing.ts'

const issue=(id:string,priority='P2')=>({id,priority})
const base=[issue('a'),issue('b')]
test('两项改善不能抵消身份硬错、升级或越界',()=>{
  for(const priority of ['P0','P1']){
    assert.equal(selectCandidate(base,[issue('身份',priority)]).reason,'hard_regression')
    assert.equal(selectCandidate(base,[issue('a',priority)]).take,false)
  }
  assert.equal(selectCandidate(base,[],['/beats/1/action']).reason,'scope')
})
test('交叉得失转人，平分留原，改善与建议最后区分',()=>{
  assert.equal(selectCandidate(base,[issue('c')]).reason,'tradeoff')
  assert.equal(selectCandidate(base,[...base].reverse()).take,false)
  assert.equal(selectCandidate(base,[issue('a')]).take,true)
  assert.equal(selectCandidate([...base,issue('光','P3')],base).take,true)
  assert.equal(selectCandidate(base,[],[],new Set(['a'])).take,true)
  assert.equal(selectCandidate(base,[issue('c')],[],new Set(['c'])).reason,'reopened')
})
test('跨组逐字段比较，包括新增和删除',()=>{
  assert.deepEqual(fieldDiff({a:[{action:'a',sound:'1'},{}]},{a:[{action:'b'},{sound:2}]}).sort(),
    ['/a/0/action','/a/0/sound','/a/1/sound'])
})
