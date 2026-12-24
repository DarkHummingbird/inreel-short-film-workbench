import {check,id,now} from './common.ts'
import {role,type Project} from './store.ts'
import {operationFor,recordDecision} from './operations.ts'
import {decideNext} from './control-policy.ts'

// Claim, intended submission, provider receipt and artifact commit are different
// facts. Persist only correlation metadata here. Answers remain private.
export function authorized(p:Project,job:any) {
  try {
    role(p,job.actor,job.plan.task==='producer'&&job.actor===p.members.operations?'operations':'director')
    const op=operationFor(p,job)
    if(!job.operation_id)return true
    return !!op && p.members[op.initiator_role]===op.initiator && op.project_id===p.id && op.executor===job.actor && op.tasks.includes(job.plan.task) &&
      op.links.some(l=>l.job_id===job.id&&l.relation==='owned'&&l.task===job.plan.task&&
        l.input_digest===job.plan.input_snapshot?.dependency_digest) &&
      (op.scope!=='text'||job.plan.prompt_only||!['art','vfx'].includes(job.plan.agent)||['layout_plan','prop_plan'].includes(job.plan.task))
  } catch {return false}
}

export function claim(p:Project,job:any,query:boolean,invalid:boolean) {
  const op=operationFor(p,job)
  const decision=decideNext({authorized:authorized(p,job),inScope:true,paused:!query&&op?.paused},{invalid})
  if(decision.action==='wait')return false
  if(decision.action!=='execute'){
    if(query){
      // A denied lookup is not evidence that the provider cancelled a submission.
      job.query_blocked={at:now(),reason:decision.reason}
      if(op)op.decisions.push({...decision,id:id(),at:now(),stage:'query_denied',job_id:job.id,previous:op.decisions.at(-1)?.id??null})
      return false
    }
    job.state='superseded'
    job.updated_at=now()
    job.error=decision.action==='deny'?{code:'operation_scope',message:'操作权限已变化，已停止执行。'}:
      {code:'text_review_superseded',message:'上游版本或素材已变化，未发送请求，请重新选择当前版本。'}
    if(op)op.decisions.push({...decision,id:id(),at:now(),stage:'claim',job_id:job.id,previous:op.decisions.at(-1)?.id??null})
    return false
  }
  if(query)delete job.query_blocked
  job.execution={attempt_id:id(),phase:query?'query':'claimed',at:now()}
  return true
}

export function intent(p:Project,job:any,stage:string,stopBetweenCalls:boolean) {
  const op=operationFor(p,job)
  check(authorized(p,job),'此操作无权执行当前阶段','operation',403,'text_review_superseded')
  check(!stopBetweenCalls||!op?.paused,'本次操作已暂停','operation',409,'operation_paused')
  const call={operation_id:job.operation_id,job_id:job.id,attempt_id:job.execution.attempt_id,call_id:id(),stage,at:now()}
  job.execution={...call,phase:'intent'}
  job.call_history??=[]
  job.call_history.push(call)
  if(op)recordDecision(op,stage,{},job.id,'execute',call.call_id)
}

export function received(job:any,stage:string,receipt:any) {
  const current=job.execution
  if(current?.stage!==stage || !(receipt.request_id||receipt.task_id||receipt.usage||receipt.raw_content))return
  const call=job.call_history?.at(-1)
  if(call?.call_id!==current.call_id)return
  call.received_at??=now()
  if(receipt.request_id)call.request_id=receipt.request_id
  if(receipt.task_id)call.task_id=receipt.task_id
  job.execution.phase='receipt'
  job.provider_receipts[stage].call_id=call.call_id
}

export function finishDecision(p:Project,job:any) {
  const op=operationFor(p,job)
  if(op)recordDecision(op,'outcome',{verified:job.state==='succeeded',invalid:job.state==='superseded',
    unknown:job.state==='awaiting_query',failure:job.state==='failed'?job.error?.code??'failed':undefined,
    bestCandidate:job.review_checkpoint?.best||job.review_checkpoint?.candidate?job.id:undefined},job.id)
  job.execution={...job.execution,phase:job.state,at:now()}
}

export {recoveryAction} from './recovery-policy.ts'
