import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {openStore} from '../src/store.ts'
import {contracts} from '../src/contracts.ts'
import {dataDir} from '../src/common.ts'
import {queue,worker} from '../src/jobs.ts'
import {actor,sample} from '../test/task-fixture.ts'
import {releaseId} from '../src/agent-ops.ts'

const phase=process.argv[2]
assert.ok(['interrupt','rollback','verify'].includes(phase))
assert.ok(process.permission&&!process.permission.has('net')&&!process.permission.has('child')&&process.env.DATA_DIR)
process.env={DATA_DIR:dataDir,MODEL_MODE:'remote',WORKBENCH_TEXT_ONLY:'1',DASHSCOPE_API_KEY:'fake',DASHSCOPE_WORKSPACE_ID:'offline',
  DASHSCOPE_TEXT_STREAM:'0',DASHSCOPE_TEXT_THINKING:'0',INREEL_TEXT_OUTPUT_LIMITS:'{"qwen-plus":128}',INREEL_TEXT_PRICES:'{"qwen-plus":[1,1]}'}
const filename=join(dataDir,'synthetic-restart.sqlite')
assert.equal(existsSync(filename),phase!=='interrupt')
const allowed=releaseId()
const store=openStore(filename)
if(phase==='interrupt'){
  const {p}=sample()
  contracts.storyboard.fingerprint='drill-missing-line-id'
  const broken=releaseId()
  const j=queue(p,actor,{task:'producer',models:{text:'qwen-plus'}})
  queue(p,actor,{task:'storyboard'})
  store.save(p)
  await worker(store,undefined,async()=>{
    assert.equal(store.book.calls(p.id).length,1)
    // Abrupt end at the injected adapter boundary, no close or error handler.
    process.stdout.write(JSON.stringify({phase,allowed,broken,simulated:1})+'\n')
    process.exit(0)
  }).start(p.id,j.id)
  assert.fail('mock transport was not reached')
}
const [p]=store.all()
assert.equal(p.title,'只读回归')
const [interrupted,queued]=Object.values(p.jobs)
assert.notEqual(allowed,queued.release_id)
process.env.INREEL_FROZEN_RELEASES=queued.release_id
process.env.INREEL_ALLOWED_RELEASE=allowed
let sends=0
const bg=worker(store,undefined,async()=>{sends++;throw Error('unexpected send')})
assert.equal(store.migrateLedger(),0)
assert.equal(store.migrateLedger(),0)
bg.recover()
await bg.idle()
assert.equal(sends,0)
const q=store.get(p.id)
assert.equal(q.jobs[interrupted.id].state,'awaiting_query')
assert.equal(q.jobs[queued.id].error.code,'release_frozen')
assert.deepEqual(q.artifacts,p.artifacts)
assert.deepEqual(q.confirmations,p.confirmations)
const r=store.book.report(q)
assert.equal(r.inconsistent,false)
assert.equal(r.calls.length,1)
assert.equal(r.unknown,1)
assert.ok(r.calls[0].reserved>0)
if(phase==='rollback'){
  store.update(q.id,p=>{
    const next=queue(p,actor,{task:'storyboard',task_request:'复核起声编号'})
    assert.equal(next.release_id,allowed)
    p.operations![next.operation_id].paused=true
  })
}else assert.equal(Object.values(q.jobs).at(-1)!.release_id,allowed)
console.log(JSON.stringify({phase,allowed,unknown:r.unknown,reserved:r.calls[0].reserved,calls:r.calls.length,simulated:sends}))
store.close()
