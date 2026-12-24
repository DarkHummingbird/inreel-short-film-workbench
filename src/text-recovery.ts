import {canonical,check,clone,hash} from './common.ts'
import {FormatError} from './text-contract.ts'

type Call = {stage:string, key:string}
type Step = Call & {answer?:any, invalid?:{shape:string,message:string}}
export type TextProgress = {version:1, reviewOnly:boolean, steps:Step[], pending?:Call}

// Replay the same deterministic validators and patch merges. Only model calls
// are cached. The server keeps this data inside the private review checkpoint.
export function textRecovery(saved:TextProgress|undefined,reviewOnly:boolean,
  persist:(state:TextProgress)=>void, reused:(stage:string)=>void) {
  const state:TextProgress=saved?clone(saved):{version:1,reviewOnly,steps:[]}
  const count=state.steps.length
  let index=0
  const expected=state.pending
  let matched=!expected
  const verify=(ok:boolean)=>check(ok,'中断前后的任务输入或规则不同，已停止恢复，未重复提交。','resume_review',409,'text_review_superseded')
  verify(state.version===1 && state.reviewOnly===reviewOnly)
  async function run(stage:string,request:any,authorize:()=>void,send:()=>Promise<any>){
    // Use the JSON representation accepted by the transport, not JS-only
    // fields (e.g. undefined properties disappear on a SQLite round trip).
    const key=hash(canonical(JSON.parse(JSON.stringify(request))))
    if(index<count){
      const row=state.steps[index++]
      verify(row.stage===stage&&row.key===key)
      reused(stage)
      if(row.invalid){
        const err=new FormatError(row.invalid.shape,'')
        err.message=row.invalid.message
        throw err
      }
      return clone(row.answer)
    }
    if(!matched){
      verify(expected?.stage===stage&&expected.key===key)
      matched=true
    }
    authorize()
    state.pending={stage,key}
    persist(state)
    let answer
    try{
      answer=await send()
    }catch(error){
      if(error instanceof FormatError){
        state.steps.push({stage,key,invalid:{shape:error.shape,message:error.message}})
        delete state.pending
        persist(state)
      }
      throw error
    }
    state.steps.push({stage,key,answer:clone(answer)})
    delete state.pending
    persist(state)
    return answer
  }
  return {run,complete:()=>verify(index===count&&matched)}
}

export function generationLabel(plan:any) {
  if(plan?.prompt_only)return plan.task==='video'?'视频提示词生成':'图片提示词生成'
  return ({director:'导演派工',producer:'制片分析',creative:'创意生成',writer:'剧本生成',
    storyboard:'分镜生成',prop_plan:'道具分析',text_revision:'文字修改'} as Record<string,string>)[plan?.task]??'本步生成'
}

export function interruption(job:any,includeFirst=true) {
  const saved:TextProgress|undefined=job.review_checkpoint?.progress
  if(!saved?.steps.length && !(includeFirst&&saved?.pending))return
  const stage=saved.pending?.stage
  const label=!stage?'本地校验':!saved.steps.length&&!saved.reviewOnly?generationLabel(job.plan):
    stage.startsWith('director_first_view')?'导演首看':
    stage.startsWith('director_review')&&stage.includes('_format_')?'导演补正':
    stage.startsWith('director_arbitration')?(stage.endsWith('_format_retry')?'导演裁决补正':'导演裁决'):stage.startsWith('director')?'导演复审':
    stage.startsWith('text_reviewer')?'文字审核':stage.startsWith('storyboard_fields_')?'分镜切点和对白补正':'原稿修订'
  return {label,stage,completed:saved.steps.length}
}

// Keep the initial response, including its valid rows. Replay will derive the
// same pending subset. A malformed final supplement is never a usable answer.
export function reopenRuling(job:any){
  const saved:TextProgress|undefined=job.review_checkpoint?.progress
  const last=saved?.steps.at(-1)
  if(!saved||saved.pending||!last||!/^director_arbitration_\d+_\d+_format_retry$/.test(last.stage))return false
  saved.pending={stage:last.stage,key:last.key}
  saved.steps.pop()
  return true
}

// A resume has a separate job ID and its own receipts. Only the safety
// limits span the chain. Never charge cached steps twice in project usage.
export function priorTextUsage(job:any,jobs:any){
  let calls=0,tokens=0,cost=0
  const visited=new Set<string>()
  // After a restart the same job can have complete receipts of its own.
  const parent=(j:any)=>j?.resume_review??j?.cost_parent
  for(let id=job.recovery_source&&job.id?job.id:parent(job);id&&!visited.has(id);id=parent(jobs[id])){
    visited.add(id)
    for(const receipt of Object.values(jobs[id]?.provider_receipts??{}) as any[]){
      if(receipt.reused_from||!receipt.output_budget&&!receipt.contract_name)continue
      calls++
      const usage=receipt.usage?.filter(u=>u.unit.endsWith('_tokens'))??[]
      tokens+=usage.reduce((n,u)=>n+u.quantity,0)
      if(usage.length||receipt.usage_status==='unknown'||receipt.request_id||receipt.transport_phase==='guard_stopped'||jobs[id].state==='awaiting_query')
        cost+=receipt.text_cost??Infinity
    }
  }
  return {calls,tokens,cost}
}
