import test from 'node:test'
import assert from 'node:assert/strict'
import {actor,op} from './task-fixture.ts'
import {releaseId,monitor,runtimeFiles} from '../src/agent-ops.ts'
import {contracts} from '../src/contracts.ts'
import {clone,dataDir,id} from '../src/common.ts'
import {evaluate,gate} from '../scripts/agent-eval/runner.ts'
import {createProject,openStore} from '../src/store.ts'
import {cleanupJobs,cleanupPreview} from '../src/usage-cleanup.ts'
import {DatabaseSync} from 'node:sqlite'

test('6.1 6.4 6.7 工程证据删改、跨运行拼接和零调用伪造均阻断',async()=>{
 const result=await evaluate()
 const keys=result.rows.map(r=>r.case_id+'/'+r.variant)
 const verify=(rows)=>gate(keys,rows,[]).engineering
 assert.equal(verify(result.rows),'passed')
 assert.equal(result.gate.production,'not_authorized')
 assert.notEqual(result.release_id,result.evaluator_id)
 assert.equal(result.release_id,releaseId())
 assert.ok(runtimeFiles.some(([f])=>f==='public/video-groups.js'))
 assert.ok(runtimeFiles.some(([f])=>f==='contracts/agents/producer/input.schema.json'))
 for(const mutate of [
   rows=>rows.forEach(r=>r.run_id='new'),rows=>rows[0].price='changed',rows=>delete rows.find(r=>r.screening).screening,
   rows=>delete rows.find(r=>r.case_id==='E19').details.after_cleanup,
   rows=>delete rows.find(r=>r.case_id==='E19').details.after_cleanup.accounted,
   rows=>rows[0].calls=0,rows=>rows[0].trace=[],rows=>rows[0].run_id='different',
   rows=>rows[0].case_id='unexpected',rows=>rows.push(rows[0]),rows=>rows.pop(),
   rows=>rows[0].status='failed',rows=>rows[0].partition='unknown',rows=>rows[0].manual={status:'passed'},rows=>delete rows[1].evidence_version]){
   const rows=clone(result.rows)
   mutate(rows)
   assert.equal(verify(rows),'blocked')
 }
})
for(const n of [9,10,11])test('6.3 6.6 清理不改变历史分母 '+n,t=>{
 const p=createProject('offline',op),store=openStore(':memory:')
 t.after(()=>store.close())
 for(let i=0;i<n;i++)p.jobs['j'+i]={id:'j'+i,state:'failed',actor,plan:{task:'creative'},config:{adapter:'mock'},model:'text'}
 store.save(p)
 const report=()=>monitor(store.get(p.id),[])[0]
 const a=report()
 const x=store.update(p.id,q=>cleanupJobs(q,op,store.book,['failed'],cleanupPreview(q,op,store.book,['failed']).token)).result
 assert.equal(x.count,n)
 assert.equal(report().total,a.total)
 assert.equal(report().archived,n)
 assert.equal(Object.hasOwn(report(),'completion_rate'),n>=10)
})
for(const action of ['delete','replace','malformed'])test('6.3 6.5 旧归档完整性 '+action,t=>{
 const p=createProject('offline',op)
 p.jobs.legacy={id:'legacy',plan:{task:'creative'},config:{adapter:'mock'},state:'failed',usage:[{unit:'tokens',quantity:3}]}
 const path=dataDir+'/'+id()+'.sqlite'
 const store=openStore(path)
 t.after(()=>store.close())
 store.save(p)
 assert.equal(store.book.report(p).inconsistent,false)
 const db=new DatabaseSync(path)
 db.exec(action==='delete'?'DELETE FROM job_archive':action==='malformed'?"UPDATE job_archive SET body='{'":"UPDATE job_archive SET body=replace(body,'creative','director')")
 db.close()
 assert.equal(store.book.report(p).inconsistent,true)
 assert.throws(()=>store.update(p.id,q=>cleanupJobs(q,op,store.book)),{code:'ledger_mismatch'})
})
