import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clone,fixture} from '../src/common.ts'
import {contracts} from '../src/contracts.ts'
import {createProject,openStore} from '../src/store.ts'
import {apply} from '../src/workflow.ts'
import {queue,worker} from '../src/jobs.ts'

for(const failure of ['repeat','invalid','length','recheck','covered'])test('制片审核至导演裁决的局部恢复 · '+failure,async t=>{
  const env={MODEL_MODE:'dashscope',DASHSCOPE_API_KEY:'fake',DASHSCOPE_WORKSPACE_ID:'local',
    DASHSCOPE_TEXT_MODEL:'qwen4-max',DASHSCOPE_TEXT_STREAM:'1',WORKBENCH_TEXT_ONLY:'1'}
  const saved={...process.env}
  Object.assign(process.env,env)
  t.after(()=>{for(const k of Object.keys(env))if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k]})
  const store=openStore(':memory:')
  t.after(()=>store.close())
  const p=createProject('局部恢复','op_lin')
  const premise='阿哲和小林在末班车上寻找车票。'
  const keep='宣推必须保留一次无人空镜'
  const raw=premise+keep+'。'
  apply(p,'op_lin','brief.submit',{data:{raw,theme:'BG',target_languages:['zh-CN']}})
  const job=queue(p,'dir_zhou',{task:'producer',models:{text:'qwen4-max'}})
  store.save(p)
  const draft=clone(contracts.producer.examples[0].output.result)
  Object.assign(draft,{promotion_analysis:{core_promise:'寻找',difference:'末班车',audience:'旅客',emotional_path:'期待',
    watch_reason:'谁上车',withhold:'结果',highlights:[{quote:premise,purpose:'悬念'}]},
    proposed_characters:fixture.script.characters,facts:[],missing_fields:[]})
  Object.assign(draft.normalized_brief,{theme:'BG',premise,must_keep:[keep]})
  const calls:string[]=[]
  let supplement=0
  const transport=async(_,opts)=>{
    const {messages,max_tokens}=JSON.parse(String(opts.body))
    const input=JSON.parse(messages[1].content)
    const answer=(body:any,finish_reason='stop')=>Response.json({id:'local-'+calls.length,
      usage:{prompt_tokens:10,completion_tokens:5},choices:[{finish_reason,message:{content:JSON.stringify(body)}}]})
    if(input.task==='review_arbitration'){
      const ids=input.disputes.map(d=>d.id)
      calls.push(ids.join('+'))
      assert.ok(max_tokens>0)
      const row=(id:string)=>({id,decision:'dismiss',reason:'原文支持所写动作。',evidence_ids:[id]})
      if(failure==='recheck')return answer({decisions:ids.map(id=>({...row(id),decision:'recheck'}))})
      if(ids.length===2)return answer({decisions:[row('R1'),{...row('R2'),reason:'长'.repeat(181)}]})
      assert.deepEqual(ids,['R2'])
      if(++supplement===1){
        if(failure==='length')return answer({},'length')
        if(failure==='invalid')return answer({decisions:[{...row('R2'),evidence_ids:['E0000']}]})
        const data={id:'ruling-stalled',choices:[{delta:{content:'重复句'.repeat(200)}}]}
        return new Response('data: '+JSON.stringify(data)+'\n\n',{headers:{'content-type':'text/event-stream'}})
      }
      return answer({decisions:[row('R2')]})
    }
    if(input.review_type){
      calls.push('review')
      assert.ok(input.handoff.required.includes(keep))
      const target=input.documents.target.normalized_brief
      const refs=[target.premise,input.documents.brief_text]
      const issue={severity:'review',category:'production',message:'检查寻找的主体',impact:'主体错误',
        suggestion:'复核行动者',rule_ids:[],evidence:refs.map(e=>({evidence_id:e.evidence_id}))}
      const issues=failure==='covered'?[{...issue,message:'概述漏写“一次无人空镜”',missing_clause:'一次无人空镜',
        evidence:[...issue.evidence,{evidence_id:target.must_keep[0].evidence_id}]}]:
        [issue,{...issue,priority:'P1',message:'检查地点是否冲突'}]
      return answer({status:'ok',result:{target_key:input.target_key,coverage:{production:'checked',compliance:'checked'},
        fact_checks:input.fact_targets.map(target_id=>({target_id,source_id:input.fact_passages[0].source_id,
          verdict:'consistent',finding:'人物一致'}))},issues,missing:[]})
    }
    calls.push('producer')
    return answer({status:'ok',result:draft,issues:[]})
  }
  const bg=worker(store,undefined,transport)
  await bg.start(p.id,job.id)
  const failed=store.get(p.id).jobs[job.id]
  if(failure==='covered'){
    assert.equal(failed.state,'succeeded',JSON.stringify(failed.error))
    assert.deepEqual(calls,['producer','review'])
    assert.equal(failed.provider_receipts.text_check_1.report.issues[0].resolution,'covered_in_handoff')
    const after=store.get(p.id)
    apply(after,'dir_zhou','characters',{data:failed.result.data.proposed_characters})
    const next=queue(after,'dir_zhou',{task:'creative'})
    assert.ok(next.plan.input.fact_table.required.includes(keep))
    assert.ok(next.plan.input.brief.must_keep.includes(keep))
    return
  }
  assert.equal(failed.result,null)
  if(failure==='recheck'){
    assert.equal(failed.error.code,'director_dispute_pending',JSON.stringify(failed.error))
    assert.equal(failed.auto_review.review_stage,'human')
    assert.equal(failed.auto_review.can_resume,false)
    return
  }
  assert.equal(failed.state,failure==='repeat'?'awaiting_query':'failed',JSON.stringify(failed.error))
  assert.deepEqual(failed.auto_review.arbitration.pending,[{id:'R2',priority:'P1'}])
  assert.equal(failed.auto_review.recovery.label,'导演裁决补正')
  assert.deepEqual(calls,['producer','review','R1+R2','R2'])
  const args={task:'producer',resume_review:job.id}
  if(failure==='repeat'){
    assert.throws(()=>queue(store.get(p.id),'dir_zhou',args),{code:'unknown_confirmation_required'})
    assert.equal(failed.provider_receipts.director_arbitration_1_1_format_retry.stop_reason,'repeat')
  }
  const resumed=store.update(p.id,q=>queue(q,'dir_zhou',{...args,confirm_unknown:true})).result
  await worker(store,undefined,transport).start(p.id,resumed.id)
  const result=store.get(p.id).jobs[resumed.id]
  assert.equal(result.state,'succeeded',JSON.stringify(result.error))
  assert.deepEqual(calls,['producer','review','R1+R2','R2','R2'])
  assert.deepEqual(result.provider_receipts.text_check_1_final.report.arbitration.map(r=>r.id),['R1','R2'])
  assert.equal(result.review_checkpoint,undefined)
})
