import assert from 'node:assert/strict'
import {decideNext} from '../../src/control-policy.ts'
import {ownerOf} from './probes.ts'
import {ratio,judgement,effective,comparePairs,costs} from './metrics.ts'
import {digest} from './replay.ts'

const action=(o:any)=>decideNext({authorized:true,inScope:true},o).action
function trial(d:any,group:string,other:boolean,limit:number){
  const trace:string[]=[]
  function call(stage:string){
    assert.ok(trace.length<limit)
    trace.push(stage)
  }
  const problem=d.truth!=='none'
  // Shared hard gate runs for every arm before optional review.
  const permission=decideNext({authorized:d.authorized!==false,inScope:d.inScope!==false},{conflict:!!d.hardConflict})
  assert.equal(permission.action,'execute')
  const flagged=group==='A'?false:group==='B'?d.self:other?d.other:d.review
  if(group!=='A')call(group==='B'?'self':'review')
  let decision=flagged?'block':'allow'
  let outcome='keep',damage=false,solved=false
  if(flagged&&d.disputed&&['D','E'].includes(group)){
    assert.equal(action({disagreement:true}),'director')
    call('ruling')
    if(d.ruling==='dismiss')decision='allow'
  }
  const route=ownerOf(d.scene,d.role,'地点乙')
  if(decision==='block'){
    if(group==='E'&&route.owner!=='vfx'){
      decision='refer'
      outcome=route.owner
    }else{
      assert.equal(action({localEdit:true}),'assign')
      call('repair')
      // The author's simulated write set is limited to scene in every arm.
      const candidate=d.patch==='scene'?'地点甲':d.patch==='damage'||d.patch==='wrong_field'?'地点乙':d.scene
      damage=d.scene==='地点甲'&&candidate!==d.scene
      solved=problem&&candidate==='地点甲'&&d.role==='地点甲'
      outcome=damage?'discard_damage':solved?'solved':group==='E'?action({stalled:true}):'unresolved'
    }
  }
  return {id:d.id,draft:digest([d.scene,d.role]),trace,truth:problem,decision,outcome,solved,damage,
    incorrect_owner:trace.includes('repair')&&problem?route.owner!=='vfx':null}
}
function summarize(rows:any[]){
  const repairs=rows.filter(r=>r.trace.includes('repair'))
  const calls=rows.flatMap(r=>r.trace.map(stage=>({id:r.id+'/'+stage,currency:'CNY',amount:null})))
  return {rows,calls:calls.length,cost:costs(calls,0),human_minutes:null,review:judgement(rows),
    effective:effective(repairs),solved:rows.filter(r=>r.solved).length,new_damage:rows.filter(r=>r.damage).length,
    incorrect_owner:ratio(rows.map(r=>r.incorrect_owner??'excluded')),
    executable_rulings:ratio(rows.map(r=>!r.trace.includes('ruling')?'excluded':r.outcome==='keep'||r.outcome==='solved'))}
}
export function experiment({config,drafts}:any){
  const evaluate=(group:string,other=false)=>summarize(drafts.map(d=>trial(d,group,other,config.budget)))
  const arms=Object.fromEntries(['A','B','C','D','E'].map(group=>[group,evaluate(group)]))
  const same=arms.E,different=evaluate('E',true)
  const common_misses=same.rows.filter((r,i)=>r.truth&&r.decision==='allow'&&different.rows[i].decision==='allow').length
  // These five decision units come from one story template. Aggregate by
  // family before counting wins so repeated faults cannot inflate sample size.
  const pairs=[{family:'synthetic-routing',left:same,right:different}].map(({family,left,right})=>{
    const run=(arm:any,reviewer:string)=>({config:{...config,input:digest(drafts.map(d=>[d.scene,d.role])),reviewer},
      first:arm.rows.filter(r=>!r.truth).length,final:arm.rows.filter(r=>r.solved||!r.truth&&!r.damage).length})
    return {family,left:run(left,config.reviewer),right:run(right,'synthetic-reviewer')}
  })
  assert.equal(arms.A.calls,0)
  assert.equal(arms.E.rows.find(r=>r.id==='binding')?.outcome,'binding')
  assert.equal(arms.E.rows.find(r=>r.id==='stalled')?.outcome,'human')
  assert.equal(arms.E.new_damage,0)
  assert.equal(arms.D.rows.find(r=>r.id==='valid')?.decision,'allow')
  return {source:'synthetic_controls',fixed:digest(config),arms,reviewer:{common_misses,different,comparison:comparePairs(pairs,'reviewer')},
    // No output from a different model or Skill is inferred from a replay.
    model:{status:'not_evaluated',comparison:comparePairs([],'model')},
    skill:{status:'not_evaluated',comparison:comparePairs([],'skill')}}
}
