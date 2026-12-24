import {hash,canonical} from './common.ts'
import type {Project} from './store.ts'

// Compare typography only. Preserve punctuation boundaries, numbers, word
// boundaries and question vs statement. Always return the exact source span.
const punctuation:Record<string,string>={'，':',','：':':','；':';','！':'!','？':'?','“':'"','”':'"','‘':"'",'’':"'",'（':'(','）':')'}
function normalized(text:string) {
  const offsets:number[]=[]
  let value=''
  for(let i=0;i<text.length;i++){
    if (/\s/.test(text[i])) {
      const start=i
      while(i+1<text.length && /\s/.test(text[i+1])) i++
      if (!/[a-z0-9]/i.test(text[start-1]??'') || !/[a-z0-9]/i.test(text[i+1]??'')) continue
      value+=' '
    } else value+=punctuation[text[i]]??text[i]
    offsets.push(i)
  }
  return {value,offsets}
}
function matchSpan(text:string,quote:string){
  if(typeof quote!=='string'||!quote.trim()||quote.length>250)return null
  const {value,offsets}=normalized(text),needle=normalized(quote).value
  if(!needle)return null
  let unique:null|{start:number,end:number,quote:string,match:string}=null
  for(let i=value.indexOf(needle);i>=0;i=value.indexOf(needle,i+1)){
    const last=i+needle.length-1
    if((/\d/.test(value[i])&&/\d[.,]?$/.test(value.slice(Math.max(0,i-2),i)))||
       (/\d/.test(value[last])&&/^[.,]?\d/.test(value.slice(last+1,last+3))))continue
    if(unique)return 'ambiguous' as const
    const start=offsets[i],end=offsets[last]+1
    const original=text.slice(start,end)
    unique={start,end,quote:original,match:original===quote?'exact':'typography'}
  }
  return unique&&unique.quote.length<=250?unique:null
}

export function locate(text:string,quote:string){
  const hit=matchSpan(text,quote)
  return hit==='ambiguous'?null:hit
}

export function attribution(sentence:string){
  const speaker=/^\s*(?:(?:改编|用户|项目|制作)?要求|必保|原文|约束)[：:]/.test(sentence)?null:sentence.match(/^\s*([\p{L}·]{1,12}?)(?:说|问|喊道)?[：:]/u)?.[1]??null
  const kind=/[？?]|是否|难道/.test(sentence)?'question':
    /如果|假如|倘若|要是|传闻|谣言|不属实|并非事实|是假的|未证实|误以为|以为|误会|误解|猜测|怀疑|可能|推测|据说|似乎|也许/.test(sentence)?'uncertain':
    speaker||/说[“「]|[“「].+[”」]/.test(sentence)?'speech':'narration'
  return {speaker,kind}
}
export function evidenceIndex(p:Project,brief:any,approved:Record<string,string>={},includeFragments=true){
  const data=brief.data,attachment=p.assets[data.source_ref]
  const fields=['raw','source_script','requirements','ending_constraint'].map(field=>({field,text:data[field]}))
  for(const [i,text] of (data.must_keep??[]).entries())fields.push({field:'must_keep/'+i,text})
  const sources=fields.filter(f=>typeof f.text==='string'&&f.text).map(({field,text})=>({
    field,text,ref:field==='source_script'&&data.source_ref||brief.ref,digest:hash(text)
  }))
  const fragments=!includeFragments?[]:sources.flatMap(({field,text,ref})=>Array.from((text as string).matchAll(/[^\r\n。！？?；]+[。！？?；]*/gu),m=>{
    const start=m.index!,quote=m[0]
    const info=attribution(quote)
    return {ref,field,paragraph:text.slice(0,start).split(/\r?\n/).length,start,end:start+quote.length,quote,...info,
      kind:field==='requirements'||field==='ending_constraint'||field.startsWith('must_keep/')?'requirement':info.kind}
  }))
  const decisions=Object.values(approved).map(ref=>{
    const record=p.confirmations[ref],item=p.artifacts[record?.artifact_ref]
    return {ref,artifact:record?.artifact_ref??null,actor:record?.actor??null,choice:record?.candidate??null,
      events:(item?.data?.beats??[]).map(b=>({id:b.beat_id,event:b.source_event??null,action:b.action,
        lines:(b.dialogue??[]).map(l=>({id:l.line_id,speaker:l.speaker_id,text:l.text}))})),
      staging:structuredClone(item?.director_staging??[])}
  })
  const metadata={version:1,project:p.id,brief:brief.ref,scope:'project',
    sources:sources.map(({text,...row})=>row),decisions,
    attachment:data.source_ref?{ref:data.source_ref,digest:attachment?.sha256??null,
      parsed:typeof attachment?.text==='string'?hash(attachment.text):null,consistent:attachment?.text===data.source_script}:null}
  return {...metadata,digest:hash(canonical(metadata)),sources,fragments}
}

// A selected quote can be part of a question or an attributed line. Check its
// surrounding sentence, even when the selection itself omits punctuation.
export function narrativeQuote(index:ReturnType<typeof evidenceIndex>,quote:string){
  return quoteEvidence(index,quote).quote
}
export function quoteEvidence(index:ReturnType<typeof evidenceIndex>,quote:string){
  const matches:any[]=[]
  // Compare only complete actor / predicate pairs. Never infer a positive fact
  // by dropping a modal, negative or attributive clause.
  const negative=/(?:没有|没|不曾|并非|未曾|从未|并未|绝非|否认|并无|未去|不去)/
  const core=(s:string)=>normalized(s).value.replace(/[。,.！!?，；;了]/gu,'')
  const assertion=core(quote)
  if(negative.test(assertion))return {quote:null,reason:'negated'}
  if(assertion.length>=2&&index.fragments.some(f=>['raw','source_script'].includes(f.field)&&
    negative.test(f.quote)&&core(f.quote.replace(negative,w=>w.endsWith('去')?'去':'')).includes(assertion)))
    return {quote:null,reason:'conflict'}
  for(const {field,text,ref,digest} of index.sources){
    if(!['raw','source_script'].includes(field))continue
    const hit=matchSpan(text,quote)
    if(!hit)continue
    if(hit==='ambiguous')return {quote:null,reason:'repeated'}
    const related=index.fragments.filter(f=>f.field===field&&f.start<hit.end&&f.end>hit.start)
    if(!related.length||related.some(f=>f.kind!=='narration'))return {quote:null,reason:'attributed'}
    const prefix=text.slice(related[0].start,hit.start)
    if(negative.test(text.slice(related[0].start,related.at(-1)!.end)))return {quote:null,reason:'negated'}
    if(/(?:没有|没|不曾|并非|未曾|从未|未|不|否认|并无|绝非|声称|宣称|说过|表示|告诉)[^，。；！？]*$/.test(prefix))
      return {quote:null,reason:'context'}
    matches.push({...hit,field,ref,digest})
  }
  return !matches.length?{quote:null,reason:'missing'}:new Set(matches.map(m=>m.digest)).size>1?
    {quote:null,reason:'multiple_sources'}:{quote:matches[0].quote,aliases:matches,reason:'verified'}
}
export function evidenceStamp(p:Project,plan:any){
  const ref=plan.context?.brief_draft??plan.context?.brief
  const brief=p.artifacts[ref]
  if(!brief||!['producer','creative','writer','storyboard','director','art','vfx','text_revision','text_review'].includes(plan.agent))return
  const approved=Object.fromEntries(Object.entries(plan.context).filter(([key])=>/^check[123]$/.test(key))) as Record<string,string>
  const index=evidenceIndex(p,brief,approved,false)
  return {version:index.version,brief:ref,approved,digest:index.digest,attachment:index.attachment}
}
