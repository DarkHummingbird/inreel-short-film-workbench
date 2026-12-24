import {readFileSync} from 'node:fs'
import {digest} from './replay.ts'
import {releaseId} from '../../src/agent-ops.ts'
import {loadCorpus,release} from './catalog.ts'

// Only request digests change. Responses, fault positions and partitions remain frozen.
const expected=JSON.parse(readFileSync(new URL('../../test/fixtures/dependency-v2/replay.json',import.meta.url),'utf8'))
export function sequence(key:string,steps:any[]){
  return steps.map((step,i)=>({...step,request:expected[key]?.requests[i]}))
}
export function verified(keys:string[],rows:any[]){
  if(!rows.length||keys.length!==Object.keys(expected).length||new Set(keys).size!==keys.length||
    keys.some(key=>!Object.hasOwn(expected,key)))return false
  const run=rows[0].run_id, runtime=releaseId(), evaluator=release(),corpus=loadCorpus(),data=digest(corpus)
  return !!run&&rows.every(r=>{
    const key=r.case_id+'/'+r.variant
    const {case_id,variant,actual,details,changed,trace,calls,jobs}=r
    const spec=corpus.cases.find(c=>c.case_id===case_id)
    if(!spec?.variants.includes(variant)||['title','roles','owner','family','partition','observation','level','reference',
      'input_version','rubric','expected','forbidden','allowed'].some(k=>JSON.stringify(spec[k])!==JSON.stringify(r[k])))return false
    if(JSON.stringify(r.manual)!==JSON.stringify(spec.manual?{status:'not_evaluated',reason:spec.manual}:null))return false
    return r.run_id===run&&r.release_id===runtime&&r.evaluator_id===evaluator&&r.evaluation===data&&
      r.evidence_version===2&&Array.isArray(trace)&&calls===trace.length&&
      expected[key]?.proof===digest({case_id,variant,actual,details,changed,trace,calls,jobs})
  })
}
