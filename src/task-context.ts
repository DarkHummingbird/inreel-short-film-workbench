import {canonical,check,clean,hash} from './common.ts'
import type {Artifact} from './store.ts'

// Local limits for a single scoped context, not a provider token estimate.
const excerptLimit=2400, scopedLimit=24000
export function projectConstraints(data:any) {
  const requirements=clean(data?.requirements)
  const ending=clean(data?.ending_constraint)
  const must_keep=[...new Set<string>((data?.must_keep??[]).map(clean).filter(Boolean))]
  return { ...(requirements?{requirements}:{}), ...(ending?{ending_constraint:ending}:{}),
    ...(must_keep.length?{must_keep}:{}) }
}

export function localContext(brief:Artifact) {
  const data=brief.data
  const constraints=projectConstraints(data)
  const entries=Object.entries(constraints)
  const mandatory=canonical(constraints).length
  const labels={requirements:'特殊要求',ending_constraint:'结尾要求',must_keep:'必须保留项'}
  check(mandatory<=scopedLimit,entries.map(([key])=>labels[key]).join('、')+
    '合计超出单次上下文，请精简或拆分后重试',entries[0]?.[0]??'requirements',422,'context_incomplete')
  const raw=clean(data.raw), attachment=clean(data.source_script)
  const texts=[...new Set([raw,attachment].filter(Boolean))]
  const original=texts.join('\n\n') || clean(data.premise)
  const limit=Math.min(excerptLimit,scopedLimit-mandatory)
  const excerpt=original.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'')
  const facts={
    premise:[excerpt,constraints.requirements && '【用户创作要求】\n'+constraints.requirements,
      constraints.ending_constraint && '【结尾要求】\n'+constraints.ending_constraint].filter(Boolean).join('\n\n'),
    must_keep:constraints.must_keep??[],
  }
  return {constraints,facts,manifest:{
    brief_ref:brief.ref,source_ref:data.source_ref??null,
    ids:entries.map(([key,value])=>brief.ref+'/'+key+'/'+hash(canonical(value)).slice(0,16)),
    original_length:raw.length+attachment.length, unique_length:original.length, excerpt_length:excerpt.length,
    ...(raw && raw===attachment ? {deduplicated:'source_script'}:{}),
    ...(excerpt.length<original.length ? {omitted:'仅节选背景，保留独立项目要求'}:{}),
  }}
}
