import test from 'node:test'
import assert from 'node:assert/strict'
import {queue} from '../src/jobs.ts'
import {actor,sample} from './task-fixture.ts'
import {canonical} from '../src/common.ts'
import {contentKey,register} from '../src/dependency-model.ts'
import {auditHistory,impact,reverseIndex} from '../src/dependency-impact.ts'
import {evidenceIndex,quoteEvidence} from '../src/evidence-index.ts'
import {openStore} from '../src/store.ts'
import {tickets} from '../src/review-policy.ts'

test('1.2 项目集数与内容身份',()=>{
 const {p}=sample()
 const k=q=>contentKey(q,'concept@v1','K2',{name:'阿哲'})
 assert.equal(k(p),k(JSON.parse(JSON.stringify(p))))
 assert.notEqual(k(p),k(sample().p))
 assert.notEqual(k(p),k({...p,episode:{number:2}}))
})
test('1.3 T04 否定、问句、转述、重复与同文多源',()=>{
 const {p}=sample()
 function lookup(raw,source_script=''){return quoteEvidence(evidenceIndex(p,{ref:'b',data:{raw,source_script}}),'去上海')}
 for(const s of ['他没去上海','他去上海？','他以为去上海','他声称去上海','去上海，去上海'])assert.equal(lookup(s).quote,null)
 const hit=lookup('🚉去上海','🚉去上海')
 assert.equal(hit.aliases.length,2)
 assert.equal(hit.aliases[0].start,2)
})
test('1.4 1.7 只读清单审计完整、缺失、矛盾',()=>{
 const {p}=sample()
 const job=queue(p,actor,{task:'producer'})
 const manifest=job.plan.input_snapshot.manifest
 assert.equal(manifest.target.type,'document')
 assert.ok(!Object.hasOwn(job.plan.input,'manifest'))
 const before=canonical(p)
 assert.equal(auditHistory(p)[0].evidence,'verified')
 assert.equal(before,canonical(p))
 job.plan.input.raw_brief='替换'
 assert.equal(auditHistory(p)[0].evidence,'conflict')
 delete job.plan.input_snapshot
 assert.equal(auditHistory(p)[0].evidence,'incomplete')
})
test('1.5 T08 事务失败无半次提交，幂等冲突和撤权',t=>{
 const {p}=sample(),store=openStore(':memory:')
 t.after(()=>store.close())
 store.save(p)
 const save=(data,fn)=>store.mutate(p.id,actor,'edit',{expected_version:p.version,data},'once',fn)
 for(const stage of [0,1,2]){
   assert.throws(()=>save(1,q=>{
     register(q,'trial',{sources:[q.current.brief]})
     if(stage>=1)q.current.characters='trial'
     if(stage===2)q.notifications.push({ref:'trial'})
     throw Error('rollback')
   }),/rollback/)
   assert.equal(canonical(store.get(p.id)),canonical(JSON.parse(JSON.stringify(p))))
 }
 assert.equal(save(1,()=>42).result,42)
 assert.equal(save(1,()=>43).result,42)
 assert.throws(()=>save(2,()=>44))
 store.update(p.id,q=>q.members.director='other')
 assert.throws(()=>save(1,()=>42),{code:'forbidden'})
})
test('1.6 反查菱形依赖可重建，合并多条路径',()=>{
 const {p}=sample()
 for(const [ref,sources] of [['b',['a']],['c',['a']],['d',['b','c']]])register(p,ref,{sources})
 const idx=reverseIndex(p)
 p.dependencies.reverse={}
 const result=impact(p,[{ref:'a',blocked:true}])
 assert.deepEqual(result.at(-1),{ref:'d',reasons:['b','c'],action:'blocked'})
 assert.equal(result.length,3)
 assert.deepEqual(reverseIndex(p),idx)
})
test('2.7 实体与轮次独立',()=>{
 const rows=round=>tickets(['衬衫颜色','鞋子颜色'].map(message=>({message,category:'fact'})),'creative',{}, {round})
 assert.notEqual(rows(1)[0].id,rows(1)[1].id)
 assert.equal(rows(1)[0].id,rows(2)[0].id)
 assert.notEqual(rows(1)[0].occurrence_id,rows(2)[0].occurrence_id)
})
