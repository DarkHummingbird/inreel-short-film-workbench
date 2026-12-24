import {clone,fixture} from '../src/common.ts'
import {contracts} from '../src/contracts.ts'
import {createProject,openStore} from '../src/store.ts'
import {apply} from '../src/workflow.ts'
import {op,offlineText} from './task-fixture.ts'

export const raw='《末班车之后》阿哲和小林在车站分别。'
export function setupControl(t:import('node:test').TestContext,personal=false,goal='original_validation'){
  offlineText(t)
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('离线控制测试',op,personal?{director:op}:{})
  const brief=apply(p,op,'brief.submit',{data:{raw,theme:'BG',goal}})
  const calls:string[]=[]
  function reply(opts:RequestInit){
    const input=JSON.parse(JSON.parse(String(opts.body)).messages[1].content)
    let result:any
    if(input.review_type){
      calls.push('review:'+input.review_type)
      result={target_key:input.target_key,coverage:{production:'checked',compliance:'checked'}}
      if(input.fact_targets?.length)result.fact_checks=input.fact_targets.map(target_id=>({
        target_id,source_id:input.fact_passages[0].source_id,verdict:'consistent',finding:'原作人物一致'}))
    }else if(input.next_checkpoint){
      calls.push('director')
      result={...clone(contracts.director.examples[0].output.result),stage:input.next_checkpoint,
        next_actor:'operations',dispatch:['producer','creative'],deliverable:brief.ref,required_refs:[brief.ref]}
    }else if(input.raw_brief){
      calls.push('producer')
      result={...clone(contracts.producer.examples[0].output.result),facts:[],missing_fields:[],proposed_characters:fixture.script.characters}
      if(goal==='series_promotion')result.promotion_analysis={core_promise:'分别',difference:'末班车',
        audience:'旅客',emotional_path:'期待',watch_reason:'谁上车',withhold:'结果',highlights:[{quote:raw,purpose:'悬念'}]}
      Object.assign(result.normalized_brief,{premise:raw,theme:'BG',goal,must_keep:[]})
    }else{
      calls.push('creative')
      result=clone(contracts.creative.examples[0].output.result)
      if(goal==='series_promotion')for(const [i,c] of result.concepts.entries()){
        c.strategy={angle:i?'分别':'车站',viewer_expectation:'分别',reveal_order:i?'先车站后人物':'先人物后车站',
          emotional_turn:'迟疑',next_question:'是否回头'}
        c.alternate_hook=i?'小林站在车站':'阿哲走向车站'
      }
      for(const c of result.concepts)c.character_goals=input.characters.map(person=>({character_id:person.character_id,goal:person.goal}))
    }
    const output={status:'ok',result,issues:[],...(input.review_type?{missing:[]}:{})}
    return Response.json({id:'offline-'+calls.length,usage:{prompt_tokens:7,completion_tokens:3},
      choices:[{message:{content:JSON.stringify(output)}}]})
  }
  return {p,store,brief,calls,reply}
}
// Crash the whole synthetic store at a transaction boundary. Restoring only
// project JSON into a newer ledger would import calls from the future.
export async function cutStore(t:any,p:any,job:any,target:string,reply:(opts:RequestInit)=>Response){
  const {worker}=await import('../src/jobs.ts')
  const copy=openStore(':memory:')
  t.after(()=>copy.close())
  copy.save(structuredClone(p))
  let frozen=false
  const bg=worker({...copy,update(id,fn){
    if(frozen)throw Error('cut')
    const r=copy.update(id,fn)
    const j=copy.get(id).jobs[job.id]
    let phase=j.execution.phase
    if(phase==='answered'&&j.review_checkpoint.progress.steps.length===2)phase='before_decision'
    if(phase==='intent'&&j.review_checkpoint?.progress?.pending&&j.call_history.at(-1).wire)
      phase=j.execution.stage==='text_reviewer_1'?'review_pending':'pending'
    frozen=target===phase
    return r
  }},undefined,async(_,opts)=>reply(opts!))
  try{await bg.start(p.id,job.id)}catch(e){if(e.message!=='cut')throw e}
  if(!frozen)throw Error('Missing cut '+target)
  return copy
}
