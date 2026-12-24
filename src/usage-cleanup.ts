import {canonical,check,hash} from './common.ts'
import {role,type Project,type Store} from './store.ts'
import {remoteJob} from './model-router.ts'
import {initialTextRecovery} from './recovery-policy.ts'

export function cleanupPreview(p:Project,account:string,book:Store['book'],states=['failed','awaiting_query','superseded']){
  role(p,account,'operations')
  check(Array.isArray(states)&&states.length&&states.every(s=>['failed','awaiting_query','superseded'].includes(s)),'可清理的任务状态无效','states')
  const report=book.report(p)
  const protectedIds=new Map<string,string>()
  const seen=new Set<object>()
  function protect(value:any,reason:string){
    if(typeof value==='string'&&Object.hasOwn(p.jobs,value)){
      if(!protectedIds.has(value)){
        protectedIds.set(value,reason)
        sources(p.jobs[value])
      }
    }else if(value&&typeof value==='object'&&!seen.has(value)){
      seen.add(value)
      for(const [key,v] of Object.entries(value)){
        if(Object.hasOwn(p.jobs,key))protect(key,reason)
        protect(v,reason)
      }
    }
  }
  function sources(j:any){
    protect([j.resume_review,j.retry_of,j.cost_parent,j.recovery_source,j.saved_agent_plan,j.plan,j.review_checkpoint,
      j.revision_applied,j.result,j.review_decisions,j.provider_receipts?.agent?.source_job_id],'恢复、修改或引用来源')
  }
  protect([p.dependencies?.events,p.dependencies?.choices,p.dependencies?.parts,p.artifacts,p.assets,p.feedback,p.confirmations,p.brief_dispatch,p.preference_events,p.billing],'作品、审批、偏好或账单引用')
  for(const j of Object.values(p.jobs))sources(j)
  const items=[]
  for(const j of Object.values(p.jobs)){
    if(!states.includes(j.state)||j.plan.task==='text_revision'&&j.actor!==account)continue
    const rows=report.calls.filter(c=>c.job===j.id&&c.kind==='submit')
    const legacy=report.legacy.find(c=>c.job===j.id)
    const pending=rows.some(c=>['accepted','pending'].includes(c.status))
    const reason=protectedIds.get(j.id)??(j.pending_result?'待发布':pending||j.state==='awaiting_query'?'原请求待核':
      j.auto_review?.can_resume||initialTextRecovery(j)?'可恢复':
      j.plan.task==='text_review'&&j.review_decisions?.length?'审核决定':
      j.plan.task==='repaint'&&remoteJob(j.config)&&(j.provider_job_id||j.retry_of)?'重绘原任务':null)
    const missing=report.inconsistent?'账目不一致':legacy?.review?'旧回执待核':
      !rows.length&&!legacy&&(remoteJob(j.config)||j.usage?.length)?'未归档':null
    items.push({id:j.id,group:reason?'keep':missing?'missing':'removable',reason:reason??missing??'已归档且无依赖'})
  }
  const counts=Object.fromEntries(['removable','keep','missing'].map(k=>[k,items.filter(i=>i.group===k).length]))
  return {items,counts,token:hash(canonical([p.id,account,p.version,states,items,report.totals,report.unknown])),blocked:report.inconsistent}
}
export function cleanupJobs(p:Project,account:string,book:Store['book'],states?:string[],token?:string){
  const plan=cleanupPreview(p,account,book,states)
  check(!plan.blocked,'账目不一致，已停止清理','ledger',409,'ledger_mismatch')
  check(!!token&&plan.token===token,'清理范围已变化，请重新预览','token',409,'preview_changed')
  const before=book.report(p)
  const deleted:string[]=[],retained:string[]=[]
  for(const {id,group} of plan.items){
    const j=p.jobs[id]
    if(group!=='removable'){retained.push(id);continue}
    const op=p.operations?.[j.operation_id]
    book.event(p.id,op?.id??id,'cleanup:'+id,{job:id,task:j.plan.task,state:j.state,release:j.release_id})
    p.archived_jobs??={}
    p.archived_jobs[id]={id,actor:j.actor,operation_id:j.operation_id,state:j.state,plan:{task:j.plan.task,basis:j.plan.basis},config:{adapter:j.config?.adapter},release_id:j.release_id,
      model:j.model,created_at:j.created_at,claimed_at:j.claimed_at,error:{code:j.error?.code},auto_review:{attempt:j.auto_review?.attempt},
      resume_review:!!j.resume_review,recovery_source:!!j.recovery_source,archived:true}
    delete p.jobs[id]
    deleted.push(id)
  }
  const after=book.report(p)
  const accounting=r=>canonical([r.totals,r.money,r.unknown,r.missing])
  check(!after.inconsistent&&accounting(before)===accounting(after),'清理影响对账，已撤销','ledger',409,'ledger_mismatch')
  return {deleted,count:deleted.length,retained,states}
}
