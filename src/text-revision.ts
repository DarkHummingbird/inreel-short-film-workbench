import {projectConstraints} from './task-context.ts'
import { canonical, check, clean, clone, conflict, hash } from './common.ts'
import { active, current, type Project } from './store.ts'

type Segment = string | number

const fieldNames: Record<string, string> = {
  title:'标题', logline:'简介', hook:'开场', conflict:'冲突', turn:'转折', ending:'结尾',
  scene:'场景', action:'动作', emotion:'情绪', sound:'声音', reveal:'观众得知', source_event:'原作依据', text:'对白', video_prompt:'视频提示词', image_prompt:'图片提示词',
}

function matches(path: Segment[], pattern: (string | null)[]) {
  return path.length === pattern.length && pattern.every((part, index) =>
    part === null ? Number.isSafeInteger(path[index]) && Number(path[index]) >= 0 : part === path[index])
}
const scriptFields = ['title','logline','hook','conflict','turn','ending'].map(field => [field])
const scriptPaths = [...scriptFields, ...['scene','action','emotion','sound','source_event','reveal'].map(field => ['beats',null,field]), ['beats',null,'dialogue',null,'text']]
const artifactPaths: Record<string, (string | null)[][]> = {
  script:scriptPaths,
  characters:['name','description','goal'].map(field => [null,field]),
  concept:['title','hook','conflict','turn','ending'].map(field => ['concepts',null,field]),
  storyboard:['purpose','scene','framing','camera','start_state','action','end_state','continuity','duration_ms'].map(field => ['shots',null,field]),
  language:['target_text','subtitle_text'].map(field => ['lines',null,field]),
}
const planPaths: Record<string, (string | null)[][]> = {
  director:[['actions',null],['human_decision']],
  prop_plan:['name','description'].map(field => ['props',null,field]),
  layout_plan:[
    ...['name','x','y','w','h'].map(field => ['layout','objects',null,field]),
    ...['x','y','w','h','requirement'].map(field => ['layout','clearance_zones',null,field]),
    ...['x','y','facing'].map(field => ['layout','shots',null,'camera',field]),
    ...['start_x','start_y','via_x','via_y','end_x','end_y','facing'].map(field => ['layout','shots',null,'characters',null,field]),
  ],
}
export function editablePlanPath(task: string, path: Segment[]) {
  return planPaths[task]?.some(pattern => matches(path,pattern)) ?? false
}

export function revisionPath(path: any): Segment[] {
  check(Array.isArray(path) && path.length > 0 && path.length <= 6, '请选择要修改的字段', 'path')
  return path
}
export function fieldAt(object: any, path: Segment[]): any {
  let value = object
  for (const part of path) {
    check(value && typeof value === 'object' && Object.hasOwn(value, part), '该字段不存在', 'path')
    value = value[part]
  }
  return value
}
export function changeField(object: any, path: Segment[], value: any) {
  const next = clone(object)
  fieldAt(next, path.slice(0,-1))[path.at(-1)!] = value
  return next
}

export function revisionArtifact(p: Project, ref: string, path: Segment[]) {
  const item = p.artifacts[ref]
  conflict(item && current(p, item.type, item.language)?.ref === ref, '底稿已更新，请从当前版本修改')
  check(artifactPaths[item.type]?.some(pattern => matches(path, pattern)), '此字段暂不支持对话修改', 'path')
  const brief = current(p,'brief')
  const upstream = item.type === 'script' ? active(p,1) : item.type === 'storyboard' ? active(p,2)
    : item.type === 'language' ? active(p,4) : brief
  conflict(upstream && item.upstream === upstream.ref, '上游版本已变化，请先确认当前稿件的上游')
  if (item.type === 'concept') conflict(['draft','returned'].includes(item.status), '请先恢复为创意草稿')
  if (item.type === 'language') {
    conflict(item.status !== 'needs_recheck', '请先更新本语种稿件')
    check(item.language !== 'zh-CN' || path.at(-1) !== 'target_text', '中文对白沿用源剧本，请到剧本修改', 'path')
  }
  const data = item.data
  const field = String(path.at(-1))
  const row = item.type === 'characters' ? data[path[0]] : ['beats','shots','concepts','lines'].includes(String(path[0])) ? data[path[0]][path[1]] : null
  const entity = row?.beat_id ?? row?.shot_id ?? row?.character_id ?? row?.concept_key ?? row?.line_id ?? ''
  const context = { project_constraints:projectConstraints(brief?.data), must_keep:brief?.data.must_keep ?? [], ...(row ? { related_segment:row } : item.type === 'script' ? { logline:data.logline } : {}),
    ...(item.type === 'language' ? { language:item.language, source_text:row?.source_text } : {}) }
  const value = item.type === 'language' && field === 'subtitle_text' && row?.subtitle_text === undefined
    ? row.target_text : fieldAt(data,path)
  const scope = [item.type,item.language ?? '',entity].join(':')
  return { item, scope, context, value, version:hash(canonical({ ref, context, upstream:upstream.ref })), label:fieldNames[field] ?? field }
}

export function revisionMemory(previous: any, input: any, result: any) {
  const requirements = { ...previous }
  if (result.requirement) {
    const { key, value } = result.requirement
    check(clean(key)&&!['__proto__','constructor','prototype'].includes(key),'请选择有效偏好键','requirement')
    if (value === null || !clean(value)) delete requirements[key]
    else requirements[key] = value
  }
  check(Object.keys(requirements).length <= 20, '当前修改记录的保留要求过多，请先删减', 'requirement')
  check(typeof input === typeof result.value && (typeof result.value !== 'string' || clean(result.value)), '修改结果与字段类型不一致或为空', 'value')
  return requirements
}
