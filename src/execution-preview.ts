import {canonical,hash} from './common.ts'
import type {Project} from './store.ts'
import {dashscopeConfig,providerConfigStatus,requestConfig,realEnabled} from './dashscope.ts'
import {modelPrices} from './model-router.ts'
import {catalogSnapshot} from './task-spec.ts'
import {automaticReviewFingerprint} from './text-review.ts'
import {modelStages,validateStages} from './model-capabilities.ts'

export const executionMode=()=>realEnabled()?'remote':'mock'

// Future creative drafts do not exist yet. Bind the routes and rules now,
// then validate each child against its own approved project inputs.
export function dispatchRoutes(p:Project,models:any,policy:string){
  const config=requestConfig(p.id,models)
  const choices={text:config.text}
  const pricing=taskPricing(p.id,config)
  const tasks=policy==='fixed'?['producer','creative']:['director','producer','creative']
  const stages=tasks.flatMap(task=>{
    const plan={task,agent:task,automatic_review_fingerprint:task!=='director'}
    const rows=modelStages(plan,config,choices,pricing)
    if(realEnabled())validateStages(plan,config,rows)
    return rows.map(s=>({...s,group:task}))
  })
  const rules=catalogSnapshot().filter(row=>tasks.includes(row.agent)||['director','text_review'].includes(row.agent))
  const key=hash(canonical([executionMode(),stages,policy,pricing,config.workspace,config.region,config.textThinking,config.textStream,
    automaticReviewFingerprint(p),rules]))
  return {key,stages}
}

export function taskPricing(projectId:string, config:ReturnType<typeof dashscopeConfig>) {
  const {pricing,models} = providerConfigStatus(projectId)
  pricing.by_model=modelPrices([config.text,config.reviewText,config.directorText,config.agentModels?.review_recheck,config.vision].filter(Boolean),models.text,pricing)
  if ([config.text,config.directorText,config.reviewText,config.agentModels?.review_recheck??models.text].some(model=>model!==models.text)) pricing.text_input_per_1k = pricing.text_output_per_1k = null
  if (config.image !== models.image || (config.resolution && config.resolution!=='720P')) pricing.image_each = null
  if (config.video !== models.video || (config.resolution && config.resolution!=='720P')) pricing.video_second = null
  return pricing
}

export function promptStages(p:Project){
  const config=requestConfig(p.id,undefined,'image','art')
  const pricing=taskPricing(p.id,config)
  const plan={task:'reference',agent:'art',prompt_only:true,automatic_review_fingerprint:true}
  const stages=modelStages(plan,config,{},pricing).map(s=>({...s,group:'art',conditional:true}))
  return {stages,key:hash(canonical([executionMode(),stages,pricing,config.workspace,config.region,config.textStream,config.textThinking,
    catalogSnapshot().find(c=>c.agent==='art'),automaticReviewFingerprint(p)]))}
}
