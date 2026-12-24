import {clean} from './common.ts'
import writer from '../contracts/agents/writer/output.schema.json' with {type:'json'}

const beat=writer.properties.result.anyOf[0].properties!.beats.items
export const beatFields=[...new Set([...beat.required,'sound','reveal','source_event','audience_arc'])]
export const arcFields=beat.properties.audience_arc.required
export const voiceFields=[...new Set([...beat.properties.dialogue.items.required,'audio_source'])]
export const beatGuide='每段逐项填写 '+beatFields.join('、')+'。budget_ms 仅为可选粗估，允许省略。audience_arc 含 '+arcFields.join('、')+'。对白每句含 '+voiceFields.join('、')+'，无对白给 []。'

export function promotionSchema(base:any,skill:string,input:any){
  const schema=structuredClone(base)
  const result=schema.properties.result.anyOf[0]
  if(skill==='promotion-producer')result.required.push('promotion_analysis')
  if(skill==='promotion-writer'){
    const row=result.properties.beats.items
    row.required=beatFields
    row.properties.dialogue.items.required=voiceFields
  }
  if(skill==='promotion-creative'){
    const list=result.properties.concepts
    list.minItems=list.maxItems=input.candidate_count
    list.items.required.push('alternate_hook','strategy')
    // There is exactly one opening. Ask only for what the viewer learns next.
    const strategy=list.items.properties.strategy
    strategy.required=strategy.required.map(k=>k==='reveal_order'?'after_hook':k)
    delete strategy.properties.reveal_order
    strategy.properties.after_hook={type:'array',minItems:1,items:{type:'string',pattern:'\\S'}}
    const ids=input.characters.map(c=>c.character_id)
    // One slot per actual role. The model writes goals, not foreign keys in rows.
    list.items.properties.character_goals={type:'object',additionalProperties:false,required:ids,
      properties:Object.fromEntries(ids.map(id=>[id,{type:'string',pattern:'\\S'}]))}
  }
  return schema
}

export function compileConcepts(candidate:any,characters:any[]){
  if(!Array.isArray(candidate?.result?.concepts))return candidate
  const next=structuredClone(candidate)
  const ids=characters.map(c=>c.character_id)
  for(const c of next.result.concepts){
    const later=c?.strategy?.after_hook
    if(Array.isArray(later)&&later.length&&later.every(v=>typeof v==='string'&&clean(v))&&
       !Object.hasOwn(c.strategy,'reveal_order')&&clean(c.hook)){
      c.strategy.reveal_order=[c.hook,...later].map((v,i)=>(i+1)+'. '+v.trim()).join('；')
      delete c.strategy.after_hook
    }
    const goals=c?.character_goals
    if(goals&&typeof goals==='object'&&!Array.isArray(goals)){
      const keys=[...new Set([...ids.filter(id=>Object.hasOwn(goals,id)),...Object.keys(goals)])]
      c.character_goals=keys.map(character_id=>({character_id,goal:goals[character_id]}))
    }
  }
  return next
}
export function castProblems(concepts:any[],characters:any[]){
  const roles=characters.map(c=>c.character_id)
  return concepts.flatMap((concept,i)=>{
    const rows=Array.isArray(concept?.character_goals)?concept.character_goals:[]
    const ids=rows.map(g=>g?.character_id)
    const missing=roles.filter(id=>!rows.some(r=>r?.character_id===id&&clean(r.goal)))
    const unknown=ids.filter(id=>!roles.includes(id))
    const duplicate=ids.filter((id,j)=>ids.indexOf(id)!==j)
    return missing.length||unknown.length||duplicate.length?[{rule:'cast_goals',field:'concepts/'+i+'/character_goals',
      actual:{missing,unknown,duplicate},expected:roles,repair:'保留正确目标，逐人填入非空目标，只保留清单中的角色，各一次。'}]:[]
  })
}

// AJV validates the persisted format. Surface independent fields in a single repair pass.
export function schemaProblems(validate:any,candidate:any){
  if(validate(candidate))return []
  return validate.errors.filter(e=>e.keyword!=='anyOf'&&!(e.params.type==='null'&&candidate.result))
    .map(e=>({rule:e.keyword,field:[e.instancePath.slice(1),e.params.missingProperty,e.params.additionalProperty].filter(Boolean).join('/'),
      expected:e.message,actual:e.params.missingProperty?'缺失':e.params.additionalProperty??'格式不符'}))
}
