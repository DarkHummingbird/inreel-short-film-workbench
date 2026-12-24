import {stagingSchema,stageRecords,type StagingRecord} from './director-staging.ts'
import Ajv from 'ajv/dist/2020.js'
import {canonical,check,clean,Problem} from './common.ts'
import {qualitySchema,resolveDirectorIds,validateQuality} from './promo-audience.ts'
import {sourceText,boundaryConflicts} from './story-constraints.ts'
import {issueKey,reviewExceptionSchema,opposingEdits,verifyFollowUp} from './director-review.ts'
import {directorEdits} from './promo-revision.ts'

const ajv=new Ajv({strict:false,allErrors:true,addUsedSchema:false})
export function followUp(material:any){
  return !!(material?.automatic_revision && !material.repair_context && material.previous_changes?.length)
}

// Review checks retain the issue keys across content revisions because
// a structural edit may have removed the original beat identifiers.
export function followUpTargets(material:any){
  return Object.fromEntries(material.previous_changes.map((c,i)=>[issueKey(c,i),c]))
}

// Older models may echo retired changes even though the live schema no
// longer offers them. Keep the note, never execute it or fund it from a beat.
function advisoryChanges(material:any,raw:any){
  if(!material.automatic_revision || material.repair_context || !Array.isArray(raw?.changes))return raw
  const advisory=raw.changes.filter(c=>c?.operation==='timing'||material.shots&&c?.remove_line_ids?.length)
  if(!advisory.length)return raw
  const ids=(material.beats??material.shots).map(r=>r.beat_id??r.shot_id)
  if(!advisory.every(c=>Array.isArray(c.target_ids)&&c.target_ids.length&&
    c.target_ids.every(id=>ids.includes(id))&&clean(c.change)))return raw
  const result=structuredClone(raw)
  result.changes=result.changes.filter(c=>c?.operation!=='timing'&&!(material.shots&&c?.remove_line_ids?.length))
  const deferred=(id:string)=>advisory.some(c=>c.target_ids.includes(id))&&
    !result.changes.some(c=>c?.target_ids?.includes?.(id))
  for(const q of Object.values<any>(result.quality??{}))
    if(q?.decision==='revise'&&deferred(q.id))q.decision='keep'
  if(Array.isArray(result.risk_responses))result.risk_responses.forEach((r,i)=>{
    if(r?.decision==='revise'&&deferred(material.first_view?.risks?.[i]?.id))r.decision='keep'
  })
  if(clean(result.deliverable))result.deliverable+='。仅供人工参考，未执行的意见有 '+advisory.map(c=>c.change).join('。')
  return result
}

export function directorSchema(base:any,material:any){
  const schema=structuredClone(base)
  const shape=schema.properties.result.anyOf[0]
  const properties=shape.properties
  if(followUp(material)){
    const checkRow={type:'object',additionalProperties:false,required:['resolved','note'],
      properties:{resolved:{type:'boolean'},note:{type:'string',minLength:1,maxLength:400,pattern:'\\S'}}}
    const keys=Object.keys(followUpTargets(material))
    shape.properties={deliverable:properties.deliverable,checks:{type:'object',additionalProperties:false,
      required:keys,properties:Object.fromEntries(keys.map(key=>[key,checkRow]))}}
    shape.required=['deliverable','checks']
    if(material.review_stage){
      checkRow.properties.outcome={enum:['resolved','uncertain','unresolved']}
      shape.properties.exceptions=reviewExceptionSchema((material.beats??material.shots).map(r=>r.beat_id??r.shot_id),
        material.script_beats?.map(b=>'script/'+b.beat_id))
    }
    const staging=stagingSchema(material)
    if(staging)shape.properties.staging=staging
    return schema
  }
  const item=properties.edit_plan.items
  // Only the scoped resolution below can attach a cross-row decision.
  delete item.properties.linked_review
  const ids=(material.beats??material.shots).map(r=>r.beat_id??r.shot_id)
  item.properties.target_ids.items={enum:ids}
  item.properties.context_ids.items={enum:ids}
  if(!material.automatic_revision)properties.edit_plan.maxItems=5
  const lines=material.shots?.flatMap(s=>(s.dialogue??[]).map(l=>l.line_id))
  if(!material.automatic_revision&&lines?.length)item.properties.remove_line_ids.items={enum:[...new Set(lines)]}
  else delete item.properties.remove_line_ids
  if(!material.beats||material.repair_context)item.properties.operation.enum=['content','upstream']
  if(material.automatic_revision){
    item.properties.operation.enum=item.properties.operation.enum.filter(op=>op!=='timing')
    delete item.properties.pace
  }else if(!material.beats||material.repair_context)delete item.properties.pace
  else if(material.beats.every(b=>Number.isSafeInteger(b.budget_ms))){
    item.allOf=[
      {if:{properties:{operation:{const:'timing'}}},then:{required:['pace']}},
      {if:{required:['pace']},then:{properties:{operation:{enum:['timing','content']},target_ids:{maxItems:1}}}}
    ]
  }
  item.required=[...item.required,'change','acceptance']
  for(const k of ['change','acceptance']){
    item.properties[k]={type:'string',pattern:'\\S',maxLength:600}
  }
  const fields:any={deliverable:properties.deliverable,changes:properties.edit_plan}
  if(!material.repair_context){
    fields.quality=structuredClone(qualitySchema)
    for(const dim of Object.values<any>(fields.quality.properties))dim.properties.id={enum:ids}
    const replies=fields.risk_responses=properties.risk_responses
    replies.minItems=replies.maxItems=material.first_view?.risks?.length??0
    delete replies.items.properties.id
    replies.items.required=['decision','reason']
  }
  const staging=stagingSchema(material)
  if(staging)fields.staging=staging
  schema.properties.result.anyOf[0]={type:'object',required:Object.keys(fields).filter(k=>k!=='staging'),properties:fields,additionalProperties:false}
  return schema
}

// Compile one authorized operation into the existing workflow/storage shape.
// Historical replies remain readable, and still go through directorEdits.
export function directorCompiler(base:any,input:any){
  const material=input.review_material
  const validate=ajv.compile(directorSchema(base,material))
  return (answer:any)=>{
    // An old reviewer can respond to a follow-up with fresh instructions.
    // Never treat these as evidence that any original issue was resolved.
    if(followUp(material) && answer?.status==='ok' && !answer.result?.checks){
      const proposed=answer.result?.changes
      const ids=new Set((material.beats??material.shots).map(row=>row.beat_id??row.shot_id))
      if(Array.isArray(proposed)&&proposed.length>0&&proposed.length<=5&&proposed.every(c=>
        ['content','timing','structure','narrative','upstream'].includes(c?.operation)&&
        Array.isArray(c.target_ids)&&c.target_ids.length&&c.target_ids.every(id=>ids.has(id))&&
        typeof c.change==='string'&&c.change.trim()&&typeof c.acceptance==='string'&&c.acceptance.trim())){
        const keys=Object.keys(followUpTargets(material))
        const checks=Object.fromEntries(keys.map(key=>[key,{resolved:false,note:'未收到本项复核结论，请对照原意见确认。'}]))
        answer={...answer,result:{deliverable:'导演返回了新的建议，未执行。请人工核对原意见。',checks}}
      }
    }
    const result=answer?.result
    if(result&&(followUp(material)||Object.hasOwn(result,'changes'))){
      const ok=validate(answer)
      const errors=validate.errors?.filter(e=>e.keyword!=='anyOf'&&e.params.type!=='null')
        .map(e=>e.instancePath+' '+e.message).slice(0,12)
      check(ok,'审稿字段错误 '+errors?.join('。'),'changes',422,'director_unverified')
      if(followUp(material)){
        const notes=material.previous_changes.map((c,i)=>{
          const {resolved,note}=result.checks[issueKey(c,i)]
          return {resolved,text:(c.target_ids??[c.id]).join('、')+' · '+(resolved?'已落实':'待人确认')+'　'+note}
        })
        const pending=notes.filter(n=>!n.resolved).map(n=>n.text)
        return {...answer,result:{stage:input.next_checkpoint,target_language:input.target_language,
          required_refs:input.artifact_refs,next_actor:input.next_checkpoint===2?'operations':'director',
          deliverable:result.deliverable,human_decision:pending.join('。')||'当前无额外待决事项',
          actions:notes.map(n=>n.text),revision_ids:[],edit_plan:[]}}
      }
      const {deliverable,...readings}=result
      delete readings.changes
      delete readings.staging
      const changes=mergeIntents(result.changes)
      answer={...answer,result:{...structuredClone(readings),deliverable,stage:input.next_checkpoint,target_language:input.target_language,
        required_refs:input.artifact_refs,next_actor:input.next_checkpoint===2?'operations':'director',
        human_decision:'当前无额外待决事项',revision_ids:changes.map(c=>c.target_ids[0]),
        actions:changes.length?changes.map(c=>c.operation==='timing'&&!c.pace?c.change.replace(/。+$/,'')+'。验收时确认'+c.acceptance:c.change):[deliverable],
        edit_plan:changes.map(({change,...detail})=>detail)}}
    }
    resolveDirectorIds(material,answer?.result)
    return answer
  }
}

function mergeIntents(rows:any[]){
  const result:any[]=[]
  for(const row of rows){
    const match=row.target_ids.length===1&&result.find(r=>r.target_ids.length===1&&r.target_ids[0]===row.target_ids[0])
    if(match&&[match,row].some(r=>r.operation==='content')&&[match,row].some(r=>r.operation==='timing'&&r.pace)&&
        !(match.pace&&row.pace)){
      Object.assign(match,{...row,...match,operation:'content',change:[match.change,row.change].join('。'),
        acceptance:[match.acceptance,row.acceptance].join('。')})
    }else result.push({...row})
  }
  return result
}

// A malformed instruction invalidates only that operation and any dependent
// operations. A retry must never erase a previously validated independent row.
export function directorBatch(base:any,input:any){
  const material=input.review_material
  const compile=directorCompiler(base,input)
  if(followUp(material)&&!material.review_stage)return {read:compile,feedback:()=>null}
  if(material.automatic_revision)return lockedDirectorBatch(base,input,compile)
  const source=sourceText({...input,source_script:material.source_script})
  const shape=directorSchema(base,material).properties.result.anyOf[0].properties
  const valid=ajv.compile(shape.changes.items)
  let retained:any[]=[]
  let previous:any
  let pending:string[]=[]
  function read(raw:any){
    if(!Array.isArray(raw?.result?.changes)){
      check(!previous,'本次补正需保留原有审读，只交 changes','changes',422,'director_unverified')
      return compile(raw)
    }
    const r=advisoryChanges(material,raw.result)
    const prior=previous?.result.quality
    const rows=[...retained,...r.changes.filter(c=>!retained.some(a=>canonical(a)===canonical(c)))]
    previous={...previous,...raw,result:{...previous?.result,...r,changes:rows}}
    const invalid=new Map<number,string[]>()
    const fail=(i:number,why:string)=>invalid.set(i,[...(invalid.get(i)??[]),why])
    const groups=new Map<string,number[]>()
    for(const [i,c] of rows.entries()){
      if(!valid(c)){
        fail(i,valid.errors!.map(e=>e.instancePath+' '+e.message).join('，'))
        continue
      }
      if(c.operation!=='upstream')for(const reason of boundaryConflicts(source,c.change,c.acceptance))fail(i,reason)
      for(const id of c.target_ids)groups.set(id,[...(groups.get(id)??[]),i])
      try{
        const {change,...plan}=c
        directorEdits(material,{actions:[change],revision_ids:[c.target_ids[0]],edit_plan:[plan]},true)
      }catch(error){
        if(!(error instanceof Problem))throw error
        fail(i,error.message)
      }
    }
    for(const [id,indices] of groups)if(indices.length>1&&mergeIntents(indices.map(i=>rows[i])).length>1)
      for(const i of indices)fail(i,id+' 多条意见冲突，请合成一条')
    if(rows.length>5||rows.length>1&&rows.some(c=>c?.operation==='upstream'))
      rows.forEach((_,i)=>fail(i,'最多五条，上游退回单独提交'))
    // Report independent clock deficits in the same response as invalid edits.
    if(invalid.size){
      const timed=rows.filter((c,i)=>c?.pace&&!invalid.has(i))
      if(timed.some(c=>['shorten','extend'].includes(c.pace.direction))){
        try{
          directorEdits(material,{actions:timed.map(c=>c.change),revision_ids:timed.map(c=>c.target_ids[0]),edit_plan:timed})
        }catch(e){
          if(!(e instanceof Problem))throw e
          for(const c of timed)fail(rows.indexOf(c),e.message)
        }
      }
    }
    if(invalid.size){
      retained=rows.filter((_,i)=>!invalid.has(i))
      pending=[...new Set([...pending,...[...invalid.keys()].flatMap(i=>Array.isArray(rows[i]?.target_ids)?rows[i].target_ids:[])])]
      check(false,[...invalid].map(([i,errs])=>'第'+(i+1)+'项 '+errs.join('，')).join('。'),'changes',422,'director_unverified')
    }
    // A malformed rating or risk reply does not invalidate independent edits.
    retained=rows
    const answer=compile(previous)
    const result=answer.result
    for(const id of pending){
      if(!(material.beats??material.shots).some(v=>(v.beat_id??v.shot_id)===id))continue
      const withdrawn=Object.entries<any>(r.quality??{}).some(([k,q])=>q.id===id&&q.decision==='keep'&&
        q.reason?.trim()&&q.reason!==prior?.[k]?.reason)
      if(!rows.some(c=>c.target_ids.includes(id)||c.operation==='upstream')&&!withdrawn){
        check(false,id+' 未补正。撤回须解释原稿为何可保留','changes',422,'director_unverified')
      }
    }
    try{directorEdits(material,result)}
    catch(error){
      if(error instanceof Problem&&error.field==='pace'){
        retained=rows.filter(c=>!c.pace)
        pending=rows.filter(c=>c.pace&&!c.pace.direction.startsWith('allow')).flatMap(c=>c.target_ids)
      }
      throw error
    }
    pending=[]
    return answer
  }
  return {read,feedback:()=>previous?{retained:retained.map(c=>c.target_ids),
    remaining_slots:Math.max(0,5-retained.length),
    pending, retry:previous.result.changes.filter(c=>!retained.includes(c)).slice(0,5),
    previous_quality:previous.result.quality,previous_risks:previous.result.risk_responses}:null}
}
export function directorSnapshot(answer:any){
  const r=answer?.result
  const safe=(a:any)=>Array.isArray(a)?a.slice(0,10).map(id=>String(id).slice(0,96)):[]
  const rows=r?.changes??r?.edit_plan
  return {primary:safe(r?.revision_ids),operations:Array.isArray(rows)?rows.map(c=>({
    operation:String(c?.operation).slice(0,20),ids:safe(c?.target_ids)})):[]}
}

// Automatic reviews repair only invalid cells. The first parsed answer is
// authoritative even if an older adapter replies with an entire new report.
function lockedDirectorBatch(base:any,input:any,compile:(raw:any)=>any){
  const m=input.review_material
  const shape=directorSchema(base,m).properties.result.anyOf[0]
  const fields=shape.properties
  const follow=followUp(m)
  const source=sourceText({...input,source_script:m.source_script})
  type Cell={path:(string|number)[],schema:any,reason:string}
  let staging:StagingRecord[]=[]
  let cells:Cell[]=[],frozen:any,choices:number[][]=[],verification:any
  type LinkQuestion={index:number,key:string,edit:any,allowed:string[]}
  let links:LinkQuestion[]=[]
  const linked=new Map<number,{id:string,reason:string}>()
  const advice=new Map<number,string>()
  const get=(root:any,path:any[])=>path.reduce((obj,key)=>obj?.[key],root)
  const ownSchema=(props:any)=>({type:'object',additionalProperties:false,required:Object.keys(props),properties:props})
  const keys=()=>cells.map((c,i)=>['F'+(i+1),c] as const)
  function repair(){
    if(links.length){
      const schema=ownSchema(Object.fromEntries(links.map(({key,allowed})=>[key,ownSchema({
        decision:{enum:[...allowed,'suggestion','human']},reason:{type:'string',pattern:'\\S',minLength:1,maxLength:320}
      })])))
      return {name:'director_links',schema,links:{questions:links,quality:frozen.result.quality,
        risks:m.first_view.risks.map((risk,i)=>({id:risk.id,...frozen.result.risk_responses[i]})),
        authorized:frozen.result.changes.filter((_,i)=>!links.some(q=>q.index===i))}}
    }
    if(choices.length)return {name:'director_choice',schema:ownSchema(Object.fromEntries(choices.map(([a,b],i)=>
      ['pair'+i,{enum:['C'+(a+1),'C'+(b+1),'human']}]))),disputes:choices.map(pair=>pair.map(i=>({id:'C'+(i+1),...frozen.result.changes[i]})))}
    if(!cells.length)return null
    return {name:'director_fields',schema:ownSchema(Object.fromEntries(keys().map(([key,c])=>[key,c.schema]))),
      fields:keys().map(([key,c])=>({key,path:c.path,reason:c.reason,current:get(frozen.result,c.path.slice(0,-1))}))}
  }
  function feedback(){
    if(!frozen)return null
    const bad=new Set(cells.filter(c=>c.path[0]==='changes').map(c=>c.path[1]))
    const rows=frozen.result.changes??[]
    for(const q of links)bad.add(q.index)
    return {retained:rows.filter((_,i)=>!bad.has(i)).map(c=>c.target_ids),pending:[...cells.map(c=>c.path.join('.')),...links.map(q=>q.key)],
      retry:rows.filter((_,i)=>bad.has(i)),previous_quality:frozen.result.quality,previous_risks:frozen.result.risk_responses}
  }
  function read(raw:any){
    if(links.length){
      const partial=repair()!.schema
      for(const {key} of links)check(ajv.validate(partial.properties[key],raw?.[key]),
        key+' 只能关联已有必改项、转建议或交人工，须说明原因','quality',422,'director_unverified')
      for(const {index,key,edit} of links){
        const {decision,reason}=raw[key]
        check(decision!=='human','需人工核对 '+edit.target_ids.join('、')+' 与审读结论的关系。'+reason,
          'quality',422,'director_decision_required')
        if(decision==='suggestion')advice.set(index,edit.target_ids.join('、')+' 仅供参考。'+edit.change+'。'+reason)
        else linked.set(index,{id:decision,reason})
      }
      links=[]
    }else if(choices.length){
      const omit=new Set<number>()
      choices.forEach(([a,b],i)=>{
        const selected=raw?.['pair'+i]
        check(selected!=='human','互斥修改需人工裁决，原稿已保留','changes',422,'director_decision_required')
        check(['C'+(a+1),'C'+(b+1)].includes(selected),'只能在本次互斥项中选一条','changes',422,'director_unverified')
        omit.add(selected==='C'+(a+1)?b:a)
      })
      frozen.result.changes=frozen.result.changes.filter((_,i)=>!omit.has(i))
      choices=[]
    }else if(cells.length){
      for(const [key,cell] of keys()){
        const value=Object.hasOwn(raw??{},key)?raw[key]:get(raw?.result,cell.path)
        if(value===undefined)continue
        let dest=frozen.result
        for(const part of cell.path.slice(0,-1))dest=dest[part]??={}
        dest[cell.path.at(-1)!]=structuredClone(value)
      }
    }else if(!frozen){
      if(raw?.status!=='ok'||!raw?.result||follow&&!raw.result.checks||!follow&&!Array.isArray(raw.result.changes))return compile(raw)
      frozen=structuredClone(raw)
      if(!follow)frozen.result=advisoryChanges(m,frozen.result)
    }
    const r=frozen.result
    cells=[]
    function need(path:any[],schema:any,reason:string){
      if(!cells.some(c=>canonical(c.path)===canonical(path)))cells.push({path,schema,reason})
    }
    function inspect(path:any[],s:any){
      const value=get(r,path)
      if(s.type==='object'&&s.properties&&value&&typeof value==='object'&&!Array.isArray(value)){
        for(const name of Object.keys(s.properties)){
          if(value[name]!==undefined||s.required?.includes(name))inspect([...path,name],s.properties[name])
        }
        for(const k of Object.keys(value))if(s.additionalProperties===false&&!Object.hasOwn(s.properties,k))delete value[k]
      }else if(!ajv.validate(s,value))need(path,s,ajv.errors?.map(e=>e.message).join('、')??'缺失字段')
    }
    inspect(['deliverable'],fields.deliverable)
    if(fields.staging&&r.staging!==undefined){
      inspect(['staging'],fields.staging)
      if(!cells.some(c=>c.path[0]==='staging')){
        try{staging=stageRecords(input,r.staging,m.staging_log)}
        catch(e){
          if(!(e instanceof Problem)||e.code!=='director_unverified')throw e
          need(['staging'],fields.staging,e.message)
        }
      }
    }
    if(follow){
      inspect(['checks'],fields.checks)
      if(fields.exceptions&&r.exceptions!==undefined)inspect(['exceptions'],fields.exceptions)
    }else{
      if(fields.quality){
        inspect(['quality'],fields.quality)
        const risks=m.first_view?.risks??[]
        if(!Array.isArray(r.risk_responses))r.risk_responses=[]
        r.risk_responses.length=risks.length
        for(let i=0;i<risks.length;i++)inspect(['risk_responses',i],fields.risk_responses.items)
      }
      const spec=fields.changes.items
      for(let i=0;i<r.changes.length;i++){
        const c=r.changes[i]
        const count=cells.length
        inspect(['changes',i],spec)
        if(cells.length!==count)continue
        // Explicitly preserving order is a transition edit, not permission to reorder.
        if(c.operation==='narrative'&&/(?:顺序|段序|先后)(?:保持)?不变|不(?:改变|调整|调换)(?:原有|原)?(?:顺序|段序|先后)/u.test(c.change))c.operation='content'
        const {change,...plan}=c
        if(plan.operation!=='upstream'){
          const boundary=boundaryConflicts(source,change,c.acceptance)
          if(boundary.length){
            for(const key of ['change','acceptance'])if(boundaryConflicts(source,c[key]).length)
              need(['changes',i,key],spec.properties[key],boundary.join('。'))
            if(!cells.some(v=>v.path[0]==='changes'&&v.path[1]===i))need(['changes',i,'change'],spec.properties.change,boundary.join('。'))
          }
        }
        try{
          directorEdits(m,{actions:[change],revision_ids:[c.target_ids[0]],edit_plan:[plan]},true)
        }catch(err){
          if(!(err instanceof Problem))throw err
          const key=err.field==='acceptance'?'acceptance':'change'
          need(['changes',i,key],spec.properties[key],err.message)
        }
      }
    }
    if(!follow&&!cells.length&&r.quality&&!r.changes.some(c=>c.operation==='upstream')){
      // Bind uncovered decisions to their original row. A missing operation
      // cannot authorize the adapter to add other rows or redo the assessment.
      const uncovered=new Set(Object.values<any>(r.quality).filter(q=>q.decision==='revise'&&
        !r.changes.some(c=>c.target_ids.includes(q.id))).map(q=>q.id))
      for(const id of uncovered){
        const index=r.changes.length
        r.changes.push({operation:'content',target_ids:[id]})
        for(const k of ['change','acceptance'])need(['changes',index,k],fields.changes.items.properties[k],id+' 已判需改，仅补此段的意见和验收依据')
      }
    }
    if(cells.length)check(false,cells.map(c=>c.path.join('.')+' '+c.reason).join('。'),'changes',422,'director_unverified')
    if(!follow){
      r.changes=[...new Map(r.changes.map(c=>[canonical(c),c])).values()]
      choices=opposingEdits(r.changes,m)
      check(!choices.length,'请仅裁决互斥操作，保留其他判断','changes',422,'director_unverified')
    }
    const payload=structuredClone(frozen)
    // A viewer concern has no independent authority to commission a rewrite.
    // Preserve its rationale when the director kept this row and issued no task.
    if(!follow&&m.first_view&&r.quality){
      for(const [i,item] of payload.result.risk_responses.entries()){
        const id=m.first_view.risks[i]?.id
        if(item.decision!=='revise'||r.changes.some(c=>c.target_ids.includes(id)))continue
        const ratings=Object.values<any>(r.quality).filter(q=>q.id===id)
        if(ratings.length&&ratings.every(q=>q.decision==='keep')){
          item.decision='keep'
          item.reason='仅供参考，未派发修改。'+item.reason
          payload.result.deliverable+='。'+id+' '+item.reason
        }
      }
      // Keep a clear distinction between the row where a problem was diagnosed
      // and the rows a cut touches. Never treat context_ids as authorization.
      const decisions=[...Object.values<any>(r.quality),...payload.result.risk_responses.map((a,i)=>({...a,id:m.first_view.risks[i].id}))]
      const required=new Set(decisions.filter(q=>q.decision!=='keep').map(q=>q.id))
      const anchors=[...new Set(decisions.filter(q=>q.decision==='revise'&&r.changes.some(c=>
        c.operation!=='upstream'&&c.target_ids.includes(q.id))).map(q=>q.id))]
      r.changes.forEach((edit,index)=>{
        if(edit.target_ids.some(id=>required.has(id))||advice.has(index)||linked.has(index))return
        links.push({index,key:'link'+(index+1),edit,allowed:edit.operation==='content'?anchors:[]})
      })
      check(!links.length,'请核对以下退改意见与已确认判断的关系。'+links.map(q=>q.edit.target_ids.join('、')).join(' / '),
        'quality',422,'director_unverified')
      payload.result.changes=r.changes.filter((_,i)=>!advice.has(i))
      if(advice.size)payload.result.deliverable+='。'+[...advice.values()].join('。')
    }
    const answer=compile(payload)
    if(linked.size){
      let at=0
      for(let i=0;i<r.changes.length;i++){
        if(advice.has(i))continue
        if(linked.has(i))answer.result.edit_plan[at].linked_review=linked.get(i)
        at++
      }
    }
    if(follow)verification=verifyFollowUp(input,r.checks,r.exceptions)
    else{
      const edits=directorEdits(m,answer.result)
      if(m.first_view&&!m.repair_context)validateQuality(m,answer.result,edits)
    }
    return answer
  }
  return {read,feedback,repair,verification:()=>verification,staging:()=>staging}
}
