// One observation produces one decision. No database, clock or model access.
export type Observation = {
  fixedDispatch?:boolean, unknown?:boolean, inFlight?:boolean, invalid?:boolean, conflict?:boolean,
  reusable?:boolean, localRepair?:boolean, stalled?:boolean, contradictory?:boolean,
  exhausted?:boolean, missingEvidence?:boolean, localEdit?:boolean, disagreement?:boolean,
  failure?:string,verified?:boolean, suggestionsOnly?:boolean, bestCandidate?:string, stage?:string
}
type State={authorized:boolean, inScope:boolean, paused?:boolean}
type Policy={budget?:boolean, capacity?:boolean, tools?:boolean}
export const policyVersion='control-v1'
export function decideNext(state:State,o:Observation,policy:Policy={}) {
  const select=(action:string,reason:string,authorization:string,next_check:string,stop=false)=>({
    policy:policyVersion,action,reason,authorization,next_check,stop_reason:stop?reason:null,
    ...(stop&&o.bestCandidate?{candidate:o.bestCandidate}:{}),
  })
  if(!state.authorized||!state.inScope)return select('deny',!state.authorized?'permission':'scope','owner','authorization',true)
  if(o.unknown)return select('reconcile','unknown','original_request','receipt',true)
  if(o.inFlight)return select('wait','in_flight','none','completion',true)
  if(o.invalid||o.conflict)return select('repair_input',o.invalid?'stale_target':'hard_conflict','editor','input_version',true)
  if(o.reusable)return select('reuse','valid_result','none','before_apply')
  if(state.paused)return select('wait','paused','initiator','resume',true)
  if(o.fixedDispatch)return select('dispatch_fixed','fixed_order','local','producer')
  if(o.localRepair)return select('repair_local','deterministic','local','validate')
  if(o.stalled||o.contradictory||o.exhausted)
    return select('human',o.stalled?'no_progress':o.contradictory?'conflict':'limit','reviewer','human_decision',true)
  if(o.failure==='text_budget_limit')return select('human','budget','initiator','budget',true)
  if(o.failure)return select('human',o.failure,'initiator','retry_or_repair',true)
  if(o.missingEvidence)return policy.tools?select('lookup','missing_evidence','read_only','new_evidence'):
    select('human','missing_evidence','reviewer','evidence',true)
  if(o.verified&&!o.localEdit&&!o.disagreement)return select('deliver',o.suggestionsOnly?'suggestions_only':'verified','none','manual_checkpoint')
  if(policy.budget===false)return select('human','budget','initiator','budget',true)
  if(policy.capacity===false)return select('wait','capacity','none','slot',true)
  if(o.localEdit)return select('assign','local_edit','field_owner','validate')
  if(o.disagreement)return select('director','interpretation','director','ruling')
  return select('execute','ready','operation','receipt')
}
