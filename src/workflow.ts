import {canReuse,canWear,boardStamps} from './source-rights.ts'
import {dependencies,event,register} from './dependency-model.ts'
import {frozen,basisFor,bindArtifact,choosePart,sourceValid,validBasis} from './producer-parts.ts'
import {adaptationConflict} from './story-constraints.ts'
import {cueOwners} from '../public/video-groups.js'
import {characterReferences,propReferenceId,shotAssets} from './shot-assets.ts'
export {propReferenceId} from './shot-assets.ts'
import {mediaDigest} from './task-identity.ts'
import {returnCuts,sceneContext} from './promo-continuity.ts'
import {checkStaging} from './director-staging.ts'
import {applyCuts, verifyCut} from './director-cut.ts'
import { active, current, ref, role, slot, type Artifact, type DeliveryReview, type Project } from './store.ts'
import { hash, array, canonical, check, clean, clone, conflict, fixture, id, integer, languages, langKey, now, object, storyThemes } from './common.ts'
import { shotIdPattern, schema, validateScript, validateStoryboard } from './contracts.ts'
import { sequelBindings, usableCharacterImage } from './episodes.ts'

export const checkpointTypes = ['', 'concept', 'script', 'storyboard', 'cut', 'language', 'delivery']
const checkpointNames = ['', '创意方向', '完整剧情剧本', '分镜脚本与镜头清单', '画面与接镜', '语言素材', '成片交付']
const prefix = (type: string, language?: string | null) => language ? langKey(language) + '_' + (type === 'language' ? 'lang' : type) : type
export const productionLanguages = (p: Project) => p.languages.length
  ? ['zh-CN', ...p.languages.filter(language=>language !== 'zh-CN')] : []
export const languageOf = (p: Project, value: string) => {
  check(productionLanguages(p).includes(value), '项目没有这个制作语种', 'language')
  return value
}
export function requireChineseMaster(p: Project, language: string | null) {
  if (!language || language === 'zh-CN') return null
  const master = active(p, 6, 'zh-CN')
  conflict(master, '请先完成中文母版成片验收，再制作其他语种')
  const approved=active(p,5,'zh-CN')
  const file=p.assets[master.file_ref]
  const delivery=p.artifacts[master.artifact_ref]
  conflict(master.upstream&&approved?.ref===master.upstream&&approved.delivery_manifest?.dependencies&&
    file?.kind==='delivery'&&file.language==='zh-CN'&&file.sha256&&file.sha256===master.delivery_review?.sha256&&
    delivery?.data.file_ref===master.file_ref&&canonical(delivery.data.file_evidence)===canonical(fileEvidence(p,master.file_ref))&&
    canonical(delivery.data.delivery_manifest)===canonical(approved.delivery_manifest),
    '中文母版的批准或文件依据不足，请重新验收')
  verifyLanguageApproval(p,'zh-CN',approved)
  return master
}
export function notify(p: Project, to: string, from: string, kind: string, ref: string | null, language: string | null = null, note = '') {
  p.notifications.push({ id: id(), to, from, kind, ref, language, note, at: now(), read_at: null, closed_at: null })
}
function close(p: Project, artifact: string) {
  for (const item of p.notifications) if (item.ref === artifact && !item.closed_at) item.closed_at = now()
}
function closeKind(p: Project, kind: string) {
  for (const item of p.notifications) if (item.kind === kind && !item.closed_at) item.closed_at = now()
}
export function invalidate(p: Project, start: number, onlyLang?: string) {
  for (let step = start; step <= 6; step++) {
    for (const lang of step <= 4 ? [null] : onlyLang ? [onlyLang] : productionLanguages(p)) {
      const item = current(p, checkpointTypes[step], lang)
      const prior=p.active[slot(String(step),lang)]
      if(prior&&p.dependencies)event(p,'system','invalidate',prior,{step,lang})
      if(step<=2&&p.dependencies){
        const pending=p.dependencies.pending[checkpointTypes[step]]
        if(pending&&p.artifacts[pending]?.status==='pending_review'){
          p.artifacts[pending].status='needs_recheck'
          close(p,pending)
        }
        delete p.dependencies.pending[checkpointTypes[step]]
      }
      delete p.active[slot(String(step), lang)]
      if (!item || (step === 6 && item.status === 'approved')) continue
      item.status = 'needs_recheck'
      close(p, item.ref)
    }
  }
}
function upstream(p: Project, step: number, language?: string | null) {
  return step === 1 ? current(p, 'brief')?.ref : active(p, step - 1, step === 6 ? language : null)?.ref
}
export function requireStep(p: Project, step: number, language?: string | null) {
  const value = active(p, step, language)
  conflict(value, '请先完成确认节点 ' + step + '：' + checkpointNames[step])
  return value
}
export function put(p: Project, actor: string, type: string, data: any, input: string | null, language: string | null = null,
  provenance?: {basis:Artifact['basis'],job?:any,parent?:Artifact,independent?:boolean}): Artifact {
  const key = slot(type, language)
  const previous = current(p, type, language)
  if(type==='storyboard'&&previous){
    if(previous.data.join_checks){
      check(data.join_checks===undefined||data.join_checks===true,'已启用接镜检查，不允许关闭','join_checks')
      data.join_checks=true
    }
    check(!previous.data.production||data.production,'不能移除逐镜检查','production')
  }
  if (previous?.status === 'pending_review'&&!['concept','script'].includes(type)) { previous.status = 'needs_recheck'; close(p, previous.ref) }
  const artifact: Artifact = { ref: ref(p, prefix(type, language)), type, language, status: 'draft', data, upstream: input, author: actor, at: now() }
  p.current[key] = artifact.ref
  p.artifacts[artifact.ref] = artifact
  const parent=provenance?.parent??(!provenance&&previous?.upstream===input&&['script','storyboard','language','cut'].includes(type)?previous:null)
  const basis=provenance ? provenance.basis : type==='concept'?basisFor(p,'creative'):parent?.basis??p.confirmations[input!]?.basis
  if(parent){
    artifact.parent_ref=parent.ref
    if(provenance?.independent)artifact.independent=true
    artifact.changed_fields=[...new Set([...Object.keys(parent.data),...Object.keys(data)])].filter(k=>
      canonical(parent.data[k]??null)!==canonical(data[k]??null))
  }
  bindArtifact(p,artifact,basis,provenance?.job)
  return artifact
}
export function addAsset(p: Project, actor: string, metadata: any, base = 'asset') {
  const key = ref(p, base)
  p.assets[key] = { ...metadata, ref: key, author: actor, at: now() }
  if(metadata.job_id)register(p,key,{sources:[metadata.job_id],candidate:true,file:fileEvidence(p,key)})
  return p.assets[key]
}
function langList(values: any) {
  const list = array(values, 'languages')
  check(list.every(lang => languages.includes(lang)) && new Set(list).size === list.length, '语种无效或重复', 'languages')
  return list
}
function brief(p: Project, body: any) {
  const raw = clean(body.raw)
  const source = body.source_ref ? p.assets[body.source_ref] : null
  check(!body.source_ref || source?.kind === 'script', '请选用本项目已解析的剧本文档', 'source_ref')
  const goal = clean(body.goal) || 'series_promotion'
  const target = Number(body.target_duration_ms || (goal === 'series_promotion' ? 90000 : 36000))
  const max_shot_count = body.max_shot_count ?? null
  check(['series_promotion', 'original_validation'].includes(goal) && integer(target, 1000) && target <= 180000, '创作目标或目标时长无效', 'brief')
  check(max_shot_count === null || integer(max_shot_count, 1), '镜头数上限须为大于 0 的整数，留空时自动拆镜', 'max_shot_count')
  const requirements=clean(body.requirements)
  const script=source?.text || clean(body.source_script)
  // Keep the attachment intact when the user adds a short note above it.
  const premise=[raw,script!==raw?script:null].filter(Boolean).join('\n\n')
  return { raw, ...(requirements?{requirements}:{}), source_ref: source?.ref ?? null, source_script: source?.text ?? clean(body.source_script) ?? null, goal,
    theme: storyThemes.includes(body.theme) ? body.theme : null, premise,
    audience: clean(body.audience) || null, hook: clean(body.hook) || null, ending_constraint: clean(body.ending_constraint) || null,
    must_keep: array(body.must_keep ?? [], 'must_keep').map(clean).filter(Boolean), target_duration_ms: target, aspect_ratio: '9:16',
    target_languages: langList(body.target_languages ?? (p.languages.length ? p.languages : ['zh-CN'])), max_shot_count,
    due: clean(body.due) || null,
  }
}
function characterCards(data: any) {
  const cards = array(data, 'characters')
  check(cards.length > 0 && new Set(cards.map(c => c?.character_id)).size === cards.length, '至少填写一张角色卡，每个角色标识须唯一', 'characters')
  for (const c of cards) check(c && /^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(c.character_id) && clean(c.name) && clean(c.description) && clean(c.goal), '请填写角色标识、名字、描述与动机', 'characters')
  return cards.map(({ character_id, name, description, goal }) => ({ character_id, name, description, goal }))
}
function usableShotReference(asset: any, kind: 'location'|'prop', current?: string|null) {
  if (asset?.kind !== 'image') return false
  if (asset.reuse) return asset.reuse.kind === kind
  if (asset.reference_kind) return asset.reference_kind === kind
  return Boolean(current && asset.ref === current && asset.source === 'upload')
}
// Compare the fields actually supplied to the shot. Display order alone is not a dependency.
export function shotInputChanges(p:Project,previousRef:string,boardRef:string,shotId:string,ignoreFrame=false,scene=true) {
  const before=p.artifacts[previousRef], after=p.artifacts[boardRef]
  const inputs=(board:any)=>{
    const data=board?.data
    const shot=data?.shots?.find((s:any)=>s.shot_id===shotId)
    if (!shot) return null
    const {order,...content}=shot
    return {
      approval:board.upstream,shot:content,
      ...(ignoreFrame?{}:{frame:data.keyframes?.[shotId]}),
      ...shotAssets(p,board,shot),cast:characterReferences(board,shot.character_ids),
      ...(scene?sceneContext(data.shots,shot):{return_cuts:returnCuts(data.shots,shot)}),
    }
  }
  const a=inputs(before),b=inputs(after)
  if (!a||!b) return ['missing_shot']
  return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(key=>canonical(a[key])!==canonical(b[key]))
}

export function sameShotInputs(p:Project,previousRef:string,boardRef:string,shotId:string,ignoreFrame=false) {
  return !shotInputChanges(p,previousRef,boardRef,shotId,ignoreFrame).length
}
export function sourceVideoPlan(p:Project,asset:any){
  const original=asset?.derived_from?p.assets[asset.derived_from]:asset
  return p.jobs[original?.job_id]?.plan
}

export function videoChanges(p:Project,asset:any,ref:string,boardRef:string,shotId:string) {
  const plan=sourceVideoPlan(p,asset)
  const changes=shotInputChanges(p,ref,boardRef,shotId,plan?.video_mode==='references',!!plan?.input?.scene_context)
  const original=asset.derived_from?p.assets[asset.derived_from]:asset
  const rules=p.jobs[original?.job_id]?.rule_manifest
  // A binding can change without a board edit (e.g. calibration revoked).
  // Compare the original production snapshot with today's resolved assets.
  if (plan?.task==='video' && plan.production) {
    const board=p.artifacts[boardRef]
    const shot=board?.data.shots?.find(s=>s.shot_id===shotId)
    if (shot) {
      const live=shotAssets(p,board,shot)
      if(live.wardrobe?.some(w=>!canWear(p,p.wardrobes?.[w.ref])))changes.push('wardrobe')
      for (const key of ['wardrobe','layout','prop_views','props','references']) {
        const fallback=key==='references'?{}:key==='layout'?null:[]
        if (!changes.includes(key) && canonical(plan.production[key]??fallback)!==canonical(live[key]??fallback)) changes.push(key)
      }
    }
  }
  if (plan && rules && rules.media!==mediaDigest(p,plan)) changes.push('media')
  return changes
}

function validMediaSource(p:Project,a:any){
  if(!a||!canReuse(p,a)||frozen(a.reuse?.generation?.release))return false
  const parent=a.derived_from?p.assets[a.derived_from]:a
  if(!parent)return false
  const job=p.jobs[parent.job_id]
  return !parent.job_id||!!job&&!frozen(job.release_id)&&(!job.state||job.state==='succeeded')
}
function checkFormalSource(p:Project,a:any,approval:any){
  check(validMediaSource(p,a),'视频来源已冻结或失效，请重新选择','video',409,'source_changed')
  if(sourceVideoPlan(p,a)?.purpose==='trial')
    check(approval&&a.promoted?.approval===approval.ref&&a.promoted.digest===a.sha256&&a.sha256,
      '试做镜头须在分镜确认后重新看片并转为正式候选','video',409,'trial_review')
}
export function fitsBoard(p:Project,asset:any,boardRef:string,shotId:string) {
  return asset?.kind==='video' && asset.shot_id===shotId && !videoChanges(p,asset,asset.board_ref,boardRef,shotId).length
}
export function reviewFitsBoard(p: Project, asset: any, boardRef: string, shotId: string) {
  const review = asset?.human_review
  if(review?.file&&canonical(review.file)!==canonical(fileEvidence(p,asset.ref)))return false
  if (review?.decision !== 'accept' || !fitsBoard(p, asset, boardRef, shotId)) return false
  if (review.board_ref === boardRef) return true
  if (videoChanges(p,asset,review.board_ref,boardRef,shotId).length) return false
  const boundaries = (ref: string) => {
    const shots = p.artifacts[ref].data.shots
    const index = shots.findIndex((shot: any) => shot.shot_id === shotId)
    const previous = shots[index - 1], next = shots[index + 1]
    return [previous?.shot_id, previous?.end_state, previous?.continuity, next?.shot_id, next?.start_state, next?.continuity]
  }
  return canonical(boundaries(review.board_ref)) === canonical(boundaries(boardRef))
}
const shotFields = ['purpose', 'scene', 'scene_group_id', 'framing', 'camera', 'start_state', 'action', 'end_state', 'continuity', 'duration_ms']
const keyframeFields = ['scene', 'framing', 'start_state', 'location', 'prop', 'wardrobe', 'layout']
const observationCategories = ['identity', 'wardrobe', 'action', 'continuity', 'prop', 'dialogue', 'emotion', 'other']
const stableSceneGroupId = (value: string) => {
  let digest = 2166136261
  for (const character of value) digest = Math.imul(digest ^ character.codePointAt(0)!, 16777619)
  return 'scene_' + (digest >>> 0).toString(36)
}
export const inferSceneGroupId = (shot: any) => clean(shot?.scene_group_id) ||
  stableSceneGroupId(clean(shot?.scene).split(/[·，,；;]/)[0].trim() || clean(shot?.shot_id))
const migrateSceneGroups = (content: any) => {
  content.shots = (content.shots ?? []).map((shot: any) => ({ ...shot, scene_group_id: inferSceneGroupId(shot) }))
  return content
}

function arrangeShots(p: Project, actor: string, body: any) {
  const board = current(p, 'storyboard')
  conflict(board && board.ref === body.board_ref && board.upstream === requireStep(p, 2).ref, '分镜已更新，请刷新后再编排')
  const script = applyCuts(p.artifacts[requireStep(p, 2).artifact_ref].data,board.director_cut,board.director_staging)
  const beats = new Map(script.beats.map((beat: any) => [beat.beat_id, beat]))
  const people = new Set(script.characters.map((person: any) => person.character_id))
  const input = array(body.shots, 'shots')
  check(input.length > 0 && input.length <= 100, '分镜至少保留一个镜头', 'shots')
  const ids = new Set<string>()
  const before = new Map<string, any>(board.data.shots.map((shot: any) => [shot.shot_id, shot]))
  const reserved = new Set(before.keys())
  let nextNumber = board.data.shots.reduce((max: number, shot: any) => {
    const value = /^S(\d+)$/.exec(shot.shot_id)
    return value ? Math.max(max, Number(value[1])) : max
  }, 0) + 1
  const allocate = () => {
    let value = 'S' + String(nextNumber++).padStart(2, '0')
    while (reserved.has(value)) value = 'S' + String(nextNumber++).padStart(2, '0')
    reserved.add(value)
    return value
  }
  const prepared = input.map((raw: any, index: number) => {
    const entry = object(raw, 'shots/' + index)
    let shotId = clean(entry.shot_id)
    if (!shotId) {
      shotId = allocate()
    }
    check(shotIdPattern.test(shotId) && !ids.has(shotId), '镜头编号无效或重复', 'shots/' + index + '/shot_id')
    ids.add(shotId)
    const beatIds = array(entry.beat_ids, 'beat_ids')
    const characterIds = array(entry.character_ids, 'character_ids')
    check(beatIds.length > 0 && new Set(beatIds).size === beatIds.length && beatIds.every((id: string) => beats.has(id)), '请为每个镜头选择至少一个有效剧本段落', shotId + '/beat_ids')
    check(new Set(characterIds).size === characterIds.length &&
      characterIds.every((id: string) => people.has(id)), '入画人物须来自剧本且不可重复', shotId + '/character_ids')
    const duration = entry.duration_ms
    check(integer(duration, 1), '镜头时长必须大于 0', shotId + '/duration_ms')
    const text = (key: string) => {
      const value = clean(entry[key])
      check(value && value.length <= 4000, '请填写完整的镜头内容', shotId + '/' + key)
      return value
    }
    const previousLines = new Set(before.get(shotId)?.dialogue.map((line: any) => line.line_id))
    const dialogue = beatIds.flatMap((id: string) => (beats.get(id) as any).dialogue).filter(line => previousLines.has(line.line_id))
    return {
      shot_id: shotId, order: index + 1, beat_ids: beatIds, purpose: text('purpose'),
      character_ids: characterIds, scene: text('scene'), scene_group_id: inferSceneGroupId(entry), framing: text('framing'), camera: text('camera'),
      start_state: text('start_state'), action: text('action'), end_state: text('end_state'),
      continuity: text('continuity'), duration_ms: duration, dialogue,
    }
  })
  const owners=cueOwners(prepared,beats)
  for(const shot of prepared)shot.dialogue=shot.beat_ids.flatMap(id=>beats.get(id).dialogue)
    .filter(l=>owners.get(l.line_id)?owners.get(l.line_id)===shot.shot_id:shot.dialogue.some(d=>d.line_id===l.line_id))
  const assignedLines = new Set(prepared.flatMap(shot => shot.dialogue.map(line => line.line_id)))
  for (const shot of prepared) {
    const keptLines = new Set(shot.dialogue.map(line => line.line_id))
    shot.dialogue = shot.beat_ids.flatMap((id: string) => (beats.get(id) as any).dialogue).filter(line => {
      if (keptLines.has(line.line_id)) return true
      if (assignedLines.has(line.line_id)) return false
      assignedLines.add(line.line_id)
      return true
    })
    const previous = before.get(shot.shot_id)
    if (previous && canonical([...previous.character_ids].sort()) === canonical([...shot.character_ids].sort())) {
      shot.character_ids = clone(previous.character_ids)
    }
  }
  const content = { total_duration_ms: prepared.reduce((sum, shot) => sum + shot.duration_ms, 0), shots: prepared }
  validateStoryboard(content, script, current(p, 'brief')?.data.max_shot_count)
  const after = new Map(prepared.map((shot: any) => [shot.shot_id, shot]))
  const added = prepared.filter(shot => !before.has(shot.shot_id)).map(shot => shot.shot_id)
  const deleted = board.data.shots.filter((shot: any) => !after.has(shot.shot_id)).map((shot: any) => shot.shot_id)
  const survivingBefore = board.data.shots.filter((shot: any) => after.has(shot.shot_id)).map((shot: any) => shot.shot_id)
  const survivingAfter = prepared.filter(shot => before.has(shot.shot_id)).map(shot => shot.shot_id)
  const reordered = canonical(survivingBefore) === canonical(survivingAfter) ? [] : survivingAfter
  const modified = prepared.filter(shot => {
    const previous = before.get(shot.shot_id)
    if (!previous) return false
    const { order: oldOrder, ...oldContent } = previous
    const { order: newOrder, ...newContent } = shot
    oldContent.character_ids = [...oldContent.character_ids].sort()
    newContent.character_ids = [...newContent.character_ids].sort()
    return canonical(oldContent) !== canonical(newContent)
  }).map(shot => shot.shot_id)
  const keyframesInvalidated = prepared.filter(shot => {
    const previous = before.get(shot.shot_id)
    if (!previous) return true
    if (canonical([...previous.character_ids].sort()) !== canonical([...shot.character_ids].sort())) return true
    return keyframeFields.some(field => Object.hasOwn(previous, field) && canonical(previous[field]) !== canonical(shot[field]))
  }).map(shot => shot.shot_id)
  const videosNeedRegeneration = [...new Set([...added, ...modified])]
  const neighbours = (shots: any[]) => new Set(shots.slice(0, -1).map((shot, index) => shot.shot_id + ':' + shots[index + 1].shot_id))
  const oldNeighbours = neighbours(board.data.shots)
  const newNeighbours = neighbours(prepared)
  const joinsChanged = [...new Set([...oldNeighbours, ...newNeighbours])].filter(pair => oldNeighbours.has(pair) !== newNeighbours.has(pair))
  check(added.length || deleted.length || reordered.length || modified.length, '分镜没有变化', 'shots')

  const keyframes = Object.fromEntries(Object.entries(board.data.keyframes ?? {})
    .filter(([shotId]) => after.has(shotId) && !keyframesInvalidated.includes(shotId)))
  let production = board.data.production
  if (production !== undefined) {
    production = Object.fromEntries(Object.entries(production).flatMap(([shotId, value]: [string, any]) => {
      const shot = after.get(shotId)
      if (!shot) return []
      check(!value?.prop_views?.some(v=>v.end_ms>shot.duration_ms),shotId+' 缩短后道具时段越界，请先调整道具时段','prop_views')
      if (!value?.wardrobe) return [[shotId, clone(value)]]
      const wardrobe = Object.fromEntries(Object.entries(value.wardrobe).filter(([person]) => shot.character_ids.includes(person)))
      const next = clone(value)
      if (Object.keys(wardrobe).length) next.wardrobe = wardrobe
      else delete next.wardrobe
      return [[shotId, next]]
    }))
  }
  const data = { ...clone(board.data), ...content, keyframes, ...(production === undefined ? {} : { production }) }
  const revision = apply(p, actor, 'artifact', { type: 'storyboard', data }) as Artifact
  revision.has_shot_rework = true
  revision.shot_structure_revision = {
    lineage:prepared.map(s=>({shot_id:s.shot_id,lines:s.dialogue.map(l=>l.line_id),
      parents:board.data.shots.filter(old=>old.shot_id===s.shot_id||
        old.dialogue.some(l=>s.dialogue.some(d=>d.line_id===l.line_id))||
        !before.has(s.shot_id)&&old.beat_ids.some(id=>s.beat_ids.includes(id))).map(old=>old.shot_id)})),
    previous_board_ref: board.ref, added, deleted, reordered, modified,
    keyframes_invalidated: keyframesInvalidated, videos_need_regeneration: videosNeedRegeneration, joins_changed: joinsChanged,
  }
  return revision
}

function editShot(p: Project, actor: string, body: any) {
  const board = current(p, 'storyboard')
  conflict(board && board.ref === body.board_ref && board.upstream === requireStep(p, 2).ref, '分镜已更新，请刷新后再修改镜头')
  const data = clone(board.data)
  const shot = data.shots.find((item: any) => item.shot_id === body.shot_id)
  check(shot, '镜头不存在', 'shot_id', 404)
  const changes: Record<string, { before: any, after: any }> = {}
  for (const [field, value] of Object.entries(object(body.changes, 'changes'))) {
    if (field === 'wardrobe') {
      data.production ??= {}
      const references = data.production[shot.shot_id] ??= {}
      const next = { ...references.wardrobe, ...object(value, 'wardrobe') }
      if (canonical(next) !== canonical(references.wardrobe ?? {})) {
        changes[field] = { before: references.wardrobe ?? {}, after: next }
        references.wardrobe = next
      }
      continue
    }
    if (field === 'location' || field === 'prop' || field === 'layout') {
      check(data.production && typeof value === 'string' && p.assets[value]?.kind === 'image', '请选择本项目的参考图', field)
      const references = data.production[shot.shot_id] ??= {}
      if (field === 'layout') {
        const asset=p.assets[value], group=inferSceneGroupId(shot)
        check(asset.reference_kind === 'layout' && (asset.scene_group_id ? asset.scene_group_id === group : asset.source_location === references.location) && asset.layout_spec?.confirmed, '请选择同一场景组的已确认俯视布局', 'layout')
      }
      else check(usableShotReference(p.assets[value], field, references[field]), '请选择该镜头对应类型的场景或道具图', field)
      if (references[field] !== value) {
        changes[field] = { before: references[field] ?? null, after: value }
        references[field] = value
      }
      continue
    }
    check(shotFields.includes(field), '此字段请在剧本或分镜中修改', field)
    const next = field === 'duration_ms' ? value : clean(value)
    check(field === 'duration_ms' ? integer(next, 1) : typeof next === 'string' && next.length > 0 && next.length <= 4000, '请填写有效的镜头内容', field)
    if (next !== shot[field]) {
      changes[field] = { before: shot[field], after: next }
      shot[field] = next
    }
  }
  check(Object.keys(changes).length > 0, '镜头内容没有变化', 'changes')
  check(!data.production?.[shot.shot_id]?.prop_views?.some(v=>v.end_ms>shot.duration_ms),'缩短后道具时段越界，请先调整道具时段','prop_views')
  const observationId = body.observation_id ?? null
  if (observationId !== null) {
    check(Object.values(p.assets).some(asset => asset.kind === 'video' && asset.shot_id === shot.shot_id &&
      asset.observations?.some((observation: any) => observation.id === observationId)), '问题标注不属于此镜头', 'observation_id')
  }
  if (keyframeFields.some(field => Object.hasOwn(changes, field))) delete data.keyframes[shot.shot_id]
  data.total_duration_ms = data.shots.reduce((total: number, item: any) => total + item.duration_ms, 0)
  const revision = apply(p, actor, 'artifact', { type: 'storyboard', data }) as Artifact
  revision.has_shot_rework = true
  revision.shot_revision = { shot_id: shot.shot_id, previous_board_ref: board.ref, changes, observation_id: observationId }
  return revision
}
export function cutFrom(p: Project, data: any) {
  const confirmed = requireStep(p, 3)
  const draft = current(p, 'storyboard')
  conflict(!draft?.has_shot_rework || draft.ref === confirmed.artifact_ref, '请先确认有镜头修改的新版分镜')
  const board = p.artifacts[confirmed.artifact_ref].data
  const order = array(data?.order ?? board.shots.map((shot: any) => shot.shot_id), 'order')
  check(order.length === board.shots.length && new Set(order).size === order.length, '画面顺序必须覆盖本版分镜', 'order')
  const overrides = object(data?.dialogue ?? {}, 'dialogue')
  const trims = object(data?.trims ?? {}, 'trims')
  let start = 0
  const cut = order.map(shotId => {
    const shot = board.shots.find((s: any) => s.shot_id === shotId)
    const video = p.assets[p.selected[shotId]]
    if(video)checkFormalSource(p,video,confirmed)
    check(shot && !video?.localized && fitsBoard(p, video, confirmed.artifact_ref, shotId) && integer(video.duration_ms, 1), shotId + ' 缺少本版分镜对应的可播放视频', shotId)
    const dialogue = shot.dialogue.map((line: any) => {
      const replacement = overrides[line.line_id]
      if (replacement === undefined) return line
      check(clean(replacement), '对白不能为空', shotId + '/' + line.line_id)
      return { ...line, text: clean(replacement) }
    })
    const trim = trims[shotId] ?? {}
    const in_ms = trim.in_ms ?? 0, out_ms = trim.out_ms ?? video.duration_ms
    check(integer(in_ms, 0) && integer(out_ms, in_ms + 1) && out_ms <= video.duration_ms, shotId + ' 入点或出点超出视频范围', shotId)
    const duration_ms = out_ms - in_ms
    const value = { shot_id: shotId, video_ref: video.ref, start_ms: start, duration_ms, dialogue,
      ...(in_ms || out_ms !== video.duration_ms ? { in_ms, out_ms } : {}) }
    start += duration_ms
    return value
  })
  return { cut, duration_ms: start }
}
export function validateLines(p: Project, language: string, cut: any[], lines: any[], requireAudio = true) {
  const source = cut.flatMap(shot => shot.dialogue.map((line: any) => ({ ...line, shot })))
  check(lines.length === source.length && new Set(lines.map(line => line.line_id)).size === lines.length, '对白清单必须覆盖确认的全部对白', 'lines')
  const audioModes = requireAudio ? deliveryAudio(p, language, cut, lines) : null
  for (const line of lines) {
    const original = source.find(item => item.line_id === line.line_id)
    const field = line.shot_id + '/' + line.line_id
    check(original && line.shot_id === original.shot.shot_id && line.speaker_id === original.speaker_id && line.source_text === original.text, '对白或说话人不属于确认的画面', field)
    check(clean(line.target_text) && (language !== 'zh-CN' || line.target_text === original.text), '请校对译文；中文配音沿用确认的源对白', field)
    check(line.subtitle_text === undefined || clean(line.subtitle_text), '字幕不能留空', field)
    if (!requireAudio) continue
    const { start_ms, duration_ms } = original.shot
    if (audioModes?.[line.shot_id] === 'native') {
      check(integer(line.subtitle_start_ms, start_ms) && integer(line.subtitle_end_ms, line.subtitle_start_ms + 1) && line.subtitle_end_ms <= start_ms + duration_ms, '字幕时间轴超出镜头', field)
      continue
    }
    const audio = p.assets[line.audio_ref]
    check((!audio?.line_id||audio.line_id===line.line_id)&&(!audio?.speaker_id||audio.speaker_id===line.speaker_id),'配音与说话人或行不符',field)
    check(audio?.kind === 'audio' && integer(audio.duration_ms, 1) && (!audio.language || audio.language === language) &&
      (!audio.text || audio.text === line.target_text) && (audio.source !== 'upload' || language === 'th'), '配音缺失或已与文本版本不一致', field)
    check(line.audio_duration_ms === audio.duration_ms && integer(line.audio_start_ms, start_ms) && line.audio_start_ms + audio.duration_ms <= start_ms + duration_ms, '配音超出镜头时长', field)
    check(integer(line.subtitle_start_ms, start_ms) && integer(line.subtitle_end_ms, line.subtitle_start_ms + 1) && line.subtitle_end_ms <= start_ms + duration_ms &&
      line.subtitle_start_ms <= line.audio_start_ms + 400 && line.subtitle_end_ms >= line.audio_start_ms + audio.duration_ms - 400, '字幕与配音时序不匹配', field)
  }
}
function deliveryAudio(p: Project, language: string, cut: any[], lines: any[]) {
  return Object.fromEntries(cut.map(shot => {
    const shotLines = lines.filter(line => line.shot_id === shot.shot_id)
    const video = p.assets[shot.video_ref]
    const native = video?.audio && video.language === language
    if (native && shotLines.every(line => !line.audio_ref)) return [shot.shot_id, 'native' as const]
    if (!shotLines.length) return [shot.shot_id, 'silence' as const]
    return [shot.shot_id, 'dub' as const]
  }))
}

function dialogueContent(lines: any[], text: 'text' | 'target_text') {
  return lines.map(line => ({ line_id: line.line_id, speaker_id: line.speaker_id, text: line[text] }))
    .sort((a, b) => a.line_id.localeCompare(b.line_id))
}

export function localizedDialogueMatches(p: Project, video: any, lines: any[], shotId: string) {
  // Older assets can use the immutable generation input as their provenance.
  const spoken = video?.spoken_dialogue ?? p.jobs[video?.job_id]?.plan?.input?.approved_shot?.dialogue
  const expected = dialogueContent(lines.filter(line => line.shot_id === shotId), 'target_text')
  return Array.isArray(spoken) && canonical(dialogueContent(spoken, 'text')) === canonical(expected)
}

export function languageCut(p: Project, language: string, cut: any[], lines: any[]) {
  if (language === 'zh-CN') return cut
  const selected = p.localized_selected?.[language] ?? {}
  const boardRef = active(p, 3)?.artifact_ref
  return cut.map((shot: any) => {
    const video = p.assets[selected[shot.shot_id]]
    check(video?.kind === 'video' && video.localized && video.language === language && video.shot_id === shot.shot_id,
      shot.shot_id + ' 尚未选用' + language + '专属视频', shot.shot_id)
    check(boardRef && fitsBoard(p, video, boardRef, shot.shot_id), shot.shot_id + ' 的' + language + '视频基于旧分镜，请重新生成', shot.shot_id)
    checkFormalSource(p,video,active(p,3))
    if(video.human_review||p.artifacts[boardRef]?.data.production)
      check(reviewFitsBoard(p,video,boardRef,shot.shot_id),shot.shot_id+' 文件或看片依据已变化，请重新看片','video',409,'review_changed')
    check(localizedDialogueMatches(p, video, lines, shot.shot_id), shot.shot_id + ' 的视频对白与校对稿不一致，请重新生成', shot.shot_id)
    check(integer(video.duration_ms, 1) && (shot.in_ms ?? 0) + shot.duration_ms <= video.duration_ms,
      shot.shot_id + ' 的语种视频短于当前剪辑区间，请更换镜头版本', shot.shot_id)
    return { ...shot, video_ref: video.ref }
  })
}

export function fileEvidence(p:Project,ref:string){
  const asset=p.assets[ref]
  return {ref,sha256:asset?.sha256??null,bytes:asset?.bytes??null,duration_ms:asset?.duration_ms??null,
    language:asset?.language??null,kind:asset?.kind??null,file:asset?.file?hash(asset.file):null}
}

export function buildDeliveryManifest(p: Project, item: Artifact, musicRef: string | null) {
  const language = item.language!
  const master=requireChineseMaster(p, language)
  const approved = requireStep(p, 4)
  const base = p.artifacts[approved.artifact_ref]
  conflict(item.upstream === approved.ref, '请先保存当前画面的语言稿')
  check(item.data.reviewed, '请先校对并保存该语种的文本', 'reviewed')
  const cut = languageCut(p, language, base.data.cut, item.data.lines)
  const lines = item.data.lines
  validateLines(p, language, cut, lines)
  const audio_modes = deliveryAudio(p, language, cut, lines)
  if (language === 'zh-CN') for (const shot of cut) {
    if (audio_modes[shot.shot_id] !== 'native') continue
    const video = p.assets[shot.video_ref]
    const source = video.spoken_dialogue ?? p.artifacts[video.board_ref]?.data.shots.find((entry: any) => entry.shot_id === shot.shot_id)?.dialogue
    if (source) check(canonical(dialogueContent(source, 'text')) === canonical(dialogueContent(shot.dialogue, 'text')),
      shot.shot_id + ' 的原生台词与剪辑对白不一致，请更换视频、补录或只修改字幕', shot.shot_id)
  }
  const music = musicRef ? p.assets[musicRef] : null
  check(!musicRef || (music?.kind === 'audio' && (music.purpose === 'music' || music.ref.startsWith('bgm@'))),
    '请选择本项目的背景音乐', 'music_ref')
  return clone({
    dependencies:{version:2,language,cut_approval:approved.ref,
      renderer:{version:'ffmpeg-v1',fps:24,dimensions:cut.some(s=>p.assets[s.video_ref]?.source==='dashscope')?[720,1280]:[360,640]},
      windows:cut.map(s=>[s.shot_id,s.in_ms??0,s.duration_ms,s.start_ms]),
      voices:lines.map(l=>[l.line_id,l.voice??p.assets[l.audio_ref]?.voice??null,l.audio_start_ms??null,l.audio_duration_ms??null]),
      master:master?{approval:master.ref,file:master.file_ref?fileEvidence(p,master.file_ref):null}:null,
      pictures:cut.map(shot=>({shot:shot.shot_id,...fileEvidence(p,shot.video_ref)})),
      dialogue:hash(canonical(lines.map(l=>[l.shot_id,l.line_id,l.speaker_id,l.source_text,l.target_text]))),
      subtitles:hash(canonical(lines.map(l=>[l.line_id,l.subtitle_text??l.target_text,l.subtitle_start_ms,l.subtitle_end_ms]))),
      audio:lines.filter(l=>l.audio_ref).map(l=>({line:l.line_id,...fileEvidence(p,l.audio_ref)})),
      music:music?fileEvidence(p,music.ref):null},
    cut_ref: base.ref, language_assets_ref: item.ref, target_language: language,
    cut, lines, audio_modes, music: music ? { asset_ref: music.ref, duration_ms: music.duration_ms } : null,
  })
}
export type DeliveryManifest = ReturnType<typeof buildDeliveryManifest>

export function verifyDownload(p:Project,account:string,item:Artifact){
  role(p,account,'operations')
  const approval=Object.values(p.confirmations).find(c=>c.step===6&&c.artifact_ref===item.ref)
  const prev=p.confirmations[item.upstream!],file=fileEvidence(p,item.data.file_ref)
  check(!p.delivery_revocations?.[item.ref],'此文件的交付授权已撤回','delivery',403,'delivery_revoked')
  const permission=p.delivery_grants?.[item.ref]
  const permitted=approval?.delivery_allowed===true||permission&&permission.approval===approval?.ref&&permission.digest===file.sha256
  const originalBrief=p.artifacts[approval?.basis?.brief]
  const legacyRight=approval?.delivery_allowed===undefined&&originalBrief?.type==='brief'&&originalBrief.data.target_languages?.includes(item.language)
  check(permitted||legacyRight,'内部母版不可下载','language',403,'internal_master')
  check(item.status==='approved'&&approval&&approval.language===item.language&&approval.upstream===prev?.ref&&
    prev?.step===5&&prev.language===item.language&&prev.delivery_manifest?.dependencies&&
    item.data.language_confirmation_ref===prev.ref&&canonical(prev.delivery_manifest)===canonical(item.data.delivery_manifest)&&
    approval.delivery_review?.decision==='approve'&&approval.actor===approval.delivery_review.actor&&
    approval.file_ref===file.ref&&approval.delivery_review.file_ref===file.ref&&file.sha256&&file.kind==='delivery'&&
    file.language===item.language&&file.sha256===approval.delivery_review.sha256&&canonical(file)===canonical(item.data.file_evidence),
    '验收依据、合成清单或文件已变化','delivery',409,'delivery_changed')
  const chain=prev.delivery_manifest.dependencies
  const cut=p.confirmations[chain.cut_approval]
  check(cut&&cut.ref===prev.upstream&&p.artifacts[cut.artifact_ref]?.ref===prev.delivery_manifest.cut_ref,
    '缺少对应的画面批准记录，请核对历史版本','delivery',409,'delivery_changed')
  if(cut.upstream)check(p.confirmations[cut.upstream]?.step===3,'分镜批准链缺失','delivery',409,'delivery_changed')
  if(chain.master)check(p.confirmations[chain.master.approval]?.file_ref===chain.master.file?.ref,'中文母版依据缺失','delivery',409,'delivery_changed')
  return {historical:active(p,6,item.language)?.ref!==approval.ref,file}
}
export function verifyLanguageApproval(p:Project,language:string,approval:any){
  const item=current(p,'language',language)
  const snapshot=approval?.delivery_manifest
  conflict(snapshot?.dependencies&&item&&approval.artifact_ref===item.ref&&approval.language===language&&
    approval.preview_ref===item.data.preview_ref&&approval.preview_file?.sha256&&
    canonical(approval.preview_file)===canonical(fileEvidence(p,approval.preview_ref))&&
    canonical(snapshot)===canonical(buildDeliveryManifest(p,item,snapshot.music?.asset_ref??null)),
    '语言、画面、音轨、字幕或同步预览已变化，请重新确认该语种')
}

function resetLanguageSelection(p: Project, actor: string, item: Artifact) {
  const language = item.language!
  const wasDraft = item.status === 'draft'
  invalidate(p, 5, language)
  if (!wasDraft) {
    put(p, actor, 'language', { lines: clone(item.data.lines), reviewed: item.data.reviewed }, item.upstream, language)
    return
  }
  delete item.data.preview_ref
  delete item.data.preview_manifest
  delete item.data.preview_file
  delete item.data.preview_job_id
  item.status = 'draft'
}
function reviewDelivery(p: Project, item: Artifact, actor: string, body: any): DeliveryReview {
  const fileRef = item.data.file_ref
  const file = p.assets[fileRef]
  conflict(body.file_ref === fileRef, '待验收的成片文件已变化，请刷新后重新看片')
  check(file?.kind === 'delivery' && item.data.language_confirmation_ref === item.upstream, '缺少有效合成文件', 'delivery')
  const note = clean(body.note)
  check(note.length <= 2000, '审核意见不能超过 2000 字', 'note')
  if (body.decision === 'approve') check(body.content_checked === true, '请先看片并确认内容可交付', 'content_checked')
  else check(note, '退回须填写意见', 'note')
  let range = null
  if (body.decision === 'return' && (body.start_ms != null || body.end_ms != null)) {
    const { start_ms, end_ms } = body
    check(integer(start_ms, 0) && integer(end_ms, start_ms + 1) && end_ms <= file.duration_ms,
      '问题时间段必须在成片时长内', 'range')
    range = { start_ms, end_ms }
  }
  return { decision: body.decision, file_ref: fileRef, sha256: file.sha256 ?? null, actor, at: now(), note, range }
}
export function apply(p: Project, actor: string, action: string, body: any) {
  const actorRole = role(p, actor)
  if (action === 'brief.save' || action === 'brief.submit') {
    role(p, actor, 'operations')
    const next = brief(p, body.data ?? p.brief)
    if (action === 'brief.save') { p.brief = next; return put(p, actor, 'brief_draft', next, null) }
    const clash=adaptationConflict(next)
    if(clash)check(false,'请运营核对必保项「'+clash.original+'」和改编要求「'+clash.instruction+'」，修改冲突内容后重新提交','requirements',409,'constraint_conflict')
    check(next.premise, '请填写想法或上传可读剧本', 'brief')
    if (!next.theme) {
      check(!(body.data ?? p.brief).theme, '请选择有效的人物结构', 'theme')
      next.theme = 'AUTO'
    }
    check(next.target_languages.length > 0, '请至少选择一种交付语种', 'target_languages')
    const previous = current(p, 'brief')
    if (previous) {
      const previousData = { ...previous.data, max_shot_count: previous.data.max_shot_count ?? null }
      delete previousData.planned_shot_count
      if (canonical(previousData) === canonical(next)) {
        if(body.replace_delivery_scope===true&&canonical(p.languages)!==canonical(next.target_languages)){
          event(p,actor,'delivery.scope',previous.ref,{before:p.languages,after:next.target_languages})
          p.languages=[...next.target_languages]
        }
        return previous
      }
    }
    invalidate(p, 1)
    closeKind(p, 'brief_submitted')
    p.brief = next
    p.languages = [...new Set(next.target_languages)]
    const submitted = put(p, actor, 'brief', next, null)
    submitted.status = 'approved'
    if (p.episode) put(p, actor, 'characters', clone(current(p, 'characters')?.data ?? p.episode.characters), submitted.ref)
    notify(p, p.members.director, actor, 'brief_submitted', submitted.ref)
    return submitted
  }
  if(action==='delivery.grant'||action==='delivery.revoke'){
    role(p,actor,'operations')
    const item=p.artifacts[body.ref],approval=Object.values(p.confirmations).find(c=>c.step===6&&c.artifact_ref===item?.ref)
    const revoked=p.delivery_revocations?.[body.ref]
    check(item?.type==='delivery'&&approval&&body.file_ref===approval.file_ref&&approval.delivery_review?.sha256,
      '请核对已验收的文件及语种','delivery',409)
    const grant={approval:approval.ref,digest:approval.delivery_review.sha256,actor,at:now()}
    if(action==='delivery.revoke'){
      verifyDownload(p,actor,item)
      p.delivery_revocations={...p.delivery_revocations,[item.ref]:grant}
      delete p.delivery_grants?.[item.ref]
      event(p,actor,action,item.ref,grant)
      return grant
    }
    check(p.languages.includes(item.language!)&&(revoked?revoked.approval===approval.ref&&revoked.digest===grant.digest:
      item.language==='zh-CN'&&active(p,6,'zh-CN')?.ref===approval.ref&&approval.delivery_allowed!==true),
      '请核对当前交付范围与原文件','delivery',409)
    const grants={...p.delivery_grants,[item.ref]:grant},revocations={...p.delivery_revocations}
    delete revocations[item.ref]
    verifyDownload({...p,delivery_grants:grants,delivery_revocations:revocations},actor,item)
    p.delivery_revocations=revocations
    p.delivery_grants=grants
    event(p,actor,'delivery.grant',item.ref,grant)
    return grant
  }
  if (action === 'languages') {
    role(p, actor, 'operations')
    conflict(current(p, 'brief'), '请先提交 Brief，再追加语种')
    const list = langList(body.languages)
    check(list.length > 0, '请选择要追加的语种', 'languages')
    const added=list.filter(l=>!p.languages.includes(l))
    if(added.length)event(p,actor,'delivery.append',p.current.brief,{added})
    p.languages = [...new Set([...p.languages, ...list])]
    if (p.languages.length) closeKind(p, 'select_languages')
    return p.languages
  }
  if (action === 'read') {
    const item = p.notifications.find(item => item.id === body.id && item.to === actor)
    check(item, '通知不存在', 'id', 404)
    item.read_at ??= now()
    return item
  }
  if (action === 'join.review') {
    role(p, actor, 'director')
    const board = p.artifacts[requireStep(p, 3).artifact_ref]
    const cut = current(p, 'cut')
    conflict(cut?.status === 'draft' && cut.ref === body.cut_ref && cut.upstream === active(p, 3)?.ref, '请先保存当前画面基准')
    const index = cut.data.cut.findIndex((shot: any) => shot.shot_id === body.shot_id)
    const left = cut.data.cut[index], right = cut.data.cut[index + 1]
    check(left && right && right.shot_id === body.next_shot_id, '请选择相邻镜头', 'shot_id')
    conflict(left.video_ref === body.left_ref && right.video_ref === body.right_ref &&
      body.left_out_ms === (left.out_ms ?? p.assets[left.video_ref].duration_ms) &&
      body.right_in_ms === (right.in_ms ?? 0), '镜头版本或切点已变化，请刷新')
    check(['accept', 'reject'].includes(body.decision) && clean(body.note), '请填写接镜结论', 'note')
    const review = {files:[fileEvidence(p,left.video_ref),fileEvidence(p,right.video_ref)],left_id: left.shot_id, right_id: right.shot_id, left_ref: left.video_ref, right_ref: right.video_ref,
      left_out_ms: body.left_out_ms, right_in_ms: body.right_in_ms, decision: body.decision, note: clean(body.note),
      board_ref: board.ref, actor, at: now() }
    event(p,actor,'join.review',cut.ref,review)
    p.join_reviews ??= {}
    p.join_reviews[left.shot_id + ':' + right.shot_id] = review
    return review
  }
  if (action === 'feedback') {
    check(actorRole === 'operations' || actorRole === 'owner', '只有运营或负责人可以提交反馈', undefined, 403, 'forbidden')
    const note = clean(body.note)
    const ref = clean(body.ref)
    check(note, '请填写反馈意见', 'note')
    check(!ref || Object.hasOwn(p.artifacts,ref) || (Object.hasOwn(p.assets,ref) && p.assets[ref].kind === 'image'),
      '请选择本项目的有效版本或图片', 'ref')
    const item = { actor, role: actorRole, note, ref: ref || null, at: now() }
    p.feedback.push(item)
    notify(p, p.members.director, actor, actorRole === 'operations' ? 'operations_feedback' : 'owner_feedback', item.ref, null, note)
    if (actorRole === 'owner' && p.members.operations !== p.members.director) notify(p, p.members.operations, actor, 'owner_feedback', item.ref, null, note)
    return item
  }
  if(action==='concept.rebind'){
    role(p,actor,'director')
    const item=p.artifacts[body.ref],cards=current(p,'characters'),brief=p.current.brief
    conflict(item?.type==='concept'&&item.upstream===brief&&!item.basis?.cast&&
      (item.ref===current(p,'concept')?.ref||item.ref===active(p,1)?.artifact_ref)&&
      !p.dependencies?.pending?.concept&&cards&&cards.ref===body.cast&&cards.upstream===brief&&body.confirmed===true,
      '请核对旧创意、当前需求和角色版本，先处理待审稿')
    schema('creative','output',{status:'ok',result:item.data,issues:[]})
    check(item.data.concepts.every(c=>c.character_goals.length===cards.data.length&&
      cards.data.every(x=>c.character_goals.some(g=>g.character_id===x.character_id))),'角色编号不一致，请重新准备创意','characters')
    const basis={brief,...item.basis,cast:cards.ref,roles:[...new Set([...item.basis?.roles??[],...cards.basis?.roles??[]])]}
    conflict(validBasis(p,basis),'来源已失效，请重新准备创意')
    const copy=put(p,actor,'concept',clone(item.data),brief,null,{parent:item,basis})
    event(p,actor,'concept.rebind',copy.ref,{parent:item.ref,cast:cards.ref})
    return copy
  }
  if (action === 'restore') {
    role(p, actor, 'director')
    const source = p.artifacts[body.ref]
    check(source, '历史版本不存在', 'ref', 404)
    check(['concept','script','storyboard','cut','language','delivery'].includes(source.type), '这个版本暂不支持恢复', 'ref')
    check(current(p, source.type, source.language)?.ref !== source.ref, '这已经是当前版本', 'ref')
    conflict(validBasis(p,source.basis),'旧稿依据已冻结或失效，请复核来源后重新准备')
    const provenance={basis:source.basis,parent:source}
    if (source.type === 'concept') {
      const brief = current(p, 'brief')
      check(brief?.ref === source.upstream, '旧创意基于已变化的需求，请重新生成', 'ref')
      schema('creative', 'output', { status:'ok', result:source.data, issues:[] })
      if (active(p, 1)) invalidate(p, 1)
      conflict(validBasis(p,source.basis)&&source.basis?.cast,'缺少有效创意依据，请重新选择')
      const restored=put(p,actor,'concept',clone(source.data),brief!.ref,null,provenance)
      return restored
    }
    if (source.type === 'script') {
      const first = requireStep(p, 1)
      check(first.ref === source.upstream, '旧剧本基于已变化的创意，请重新生成', 'ref')
      validateScript(source.data)
      if (active(p, 2)) invalidate(p, 2)
      return put(p, actor, 'script', clone(source.data), first.ref,null,provenance)
    }
    if (source.type === 'storyboard') {
      const script = requireStep(p, 2)
      check(script.ref === source.upstream, '旧分镜基于已变化的剧本，请重新生成', 'ref')
      const { keyframes = {}, references = {}, production, join_checks, ...content } = clone(source.data)
      migrateSceneGroups(content)
      schema('storyboard', 'output', { status:'ok', result:content, issues:[] })
      validateStoryboard(content, applyCuts(p.artifacts[script.artifact_ref].data,source.director_cut,source.director_staging), current(p, 'brief')?.data.max_shot_count)
      verifyCut(content.shots,source.director_cut)
      checkStaging(content.shots,source.director_staging)
      if (active(p, 3)) invalidate(p, 3)
      const restored = put(p, actor, 'storyboard', { ...content, keyframes, references, ...(production === undefined ? {} : { production }), ...(join_checks ? { join_checks:true } : {}) }, script.ref,null,provenance)
      if(source.director_staging?.length)restored.director_staging=clone(source.director_staging)
      if(source.director_cut?.length)restored.director_cut=clone(source.director_cut)
      restored.has_shot_rework = true
      return restored
    }
    if (source.type === 'cut') {
      const board = requireStep(p, 3)
      check(board.ref === source.upstream, '旧画面基准基于已变化的分镜，请重新生成', 'ref')
      const cut = cutFrom(p, source.data.options)
      if (active(p, 4)) invalidate(p, 4)
      return put(p, actor, 'cut', { ...cut, options:clone(source.data.options) }, board.ref,null,provenance)
    }
    if (source.type === 'language') {
      const lang = languageOf(p, source.language)
      requireChineseMaster(p, lang)
      const cut = requireStep(p, 4)
      check(cut.ref === source.upstream, '旧语言素材基于已变化的画面基准，请重新生成', 'ref')
      validateLines(p, lang, p.artifacts[cut.artifact_ref].data.cut, source.data.lines, false)
      if (active(p, 5, lang)) invalidate(p, 5, lang)
      return put(p, actor, 'language', { lines: clone(source.data.lines), reviewed: lang==='zh-CN' }, cut.ref, lang,provenance)
    }
    const lang = languageOf(p, source.language)
    requireChineseMaster(p, lang)
    const check5 = requireStep(p, 5, lang)
    check(check5.ref === source.upstream && source.data.language_confirmation_ref === source.upstream, '旧成片基于已变化的语言确认，请重新合成', 'ref')
    check(p.assets[source.data.file_ref]?.kind === 'delivery', '旧成片文件已不可用', 'file_ref')
    if (active(p, 6, lang)) invalidate(p, 6, lang)
    return put(p, actor, 'delivery', clone(source.data), check5.ref, lang,provenance)
  }
  if(action==='withdraw'){
    role(p,actor,'director')
    const item=p.artifacts[body.ref],d=dependencies(p)
    conflict(item?.status==='pending_review'&&d.pending[item.type]===item.ref,'送审已变化')
    delete d.pending[item.type]
    item.status='draft'
    close(p,item.ref)
    event(p,actor,action,item.ref)
    return item
  }
  if (action === 'submit' || action === 'decide') {
    const item = p.artifacts[body.ref]
    check(item, '产物版本不存在', 'ref', 404)
    const step = checkpointTypes.indexOf(item.type)
    const lang = item.language
    const deliveryReviewer = p.members.reviewer ?? p.members.operations
    check(step > 0 && (body.step === undefined || step === body.step), '确认节点与产物不匹配', 'step')
    if (action === 'submit') role(p, actor, 'director')
    else role(p, actor, step === 6 ? (p.members.reviewer ? 'reviewer' : 'operations') : [1, 2].includes(step) ? 'operations' : 'director')
    if (step >= 5) requireChineseMaster(p, lang)
    const dependency = upstream(p, step, lang)
    const d=dependencies(p),pending=step<=2?d.pending[item.type]:null
    const target=action==='decide'&&pending?pending:current(p,item.type,lang)?.ref
    conflict(target === item.ref && dependency && item.upstream === dependency && (!Object.hasOwn(body, 'upstream') || body.upstream === dependency), '该版本已被替换或上游已变化')
    if(body.decision!=='return')conflict(validBasis(p,item.basis),'来源版本已失效，请重新准备')
    if(step===1&&body.decision!=='return'){
      conflict(!!item.basis?.cast,'历史创意缺少角色依据，请保存角色并重新生成候选后选案')
      const cast=p.artifacts[item.basis.cast]?.data
      check(cast&&item.data.concepts.every(c=>c.character_goals.length===cast.length&&cast.every(x=>c.character_goals.some(g=>g.character_id===x.character_id))),'候选人物与角色版本不一致','characters')
    }
    if(step===6&&(action==='submit'||body.decision!=='return')){
      const approval=active(p,5,lang)
      verifyLanguageApproval(p,lang!,approval)
      conflict(item.data.language_confirmation_ref===approval.ref&&
        canonical(item.data.delivery_manifest)===canonical(approval.delivery_manifest)&&
        item.data.file_evidence?.kind==='delivery'&&item.data.file_evidence.sha256&&
        item.data.file_evidence.language===lang&&canonical(item.data.file_evidence)===canonical(fileEvidence(p,item.data.file_ref)),
        '合成清单或文件摘要已变化，请重新合成')
    }
    if (action === 'submit') {
      check([1, 2, 6].includes(step), '编导内部确认可直接处理', 'step')
      conflict(item.status === 'draft', '只可提交当前草稿')
      if (step === 6) check(p.assets[item.data.file_ref]?.kind === 'delivery' && item.data.language_confirmation_ref === dependency, '缺少有效合成文件', 'delivery')
      if (step === 1) closeKind(p, 'brief_submitted')
      if(step<=2){
        conflict(!pending||p.artifacts[pending]?.status!=='pending_review'||p.artifacts[pending].upstream!==dependency,'请先撤回原送审稿')
        d.pending[item.type]=item.ref
      }
      event(p,actor,'submit',item.ref,{manifest:item.manifest})
      item.status = 'pending_review'
      notify(p, step === 6 ? deliveryReviewer : p.members.operations, actor, 'review', item.ref, lang)
      return item
    }
    const sameBoard=step===3&&body.decision==='approve'&&active(p,3)?.artifact_ref===item.ref&&item.status==='approved'
    conflict(sameBoard||item.status === ([1, 2, 6].includes(step) ? 'pending_review' : 'draft'), '该版本当前不可确认')
    check(['approve', 'return'].includes(body.decision), '决定无效', 'decision')
    const deliveryReview = step === 6 ? reviewDelivery(p, item, actor, body) : null
    if (deliveryReview) item.delivery_review = deliveryReview
    if (body.decision === 'return') {
      check((actorRole === 'operations' || (step === 6 && actorRole === 'reviewer')) && clean(body.note), '退回须填写意见', 'note')
      if(step<=2)delete d.pending[item.type]
      event(p,actor,'return',item.ref,{note:body.note})
      item.status = 'returned'
      item.note = clean(body.note)
      close(p, item.ref)
      notify(p, p.members.director, actor, 'returned', item.ref, lang, item.note)
      return item
    }
    let chosen: string | null = null
    if (step === 1) {
      check(item.data.concepts.some((concept: any) => concept.concept_key === body.candidate), '请指定有效创意候选', 'candidate')
      chosen = body.candidate
    }
    if (step === 3) {
      for(const binding of d.manifests[item.manifest!]?.bindings??[]){
        const asset=p.assets[binding.ref]
        check(validMediaSource(p,asset)&&asset?.kind==='image'&&(!asset.project_id||asset.project_id===p.id)&&
          (!binding.sha256||asset.sha256===binding.sha256),'参考文件已变化，请重绑后确认','references')
      }
      for (const c of p.artifacts[active(p, 2).artifact_ref].data.characters) {
        const ref = item.data.references?.[c.character_id]
        if (!ref) continue
        const image = p.assets[ref]
        check(image?.kind === 'image', '已绑定的角色参考图失效', c.character_id)
      }
      for (const shot of item.data.shots) {
        const bindings = item.data.production?.[shot.shot_id]
        if (bindings?.location) check(p.assets[bindings.location]?.kind === 'image', shot.shot_id + ' 已绑定的场景图失效', shot.shot_id)
        for (const [key, version] of Object.entries(bindings?.wardrobe ?? {}))
          check(shot.character_ids.includes(key) && canWear(p,p.wardrobes?.[String(version)]) && p.wardrobes?.[String(version)]?.character_id === key,
            shot.shot_id + ' 已绑定的服装版本无效', shot.shot_id)
      }
    }
    if(sameBoard){
      const approval=active(p,3)
      conflict(!approval.shot_stamps||canonical(approval.shot_stamps)===canonical(boardStamps(p,item)),'参考顺序、用途或校准已变化，请重新保存分镜')
      return approval
    }
    if (step === 4) {
      for(const file of d.manifests[item.manifest!]?.bindings??[])
        conflict(!file.sha256||p.assets[file.ref]?.sha256===file.sha256,'画面文件已被替换，请重新选版')
      if(item.data.preview_file)conflict(canonical(item.data.preview_file)===canonical(fileEvidence(p,item.data.preview_ref)),'粗剪文件已变化')
      const checked = cutFrom(p, item.data.options)
      conflict(canonical(checked.cut) === canonical(item.data.cut), '当前镜头选版已更新，请重新保存画面基准')
      const board = p.artifacts[requireStep(p, 3).artifact_ref]
      if (board.data.production) {
        check(item.data.preview_ref && p.assets[item.data.preview_ref]?.kind === 'delivery', '请生成并检查当前剪辑预览', 'preview')
        for (const shot of checked.cut) {
          check(reviewFitsBoard(p, p.assets[shot.video_ref], board.ref, shot.shot_id), shot.shot_id + ' 缺少与当前分镜承接一致的人工通过记录', shot.shot_id)
        }
      }
      if (board.data.join_checks) {
        check(item.data.preview_ref && p.assets[item.data.preview_ref]?.kind === 'delivery', '请生成并检查当前剪辑预览', 'preview')
        for (let i = 0; i < checked.cut.length - 1; i++) {
          const left = checked.cut[i], right = checked.cut[i + 1]
          const review = p.join_reviews?.[left.shot_id + ':' + right.shot_id]
          check(review?.decision === 'accept' && (review.board_ref === board.ref||
            sameShotInputs(p,review.board_ref,board.ref,left.shot_id)&&sameShotInputs(p,review.board_ref,board.ref,right.shot_id)) &&
            (!review.files||canonical(review.files)===canonical([fileEvidence(p,left.video_ref),fileEvidence(p,right.video_ref)]))&&review.left_ref === left.video_ref && review.right_ref === right.video_ref &&
            review.left_out_ms === (left.out_ms ?? p.assets[left.video_ref].duration_ms) && review.right_in_ms === (right.in_ms ?? 0),
          left.shot_id + ' → ' + right.shot_id + ' 缺少当前切点的通过记录', 'join')
        }
      }
    }
    let deliveryManifest: DeliveryManifest | undefined
    if (step === 5) {
      const preview = item.data.preview_manifest
      deliveryManifest = buildDeliveryManifest(p, item, preview?.music?.asset_ref ?? null)
      check(preview && item.data.preview_ref && body.preview_ref === item.data.preview_ref && p.assets[item.data.preview_ref]?.kind === 'delivery' &&
        item.data.preview_file?.sha256&&canonical(item.data.preview_file)===canonical(fileEvidence(p,item.data.preview_ref))&&
        item.data.preview_file.language===lang&&
        [...deliveryManifest.dependencies.pictures,...deliveryManifest.dependencies.audio,...(deliveryManifest.dependencies.music?[deliveryManifest.dependencies.music]:[])].every(file=>file.sha256)&&
        canonical(preview) === canonical(deliveryManifest), '请先生成并检查当前交付清单的同步预览', 'preview')
    }
    if (step === 3) {
      for (const [shotId, assetRef] of Object.entries(p.selected)) {
        if (!fitsBoard(p, p.assets[assetRef], item.ref, shotId)||!validMediaSource(p,p.assets[assetRef])||
            sourceVideoPlan(p,p.assets[assetRef])?.purpose==='trial'&&active(p,3)?.artifact_ref!==item.ref) delete p.selected[shotId]
      }
    }
    if (step < 6) invalidate(p, step + 1, step === 5 ? lang! : undefined)
    if(step===6&&lang==='zh-CN'&&active(p,6,lang)?.ref)for(const foreign of productionLanguages(p))if(foreign!==lang)invalidate(p,5,foreign)
    const record = { ref: ref(p, prefix('check' + step, lang)), step, language: lang, artifact_ref: item.ref,
      upstream: dependency, actor, at: now(), candidate: chosen,
      ...(step===3?{shot_stamps:boardStamps(p,item)}:{}),
      ...(deliveryManifest ? { delivery_manifest: deliveryManifest, preview_ref: item.data.preview_ref,preview_file:clone(item.data.preview_file) } : {}),
      ...(deliveryReview ? { delivery_allowed:p.languages.includes(lang!),file_ref: deliveryReview.file_ref, delivery_review: deliveryReview } : {}),
      ...(step === 4 && (p.artifacts[active(p, 3).artifact_ref].data.production || p.artifacts[active(p, 3).artifact_ref].data.join_checks) ? {
        preview_ref: item.data.preview_ref,
        ...(p.artifacts[active(p, 3).artifact_ref].data.production ? { shot_reviews: item.data.cut.map((shot: any) => ({ shot_id: shot.shot_id, video_ref: shot.video_ref, ...p.assets[shot.video_ref].human_review })) } : {}),
        ...(p.artifacts[active(p, 3).artifact_ref].data.join_checks ? { join_reviews: item.data.cut.slice(0, -1).map((shot: any, i: number) =>
          clone(p.join_reviews?.[shot.shot_id + ':' + item.data.cut[i + 1].shot_id])) } : {}),
      } : {}),
    }
    if(step<=2)delete d.pending[item.type]
    const evidence=deliveryManifest?.dependencies
    const origins=[item.ref,dependency,record.preview_ref,record.file_ref,evidence?.master?.approval,
      evidence?.master?.file?.ref,evidence?.music?.ref,...(evidence?.pictures??[]).map(a=>a.ref),
      ...(evidence?.audio??[]).map(a=>a.ref)].filter(Boolean)
    const manifest=register(p,record.ref,{sources:[...new Set(origins)],candidate:chosen,input:item.manifest,
      preview:record.preview_ref?fileEvidence(p,record.preview_ref):undefined,delivery:evidence?hash(canonical(evidence)):undefined})
    Object.assign(record,{...(item.basis?{basis:clone(item.basis)}:{}),manifest})
    event(p,actor,'approve',record.ref,{artifact:item.ref,candidate:chosen})
    p.confirmations[record.ref] = record
    p.active[slot(String(step), lang)] = record.ref
    item.status = 'approved'
    close(p, item.ref)
    if (actorRole === 'operations') notify(p, p.members.director, actor, 'approved', item.ref, lang)
    if (step === 6 && actorRole === 'reviewer') {
      notify(p, p.members.operations, actor, 'approved', item.ref, lang)
      notify(p, p.members.director, actor, 'approved', item.ref, lang)
    }
    if (step === 4 && !p.languages.length) notify(p, p.members.operations, actor, 'select_languages', item.ref)
    return record
  }
  role(p, actor, 'director')
  if(action==='producer.choose')return choosePart(p,actor,body)
  if (action === 'characters') {
    const submitted = current(p, 'brief')
    conflict(submitted, '请先提交 Brief')
    const previous = current(p, 'characters')
    let proposed=body.data
    const proposal=body.producer_group??body.producer_patch
    if(proposal){
      conflict(!body.data&&!(body.producer_group&&body.producer_patch)&&proposal.base_ref===(previous?.ref??null),'角色草稿已变化，请重新核对差异')
      conflict(sourceValid(p,proposal.job_id,submitted.ref)&&['prepare','roles'].includes(p.dependencies!.parts[proposal.job_id].intent),'制片建议与当前提交稿不符')
      if(body.producer_group)proposed=clone(p.jobs[proposal.job_id].result.data.proposed_characters)
    }
    if(body.producer_patch){
      const {base_ref,job_id,fields}=body.producer_patch
      const source=p.jobs[job_id]
      conflict(previous&&previous.ref===base_ref&&previous.upstream===submitted.ref,'角色草稿已变化，请重新核对差异')
      conflict(source?.state==='succeeded'&&source.plan.task==='producer'&&source.auto_review?.phase==='passed'&&
        source.plan.input.sources?.[0]?.ref===submitted.ref,'制片建议与当前提交稿不符')
      const people=characterCards(source.result.data.proposed_characters)
      check(!body.data&&Array.isArray(fields)&&fields.length&&new Set(fields).size===fields.length,'请只选择变动字段','fields')
      proposed=clone(previous.data)
      for(const address of fields){
        const [id,field,...extra]=clean(address).split('/')
        const person=people.find(c=>c.character_id===id)
        const old=proposed.find(c=>c.character_id===id)
        check(person&&!extra.length&&(old?['name','description','goal'].includes(field):field==='add'),
          '该字段不在角色建议范围内','fields')
        if(!old)proposed.push(person)
        else old[field]=person[field]
      }
    }
    const data = characterCards(proposed)
    const parent=previous?.upstream===submitted.ref?previous:undefined
    const origins:Record<string,string[]>={}
    for(const person of data){
      const id=person.character_id
      const prior=parent?.data.find(c=>c.character_id===id)
      for(const field of ['name','description','goal']){
        const address=id+'/'+field
        if(body.producer_group||proposal?.fields?.includes(address)||proposal?.fields?.includes(id+'/add'))
          origins[address]=[proposal.job_id]
        else if(prior&&prior[field]===person[field])
          origins[address]=parent.role_sources?.[address]??parent.basis?.roles??[]
        else origins[address]=[]
      }
    }
    const roles=[...new Set(Object.values(origins).flat())]
    if(parent&&canonical(parent.data)===canonical(data)&&(!proposal||canonical(parent.role_sources)===canonical(origins)))return parent
    const saved=put(p,actor,'characters',data,submitted.ref,null,{basis:{brief:submitted.ref,roles},parent})
    saved.role_sources=origins
    event(p,actor,proposal?'adopt':'manual',saved.ref,{base:previous?.ref,source:proposal?.job_id,fields:proposal?.fields})
    return saved
  }
  if (action === 'storyboard.arrange') return arrangeShots(p, actor, body)
  if (action === 'character.reference') {
    const board = current(p, 'storyboard')
    conflict(board && board.ref === body.board_ref, '分镜已更新，请刷新后再修改角色参考')
    const character = body.character_id
    const asset = p.assets[body.ref]
    check(body.ref === null ? Object.hasOwn(board.data.references, character) : usableCharacterImage(p, asset, character), '请选择对应角色的参考图', 'ref')
    const data = clone(board.data)
    if (data.references[character] === body.ref) return board
    if (body.ref === null) delete data.references[character]
    else data.references[character] = body.ref
    for (const shot of data.shots) if (shot.character_ids.includes(character)) delete data.keyframes[shot.shot_id]
    const result = apply(p, actor, 'artifact', { type: 'storyboard', data }) as Artifact
    result.has_shot_rework = true
    return result
  }
  if (action === 'shot.edit') return editShot(p, actor, body)
  if (action === 'wardrobe') {
    const description = clean(body.description)
    check(description && description.length <= 1000, '请输入服装描述', 'description')
    const board = current(p, 'storyboard')
    const shot = board?.data.shots.find((item: any) => item.shot_id === body.shot_id)
    check(shot?.character_ids.includes(body.character_id), '该角色不在此镜中', 'character_id')
    const wardrobe = ref(p, body.character_id + '_wardrobe')
    const versions = p.wardrobes ??= {}
    versions[wardrobe] = { ref: wardrobe, character_id: body.character_id, description }
    return editShot(p, actor, { ...body, changes: { wardrobe: { [body.character_id]: wardrobe } } })
  }
  if (action === 'shot.observe') {
    const asset = p.assets[body.ref]
    check(asset?.kind === 'video' && asset.shot_id === body.shot_id, '请选择此镜头的视频候选', 'ref', 404)
    const { start_ms, end_ms, category } = body
    const expected = clean(body.expected), actual = clean(body.actual)
    check(integer(start_ms, 0) && integer(end_ms, start_ms + 1) && end_ms <= asset.duration_ms, '标注时间必须在候选时长内', 'time')
    check(observationCategories.includes(category) && expected && actual && expected.length <= 2000 && actual.length <= 2000, '请选择问题类型并填写预期和实际表现', 'observation')
    const entry = { id: id(), category, start_ms, end_ms, expected, actual, actor, at: now() }
    const observations = asset.observations ??= []
    observations.push(entry)
    return entry
  }
  if (action === 'select') {
    const candidate = p.assets[body.ref]
    const selectedLanguage = clean(body.language) || null
    const boardCheck = selectedLanguage ? requireStep(p, 3) : active(p, 3)
    const board = boardCheck ? p.artifacts[boardCheck.artifact_ref] : current(p, 'storyboard')
    check(board && board.upstream === active(p, 2)?.ref, '请先为当前已确认剧本准备分镜', 'board')
    const selectedLanguageArtifact = selectedLanguage ? current(p, 'language', selectedLanguage) : null
    if (selectedLanguage) {
      languageOf(p, selectedLanguage)
      requireChineseMaster(p, selectedLanguage)
      const check4 = requireStep(p, 4)
      check(selectedLanguageArtifact?.upstream === check4.ref && selectedLanguageArtifact.data.reviewed, '请先确认该语种的译文', 'language')
      check(selectedLanguage !== 'zh-CN' && candidate?.localized && candidate.language === selectedLanguage, '候选不属于当前目标语种', 'ref')
      if (body.decision !== 'reject') {
        const shot = p.artifacts[check4.artifact_ref].data.cut.find((entry: any) => entry.shot_id === body.shot_id)
        check(shot && (shot.in_ms ?? 0) + shot.duration_ms <= candidate.duration_ms, '该视频短于当前剪辑区间', 'ref')
        check(localizedDialogueMatches(p, candidate, selectedLanguageArtifact.data.lines, body.shot_id),
          '视频对白与该语种校对稿不一致，请重新生成', 'ref')
      }
    } else check(!candidate?.localized, '专属语种视频不能用作共享画面基准', 'ref')
    check(fitsBoard(p, candidate, board.ref, body.shot_id), '候选不属于本版镜头', 'ref')
    if(body.decision!=='reject')check(validMediaSource(p,candidate),'素材来源已冻结或失效','video',409,'source_changed')
    const trial=sourceVideoPlan(p,candidate)?.purpose==='trial'
    if (board.data.production||trial) {
      const note = clean(body.note)
      check((body.decision === 'accept' || body.decision === 'reject') && note, '看片后填写人工结论及理由', 'note')
      check(!active(p, 4) || selectedLanguage || p.selected[body.shot_id] !== body.ref || body.decision === 'accept', '请先保存新的画面基准再变更已确认选版', 'ref')
      if(trial&&active(p,3)?.artifact_ref===board.ref&&body.decision==='accept'){
        check(candidate.sha256,'试做文件缺少摘要，请重新核验','video')
        candidate.promoted={approval:active(p,3).ref,digest:candidate.sha256,actor,at:now()}
      }
      candidate.human_review = { file:fileEvidence(p,candidate.ref), decision: body.decision, note, actor, at: now(), board_ref: board.ref }
      event(p,actor,'select',candidate.ref,candidate.human_review)
      if (body.decision === 'reject') {
        const currentSelected = selectedLanguage ? p.localized_selected?.[selectedLanguage]?.[body.shot_id] : p.selected[body.shot_id]
        if (currentSelected === body.ref) {
          if (selectedLanguage) delete p.localized_selected![selectedLanguage][body.shot_id]
          else delete p.selected[body.shot_id]
          if (selectedLanguage) resetLanguageSelection(p, actor, selectedLanguageArtifact!)
          else invalidate(p, 4)
        }
        return candidate
      }
    }
    if (selectedLanguage) {
      p.localized_selected ??= {}
      p.localized_selected[selectedLanguage] ??= {}
      if (p.localized_selected[selectedLanguage][body.shot_id] !== body.ref) {
        p.localized_selected[selectedLanguage][body.shot_id] = body.ref
        resetLanguageSelection(p, actor, selectedLanguageArtifact!)
      }
    } else if (p.selected[body.shot_id] !== body.ref) {
      p.selected[body.shot_id] = body.ref
      invalidate(p, 4)
    }
    return candidate
  }
  if (action === 'artifact') {
    const data = object(body.data)
    const type = body.type
    if (type === 'concept') {
      const previous = current(p, 'concept')
      conflict(previous && ['draft', 'returned','pending_review'].includes(previous.status), '只有草稿或退回的创意可以编辑')
      conflict(previous.upstream === current(p, 'brief')?.ref, '需求已变更，请重新生成创意')
      schema('creative', 'output', { status: 'ok', result: data, issues: [] })
      const characters = p.artifacts[previous.basis?.cast!]?.data ?? []
      check(new Set(data.concepts.map((c: any) => c.concept_key)).size === data.concepts.length && new Set(data.concepts.map((c: any) => c.title)).size === data.concepts.length, '创意方向的标识和标题不能重复', 'concepts')
      for (const c of data.concepts) check(c.character_goals.length === characters.length && new Set(c.character_goals.map((g: any) => g.character_id)).size === characters.length && c.character_goals.every((g: any) => characters.some((person: any) => person.character_id === g.character_id)), '创意方向中的人物与角色卡不一致', 'concepts')
      return put(p, actor, type, data, previous.upstream,null,{basis:previous.basis,parent:previous})
    }
    if (type === 'script') {
      requireStep(p, 1)
      schema('writer', 'output', { status: 'ok', result: data, issues: [] })
      const castRef=active(p,1)?.basis?.cast
      if(castRef){
        const locked=p.artifacts[castRef].data
        conflict(locked.length===data.characters.length&&locked.every(c=>data.characters.some(x=>x.character_id===c.character_id&&x.name===c.name)),'角色身份变化须重新选择创意')
      }
      validateScript(data, data.characters, current(p, 'brief')?.data.target_duration_ms)
      if(body.independent){
        const first=active(p,1),prior=current(p,'script'),proof=body.independent
        const normalize=(v:any)=>String(v??'').replace(/[\s\p{P}]/gu,'')
        const prose=(s:any)=>[s.logline,s.hook,s.conflict,s.turn,s.ending,...s.beats.flatMap(b=>[b.action,...b.dialogue.map(l=>l.text)])].map(normalize).filter(Boolean)
        const old=new Set(Object.values(p.artifacts).filter(a=>a.type==='script'&&a.upstream===first.ref).flatMap(a=>prose(a.data)))
        conflict(proof.confirmed===true&&prior&&prior.ref===proof.parent&&first.ref===proof.approval&&first.basis?.cast&&
          validBasis(p,first.basis)&&!prose(data).some(s=>old.has(s)),'独立重写须核对当前①并重写故事正文、动作和对白')
        conflict(canonical(data.characters)===canonical(p.artifacts[first.basis.cast]?.data),'独立重写须沿用①的角色资料')
        if(body.rework==='story')invalidate(p,2)
        const saved=put(p,actor,type,data,first.ref,null,{parent:prior,basis:first.basis,independent:true})
        event(p,actor,'script.independent',saved.ref,{parent:prior.ref,approval:first.ref})
        return saved
      }
      if (body.rework === 'story') invalidate(p, 2)
      return put(p, actor, type, data, upstream(p, 2))
    }
    if (type === 'storyboard') {
      const script = requireStep(p, 2)
      const { keyframes = {}, references: suppliedReferences, production: suppliedProduction, join_checks, ...content } = data
      migrateSceneGroups(content)
      schema('storyboard', 'output', { status: 'ok', result: content, issues: [] })
      const priorBoard=current(p,'storyboard')
      const cuts=priorBoard?.upstream===script.ref?priorBoard.director_cut:undefined
      const staging=priorBoard?.upstream===script.ref?priorBoard.director_staging:undefined
      checkStaging(content.shots,staging)
      validateStoryboard(content, applyCuts(p.artifacts[script.artifact_ref].data,cuts,staging), current(p, 'brief')?.data.max_shot_count)
      verifyCut(content.shots,cuts)
      const inherited = sequelBindings(p, content.shots, p.artifacts[script.artifact_ref].data.characters)
      const references = suppliedReferences ?? inherited?.references ?? {}
      const production = suppliedProduction ?? inherited?.production
      for (const [key, value] of Object.entries(object(keyframes))) check(content.shots.some((shot: any) => shot.shot_id === key) && p.assets[String(value)]?.kind === 'image' && p.assets[String(value)]?.purpose!=='visual_board', '请选择单幅起始图，不能用整张视觉分镜作首帧', key)
      const previous = current(p, 'storyboard')
      for (const [key, value] of Object.entries(object(references))) check(p.artifacts[script.artifact_ref].data.characters.some((c: any) => c.character_id === key) && usableCharacterImage(p, p.assets[String(value)], key), '角色参考图引用无效', key)
      check(!previous?.data.production || production, '已启用制作质检的分镜须保留制作资料', 'production')
      const bound: Record<string, any> = {}
      if (production !== undefined) {
        for (const [shotId, value] of Object.entries(object(production))) {
          check(content.shots.some((shot: any) => shot.shot_id === shotId), '参考图必须绑定本版镜头', shotId)
          const entry = object(value)
          bound[shotId] = {}
          for (const kind of ['location', 'prop']) {
            if (!entry[kind]) continue
            const asset = p.assets[entry[kind]]
            const existing = previous?.data.production?.[shotId]?.[kind]
            check(usableShotReference(asset, kind, existing), '请选择对应类型的项目参考图', kind)
            bound[shotId][kind] = entry[kind]
          }
          if (entry.props !== undefined) {
            const props = object(entry.props, 'props')
            check(Object.keys(props).length <= 20, '单个镜头绑定的道具参考过多', 'props')
            bound[shotId].props = {}
            for (const [propId, ref] of Object.entries(props)) {
              const asset = p.assets[String(ref)]
              check(/^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(propId) && usableShotReference(asset, 'prop') &&
                propReferenceId(p, asset) === propId, '道具参考与道具标识不匹配', 'props/' + propId)
              bound[shotId].props[propId] = ref
            }
          }
          if(entry.prop_views!==undefined){
            const shot=content.shots.find(s=>s.shot_id===shotId)
            check(Array.isArray(entry.prop_views)&&entry.prop_views.length<=40,'最多绑定40个道具时段','prop_views')
            const views:any[]=[]
            for(const v of entry.prop_views){
              const asset=p.assets[v?.ref]
              check(usableShotReference(asset,'prop') && v.prop_id && propReferenceId(p,asset)===v.prop_id &&
                clean(v.view)&&v.view.length<=40 && Number.isInteger(v.start_ms)&&Number.isInteger(v.end_ms) &&
                v.start_ms>=0 && v.start_ms<v.end_ms && v.end_ms<=shot.duration_ms,'核对道具归属、视图和片段时长','prop_views')
              check(!views.some(a=>a.prop_id===v.prop_id&&a.start_ms<v.end_ms&&v.start_ms<a.end_ms),'同一道具的使用时段不能重叠','prop_views')
              views.push({prop_id:v.prop_id,view:v.view,ref:v.ref,start_ms:v.start_ms,end_ms:v.end_ms})
            }
            if(views.length)bound[shotId].prop_views=views
          }
          if (entry.layout) {
            const asset=p.assets[entry.layout]
            const shot=content.shots.find((item: any) => item.shot_id === shotId)
            const group=inferSceneGroupId(shot)
            check(asset?.kind === 'image' && asset.reference_kind === 'layout' && (asset.scene_group_id ? asset.scene_group_id === group : asset.source_location === entry.location) && asset.layout_spec?.confirmed, '调度图必须属于同一场景组并经确认', 'layout')
            bound[shotId].layout=entry.layout
          }
          if (entry.wardrobe !== undefined) {
            const shot = content.shots.find((item: any) => item.shot_id === shotId)
            const wardrobe = object(entry.wardrobe, 'wardrobe')
            for (const [id, version] of Object.entries(wardrobe)) {
              check(shot.character_ids.includes(id) && canWear(p,p.wardrobes?.[String(version)]) && p.wardrobes?.[String(version)]?.character_id === id, '服装版本必须属于此镜角色', 'wardrobe')
            }
            bound[shotId].wardrobe = wardrobe
          }
        }
      }
      check(!previous?.data.join_checks||join_checks!==false,'已启用接镜检查，不允许关闭','join_checks')
      check(join_checks === undefined || typeof join_checks === 'boolean', '接镜检查设置无效', 'join_checks')
      const saved = put(p, actor, type, { ...content, keyframes, references, ...(production === undefined ? {} : { production: bound }),
        ...(join_checks ? { join_checks: true } : {}) }, script.ref)
      if(cuts?.length)saved.director_cut=clone(cuts)
      if(staging?.length)saved.director_staging=clone(staging)
      if (previous?.status === 'draft' && previous.has_shot_rework) saved.has_shot_rework = true
      return saved
    }
    if (type === 'cut') {
      if (body.rework === 'story') {
        const previous = current(p, 'script')
        requireStep(p, 1)
        invalidate(p, 2)
        const script = clone(previous.data)
        for (const beat of script.beats) for (const line of beat.dialogue) if (data.dialogue?.[line.line_id]) line.text = clean(data.dialogue[line.line_id])
        validateScript(script)
        return put(p, actor, 'script', script, upstream(p, 2))
      }
      const options = { order: data.order ?? null, dialogue: data.dialogue ?? {}, ...(data.trims ? { trims: data.trims } : {}) }
      const cut = cutFrom(p, options)
      invalidate(p, 4)
      return put(p, actor, type, { ...cut, options }, upstream(p, 4))
    }
    if (type === 'language') {
      const lang = languageOf(p, body.language)
      requireChineseMaster(p, lang)
      const cut = requireStep(p, 4)
      const lines = array(data.lines, 'lines')
      validateLines(p, lang, p.artifacts[cut.artifact_ref].data.cut, lines, false)
      for (const [shotId, ref] of Object.entries(p.localized_selected?.[lang] ?? {})) {
        if (!localizedDialogueMatches(p, p.assets[ref], lines, shotId)) delete p.localized_selected![lang][shotId]
      }
      const prior=current(p,'language',lang)
      const changed:string[]=[]
      for(const line of lines){
        const before=prior?.data.lines.find(l=>l.line_id===line.line_id)
        if(!before||before.target_text===line.target_text)continue
        changed.push(line.line_id)
        if(line.audio_ref===before.audio_ref){
          delete line.audio_ref
          delete line.audio_duration_ms
        }
      }
      if(prior?.upstream===cut.ref&&prior.data.reviewed===(data.reviewed===true||lang==='zh-CN'&&data.reviewed===undefined)&&
        canonical(prior.data.lines)===canonical(lines)&&validBasis(p,prior.basis))return prior
      invalidate(p,5,lang)
      if(lang==='zh-CN')for(const other of productionLanguages(p))if(other!==lang)invalidate(p,5,other)
      const reviewed=data.reviewed===true&&(!changed.length||lang==='zh-CN')
      const saved=put(p,actor,type,{lines,reviewed,...(changed.length?{changed_lines:changed}:{})},cut.ref,lang)
      event(p,actor,reviewed?'proofread':'language.save',saved.ref,{lang,changed})
      return saved
    }
  }
  check(false, '未知操作', 'action', 404)
}
