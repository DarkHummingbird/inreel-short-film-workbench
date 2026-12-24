import {Problem,hash} from './common.ts'
import type {TextRoute} from './model-router.ts'

export type Delivery={name:string,schema:any}
const str={type:'string',minLength:1}
const object=(properties:any,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required})
const list=(items:any,n?:number)=>({type:'array',items,...(n===undefined?{}:{minItems:n,maxItems:n})})
const ids=(values:string[])=>values?.length?{enum:[...new Set(values)]}:str

// These operations return their own payloads, never a complete Agent draft.
export function firstViewDelivery(input:any):Delivery{
  const cue=ids(input.rows.flatMap(r=>Object.keys(r.cues??{})))
  const field={...str,maxLength:500}
  return {name:'director_first_view',schema:object({opening:field,interpretation:field,turn:field,next_question:field,
    risks:{...list(object({cue,reading:{...str,maxLength:400}})),maxItems:5}})}
}
export const rulingLimits={reason:180,change:300,evidence:6}
export function arbitrationDelivery(input:any):Delivery{
  const allowed=[...new Set<string>(input.disputes.flatMap(d=>[d.id,...d.target_ids??[],...d.source_ids??[],...d.choices??[]]))]
  const shared={id:ids(input.disputes.map(d=>d.id)),
    reason:{...str,maxLength:rulingLimits.reason},
    evidence_ids:{...list(ids(allowed)),minItems:1,maxItems:rulingLimits.evidence,uniqueItems:true}}
  // wireFormat drops if/then. Disjoint branches preserve the rule on the wire.
  const row={anyOf:[
    object({...shared,decision:{enum:['accept','partial']},change:{...str,maxLength:rulingLimits.change}}),
    object({...shared,decision:{enum:['dismiss','recheck']}})
  ]}
  return {name:'director_arbitration',schema:object({decisions:list(row,input.disputes.length)})}
}
export function translationDelivery(items:any[]):Delivery{
  return {name:'translation',schema:object({lines:list(object({line_id:ids(items.map(i=>i.line_id)),target_text:str}),items.length)})}
}
export function writerPatchDelivery(input:any):Delivery{
  const targets=input.targets
  return {name:'writer_patch',schema:object({patches:list(object({beat_id:ids(targets.map(t=>t.beat_id)),
    key:ids(targets.map(t=>t.key)),replacement:str}),targets.length)})}
}
export function boardPatchDelivery(base:any,limits:any[]):Delivery{
  const props=base.properties.result.anyOf[0].properties.shots.items.properties
  const fields=Object.fromEntries(limits[0].editable.filter(k=>Object.hasOwn(props,k)).map(k=>[k,props[k]]))
  const row=object({shot_id:ids(limits.map(l=>l.shot_id)),...fields},['shot_id'])
  return {name:'storyboard_patch',schema:object({patches:list({...row,minProperties:2},limits.length)})}
}
export function contentDelivery(base:any,field:string,targets:Set<string>):Delivery{
  const row=structuredClone(base.properties.result.anyOf[0].properties[field].items)
  row.properties[field==='beats'?'beat_id':'shot_id']=ids([...targets])
  if(field==='beats'){
    const lines=row.properties.dialogue
    lines.items={anyOf:[lines.items,object({split_from:str,text:str})]}
  }
  return {name:'rewrite_'+field,schema:object({status:{const:'ok'},result:object({[field]:list(row,targets.size)}),issues:list(str,0)})}
}

// The target list changes on a fact supplement. Never reuse the full review
// schema or relax local checks of source quotations and actual speakers.
export function reviewDelivery(base:any,input:any):Delivery{
  const schema=structuredClone(base)
  if(input.review_type!=='brief_preparation')delete schema.properties.issues.items.properties.missing_clause
  const result=schema.properties.result.anyOf[0]
  result.properties.target_key={const:input.target_key}
  const targets:string[]=input.fact_targets??[]
  if(targets.length){
    result.required.push('fact_checks')
    const checks=result.properties.fact_checks
    checks.minItems=checks.maxItems=targets.length
    const row=checks.items
    row.properties.target_id=ids(targets)
    row.properties.source_id=ids(input.fact_sources)
    const speakers=targets.map(id=>input.dialogue_speakers?.[id]?.speaker_id).filter(Boolean)
    if(!speakers.length)delete row.properties.speaker_id
    else{
      row.properties.speaker_id=ids(speakers)
      if(speakers.length===targets.length)row.required.push('speaker_id')
    }
  }else delete result.properties.fact_checks
  return {name:'text_review',schema}
}

// Never walk property names as schema keywords or mutate the local contract.
const localOnly=new Set(['multipleOf','uniqueItems','contains','minContains','maxContains','additionalItems','patternProperties','propertyNames'])
export function wireFormat(route:TextRoute,delivery?:Delivery){
  const skipped=new Set<string>()
  const project=(s:any):any=>{
    if(!s||typeof s!=='object')return s
    const copy:any={}
    for(const [k,v] of Object.entries(s)){
      if(k==='$schema'||k==='$id')continue
      // Inter-field conditions and regex constraints are enforced after
      // decoding. Keep the provider grammar structural and bounded.
      if(localOnly.has(k)||k==='pattern'||(k==='allOf'&&Array.isArray(v)&&v.some(c=>c.if))){skipped.add(k);continue}
      if(['properties','$defs','dependentSchemas'].includes(k))
        copy[k]=Object.fromEntries(Object.entries(v as object).map(([name,child])=>[name,project(child)]))
      else if(['anyOf','allOf','oneOf','prefixItems'].includes(k))copy[k]=(v as any[]).map(project)
      else if(['items','if','then','else','not','additionalProperties','unevaluatedItems','unevaluatedProperties'].includes(k))copy[k]=project(v)
      else copy[k]=v
    }
    return copy
  }
  const format=delivery&&route.format==='json_schema'
    ? {type:'json_schema',json_schema:{name:delivery.name,strict:true,schema:project(delivery.schema)}}
    : {type:'json_object'}
  return {format,meta:{provider:route.provider,protocol:route.protocol,output_mode:format.type,
    contract_name:delivery?.name,contract_hash:delivery&&hash(JSON.stringify(delivery.schema)),local_keywords:[...skipped]}}
}

export class FormatError extends Problem {
  constructor(public shape:string,description:string,delivery?:Delivery){
    const keys=delivery?.schema?.required??[]
    super(422,'model_invalid_json',description+'。请返回单个 JSON 对象'+(keys.length?'，顶层必填 '+keys.join('、'):'')+'。不得将各字段拆成多个对象或放进顶层数组。','output')
  }
}
// Plain JSON mode has no schema channel. Keep the complete contract and a
// short structural example together even for repair-only requests.
export function compatiblePrompt(system:string,delivery:Delivery){
  const sample=(s:any,depth=0):any=>{
    if(s.const!==undefined)return s.const
    if(s.enum?.length)return s.enum[0]
    if(s.anyOf?.length)return sample(s.anyOf[0],depth)
    if(s.type==='object')return Object.fromEntries((depth>2?[]:s.required??[]).map(k=>[k,sample(s.properties[k],depth+1)]))
    if(s.type==='array')return s.minItems>0&&s.items&&depth<3?[sample(s.items,depth+1)]:[]
    if(s.type==='number'||s.type==='integer')return s.minimum??0
    if(s.type==='boolean')return false
    return s.type==='null'?null:'…'
  }
  const spec=JSON.stringify(delivery.schema)
  return system+(system.includes(spec)?'':'\n本次返回格式以此 JSON Schema 为准\n'+spec)+
    '\n仅示意 JSON 外层结构，嵌套字段和数组有省略。请按本次规范和真实输入填全，勿照抄示意值。\n'+JSON.stringify(sample(delivery.schema))
}
export function deliveryObject(content:any,delivery?:Delivery,finish?:string){
  const value=decodeObject(content,delivery,finish)
  const missing=delivery?.schema.required?.filter((k:string)=>!Object.hasOwn(value,k))
  if(missing?.length)throw new FormatError('missing:'+missing.join(','),'缺少顶层字段 '+missing.join('、'),delivery)
  return value
}
export function decodeObject(content:any,delivery?:Delivery,finish?:string):any{
  if(finish==='length'&&delivery)throw new FormatError('truncated','输出达到长度上限，压缩重复描述，保留必填字段和完整结尾',delivery)
  if(finish&&finish!=='stop'&&finish!=='length')throw new Problem(422,'provider_finish','模型未正常交付，请检查服务商结束原因','model')
  let value=content
  for(let depth=0;depth<8;depth++){
    if(Array.isArray(value)){
      if(value.length===1){value=value[0];continue}
      throw new FormatError('array['+value.length+']','收到顶层数组，共 '+value.length+' 项',delivery)
    }
    if(typeof value==='string'){
      const text=value.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/i,'')
      if(!text)throw new FormatError('empty','回复为空或只有空白字符',delivery)
      try{value=JSON.parse(text)}catch{
        throw new FormatError('unparseable','JSON 语法错误，请检查引号、逗号和括号闭合',delivery)
      }
      continue
    }
    if(value&&typeof value==='object')return value
    const actual=value===null?'null':typeof value
    throw new FormatError(actual,'回复类型为 '+actual+'，不是 JSON 对象'+(!delivery&&typeof value==='number'?'（实际返回：'+String(content).slice(0,24)+'）':''),delivery)
  }
  throw new FormatError('nested','回复包装层数过多',delivery)
}

// Content blocks are a transport wrapper only before JSON.parse. An array
// of business rows containing "text" must never be concatenated as JSON.
export function messageText(content:any){
  if(Array.isArray(content)&&content.length&&content.every(part=>typeof part?.text==='string'&&
      (!part.type||part.type==='text')&&Object.keys(part).every(k=>k==='type'||k==='text')))
    return content.map(part=>part.text).join('')
  return content
}
