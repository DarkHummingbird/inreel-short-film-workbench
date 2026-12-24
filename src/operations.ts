import {canonical,check,hash,id,now} from './common.ts'
import {current,role,type Project,type Role} from './store.ts'
import {decideNext,type Observation} from './control-policy.ts'
import {realEnabled,requestConfig} from './dashscope.ts'
import {dispatchRoutes,executionMode} from './execution-preview.ts'

export function checkMode(mode:unknown){
  check((mode??'mock')===executionMode(),'原操作未授权当前执行模式，请重新预览并确认费用。','preview_token',409,'preview_changed')
}

export type Operation={
  initial_selection?:{cast:string|null,concept:string|null,choice:any,fillable:string[],excluded:string[],revision:number}
  holds?:Record<string,{at:string,owner:string,job?:string,reason:string}>
  execution_mode?:'mock'|'remote'
  items?:import('./batch-control.ts').BatchItem[]
  batch?:{execution_mode?:'mock'|'remote',language?:string,models?:any,version:string,routes?:string}
  id:string,project_id:string,initiator:string,executor:string,initiator_role:Role,executor_role:Role,kind:string,target:string|null,
  tasks:string[],scope:'text'|'media'|'local',paused:boolean,created_at:string,
  links:{job_id:string,task:string,input_digest?:string,authorization?:string,relation:'owned'|'linked'}[],
  decisions:(ReturnType<typeof decideNext>&{id:string,at:string,previous:string|null,stage:string,job_id?:string,legacy?:string,changed?:boolean,call_id?:string})[]
}

export function newOperation(p:Project,initiator:string,executor:string,kind:string,target:string|null,
  tasks:string[],scope:Operation['scope']) {
  const initiator_role=role(p,initiator)
  const executor_role=role(p,executor,kind==='producer'&&p.members.operations===executor?'operations':'director')
  const op:Operation={execution_mode:executionMode(),id:id(),project_id:p.id,initiator,executor,initiator_role,executor_role,kind,target,tasks,scope,
    paused:false,created_at:now(),links:[],decisions:[]}
  p.operations??={}
  p.operations[op.id]=op
  return op
}

export function recordDecision(op:Operation,stage:string,observation:Observation,job_id?:string,legacy?:string,call_id?:string) {
  const decision=decideNext({authorized:true,inScope:true,paused:op.paused&&!observation.failure},observation)
  op.decisions.push({...decision,id:id(),at:now(),stage,job_id,call_id,previous:op.decisions.at(-1)?.id??null,
    ...(legacy?{legacy,changed:legacy!==decision.action}:{})})
  return decision
}

export function operationFor(p:Project,job:any){
  return job.operation_id ? p.operations?.[job.operation_id] : undefined
}

export function checkScope(p:Project,op:Operation,actor:string,task:string,media:boolean){
  const next=decideNext({authorized:op.project_id===p.id && op.executor===actor,
    inScope:op.tasks.includes(task) && (!media||op.scope==='media'),paused:op.paused},{})
  check(next.action!=='deny','不允许在本次操作中执行该任务','operation',403,'operation_scope')
  check(next.action!=='wait','操作已暂停','operation',409,'operation_paused')
}

// Seal the authorized plan on the owner link. Linked views cannot grant a new send.
export function authorizationDigest(op:Operation,job:any){
  return hash(canonical(JSON.parse(JSON.stringify([op.id,op.project_id,op.initiator,op.executor,op.kind,op.scope,
    op.target,op.tasks,job.id,job.actor,job.plan.task,job.plan.input_snapshot,job.plan.prompt_only,
    job.config,job.preview_token,job.stages,job.price_snapshot,job.prompt_routes,...(job.plan.release_ref?.sequence!=null?[job.plan.release_ref]:[])]))))
}

export function checkSendAuthorization(p:Project,job:any){
  const op=operationFor(p,job)
  check(realEnabled()&&op&&p.members[op.executor_role]===job.actor&&p.members[op.initiator_role]===op.initiator&&
    (op.execution_mode==='remote'||op.batch?.execution_mode==='remote')&&
    op.links.some(l=>l.relation==='owned'&&l.job_id===job.id&&l.authorization===authorizationDigest(op,job)),
    '缺少有效的远端执行授权，请重新预览后确认。','preview_token',409,'preview_changed')
}

export function linkJob(op:Operation,job:any,linked:boolean) {
  if (!linked) job.operation_id=op.id
  op.links.push({job_id:job.id,task:job.plan.task,input_digest:job.plan.input_snapshot?.dependency_digest,
    ...(!linked&&job.config?.adapter==='remote'?{authorization:authorizationDigest(op,job)}:{}),
    relation:linked?'linked':'owned'})
  const state=job.state
  recordDecision(op,job.plan.task,{unknown:state==='awaiting_query',inFlight:linked&&['queued','running'].includes(state),
    reusable:state==='succeeded',failure:state==='failed'?job.error?.code??'failed':undefined,invalid:state==='superseded'},job.id,
    linked?({succeeded:'reuse',awaiting_query:'reconcile',queued:'wait',running:'wait'}[state]??'human'):'execute')
}

// Old dispatches have no policy field. Never infer one from the current UI.
export function dispatchOperation(p:Project,flow:NonNullable<Project['brief_dispatch']>,actor?:string) {
  if(flow.operation_id){
    const op=p.operations?.[flow.operation_id]
    check(op?.kind==='dispatch'&&op.target===flow.brief_ref,'派工记录与来源不符','operation',409)
    return op
  }
  const fixed=flow.dispatch_policy==='fixed'
  const op=newOperation(p,actor??p.members.director,p.members.director,'dispatch',flow.brief_ref,
    [...(fixed?[]:['director']),'producer','characters','creative','review'],'text')
  // Loading an old flow must never grant a new remote authorization.
  if(!actor)delete op.execution_mode
  flow.operation_id=op.id
  // The legacy comparison is observational only. No second path is scheduled.
  recordDecision(op,'dispatch',fixed?{fixedDispatch:true}:{},undefined,'execute')
  return op
}

export function selectionRevision(p:Project){
  return p.dependencies?.events.findLast(e=>e.action==='choose'&&e.ref===p.current.brief)?.n??0
}
export function handoffParent(p:Project,actor:string,body:any){
  const f=p.brief_dispatch
  check(f&&body.task==='creative'&&body.handoff_id===f.operation_id&&f.handoff_changed&&f.status==='failed'&&
    f.brief_ref===p.current.brief&&!f.jobs.creative&&!body.retry_of&&!body.resume_review&&current(p,'characters')?.upstream===f.brief_ref,
    '请核对当前角色及制片依据后重新预览','handoff',409,'preview_changed')
  const op=dispatchOperation(p,f)
  checkMode(op.execution_mode)
  checkScope(p,op,actor,'creative',false)
  check(p.members[op.initiator_role]===op.initiator,'原派工授权已失效','handoff',403,'operation_scope')
  return op
}
export function beginDispatch(p:Project,actor:string,body:any,submitted=false){
  role(p,actor,submitted?'operations':'director')
  const brief=current(p,'brief')
  check(brief,'请先提交 Brief','brief')
  check(!realEnabled()||body.auto_dispatch===true,'真实模型自动派工需要明确确认费用','auto_dispatch')
  const previous=p.brief_dispatch
  if (!submitted && body.regenerate===true){
    check(!realEnabled(),'请使用真实模型的正常重试流程','regenerate')
    check(!previous||!['running','awaiting_query'].includes(previous.status),'请先核对已有派工','brief_dispatch',409)
    const idea=current(p,'concept')
    check(!p.active['1']&&(!idea||['draft','returned','needs_recheck'].includes(idea.status)),'请先处理已提交或已确认的创意版本','concept',409)
  } else if(previous?.brief_ref===brief.ref){
    if(body.retry===true){
      check(!previous.handoff_changed&&previous.status==='failed','只有明确失败的任务可以重新尝试','brief_dispatch',409)
      const op=dispatchOperation(p,previous)
      checkScope(p,op,actor,previous.step,false)
      const prior=previous.jobs[previous.step]
      if(prior) {
        check(p.jobs[prior]?.state==='failed','请先核对原任务或更新需求','brief_dispatch',409)
        previous.retry_jobs??={}
        previous.retry_jobs[previous.step]=prior
        delete previous.jobs[previous.step]
      }
      if(body.models)previous.models={text:requestConfig(p.id,body.models).text}
      previous.status='running'
      delete previous.error
    }
    // A direct backend dispatch is an explicit start. Recovery never calls beginDispatch.
    if(body.auto_dispatch===true&&(!previous.operation_id||body.retry===true)){
      previous.route_snapshot=dispatchRoutes(p,previous.models,previous.dispatch_policy??'director').key
      dispatchOperation(p,previous,actor).execution_mode=executionMode()
    }
    return previous
  } else if(!submitted){
    check(current(p,'concept')?.upstream!==brief.ref&&current(p,'characters')?.upstream!==brief.ref,'已有创意或角色草稿，请继续使用现有内容','brief')
  }
  const policy=body.dispatch_policy??'director'
  check(['fixed','director'].includes(policy),'未知派工策略','dispatch_policy')
  const flow:NonNullable<Project['brief_dispatch']>={
    handoff:{revision:selectionRevision(p),cast:p.current.characters??null,choice:structuredClone(p.dependencies?.choices[brief.ref]??null),concept:p.current.concept??null},
    brief_ref:brief.ref,dispatch_policy:policy,status:'running',step:policy==='fixed'?'producer':'director',
    jobs:{},models:{text:requestConfig(p.id,body.models).text},
    ...(submitted&&body.offer_concepts===true&&actor===p.members.director&&actor===p.members.operations?{offer_concepts:true}:{}),
    ...(!submitted&&body.regenerate===true?{replace_characters_ref:current(p,'characters')?.ref??null,
      expected_concept_ref:current(p,'concept')?.ref??null}:{}),
  }
  flow.route_snapshot=dispatchRoutes(p,flow.models,policy).key
  const op=dispatchOperation(p,flow,actor)
  const lock=flow.handoff!
  const parts=['facts','analysis']
  op.initial_selection={cast:lock.cast,concept:lock.concept,choice:structuredClone(lock.choice),revision:lock.revision??0,
    fillable:[...(!lock.cast?['cast']:[]),...(!lock.choice?parts:[]),...(!lock.concept?['concept']:[])],
    excluded:lock.choice?parts.filter(k=>!lock.choice[k]):[]}
  p.brief_dispatch=flow
  return flow
}

export function setPaused(p:Project,actor:string,operationId:string,paused:boolean){
  const op=p.operations?.[operationId]
  role(p,actor)
  check(op&&op.initiator===actor,'仅原操作发起人可以暂停或继续','operation',403,'forbidden')
  if(!paused&&op.kind==='dispatch')check(p.brief_dispatch?.operation_id===operationId&&current(p,'brief')?.ref===op.target,
    '派工依据已变化，请查看当前需求','brief',409,'version_conflict')
  op.holds??={}
  if(paused)op.holds.manual??={at:now(),owner:actor,reason:'人工暂停'}
  else{
    delete op.holds.manual
  }
  op.paused=!!Object.keys(op.holds).length
  recordDecision(op,paused?'pause':'resume',{})
  return {operation_id:op.id,paused:op.paused}
}
