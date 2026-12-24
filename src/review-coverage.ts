import {attribution} from './evidence-index.ts'
import {clean} from './common.ts'

// Shared by the outgoing fact table and the reviewer. A generated suggestion
// cannot become a requirement merely because a model mentioned it twice.
export function requiredFacts(brief:any,candidate:any){
  const texts=[brief.raw,brief.requirements,brief.source_script].filter(t=>typeof t==='string')
  const explicit=texts.flatMap(t=>(t.match(/[^。！？?\n]+[。！？?]*/gu)??[])
    .filter(s=>attribution(s).kind==='narration'&&/必须保留|不得新增|不得增加|严禁|以.{1,50}收尾/.test(s))
    .map(s=>s.trim().replace(/[。！]+$/,'')))
  const suggested=candidate?.normalized_brief?.must_keep
  const extracted=Array.isArray(suggested)?suggested.filter(item=>typeof item==='string'&&clean(item)&&explicit.includes(item)):[]
  return [...new Set<string>([...(brief.must_keep??[]),...extracted,...explicit])]
}

export function handoffCoverage(input:any){
  const d=input.documents
  if(input.review_type!=='brief_preparation'||d.brief?.goal!=='series_promotion')return
  const required=requiredFacts({...d.brief,raw:d.brief_text,source_script:d.source_script},d.target)
  return {destination:['creative','writer','storyboard'],fields:['brief.must_keep','fact_table.required'],required}
}

// Only resolve a redundant summary request. An issue against actual staging,
// a missing fact, an explicit requirement about the summary, or disputed
// evidence must still go through the usual checks.
export function resolveCoverage(input:any,report:any){
  const coverage=handoffCoverage(input)
  if(!coverage||report.status!=='ok'||report.missing?.length||report.review_errors?.length||report.fact_errors?.length||
    ['contract','production','compliance'].some(k=>report.coverage?.[k]!=='checked')||
    report.fact_checks?.some(f=>f.verdict==='conflict'))return report
  const d=input.documents,summary=d.target.normalized_brief?.premise
  const source=[d.brief_text,d.source_script,...(d.brief.must_keep??[])].filter(s=>typeof s==='string')
  if(typeof summary!=='string'||!summary.trim()||[...source,d.instruction].some(s=>/概述|剧情简介|梗概|premise/i.test(s))||
    /全(?:片|程|部镜头)|每(?:一)?(?:个)?镜头|禁止|不得|不允许|取消|删(?:去|除)|绝不/.test(summary))return report
  let changed=false
  const issues=report.issues.map(issue=>{
    if(issue.category!=='production'||issue.severity!=='review'||issue.priority==='P1'||issue.interpretation||
       issue.source_rule||issue.evidence?.some(e=>e.unverified)||issue.rule_ids?.length)return issue
    const proof=issue.evidence?.filter(e=>e.source==='target')??[]
    const premise=proof.find(e=>e.path==='/normalized_brief/premise')
    if(!premise?.quote||!summary.includes(premise.quote)||proof.some(e=>{
      if(!/^\/(?:normalized_brief\/(?:premise|must_keep\/\d+)|facts\/\d+\/text)$/.test(e.path))return true
      const value=e.path.slice(1).split('/').reduce((row,key)=>row?.[key],d.target)
      return !clean(e.quote)||typeof value!=='string'||!value.includes(e.quote)
    }))return issue
    // New reports can give the exact missing clause. Older reports have a
    // quoted clause next to the summary omission, as in the sixteenth trial.
    const omission=issue.message.match(/(?:premise|概述|梗概|剧情简介)[^。；！？]{0,20}(?:遗漏|漏写|缺失|未写|未承接|未提及|未包含|未体现|缺少)[^“「。；！？]{0,16}[“「]([^”」\n]{3,120})[”」]/i)
    const clause=issue.missing_clause??omission?.[1]
    if(typeof clause!=='string'||clause.trim().length<3||clause.length>120||summary.includes(clause)||
      (omission?omission[1]!==clause:!/(?:premise|概述|梗概|剧情简介).{0,20}(?:漏|缺|未)/i.test(issue.message))||
      /矛盾|相反|冲突|不符|否定|篡改|禁止|违背|写反|改成|改为|提前揭|泄露|反向|相悖|反而|抵触|颠倒|排除|明确要求.{0,8}(?:概述|premise|梗概)/i.test(issue.message))return issue
    const entry=proof.find(e=>{
      const m=e.path.match(/^\/normalized_brief\/must_keep\/(\d+)$/)
      const text=m&&d.target.normalized_brief.must_keep?.[m[1]]
      return typeof text==='string'&&e.quote&&text.includes(e.quote)&&e.quote.includes(clause)&&coverage.required.includes(text)&&
        !/(?:禁止|取消|不得|删去|不要|严禁|不需|不含|去掉)[^，。；]{0,36}$/.test(text.slice(0,text.indexOf(clause)))&&
        source.some(s=>s.includes(text))
    })
    if(!entry)return issue
    changed=true
    return {...issue,severity:'suggestion',resolution:'covered_in_handoff',original_message:issue.message,
      message:'已核实「'+clause+'」由必保清单传给创意、编剧和分镜。',suggestion:'剧情概述无须重复该项。'}
  })
  return changed?{...report,issues}:report
}
