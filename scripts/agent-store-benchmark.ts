import {register} from '../src/dependency-model.ts'
import {impact} from '../src/dependency-impact.ts'
import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import {mkdtempSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {createProject,openStore} from '../src/store.ts'
import {worker} from '../src/jobs.ts'
import {dataDir} from '../src/common.ts'

assert.equal(process.env.MODEL_MODE,'mock')
assert.ok(process.env.DATA_DIR&&process.permission&&!process.permission.has('child')&&!process.permission.has('net'))
const dir=mkdtempSync(join(dataDir,'agent-bench-'))
const rounds=20,bytes=1024
const result=[]
for(const size of [10,100,1000]){
  const path=join(dir,size+'.sqlite')
  const store=openStore(path)
  const p=createProject('benchmark','op_lin')
  const receipt='s'.repeat(bytes)
  for(let i=0;i<size;i++){
    const id='j'+i
    register(p,id,{sources:['brief'],candidate:true})
    p.jobs[id]={id,state:'succeeded',actor:'dir_zhou',config:{adapter:'mock'},plan:{task:'producer'},
      provider_receipts:{agent:{raw_content:receipt}},usage:[{unit:'input_tokens',quantity:10}]}
  }
  store.save(p)
  const bg=worker(store,undefined,async()=>assert.fail('unexpected call'))
  const timings:Record<string,any>={}
  function measure(name:string,fn:(i:number)=>void){
    const samples=[]
    for(let i=0;i<rounds+2;i++){
      const start=performance.now()
      fn(i)
      if(i>=2)samples.push(performance.now()-start)
    }
    samples.sort((a,b)=>a-b)
    const percentile=n=>+samples[Math.ceil(n*rounds)-1].toFixed(3)
    timings[name]={p50_ms:percentile(.5),p95_ms:percentile(.95)}
  }
  measure('dependency',()=>assert.equal(impact(p,[{ref:'brief'}]).length,size))
  measure('read',()=>store.get(p.id))
  measure('save',()=>store.save(p))
  measure('review_3',i=>{
    for(let k=0;k<3;k++)store.update(p.id,q=>{
      q.jobs.j0.provider_receipts['review_'+k]={raw_content:receipt,version:i}
    })
  })
  measure('recovery_scan',()=>bg.recover())
  if(store.book){
    measure('reconcile',()=>store.book.report(store.get(p.id)))
    const r=store.book.report(store.get(p.id))
    assert.equal(r.totals.input_tokens,10*size)
    assert.equal(r.inconsistent,false)
  }
  assert.equal(Object.keys(store.get(p.id).jobs).length,size)
  store.close()
  result.push({size,db_bytes:statSync(path).size,timings})
}
console.log(JSON.stringify({node:process.version,rounds,bytes,result},null,2))
