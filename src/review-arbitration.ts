import {opposingEdits} from './director-review.ts'
import {sectionText} from './rule-fragments.ts'
import {crossScriptWrite} from './director-staging.ts'
import {sourceText,boundaryConflicts} from './story-constraints.ts'
import {canonical,check,clean,Problem} from './common.ts'
import {contracts} from './contracts.ts'
import {productionSkill} from './production-skills.ts'
import {indexReviewEvidence,retainReviewFindings} from './text-review.ts'
import {resolveCoverage} from './review-coverage.ts'
import {rulingLimits} from './text-contract.ts'

export function arbitrationPrompt(){
  return [contracts.director.prompt,productionSkill('director','director','series_promotion')!.instruction]
    .map(text=>sectionText(text,'## 审核裁决')).join('\n')
}

type Call=(stage:string,input:any,hint:string)=>Promise<any>
type Audit=(stage:string,data:any)=>void
export async function arbitrate(input:any,report:any,attempt:number,call:Call,audit:Audit,
  recheck:(questions:any[])=>Promise<any>,verify:()=>void){
  const {input:indexed,evidence}=indexReviewEvidence(input)
  let clarification:any
  const settled=new Map<string,any>()
  for(const pass of [1,2]){
    report=resolveCoverage(input,report)
    // The director judges disputed readings, never deterministic source checks or compliance.
    const locked=new Set((report.fact_checks??[]).filter(f=>f.origin==='source_check').map(f=>f.path))
    const issues=report.issues.filter(i=>i.category==='production' && i.severity==='review' &&
      !i.source_rule&&!i.evidence.some(e=>e.unverified||e.source==='target' && locked.has(e.path)))
    if(!issues.length || report.status!=='ok' || report.coverage.contract!=='checked' ||
       report.coverage.compliance!=='checked' || report.coverage.production!=='checked' || report.missing.length) return report
    const refs=[...evidence.entries()]
    const eligible=(r:any)=>r.source!=='target' && !(r.source==='brief'&&/^\/(?:goal|language|aspect_ratio)$/.test(r.path))
    const disputes=issues.map((issue,i)=>({
      id:'R'+(i+1),priority:issue.interpretation||issue.priority==='P1'?'P1':'P2',interpretation:issue.interpretation,message:issue.message,suggestion:issue.suggestion,
      evidence:issue.evidence,
      choices:[] as string[],source_ids:refs.filter(([,ref])=>eligible(ref) &&
        issue.evidence.some(e=>e.source===ref.source && e.path===ref.path)).map(([id])=>id),
      target_ids:refs.filter(([,ref])=>ref.source==='target' &&
        issue.evidence.some(e=>e.source==='target' && e.path===ref.path)).map(([id])=>id)
    }))
    // Local timing disputes often cite only the board. Offer the actual
    // approved lines and actions for the linked beats, never unrelated rows.
    if(input.review_type==='storyboard' && Array.isArray(input.documents.upstream?.beats)){
      for(const dispute of disputes){
        if(dispute.source_ids.length)continue
        const linked=new Set<string>()
        for(const id of dispute.target_ids){
          const index=evidence.get(id)?.path.match(/^\/shots\/(\d+)\//)?.[1]
          const ids=index==null?null:input.documents.target?.shots?.[index]?.beat_ids
          if(Array.isArray(ids))for(const beat of ids)if(clean(beat))linked.add(beat)
        }
        dispute.source_ids=refs.filter(([,ref])=>{
          if(ref.source!=='upstream')return false
          const index=ref.path.match(/^\/beats\/(\d+)\/(?:action|dialogue\/\d+\/text)$/)?.[1]
          return index!=null && linked.has(input.documents.upstream.beats[index]?.beat_id)
        }).map(([id])=>id)
      }
    }
    // A flash-forward can resume inside the group. The adjacent join may
    // describe another moment, even when the reviewer cited it explicitly.
    const returns=input.review_type==='video_prompt'?refs.filter(([,r])=>r.source==='production'&&
      /^\/scene_context\/return_cuts\/\d+\/source_end$/.test(r.path)).map(([id])=>id):[]
    for(const d of disputes){
      if(d.source_ids.length){
        const adjacent=d.source_ids.some(id=>{
          const ref=evidence.get(id)!
          return ref.source==='shot' && ref.path.startsWith('/joins/')
        })
        if(adjacent)d.choices=returns
        continue
      }
      // Infer only unique structural links. When both sides exist, a director
      // must select one explicitly. Never derive direction from prose.
      if(input.review_type==='video_prompt'){
        const joins=refs.filter(([,r])=>r.source==='shot'&&
          /^\/joins\/(?:incoming\/end_state|outgoing\/start_state)$/.test(r.path)).map(([id])=>id)
        if(joins.length===1 && !returns.length)d.source_ids=joins
        d.choices=[...returns,...(joins.length?joins:refs.filter(([,r])=>r.source==='shot'&&
          /^\/(?:action|start_state|end_state|dialogue\/\d+\/text)$/.test(r.path)).map(([id])=>id))]
      }else if(input.review_type!=='storyboard'){
        d.choices=refs.filter(([,r])=>['brief_text','source_script'].includes(r.source)||
          r.source==='brief'&&['/premise','/raw','/source_script'].includes(r.path)).map(([id])=>id)
      }
    }
    // The director must explicitly select a bundle or cite individual IDs.
    const bundles=Object.fromEntries(disputes.map(d=>[d.id,[...new Set([...d.target_ids,...d.source_ids])]]))
    const stage='director_arbitration_'+attempt+'_'+pass
    const request={...(input.repair_scope?.length?{repair_scope:input.repair_scope,repair_comparison:input.repair_comparison}:{}),task:'review_arbitration',stage:input.review_type,documents:indexed.documents,
      handoff:indexed.handoff,fact_passages:indexed.fact_passages,dialogue_speakers:indexed.dialogue_speakers,disputes,evidence_bundles:bundles,previous_recheck:pass===2,clarification}
    let choices:any[]
    const confirmed=new Map<string,any>()
    for(const [i,issue] of issues.entries()){
      const prior=settled.get(canonical(issue))
      if(prior)confirmed.set(disputes[i].id,{...prior,id:disputes[i].id})
    }
    let hint=''
    for(const retry of [false,true]){
      verify()
      const key=stage+(retry?'_format_retry':'')
      try{
        const pending=disputes.filter(d=>!confirmed.has(d.id))
        if(!pending.length){choices=disputes.map(d=>confirmed.get(d.id));break}
        const answer=await call(key,{...request,disputes:pending,
          evidence_bundles:Object.fromEntries(pending.map(d=>[d.id,bundles[d.id]]))},hint)
        // Enforce the same small response on JSON-only routes. A bundle
        // counts as a single citation before the server expands it.
        const originals=Array.isArray(answer?.decisions)?answer.decisions:[]
        const rows=Array.isArray(answer?.decisions)?answer.decisions.map(r=>
          typeof r?.id==='string' && Object.hasOwn(bundles,r.id) &&
          Array.isArray(r.evidence_ids)&&r.evidence_ids.length===1&&r.evidence_ids[0]===r.id
            ? {...r,evidence_ids:bundles[r.id]}:r):answer?.decisions
        const requireField=(valid:unknown,msg:string)=>check(!!valid,msg,'director',422,'director_invalid_ruling')
        const problems:string[]=[]
        const decisions=Array.isArray(rows)?rows:[]
        const unknown=decisions.some(r=>!pending.some(d=>d.id===r?.id))||
          Object.keys(answer??{}).some(k=>k!=='decisions')
        if(unknown)problems.push('只返回待补争议，不得新增或覆盖已核实项')
        for(const d of pending){
          const before=problems.length
          const matches=decisions.filter(r=>r?.id===d.id)
          if(matches.length!==1){problems.push(d.id+' 缺失或重复');continue}
          const [row]=matches
          if(Object.keys(row).some(k=>row[k]!==undefined&&!['id','decision','reason','change','evidence_ids'].includes(k)))
            problems.push(d.id+' 只能交付裁决字段')
          const ids=Array.isArray(row.evidence_ids)?row.evidence_ids:[]
          const cited=originals.find(r=>r?.id===d.id)?.evidence_ids
          if(Array.isArray(cited)&&(cited.length>rulingLimits.evidence||new Set(cited).size!==cited.length))
            problems.push(d.id+' 仅列至多 '+rulingLimits.evidence+' 个不重复的证据编号')
          if(typeof row.reason!=='string'||row.reason.length>rulingLimits.reason||
            row.change!==undefined&&(typeof row.change!=='string'||row.change.length>rulingLimits.change))
            problems.push(d.id+' 理由最多 '+rulingLimits.reason+' 字，修改最多 '+rulingLimits.change+' 字')
          if(!['accept','partial','dismiss','recheck'].includes(row.decision))problems.push(d.id+' 缺少有效 decision')
          if(!clean(row.reason))problems.push(d.id+' 缺少 reason')
          if(['accept','partial'].includes(row.decision)&&!clean(row.change))problems.push(d.id+' 必须提供具体 change')
          if(['accept','partial'].includes(row.decision)&&clean(row.change))
            for(const reason of boundaryConflicts(sourceText(input.documents),row.change))problems.push(d.id+' '+reason)
          const permitted=new Set([...d.target_ids,...d.source_ids,...d.choices])
          if(!ids.length||ids.some(id=>!evidence.has(id)||!permitted.has(id)))problems.push(d.id+' evidence_ids 只能含本条有效证据编号')
          if(!ids.some(id=>d.target_ids.includes(id)))problems.push(d.id+' 缺少本条候选证据，须引用 target_ids 中的编号，如 '+d.target_ids[0])
          if(['dismiss','partial'].includes(row.decision) &&
            !ids.some(id=>d.source_ids.includes(id)||d.choices.includes(id)))
            problems.push(d.id+' 此裁决需引用上游证据，核对本条 '+(d.source_ids.length?'source_ids':'choices')+'。证据不足用 recheck')
          if(input.review_type==='storyboard' && ['accept','partial'].includes(row.decision) && crossScriptWrite(row.change))
            problems.push(d.id+' change 只能给镜头可执行的改法，不得指派修改剧本。调度差异留在 reason，交导演审读时单独裁定。')
          if(row.remove_line_ids?.length)problems.push(d.id+' 已确认对白锁定，只能修改分镜声画，删改原句须由人重新确认剧本')
          if(!unknown&&before===problems.length)confirmed.set(d.id,row)
        }
        requireField(!problems.length&&confirmed.size===disputes.length,problems.join('。'))
        choices=disputes.map(d=>confirmed.get(d.id))
        audit(key,{report:{disputes,decisions:choices},rulings:choices.map(r=>({id:r.id,decision:r.decision}))})
        break
      }catch(e){
        if(!(e instanceof Problem)||!['director_invalid_ruling','model_invalid_json'].includes(e.code))throw e
        hint='只补当前 disputes 中的裁决，已核实项已锁定。'+e.message+'。只使用本条提供的证据编号。'
        audit(key,{report:{confirmed:[...confirmed.keys()],pending:disputes.filter(d=>!confirmed.has(d.id)).map(d=>d.id)},format_error:{code:e.code,field:e.field,message:e.message}})
        if(e.message.includes('必须提供具体 change'))hint+='采纳或部分采纳时必须单列非空 change，写明修改对象和唯一改法。reason 只解释依据。'
        if(retry)throw e
      }
    }
    const questions=choices!.filter(r=>r.decision==='recheck')
    if(questions.length){
      check(pass===1,'导演复核后仍需确认。'+questions.map(r=>r.reason).join('；').slice(0,350),'director',422,'director_dispute_pending')
      verify()
      for(const [i,choice] of choices!.entries()){
        const fingerprint=canonical(issues[i])
        if(choice.decision!=='recheck'&&issues.filter(item=>canonical(item)===fingerprint).length===1)
          settled.set(fingerprint,choice)
      }
      const queries=questions.map(q=>({...disputes.find(d=>d.id===q.id),question:q.reason}))
      const next=await recheck(queries)
      clarification={queries,issues:[...next.issues],fact_checks:next.fact_checks}
      report=retainReviewFindings(report,next)
      continue
    }
    const material=input.documents.target
    if(material?.beats||material?.shots){
      const rows=choices!.flatMap((r,i)=>['accept','partial'].includes(r.decision)?[{
        change:r.change,target_ids:issues[i].evidence.filter(e=>e.source==='target').map(e=>e.path.split('/').slice(0,3).join('/'))
      }]:[])
      check(!opposingEdits(rows,material).length,'裁决对同一处对白提出互斥修改，请人工核对。','director',422,'director_dispute_pending')
    }
    const resolved=report.issues.map(issue=>{
      const ruling=choices![issues.indexOf(issue)]
      if(!ruling)return issue
      if(ruling.decision==='dismiss')return {...issue,original:issue,adjustment:'导演依据原稿和上游证据否决',severity:'suggestion',message:'导演已否决。'+ruling.reason,suggestion:'保留原稿'}
      const cited=ruling.evidence_ids.map(id=>evidence.get(id)).filter(e=>e?.source==='upstream')
      const evidenceRefs=[...issue.evidence]
      for(const e of cited)if(!evidenceRefs.some(v=>v.source===e.source&&v.path===e.path))
        evidenceRefs.push({source:e.source,path:e.path,quote:e.text})
      return {...issue,original:issue,evidence:evidenceRefs,message:ruling.reason,suggestion:ruling.change}
    })
    return {...report,issues:resolved,arbitration:choices!.map(({id,decision,reason,change,evidence_ids})=>({id,decision,reason,change,evidence_ids}))}
  }
  throw new Error('未完成导演裁决')
}
