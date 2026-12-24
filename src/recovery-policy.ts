import {generationLabel} from './text-recovery.ts'
import {remoteJob} from './model-router.ts'
export const initialDispatchRequest = '根据当前已提交的 Brief 安排制片 Agent 生成人物草稿，再安排创意 Agent 生成候选。返回 dispatch 数组 [\"producer\",\"creative\"]，完成后由编导检查、提交运营确认。'
export const imageTasks = new Set(['reference', 'visual_board', 'keyframe', 'repaint', 'location_reference', 'prop_reference', 'location_view', 'blocking_plan'])
export function initialTextRecovery(job:any){
  if(!job || !remoteJob(job.config)||job.auto_review?.can_resume||job.review_checkpoint?.candidate||
     job.review_checkpoint?.progress?.steps?.length||job.provider_job_id||job.saved_agent_plan||
     job.provider_receipts?.compiled_request||
     !(job.state==='awaiting_query'||job.state==='failed'&&job.error?.code==='provider_connect_timeout'))return
  const plan=job.plan
  if((imageTasks.has(plan.task)||plan.task==='video')&&!plan.prompt_only)return
  if(!(plan.task==='director'&&plan.input?.task_request===initialDispatchRequest)&&
     !(plan.automatic_review_fingerprint && job.auto_review?.attempt<=1))return
  if(Object.keys(job.provider_receipts??{}).some(k=>k!=='agent'))return
  return {stage:'agent',label:generationLabel(plan),completed:0}
}

export function recoveryAction(job:any,queryable:boolean) {
  if(job.state==='awaiting_query'&&queryable)return 'query'
  if(job.state==='awaiting_query')return 'reconcile'
  if(job.state==='failed')return job.auto_review?.can_resume?'continue':'new_request'
  return null
}

export function disposition(job:any,linked:boolean,replay=false,queryable=false,available=true){
  if(replay)return 'replay'
  if(job.state==='awaiting_query')return recoveryAction(job,queryable)
  if(!linked)return job.recovery_source?'continue':job.resume_review?'review_only':'created'
  if(job.state==='succeeded')return available?'valid_result':'historical'
  return ['running','queued'].includes(job.state)?'in_flight':'inspect'
}
