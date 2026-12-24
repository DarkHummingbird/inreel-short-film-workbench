import type {DatabaseSync} from 'node:sqlite'
import type {Project} from './store.ts'
import {canonical,check,hash,now} from './common.ts'

type Units=Record<string,number>
type Quote={currency:string, rates:Units|null, estimate:number|null, bound:number|null}
export type Wire={stage:string,attempt:number,query:boolean,provider:string,model:string,bytes?:number,maxTokens?:number,quantity?:number}
const valid=(n:any)=>Number.isFinite(n)&&n>=0
const round=(n:number)=>Math.round(n*1e9)/1e9
const byUnit=(usage:any[]=[])=>{
  const units:Units={}
  for(const {unit,quantity} of usage??[]){
    check(/^[a-z][a-z_]{0,47}$/.test(unit)&&!Object.hasOwn(Object.prototype,unit)&&valid(quantity),'无效用量','usage')
    units[unit]=Math.max(units[unit]??0,quantity)
  }
  return units
}
function add(total:Units,units:Units){
  for(const [unit,n] of Object.entries(units))total[unit]=round((total[unit]??0)+n)
  return total
}
function cost(rates:Units|null,u:Units){
  if(!rates||!Object.keys(rates).length||!Object.keys(rates).every(k=>valid(u[k])&&valid(rates[k])))return null
  return round(Object.entries(rates).reduce((sum,[k,n])=>sum+n*u[k],0))
}
export function quote(job:any,w:Wire):Quote{
  const p=job.price_snapshot??{}
  const currency=p.currency??'CNY'
  const media={image:['images',p.image_each],video:['video_seconds',p.video_second],speech:['speech_characters',p.speech_character]}[w.stage]
  if(media){
    const [unit,rate]=media
    const n=w.stage==='image'?1:w.quantity
    const amount=valid(rate)&&typeof n==='number'&&valid(n)&&n>0?round(rate*n):null
    return {currency,rates:valid(rate)?{[unit]:rate}:null,estimate:amount,bound:amount}
  }
  const [a,b]=p.by_model?.[w.model]??[]
  const rates=valid(a)&&valid(b)?{input_tokens:a/1000,output_tokens:b/1000}:null
  const estimate=cost(rates,{input_tokens:Math.ceil((w.bytes??0)/3),output_tokens:w.maxTokens??1600})
  // A configured output window is essential. Reserve the full wire byte count
  // plus protocol overhead for text. This is a local guard, not a supplier cap.
  const bound=w.bytes&&w.maxTokens?cost(rates,{input_tokens:w.bytes+1024,output_tokens:w.maxTokens}):null
  return {currency,rates,estimate,bound}
}
export function readLimits(){
  function limit(key:string){
    const raw=process.env[key]
    if(raw===undefined)return null
    check(raw.trim()&&valid(Number(raw)),'预算配置无效，已暂停新增请求','budget',409,'budget_config')
    return Number(raw)
  }
  return {project:limit('INREEL_PROJECT_MAX_CNY'),operation:limit('INREEL_OPERATION_MAX_CNY')}
}
export function ledger(db:DatabaseSync){
  db.exec('PRAGMA foreign_keys=ON')
  db.exec(`
    CREATE TABLE IF NOT EXISTS operation (project TEXT, op TEXT PRIMARY KEY, kind TEXT, actor TEXT, paused INTEGER, created TEXT);
    CREATE TABLE IF NOT EXISTS operation_item (op TEXT, action TEXT, target TEXT, version TEXT, job TEXT, state TEXT, reason TEXT,
      PRIMARY KEY(op,action,target,version));
    CREATE TABLE IF NOT EXISTS operation_event (project TEXT, op TEXT, seq INTEGER, key TEXT, at TEXT, detail TEXT,
      PRIMARY KEY(op,seq), UNIQUE(op,key));
    CREATE TABLE IF NOT EXISTS call_record (project TEXT, op TEXT, job TEXT, call TEXT PRIMARY KEY, kind TEXT, parent TEXT, body TEXT);
    CREATE INDEX IF NOT EXISTS project_calls ON call_record(project,job);
    CREATE TABLE IF NOT EXISTS usage_entry (call TEXT REFERENCES call_record(call), unit TEXT, version INTEGER, quantity REAL,
      PRIMARY KEY(call,unit,version));
    CREATE TABLE IF NOT EXISTS job_archive (project TEXT, job TEXT, body TEXT, PRIMARY KEY(project,job));
    CREATE TABLE IF NOT EXISTS migration_anchor (project TEXT PRIMARY KEY, digest TEXT);
    CREATE TABLE IF NOT EXISTS archive_anchor (project TEXT, job TEXT, digest TEXT, PRIMARY KEY(project,job));
    CREATE TABLE IF NOT EXISTS ledger_migration (project TEXT PRIMARY KEY, baseline TEXT);
  `)
  function archiveEvidence(project:string){
    const rows=db.prepare('SELECT job,body FROM job_archive WHERE project=? ORDER BY job').all(project)
    const anchors=db.prepare('SELECT job,digest FROM archive_anchor WHERE project=? ORDER BY job').all(project)
    return {rows,ok:rows.length===anchors.length&&rows.every((r,i)=>r.job===anchors[i].job&&hash(String(r.body))===anchors[i].digest)}
  }
  function reconcile(p:Project,actor:string,call:string,note:string){
    writing()
    check(process.env.INREEL_LEDGER_REVIEWER===actor&&p.members.operations===actor,'未配置此账号的核账权限','actor',403,'forbidden')
    check(!report(p).inconsistent,'账本不一致，请先核对来源','ledger',409,'ledger_mismatch')
    const row=read(p.id,call)
    check(row?.overrun>0&&row.settled!=null&&!['pending','accepted'].includes(row.status)&&typeof note==='string'&&note.trim(),'请选择已结算的原请求并填写凭证','call')
    event(p.id,row.op,'verified:'+call,{actor,call,amount:row.settled,currency:row.currency,overrun:row.overrun,note,digest:hash(canonical(row))})
    const remaining=report(p).unverified
    check(!remaining.includes(call),'原回执已变化，请复核','call',409,'ledger_mismatch')
    if(!remaining.length)for(const op of Object.values(p.operations??{})){
      if(!op.holds?.budget_overrun)continue
      delete op.holds.budget_overrun
      op.paused=Object.keys(op.holds).length>0
    }
    return {call,verified:true}
  }
  function writing(){check(db.isTransaction,'账目变更必须与业务操作一起提交')}
  function event(project:string,op:string,key:string,detail:any){
    writing()
    db.prepare('INSERT INTO operation_event SELECT ?,?,coalesce(max(seq),0)+1,?,?,? FROM operation_event WHERE op=? ON CONFLICT(op,key) DO NOTHING')
      .run(project,op,key,now(),JSON.stringify(detail),op)
  }
  function calls(project:string){
    return db.prepare('SELECT body FROM call_record WHERE project=? ORDER BY rowid').all(project).map(r=>JSON.parse(String(r.body)))
  }
  function jobUsage(project:string,job:string){
    const units:Units={}
    const rows=db.prepare("SELECT body FROM call_record WHERE project=? AND job=? AND kind='submit'").all(project,job)
    if(!rows.length)return undefined
    const archived=db.prepare('SELECT body FROM job_archive WHERE project=? AND job=?').get(project,job)
    if(archived)add(units,JSON.parse(String(archived.body)).units)
    for(const row of rows)add(units,JSON.parse(String(row.body)).units)
    return Object.entries(units).map(([unit,quantity])=>({unit,quantity}))
  }
  function history(project:string){
    return db.prepare('SELECT * FROM operation_event WHERE project=? ORDER BY rowid').all(project).map(r=>({...r,detail:JSON.parse(String(r.detail))}))
  }
  function read(project:string,call:string){
    const row=db.prepare('SELECT body FROM call_record WHERE project=? AND call=?').get(project,call)
    return row&&JSON.parse(String(row.body))
  }
  function save(c:any){
    writing()
    db.prepare('UPDATE call_record SET body=? WHERE call=? AND project=?').run(JSON.stringify(c),c.call,c.project)
    event(c.project,c.op,c.call+':'+hash(JSON.stringify(c)),{call:c.call,status:c.status,version:c.version,job:c.job})
  }
  function checkBudget(p:Project,previous:any[],q:Quote,limits:any,budgetOp:string){
      const view=report(p,previous)
      check(!view.inconsistent,'账目不一致，暂停新增请求','ledger',409,'ledger_mismatch')
      check(!view.unverified.length,'实际用量超过预留，暂停新增请求','budget',409,'budget_overrun')
      for(const [scope,limit] of Object.entries(limits)){
        if(limit===null)continue
        const rows=previous.filter(c=>c.kind==='submit'&&c.status!=='unsent'&&(scope==='project'||(c.budgetOp??c.op)===budgetOp))
        const missing=view.legacy.some(c=>c.remote&&(scope==='project'||(c.budgetOp??c.op)===budgetOp))
        check(!missing&&valid(limit)&&q.currency==='CNY'&&q.rates&&valid(q.bound)&&rows.every(c=>c.currency==='CNY'&&
          (c.settled!==null||c.reserved!==null)&&c.status!=='unpriced'),'单价、上界或历史用量不完整，暂停新增请求','budget',409,'budget_unknown')
        const used=rows.reduce((sum,c)=>sum+(c.settled??0)+(c.reserved??0),0)
        check(round(used+q.bound!)<=limit,'操作或项目可用额度不足','budget',409,'budget_exhausted')
      }
    }
  function recheck(p:Project,job:any){
    if(!job?.blocked_quote)return false
    const source=p.jobs[job.resume_review??job.cost_parent]
    checkBudget(p,calls(p.id),job.blocked_quote,readLimits(),source?.budget_op??source?.operation_id??job.operation_id)
    return true
  }
  function reserve(p:Project,j:any,w:Wire,q=quote(j,w),limits=w.query?{project:null,operation:null}:readLimits()){
    writing()
    const call=j.execution.call_id,op=j.operation_id??j.id
    check(call&&p.jobs[j.id]===j&&(!j.operation_id||p.operations?.[op]?.project_id===p.id),'请求与项目不符','operation',409)
    const previous=calls(p.id)
    // Continuations have new UI operation IDs but spend from the original authorization.
    const source=p.jobs[j.resume_review??j.cost_parent]
    const budgetOp=source?.budget_op??source?.operation_id??op
    j.budget_op=budgetOp
    const origin=previous.findLast(c=>c.job===j.id&&c.kind==='submit'&&c.stage===w.stage&&c.status!=='unsent')
    if(!w.query)checkBudget(p,previous,q,limits,budgetOp)
    const parent=w.query?origin?.call:w.attempt?previous.findLast(c=>c.job===j.id&&c.stage===w.stage)?.call:
      previous.findLast(c=>c.job===(j.resume_review??j.retry_of))?.call
    check(['CNY','USD'].includes(q.currency),'未知计价币种','budget',409,'budget_unknown')
    const c={project:p.id,op,budgetOp,job:j.id,call,attempt:j.execution.attempt_id,stage:w.stage,parent:parent??null,
      task:j.plan.task,kind:w.query?'query':'submit',external:j.provider_job_id??null,provider:w.provider,model:w.model,
      connection:hash(canonical([w.provider,j.config?.region,j.config?.workspace,j.config?.routes?.[w.model]?.endpoint])),
      release:j.release_id??null,at:now(),status:'pending',version:0,units:{},...q,reserved:w.query?null:q.bound,settled:null,overrun:0}
    db.prepare('INSERT INTO call_record VALUES (?,?,?,?,?,?,?)').run(p.id,op,j.id,call,c.kind,c.parent,JSON.stringify(c))
    event(p.id,op,call,{job:j.id,call,stage:w.stage,kind:c.kind,parent:c.parent})
    return c
  }
  function receive(project:string,call:string,r:any){
    writing()
    let c=read(project,call)
    check(c,'找不到原调用','call',409,'ledger_mismatch')
    if(['not_submitted','reconnecting'].includes(r.transport_phase)){
      if(c.status==='pending'){c.status='unsent';c.reserved=null;save(c)}
      return
    }
    if(c.status==='unsent')return
    if(!(r.usage||r.request_id||r.task_id||r.usage_status||r.actual_model||r.provider_error_kind||r.terminal))return
    if(r.task_id&&c.external)check(r.task_id===c.external,'外部任务不符','call',409)
    if(r.request_id)c.request_id=r.request_id
    if(r.task_id)c.external=r.task_id
    if(r.actual_model)c.actual=r.actual_model
    if(c.kind==='query'){
      c.status='queried'
      save(c)
      if(!c.parent)return // legacy query: retain original aggregate, never invent a submission
      c=read(project,c.parent)
      check(c&&c.external===r.task_id,'查询与原提交不符','call',409)
      if(r.actual_model)c.actual=r.actual_model
    }
    const next=byUnit(r.usage)
    const version=r.version??c.version+1
    if(!Number.isSafeInteger(version)||version<=c.version)return
    const merged={...c.units,...next}
    if(!r.version)for(const k in c.units)merged[k]=Math.max(c.units[k],merged[k])
    if(canonical(merged)!==canonical(c.units)||r.version){
      c.version=version
      for(const [unit,n] of Object.entries(merged))db.prepare('INSERT INTO usage_entry VALUES (?,?,?,?)').run(c.call,unit,version,n as number)
      c.units=merged
    }
    const asyncMedia=['image','video'].includes(c.stage)
    if(r.terminal||(!asyncMedia&&(r.usage_status||r.usage||r.provider_error_kind)))c.terminal=true
    if(c.terminal){
      c.model_mismatch=!!c.actual&&c.actual!==c.model&&c.actual!==c.model.split(':').at(-1)
      c.settled=c.model_mismatch?null:cost(c.rates,c.units)
      c.status=c.settled===null?'unpriced':'settled'
      if(c.settled===null)c.reserved=c.bound
      else{
        c.reserved=null
        c.overrun=c.bound===null?0:Math.max(0,round(c.settled-c.bound))
      }
    }else c.status='accepted'
    save(c)
  }
  // Snapshot only fields mirrored by the ledger. Private checkpoints stay in the project.
  function snapshot(p:Project){
    return {
      operations:Object.fromEntries(Object.values(p.operations??{}).map(o=>[o.id,{paused:o.paused,count:o.decisions.length}])),
      jobs:new Map(Object.entries(p.jobs).map(([k,j])=>[k,j.state]))
    }
  }
  function sync(p:Project,old?:ReturnType<typeof snapshot>){
    writing()
    for(const op of Object.values(p.operations??{})){
      const prior=old?.operations?.[op.id]
      if(!prior||prior.paused!==op.paused){
        const result=db.prepare('INSERT INTO operation VALUES (?,?,?,?,?,?) ON CONFLICT(op) DO UPDATE SET paused=excluded.paused WHERE project=excluded.project')
          .run(p.id,op.id,op.kind,op.initiator,Number(op.paused),op.created_at)
        check(result.changes,'操作跨项目冲突','operation',409)
        event(p.id,op.id,'created',{kind:op.kind,target:op.target})
      }
      for(const d of op.decisions.slice(prior?.count??0)){
        const j=d.job_id&&p.jobs[d.job_id]
        event(p.id,op.id,d.id,{...d,release:j?.release_id,artifact:j?.result?.artifact_ref,asset:j?.result?.asset_ref})
      }
      for(const item of op.items??[]){
        const state=['owned','linked'].includes(item.state)?p.jobs[item.job!]?.state??item.last_state:item.state
        if(prior&&state===item.last_state&&item.state!=='creation_failed')continue
        db.prepare('INSERT INTO operation_item VALUES(?,?,?,?,?,?,?) ON CONFLICT(op,action,target,version) DO UPDATE SET job=excluded.job,state=excluded.state,reason=excluded.reason WHERE state IS NOT excluded.state OR job IS NOT excluded.job OR reason IS NOT excluded.reason')
          .run(op.id,item.action,item.target,item.version,item.job??null,state??'missing',item.reason??null)
        if(state)item.last_state=state
      }
    }
    const archived=old?null:new Set(db.prepare('SELECT job FROM job_archive WHERE project=?').all(p.id).map(r=>r.job))
    for(const id in p.jobs){
      const j=p.jobs[id]
      if((old?.jobs.has(id)&&old.jobs.get(id)===j.state)||archived?.has(id))continue
      if(j.call_history?.some(h=>!h.query&&h.wire))continue
      if(!j.usage?.length&&!Object.values<any>(j.provider_receipts??{}).some(r=>r?.usage?.length)&&
        !['failed','superseded','awaiting_query','succeeded'].includes(j.state))continue
      const remote=['remote','dashscope'].includes(j.config?.adapter)&&(!j.release_id||!!j.usage?.length||!!j.provider_job_id||j.state==='awaiting_query')
      const units=byUnit(j.usage)
      const receipts:Units={}
      for(const r of Object.values<any>(j.provider_receipts??{}))if(r&&!r.reused_from)add(receipts,byUnit(r.usage))
      const row={job:id,op:j.operation_id??id,task:j.plan?.task,remote,units,receipts,unknown:j.state==='awaiting_query',
        review:remote||canonical(units)!==canonical(receipts)&&Object.keys(receipts).length>0}
      db.prepare('INSERT INTO job_archive VALUES(?,?,?) ON CONFLICT(project,job) DO UPDATE SET body=excluded.body').run(p.id,id,JSON.stringify(row))
      db.prepare('INSERT OR REPLACE INTO archive_anchor VALUES(?,?,?)').run(p.id,id,hash(JSON.stringify(row)))
    }
  }
  function report(p:Project,rows=calls(p.id)){
    const totals:Units={},job_only:Units={},sources=new Map<string,Units>()
    const money:Record<string,any>={}
    const bucket=(currency:string)=>money[currency]??={estimate:0,reserved:0,unbounded:0,settled:0,overrun:0,billed:0,bills:0,priced:0,estimated:0}
    const ids=new Map(rows.map(c=>[c.call,c.job]))
    // Use the same ordered rows for integrity and accounting, including concurrent reads.
    const evidence=archiveEvidence(p.id)
    const legacy=evidence.rows.flatMap(row=>{
      try{
        const entry=JSON.parse(String(row.body))
        if(entry?.job===row.job&&entry.units&&typeof entry.units==='object'&&Object.values(entry.units).every(valid))return [entry]
      }catch{/* Invalid archives remain visible as an accounting incident. */}
      evidence.ok=false
      return []
    })
    for(const j of Object.values(p.jobs))add(job_only,byUnit(j.usage))
    const migration=db.prepare('SELECT baseline FROM ledger_migration WHERE project=?').get(p.id)
    let anchor:any=null
    try{if(migration)anchor=JSON.parse(String(migration.baseline))}catch{/* Flag corruption without losing read access. */}
    const seal=db.prepare('SELECT digest FROM migration_anchor WHERE project=?').get(p.id)
    const log=db.prepare("SELECT detail FROM operation_event WHERE project=? AND key LIKE 'verified:%'").all(p.id)
    const checked=new Map(log.map(e=>{const detail=JSON.parse(String(e.detail));return [detail.call,detail.digest]}))
    const unverified=rows.filter(c=>c.overrun>0&&checked.get(c.call)!==hash(canonical(c))).map(c=>c.call)
    const archiveIds=new Set(legacy.map(l=>l.job))
    const legacyUpgrade=!!migration&&anchor?.version!==2&&!seal&&!!anchor&&typeof anchor==='object'&&!Array.isArray(anchor)&&Object.values(anchor).every(valid)
    let inconsistent=!!migration&&anchor?.version!==2||!evidence.ok||!!(anchor?.version===2&&(!Array.isArray(anchor.jobs)||anchor.jobs.some(id=>!archiveIds.has(id)))),unknown=0,missing=0
    if((seal||anchor?.version===2)&&seal?.digest!==hash(canonical(anchor)))inconsistent=true
    const unresolved=new Set<string>()
    const intents=db.prepare("SELECT key FROM operation_event WHERE project=? AND json_extract(detail,'$.kind') IN ('submit','query') AND key=json_extract(detail,'$.call')").all(p.id)
    if(intents.length!==rows.length||intents.some(r=>!ids.has(r.key)))inconsistent=true
    const snapshot=new Map(db.prepare('SELECT call,version,json_group_object(unit,quantity) units FROM usage_entry JOIN call_record USING(call) WHERE project=? GROUP BY call,version ORDER BY version')
      .all(p.id).map(r=>[r.call,r]))
    for(const c of rows){
      if(c.kind==='query'||c.status==='unsent')continue
      if(!sources.has(c.job))sources.set(c.job,{})
      const stored=snapshot.get(c.call)
      if((stored?.version??0)!==c.version||canonical(JSON.parse(String(stored?.units??'{}')))!==canonical(c.units))inconsistent=true
      add(sources.get(c.job)!,c.units)
      add(totals,c.units)
      if(['pending','accepted'].includes(c.status)){unknown++;unresolved.add(c.job)}
      if(c.settled===null)missing++
      const b=bucket(c.currency)
      for(const k of ['estimate','reserved','settled','overrun'])b[k]=round(b[k]+(c[k]??0))
      if(c.settled!==null)b.priced++
      else if(c.reserved===null)b.unbounded++
      if(c.estimate!==null)b.estimated++
    }
    for(const c of legacy){
      // A pre-migration job may resume at the next review step under the
      // same job ID. Its frozen prefix predates all wire records.
      if(sources.has(c.job)){
        if(!p.jobs[c.job]?.recovery_source){inconsistent=true;continue}
        add(sources.get(c.job)!,c.units)
      }else sources.set(c.job,c.units)
      add(totals,c.units)
      if(c.unknown){unknown++;unresolved.add(c.job)}
      if(c.remote)missing++
    }
    for(const [job,j] of Object.entries(p.jobs)){
      if(j.state==='awaiting_query'&&!unresolved.has(job))unknown++
      if(j.call_history?.some(h=>h.wire&&ids.get(h.call_id)!==job))inconsistent=true
      if(canonical(byUnit(j.usage))!==canonical(sources.get(job)??{}))inconsistent=true
    }
    for(const bill of p.billing??[]){
      if(!['CNY','USD'].includes(bill.currency)||!valid(bill.amount))continue
      const b=bucket(bill.currency)
      b.billed=round(b.billed+bill.amount);b.bills++
    }
    return {migration_state:legacyUpgrade?'legacy_requires_proof':inconsistent?'inconsistent':migration?'verified':'uninitialized',totals,job_only,money,unknown,missing,inconsistent,calls:rows,legacy,unverified,migration:anchor?.version===2?{count:anchor.jobs?.length??0,digest:anchor.digest,at:anchor.at}:null}
  }
  // Offline maintenance on a backup only. Never derive the proof from the database under repair.
  type LegacyProof={project:string,batch:string,baseline_digest:string,archive_digest:string,
    receipts:Record<string,Units>,note:string}
  function preflightLegacy(p:Project,actor:string,proof:LegacyProof){
    return checkLegacy(p,actor,proof,false)
  }
  function upgradeLegacy(p:Project,actor:string,proof:LegacyProof){
    writing()
    return checkLegacy(p,actor,proof,true)
  }
  function checkLegacy(p:Project,actor:string,proof:LegacyProof,commit:boolean){
    check(process.env.INREEL_LEDGER_REVIEWER===actor&&p.members.operations===actor,'无核账权限','actor',403,'forbidden')
    const requireProof=(ok:any)=>check(ok,'旧账与独立凭证不一致，请保留原件并人工核对','ledger',409,'ledger_mismatch')
    requireProof(proof?.project===p.id&&typeof proof.batch==='string'&&proof.batch.trim()&&typeof proof.note==='string'&&proof.note.trim())
    const view=report(p)
    const record=db.prepare('SELECT baseline FROM ledger_migration WHERE project=?').get(p.id)
    requireProof(record&&['verified','legacy_requires_proof'].includes(view.migration_state))
    const original=JSON.parse(String(record!.baseline))
    const proofDigest=hash(canonical(proof))
    if(view.migration_state==='verified'){
      requireProof(!view.inconsistent&&original.upgrade?.proof===proofDigest)
      return {changed:false,batch:proof.batch}
    }
    const {rows}=archiveEvidence(p.id)
    const digest=hash(canonical(rows)),units:Units={}
    requireProof(hash(canonical(original))===proof.baseline_digest&&digest===proof.archive_digest&&
      proof.receipts&&Object.keys(proof.receipts).length===rows.length&&rows.length===view.legacy.length)
    for(const row of view.legacy){
      requireProof(Object.hasOwn(proof.receipts,row.job)&&canonical(row.units)===canonical(proof.receipts[row.job]))
      add(units,row.units)
    }
    requireProof(canonical(units)===canonical(original))
    if(!commit)return {changed:false,batch:proof.batch,ready:true,jobs:rows.length,unknown:view.unknown,units,proof:proofDigest}
    const upgrade={actor,batch:proof.batch,note:proof.note,proof:proofDigest,baseline_digest:proof.baseline_digest}
    const cohort={version:2,at:now(),units,jobs:rows.map(r=>r.job),digest,currency:'unknown',upgrade}
    for(const row of rows)db.prepare('INSERT OR IGNORE INTO archive_anchor VALUES(?,?,?)').run(p.id,row.job,hash(String(row.body)))
    db.prepare('INSERT INTO migration_anchor VALUES(?,?)').run(p.id,hash(canonical(cohort)))
    db.prepare('UPDATE ledger_migration SET baseline=? WHERE project=?').run(JSON.stringify(cohort),p.id)
    requireProof(!report(p).inconsistent)
    event(p.id,'migration:'+p.id,'upgrade:'+proof.batch,upgrade)
    return {changed:true,batch:proof.batch}
  }
  function migrate(p:Project){
    writing()
    if(db.prepare('SELECT 1 FROM ledger_migration WHERE project=?').get(p.id))return 0
    const baseline:Units={}
    for(const j of Object.values(p.jobs))add(baseline,byUnit(j.usage))
    sync(p)
    const rows=archiveEvidence(p.id).rows
    const cohort={version:2,at:now(),units:baseline,jobs:rows.map(r=>r.job),digest:hash(canonical(rows)),currency:'unknown'}
    db.prepare('INSERT INTO migration_anchor VALUES(?,?)').run(p.id,hash(canonical(cohort)))
    db.prepare('INSERT INTO ledger_migration VALUES (?,?)').run(p.id,JSON.stringify(cohort))
    return 1
  }
  return {preflightLegacy,upgradeLegacy,recheck,reconcile,reserve,receive,report,jobUsage,history,calls,migrate,sync,event,snapshot}
}
