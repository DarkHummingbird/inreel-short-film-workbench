import {locate} from './evidence-index.ts'
// Keep the original document IDs. A numbered passage is an additional, bounded
// citation option, never a different source of truth.
export function passages(sourceId:string, text:string) {
  const parts:{source_id:string,text:string,start:number,end:number}[]=[]
  let cursor=0
  for (const line of text.split(/\r?\n/)) {
    let rest=line.trim()
    while (rest) {
      let end=rest.length
      if (end>250) {
        const boundary=rest.slice(0,250).search(/[。！？；][^。！？；]*$/u)
        end=boundary>=0 ? boundary+1 : 250
        if (/[\uD800-\uDBFF]/.test(rest[end-1])) end--
      }
      const fragment=rest.slice(0,end)
      const start=text.indexOf(fragment,cursor)
      cursor=start+fragment.length
      parts.push({source_id:sourceId+'P'+(parts.length+1),text:fragment,start,end:cursor})
      rest=rest.slice(end).trimStart()
    }
  }
  return parts
}

export function sourceQuote(text:string,quote:string) {
  return locate(text,quote)?.quote??null
}

export function factError(rows:any[], source:any, supplied:unknown, quote:string|null, path:string) {
  if (!rows.length) return '未找到该目标编号的核对记录'
  if (rows.length>1) return new Set(rows.map(r=>r.verdict)).size>1
    ? '同一目标的核对结论相互矛盾，需要复核'
    : '同一目标重复返回，请只给一项'
  const row=rows[0]
  if (!source) return '原作编号无效，请选用 fact_sources 中的编号'
  if (typeof supplied!=='string' || !supplied.trim()) return '引用整篇原作时缺少引文，请选用段落编号或提供原文'
  if (supplied.length>250) return '引文超过 250 字符，请缩短为连续原文'
  if (!quote) return '引文与所选原作不匹配或有多处命中，请补充段落编号或更长的原句'
  if (typeof row.finding!=='string' || !row.finding.trim()) return '缺少原作与候选的比对结论'
  if (row.finding.length>500) return '比对结论超过 500 字符'
  if (!['consistent','conflict','ambiguous'].includes(row.verdict)) return 'verdict 应为 consistent、conflict 或 ambiguous'
  if (path.includes('/character_goals/') && /^(?:未发现矛盾|无冲突|一致|符合原作|无误|通过|无问题|一致无误)[。！.]*$/.test(row.finding.trim()))
    return '逐人说明谁有何愿望、谁为谁采取行动，不得只写一致'
  if (/\/(?:hook|alternate_hook)$/.test(path) && /^(?:未发现矛盾|无冲突|一致|符合原作|无误|通过|无问题|一致无误)[。！.]*$/.test(row.finding.trim()))
    return '开场结论过于笼统，请写出人物、动作或误解归属'
}

// Built and consumed inside a single gate attempt. Only validated rows from
// that candidate are replayed, through the same validator as the new rows.
export function factSupplement(indexed:any, report:any) {
  if (!report.onlyFactsPending || !report.fact_errors?.length) return null
  const fact_repairs=report.fact_errors.map(({target_id,path,reason})=>({target_id,path,reason}))
  const saved=report.fact_checks.filter((f:any)=>f.target_id)
  const locked=new Map(saved.map((f:any)=>[f.target_id,f.verdict]))
  return {
    input:{...indexed,fact_targets:fact_repairs.map(f=>f.target_id),fact_repairs},
    merge(response:any) {
      if (response?.status!=='ok' || !response.result) return response
      const rows=response.result.fact_checks
      // Ignore redundant identical verdicts. Conflicting verdicts are left
      // as duplicates, which block delivery instead of overwriting evidence.
      const incoming=Array.isArray(rows) ? rows.filter(r=>!locked.has(r?.target_id) ||
        locked.get(r.target_id)!==r.verdict) : []
      return {...response,result:{...response.result,fact_checks:[...saved,...incoming]}}
    }
  }
}
