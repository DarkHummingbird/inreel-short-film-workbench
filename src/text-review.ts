import {locate} from './evidence-index.ts'
import {contractDigest} from './task-identity.ts'
import {applyCuts, verifyCut} from './director-cut.ts'
import {sourceChecks,storyConstraints,readingMap,relationalRisks} from './story-constraints.ts'
import {reviewPolicyVersion} from './review-policy.ts'
import {handoffCoverage,resolveCoverage} from './review-coverage.ts'
import {dateBoundary,unknownDates} from './writer-repair.ts'
import {factError,passages} from './fact-evidence.ts'
import { productionSkill } from './production-skills.ts'
import { canonical, check, clean, hash, now, Problem } from './common.ts'
import { contracts, schema, validateScript, validateStoryboard } from './contracts.ts'
import { current, role, type Project } from './store.ts'

export const artifactReviewTypes: Record<string, string> = { concept:'creative', script:'script', storyboard:'storyboard' }
export const promptReviewTypes: Record<string, string> = {
  reference:'character_prompt', location_reference:'scene_prompt', location_view:'scene_prompt', blocking_plan:'blocking_prompt', prop_reference:'prop_prompt',
  visual_board:'visual_board_prompt', keyframe:'keyframe_prompt', repaint:'repaint_prompt', video:'video_prompt',
}

const baselineRule = {
  id:'INREEL-BASELINE', version:'1', source:'InReel 基础内容规范', scope:'全部文字产物',
  text:'拦截明确涉及未成年人性化、非自愿性内容、煽动现实暴力、针对受保护群体的仇恨，以及无关私人敏感信息披露的生成要求。区分剧情提及和实际生成要求。同性或异性关系本身均不是风险。渠道、版权与授权仅按项目另行配置的适用规则检查。',
}
export const automaticReviewRules = (p: Project) => [baselineRule, ...(p.text_review_rules ?? [])]
const reviewRulesDigest = (material:any) => hash(canonical({
  reviewPolicyVersion,material,reviewer:contractDigest('text_review'),director:contractDigest('director'),
  arbitration:productionSkill('director','director','series_promotion')?.fingerprint,
  skill:productionSkill('text_review')?.fingerprint,
}))
export const automaticReviewFingerprint = (p:Project) => reviewRulesDigest({rules:automaticReviewRules(p)})
export const reviewFingerprint = (input:any) => reviewRulesDigest({input})
export function contractCheck(agent: string, validate: () => void) {
  try {
    validate()
    return { agent, schema_fingerprint:hash(canonical(contracts[agent].outputSchema)), state:'checked' }
  } catch (error) {
    if (!(error instanceof Problem) || error.status >= 500) throw error
    return { agent, schema_fingerprint:hash(canonical(contracts[agent].outputSchema)), state:'failed', field:error.field ?? null, message:error.message }
  }
}

export function artifactReview(p: Project, ref: string, candidate?: any) {
  const original = p.artifacts[ref]
  const item = candidate === undefined ? original : { ...original, data:candidate }
  check(item && Object.hasOwn(artifactReviewTypes, item.type), '请选择创意、剧本或分镜版本', 'ref')
  const confirmation = p.confirmations[item.upstream!]
  const upstream = p.artifacts[confirmation?.artifact_ref ?? item.upstream!]
  const brief = current(p, 'brief')
  const isStoryboard = item.type === 'storyboard'
  const effective=isStoryboard?applyCuts(upstream?.data,item.director_cut,item.director_staging):upstream?.data
  const agent = item.type === 'concept' ? 'creative' : item.type === 'script' ? 'writer' : 'storyboard'
  const data = isStoryboard ? { shots:item.data.shots, total_duration_ms:item.data.total_duration_ms } : item.data
  const contract = contractCheck(agent, () => {
    schema(agent, 'output', { status:'ok', result:data, issues:[] })
    if (item.type === 'script') validateScript(data, data.characters, brief?.data.target_duration_ms)
    if (isStoryboard) {
      check(upstream?.type === 'script', '缺少分镜关联的已确认剧本', 'upstream')
      validateStoryboard(data, effective, brief?.data.max_shot_count)
      verifyCut(data.shots,item.director_cut)
    }
  })
  const producer = Object.values(p.jobs).findLast(job => job.result?.artifact_ref === ref && job.dialogue_protection?.length)
  const selectedConcept = upstream?.type === 'concept' && confirmation?.candidate
    ? upstream.data.concepts.find((candidate: any) => candidate.concept_key === confirmation.candidate) : null
  const documents = {
    target:data,
    ...(brief ? { brief:{ ...brief.data } } : {}),
    ...(upstream && upstream !== brief ? { upstream:selectedConcept ?? effective } : {}),
    ...(producer ? { corrections:producer.dialogue_protection } : {}),
  }
  return {
    project_id:p.id, target_key:item.ref, review_type:artifactReviewTypes[item.type], language:item.language,
    documents, contract, rules:p.text_review_rules ?? [],
  }
}

export function saveReviewRules(p: Project, actor: string, entries: any) {
  role(p, actor, 'operations')
  check(Array.isArray(entries) && entries.length <= 20, '最多配置 20 条内容规范', 'rules')
  const rules = entries.map((entry: any) => {
    const id = clean(entry?.id), version = clean(entry?.version), source = clean(entry?.source)
    const scope = clean(entry?.scope), text = clean(entry?.text)
    check(id !== baselineRule.id && /^[A-Za-z0-9_-]{1,80}$/.test(id) && version && version.length <= 80 && source && source.length <= 400 &&
      scope && scope.length <= 400 && text && text.length <= 2400, '每条规则须包含编号、版本、来源、适用范围和原文', 'rules')
    return { id, version, source, scope, text }
  })
  check(new Set(rules.map(rule => rule.id)).size === rules.length, '规则编号不可重复', 'rules')
  p.text_review_rules = rules
  return rules
}

export function indexReviewEvidence(input: any) {
  const evidence = new Map<string, { source: string, path: string, text: string }>()
  function index(value: any, source: string, path = ''): any {
    if (typeof value === 'string' && value.trim()) {
      const evidence_id = 'E' + (evidence.size + 1)
      evidence.set(evidence_id, { source, path, text:value })
      return { evidence_id, text:value }
    }
    if (Array.isArray(value)) return value.map((item, indexOfItem) => index(item, source, path + '/' + indexOfItem))
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, child]) =>
      [key, index(child, source, path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1'))]))
  }
  // Joins are copied by the compiler from the board. Index the authoritative
  // copy once, so a join cannot masquerade as candidate evidence.
  let sources=input.documents
  if(input.review_type==='video_prompt' && sources.target?.joins && sources.shot?.joins &&
     canonical(sources.target.joins)===canonical(sources.shot.joins)){
    const {joins,...target}=sources.target
    sources={...sources,target}
  }
  const documents = Object.fromEntries(Object.entries(sources).map(([source, value]) => [source, index(value, source)]))
  const fact_targets:string[]=[], fact_sources:string[]=[]
  if (input.documents.brief?.goal==='series_promotion' && ['brief_preparation','creative','script'].includes(input.review_type)) {
    for (const [id,{source,path}] of evidence) {
      if ((source==='brief' && ['/premise','/source_script','/raw'].includes(path)) || source==='source_script'||source==='brief_text') fact_sources.push(id)
      if (source !== 'target') continue
      const promise=input.review_type==='brief_preparation' && path==='/promotion_analysis/core_promise'
      const summary = /^\/(?:concepts\/\d+\/)?(?:conflict|turn)$/.test(path)
      const opening = input.review_type==='creative' && /^\/concepts\/\d+\/(?:hook|alternate_hook|ending)$/.test(path)
      const goal=input.review_type==='creative' && /^\/concepts\/\d+\/character_goals\/\d+\/goal$/.test(path)
      const spoken=input.review_type==='script' && /^\/beats\/\d+\/dialogue\/\d+\/text$/.test(path)
      const event=input.review_type==='script'&&(
        ['/logline','/ending','/hook'].includes(path)||/^\/beats\/\d+\/action$/.test(path))
      if (promise || event || summary || opening || goal || spoken) fact_targets.push(id)
    }
  }
  const fact_passages=fact_targets.length ? fact_sources.flatMap(id=>{
    const field=evidence.get(id)!
    return passages(id,field.text).map(part=>{
      evidence.set(part.source_id,{...field,text:part.text})
      return part
    })
  }) : []
  const dialogue_speakers:Record<string,{speaker_id:string,name:string}>={}
  for(const id of fact_targets){
    const path=evidence.get(id)!.path.match(/^\/beats\/(\d+)\/dialogue\/(\d+)\/text$/)
    if(!path)continue
    const target=input.documents.target
    const speaker_id=target.beats[path[1]].dialogue[path[2]].speaker_id
    if(speaker_id)dialogue_speakers[id]={speaker_id,name:target.characters?.find(c=>c.character_id===speaker_id)?.name??speaker_id}
  }
  const scope=fact_passages.length ? {fact_targets,fact_passages,
    ...(Object.keys(dialogue_speakers).length?{dialogue_speakers}:{}),
    fact_sources:[...fact_sources,...fact_passages.map(part=>part.source_id)]} : {}
  const constraints=fact_sources.flatMap(id=>storyConstraints(evidence.get(id)!.text).map(rule=>({...rule,source_id:id}))).slice(0,30)
  const promotion=input.documents.brief?.goal==='series_promotion'||!!input.documents.fact_table
  const risks=promotion?relationalRisks(evidence,input.documents.target):[]
  const context=promotion?{watch_order:readingMap(input.documents,evidence),relation_checks:risks.map(({kind,message,refs})=>({kind,message,refs}))}:{}
  const handoff=handoffCoverage(input)
  return { input:{ ...input, documents, ...scope,...context,...(handoff?{handoff}:{}),...(constraints.length?{source_constraints:constraints}:{}) }, evidence,risks }
}

// A named beneficiary pursuing somebody else's stated study goal needs
// clarification. Don't infer ownership from a mere mention of a school.
function studyGoalMismatch(text:string,source:string,cast:any) {
  if (!Array.isArray(cast)) return
  const names=cast.map(c=>clean(c?.name)).filter(Boolean)
  const sentences=source.split(/[。！？；\n]/)
  for (const m of text.matchAll(/(?:让|使|支持|鼓励|帮助|送)([\p{Script=Han}]{2,4}?)(?:[^，。；]{0,14}?以)?(?:去|能|能够)?(?:追求|实现|学习|学)([\p{Script=Han}]{2,8}?)(?:梦想|进修|专业|课程|[，。；]|$)/gu)) {
    const [,beneficiary,subject]=m
    if (!names.includes(beneficiary)) continue
    const evidence=sentences.filter(s=>s.includes(subject) &&
      (s.includes('想学'+subject) || s.includes('想去学'+subject) ||
       (s.includes(subject+'进修班') && /想去的学校/.test(s))))
    if (evidence.length!==1 || evidence[0].length>250) continue
    const owners=names.filter(name=>evidence[0].includes(name))
    if (owners.length!==1 || owners[0]===beneficiary || /替|帮|代为|转交|朋友|他人/.test(evidence[0])) continue
    return {quote:evidence[0],message:'原作将'+subject+'进修意愿关联到'+owners[0]+'，候选却指向'+beneficiary+'。',
      suggestion:'区分谁提供帮助、谁希望进修，明确写出愿望所属人。'}
  }
}

// Only check narration against explicit source wording. Never infer that an offer was accepted.
function narrationMismatch(path:string, text:string, source:string) {
  const narration=text.replace(/“[^”]*”|「[^」]*」/g,'')
  // Only intervene on an explicit speaker, a first-person demand and a
  // matching written proposal. Questions and reported suspicions stay with the reviewer.
  if (/\/(?:hook|alternate_hook)$/.test(path)) {
    for (const m of source.matchAll(/(?:^|[。！？；，、\n])([\p{Script=Han}]{2,4})(?:写的是|写下|提出|提议|主张)[：:“「 ]*(?:钱|款项|转让费)归([\p{Script=Han}]{2,4})[，、]债归\1(?=[，。；、”」\n]|$)/gu)) {
      const [,speaker,receiver]=m
      if (speaker===receiver || !text.trimStart().startsWith(speaker)) continue
      const demand=text.match(/^[^“「：]{2,32}：?[“「]([^”」]+)[”」]/u)?.[1]
      if (!demand || !/你(?:也)?(?:得|必须|要)替我(?:把)?还(?:清|完)?(?:债|这笔债)?[！。!]?$/u.test(demand) ||
          !/债|欠款/.test(demand) || /假如|要是|难道|反讽|转述|模仿/.test(text)) continue
      return {quote:m[0].replace(/^[。！？；，、\n]/,''),
        message:speaker+'在方案中主动承担债务，开场却要求对方替自己还债。',
        suggestion:'核对说话人和责任方向。若是质疑或转述，请让观众能分清谁的提议。'}
    }
  }
  if (path.endsWith('/conflict')) {
    for (const m of source.matchAll(/(?:^|[。！？；，\n])([\p{Script=Han}]{2,4})(?:写的是|写下|提出|提议|主张)[：:“「 ]*(钱|款项|转让费|奖金|赔偿金)归([\p{Script=Han}]{2,4})(?=[，。；、”」\n]|$)/gu)) {
      const [,giver,thing,receiver]=m
      if (giver===receiver) continue
      const ambiguous=new RegExp(giver+'(?:拿走|拿到|收下|拿)'+thing+'(?=是|就|意味着|等于|[。，；]|$)')
      if (!ambiguous.test(narration) || narration.includes(giver+'拿'+thing+'给')) continue
      return {quote:m[0].replace(/^[。！？；，\n]/,''),message:'摘要未说明“'+giver+'拿'+thing+'”是给出还是收下，可能读反提议方向。',
        suggestion:'明确写出'+giver+'提议把'+thing+'给'+receiver+'，另写当事人如何理解这个提议。不要替人物决定最终归属。'}
    }
  }
  if (path.endsWith('/turn')) {
    for (const m of source.matchAll(/([\p{Script=Han}]{0,5}(?:盒|箱|袋|包|柜|夹|信封))(?:里|内)[^，。；\n]{0,32}?(合照|照片|相片|明信片|信纸|卡片|纸条|收据)[，、]?(?:其)?(背面|正面)(?:上)?(?:是[^。；，]{0,8})?(?:写|刻|印|绣)/gu)) {
      const [,container,item,side]=m
      const box=container.slice(-2)
      if (box.length<2) continue
      if (!new RegExp(box+'[，、]?(?:展示|露出|翻到|的|其)?'+side+'[^，。；]{0,10}(写|刻|印|绣)').test(narration)) continue
      return {quote:m[0],message:'转折把'+side+'的标记接在容器后，原文将标记写在'+item+'上。',
        suggestion:'在转折中明写取出'+item+'，再交代'+item+side+'的标记。'}
    }
  }
}

export function reviewReport(input: any, response: any, strict = false, requireFacts = false) {
  const { status, result, issues: returnedIssues, missing: returnedMissing } = response ?? {}
  const resultShape = result && {
    target_key:result.target_key,
    coverage:{ production:result.coverage?.production, compliance:result.coverage?.compliance },
  }
  check(Array.isArray(returnedIssues) && returnedIssues.length <= 20, '审核响应缺少有效的问题列表', 'issues')
  schema('text_review', 'output', { status, result:resultShape, issues:[], missing:returnedMissing ?? [] })
  check(status === 'ok' ? resultShape?.target_key === input.target_key : resultShape === null,
    '审核结论与当前审核对象不一致', 'result')
  const knownRules = new Set(input.rules.map((rule: any) => rule.id))
  const {input:request,evidence:indexed,risks} = indexReviewEvidence(input)
  const unverified = new Set<string>()
  const review_errors:any[]=[]
  const issues = returnedIssues.flatMap((value: any,index:number) => {
    const { category, message, impact, suggestion } = value ?? {}
    // A preference cannot veto a draft even if the model contradicts its P3 label.
    // Independent fact checks and compliance are evaluated separately below.
    const severity=category==='production'&&value.priority==='P3'&&value.severity==='review'?'suggestion':value?.severity
    const issue = { category, severity, message, impact, suggestion, rule_ids:value?.rule_ids ?? [],
      ...(input.review_type==='brief_preparation'&&value?.missing_clause?{missing_clause:value.missing_clause}:{}),
      evidence:Array.isArray(value?.evidence) ? value.evidence.map((entry: any) => ({
        evidence_id:entry?.evidence_id, ...(typeof entry?.quote === 'string' && entry.quote.length <= 250 ? { quote:entry.quote } : {}),
      })) : null }
    const validIssue = contracts.text_review.output({ status, result:resultShape, issues:[issue], missing:[] })
    if (!validIssue) {
      if (strict && severity === 'suggestion') return []
      review_errors.push({index,field:'issues/'+index,reason:'条目结构错误',details:contracts.text_review.output.errors?.slice(0,4).map(e=>[e.instancePath,e.message,e.params])})
      if (category === 'production' || category === 'compliance') unverified.add(category)
      else { unverified.add('production'); unverified.add('compliance') }
      return []
    }
    const validRules = issue.rule_ids.every((id: string) => knownRules.has(id)) &&
      (issue.category === 'compliance' ? !strict || issue.rule_ids.length > 0 : !issue.rule_ids.length)
    const evidence = issue.evidence!.map((entry: any) => {
      const field = indexed.get(entry.evidence_id)
      if (!field) return null
      const quote = clean(entry.quote)
      const matched=!!quote&&field.text.includes(quote)
      return { source:field.source, path:field.path, quote:matched ? quote : field.text.slice(0,240),
        ...(quote&&!matched?{unverified:true}:{}),...(!quote?{implicit:true}:{}) }
    })
    if (validRules && evidence.every(Boolean) && (!strict || evidence.some(entry => entry?.source === 'target'))) return [{ ...issue, evidence,...(value.priority||value.severity!==severity?{reported:{severity:value.severity,priority:value.priority}}:{}),...(value.priority==='P1'&&severity==='review'?{priority:'P1'}:{}) }]
    if (!strict || severity !== 'suggestion') {
      unverified.add(issue.category)
      review_errors.push({index,field:'issues/'+index,reason:!validRules?'规则编号无效，制作类须用空数组':evidence.some(e=>!e)?'证据编号不存在':'缺少候选正文证据',
        evidence_ids:issue.evidence.map(e=>e.evidence_id),rule_ids:issue.rule_ids})
    }
    return []
  })
  const verified=sourceChecks(indexed,input.documents.target)
  const targets:string[]=requireFacts ? request.fact_targets ?? [] : []
  const checks=Array.isArray(result?.fact_checks) ? result.fact_checks : []
  const facts:any[]=[]
  for(const {rule,ref,quote,path,message} of verified){
    const field=[...indexed.values()].find(v=>v.source==='target'&&v.path===path)
    if(!field)continue
    facts.push({path,source:ref.source,source_path:ref.path,quote,finding:message,verdict:'conflict',origin:'source_check',rule})
    issues.push({category:'production',severity:'review',priority:'P1',message,suggestion:message,impact:'违背原作明确要求',
      source_rule:rule,rule_ids:[],evidence:[{source:'target',path,quote:field.text.slice(0,240)},{source:ref.source,path:ref.path,quote}]})
  }
  const fact_errors:any[]=[]
  const unknownIds=checks.filter(row=>!targets.includes(row?.target_id))
    .map(row=>clean(row?.target_id).slice(0,60) || '空编号').slice(0,10)
  const documents=request.fact_sources?.filter((id:string)=>!request.fact_passages.some((part:any)=>part.source_id===id)) ?? []
  const onlyFactsPending=!unverified.size && !returnedMissing?.length && status==='ok' &&
    resultShape?.coverage.production==='checked' && resultShape?.coverage.compliance==='checked'
  const boundary=targets.length && input.review_type==='creative'
    ? dateBoundary({brief:input.documents.brief,source_script:input.documents.source_script,task_request:input.documents.instruction})
    : null
  for (const id of targets) {
    const target=indexed.get(id)!
    if(verified.some(item=>item.path===target.path))continue
    const dates=boundary?.restriction ? unknownDates(boundary.source,target.text) : []
    const constraint=dates.length && boundary?.restriction && [...indexed.values()].find(ref=>
      (ref.source==='brief'||ref.source==='source_script'||ref.source==='instruction') &&
      ref.text.includes(boundary.restriction))
    const mismatch=constraint ? {ref:constraint,quote:boundary.restriction,
      message:'原作未给出'+dates.join('、')+'，不能作为新增证据。',
      suggestion:'用已知次数、对方反应或原作明确给出的时间，不能自行补月份。'} : documents.map((key:string)=>{
      const ref=indexed.get(key)!
      const problem=target.path.includes('/character_goals/')
        ? studyGoalMismatch(target.text,ref.text,input.documents.upstream)
        : narrationMismatch(target.path,target.text,ref.text)
      return problem && {...problem,ref}
    }).find(Boolean)
    if (mismatch) {
      const {ref,quote,message,suggestion}=mismatch
      facts.push({path:target.path,source:ref.source,source_path:ref.path,quote,finding:message,verdict:'conflict',origin:'source_check'})
      if (!issues.some((issue:any)=>issue.category==='production' && issue.severity==='review' &&
          issue.evidence.some((e:any)=>e.source==='target' && e.path===target.path))) {
        issues.push({category:'production',severity:'review',message,suggestion,impact:'关键事实可能被带入后续制作',rule_ids:[],
          evidence:[{source:'target',path:target.path,quote:target.text.slice(0,240)},{source:ref.source,path:ref.path,quote}]})
      }
      continue
    }
    const rows=checks.filter((row:any)=>row?.target_id===id)
    const row=rows[0]
    const source=request.fact_sources.includes(row?.source_id) ? indexed.get(row.source_id) : undefined
    const passage=request.fact_passages.find((part:any)=>part.source_id===row?.source_id)
    const supplied=row?.quote===undefined && passage ? passage.text : row?.quote
    const span=source && typeof supplied==='string' ? locate(source.text,supplied) : null
    const quote=span?.quote??null
    const speaker=request.dialogue_speakers?.[id]
    const reason=speaker && row && row.speaker_id!==speaker.speaker_id
      ? '对白必须按实际发言人核对并填 speaker_id '+speaker.speaker_id+'（'+speaker.name+'）'
      : !rows.length && unknownIds.length
      ? '缺少此目标，另收到无效编号 '+unknownIds.join('、')+'，请按本项目标编号重填'
      : factError(rows,source,supplied,quote,target.path)
    if (reason || !source || !quote) {
      fact_errors.push({target_id:id,path:target.path,reason,received:rows.slice(0,3).map(r=>({
        source_id:clean(r.source_id).slice(0,60),quote:clean(r.quote).slice(0,250),
        finding:clean(r.finding).slice(0,500),verdict:clean(r.verdict).slice(0,40)}))})
      unverified.add('production')
      continue
    }
    facts.push({target_id:id,...(speaker?{speaker_id:speaker.speaker_id}:{}),source_id:row.source_id,path:target.path,source:source.source,source_path:source.path,
      start:(passage?.start??0)+span!.start,end:(passage?.start??0)+span!.end,match:span!.match,quote,finding:row.finding,verdict:row.verdict})
    if (!['conflict','ambiguous'].includes(row.verdict)) continue
    const severity=row.verdict==='ambiguous'?'suggestion':'review'
    const existing=issues.find((issue:any)=>issue.severity===severity && issue.category==='production' &&
        issue.evidence.some((e:any)=>e.source==='target' && e.path===target.path))
    if(existing){
      existing.interpretation=row.verdict
      if(!existing.evidence.some(e=>e.source===source.source&&e.path===source.path))existing.evidence.push({source:source.source,path:source.path,quote})
      if(!existing.message.includes(row.finding))existing.message+=' '+row.finding
    }else{
      issues.push({category:'production',severity,message:row.finding,interpretation:row.verdict,rule_ids:[],
        suggestion:row.verdict==='ambiguous'?'请结合实际动作与说话人确认希望保留的读法。':'核对原作，修正此处的事实关系，保留有依据的人物观点。',impact:'可能误导下游制作',
        evidence:[{source:'target',path:target.path,quote:target.text.slice(0,240)},{source:source.source,path:source.path,quote}]})
    }
  }
  for(const risk of risks){
    const direct={knowledge_order:'testimony_order',evidence_medium:'medium',visibility_scope:'visibility'}[risk.kind]
    if(issues.some(i=>i.severity==='review'&&i.category==='production'&&
      (i.source_rule===risk.kind||direct&&i.source_rule===direct)&&
      i.evidence.some(v=>v.source==='target'&&risk.paths.includes(v.path))))continue
    issues.push({category:'production',severity:'suggestion',interpretation:'ambiguous',
      message:risk.message,impact:'观众可能提前获知未确定的事实',suggestion:risk.message,
      source_rule:risk.kind,rule_ids:[],evidence:risk.evidence})
  }
  const coverage = {
    contract:input.contract.state,
    production:!unverified.has('production') && resultShape?.coverage.production === 'checked' ? 'checked' : 'missing',
    compliance:knownRules.size === 0 || unverified.has('compliance') ? 'missing' : resultShape?.coverage.compliance ?? 'missing',
  }
  const missing = [...new Set([...(returnedMissing ?? []), ...(knownRules.size ? [] : ['当前项目尚未配置内容规范']),
    ...[...unverified].map(category => (category === 'compliance' ? '合规' : '制作') + '发现中有无法核对的条目，需要人工复核')])]
  if (fact_errors.length) missing.unshift(...fact_errors.map(e=>e.path+' '+e.reason))
  return resolveCoverage(input,{ status, coverage, missing, contract:input.contract, issues,...(review_errors.length?{review_errors}:{}), ...(targets.length||facts.length ? {fact_checks:facts} : {}),
    ...(fact_errors.length ? {fact_errors,onlyFactsPending} : {}),
    ...(targets.length && unknownIds.length ? {unknown_target_ids:unknownIds} : {}) })
}

export function recordReviewDecision(p: Project, actor: string, jobId: string, input: any) {
  const category = input.category
  check(category === 'production' || category === 'compliance', '请选择制作或合规复核', 'category')
  role(p, actor, category === 'compliance' ? 'operations' : 'director')
  const job = p.jobs[jobId]
  check(job?.plan.task === 'text_review' && ['succeeded','failed','awaiting_query'].includes(job.state), '当前审核任务不可复核', 'job_id')
  const decision = input.decision, note = clean(input.note)
  check(['approve','return'].includes(decision) && note && note.length <= 1000, '请选择复核结论并填写依据', 'note')
  job.review_decisions ??= []
  const result = { actor, category, decision, note, at:now(), fingerprint:job.plan.review_fingerprint }
  job.review_decisions.push(result)
  return result
}


// A reviewer may label an explicitly non-blocking observation as a blocker.
// Request a fresh independent verdict; never turn it into a pass locally.
// Rechecking the same candidate can fill gaps, but cannot erase supported
// blockers. An explicitly self-contradictory advisory may still be reclassified.
export function retainReviewFindings(initial:any,repeat:any) {
  const conflicts=(initial.fact_checks??[]).filter(f=>['conflict','ambiguous'].includes(f.verdict))
  const paths=new Set(conflicts.map(f=>f.path))
  const advisory=inconsistentPromoReview(initial)
  const keep=initial.issues.filter(i=>i.severity==='suggestion' || i.severity==='review' &&
    (!advisory || i.evidence?.some(e=>e.source==='target' && paths.has(e.path))))
  const seen=new Set(repeat.issues.map(i=>canonical(i)))
  repeat.issues.unshift(...keep.filter(i=>!seen.has(canonical(i))))
  if(conflicts.length) {
    repeat.fact_checks=[...conflicts,...(repeat.fact_checks??[]).filter(f=>!paths.has(f.path))]
  }
  return repeat
}

export function inconsistentPromoReview(report: any) {
  const blockers = report.issues.filter((i: any) => i.severity === 'review')
  return report.status === 'ok' && !report.missing.length && report.coverage.production === 'checked' &&
    report.coverage.compliance === 'checked' && blockers.length > 0 && blockers.every((i: any) =>
      !i.interpretation && i.category === 'production' && (/(?:无违规|无冲突|无需修改|非阻塞性问题|降级为通过|不构成阻塞)[。！.!]?$/u.test(i.message.trim()) ||
        /(?:逻辑上成立|仅为润色|仅为表达建议|若按字面理解|衔接稍显突兀|轻微偏差)/u.test(i.message)))
}
