import { readFileSync } from 'node:fs'
import Ajv from 'ajv/dist/2020.js'
import { array, canonical, check, clean, hash, integer } from './common.ts'
import { layoutClearanceProblems } from './scene-layout.ts'

const read = (path: string) => readFileSync(new URL('../contracts/' + path, import.meta.url), 'utf8')
const registry = JSON.parse(read('agent-registry.json'))
const ajv = new Ajv({ allErrors: true, strict: false })
export const contracts = Object.fromEntries(Object.entries(registry.agents).map(([name, a]: [string, any]) => {
  const prompt = read(a.system_prompt)
  const inputSchema = JSON.parse(read(a.input_schema))
  const outputSchema = JSON.parse(read(a.output_schema))
  return [name, {
    prompt, fingerprint: hash(prompt), inputSchema, outputSchema, failure: read(a.failure_guide),
    examples: [a.example, ...(a.additional_examples || [])].map(path => JSON.parse(read(path))),
    input: ajv.compile(inputSchema), output: ajv.compile(outputSchema),
  }]
}))
export function schema(name: string, direction: 'input' | 'output', data: any) {
  const validate = contracts[name]?.[direction]
  check(validate, '未知 Agent', 'agent')
  if (!validate(data)) {
    const error = validate.errors[0]
    const path = [direction + error.instancePath, error.params.missingProperty, error.params.additionalProperty].filter(Boolean).join('/')
    check(false, 'Schema 校验失败 · ' + error.message, path)
  }
}
const same = (a: any, b: any) => canonical(a) === canonical(b)
function unique(items: any[], key: string) {
  check(new Set(items.map(item => item[key])).size === items.length, '标识必须唯一', key)
}
function interval(value: any, duration: number, field: string) {
  check(integer(value.start_ms) && integer(value.end_ms) && value.start_ms < value.end_ms && value.end_ms <= duration, '证据区间超出素材', field)
}
export function validateScript(script: any, characters: any[] = script.characters) {
  unique(script.characters, 'character_id')
  unique(script.beats, 'beat_id')
  unique(script.beats.flatMap((beat: any) => beat.dialogue), 'line_id')
  const ids = new Set(characters.map(c => c.character_id))
  check(script.characters.length >= 2 && script.characters.every((c: any) => ids.has(c.character_id)), '剧本需要两位有效主角', 'characters')
  const cast = new Set(script.characters.map((c: any) => c.character_id))
  const shotLanguage = /(镜头|景别|机位|运镜|特写|中景|近景|全景|俯拍|仰拍|推镜|拉镜|摇镜|切镜)/
  for (const beat of script.beats) {
    check(!shotLanguage.test(String(beat.scene ?? '') + ' ' + String(beat.action ?? '')), '剧情剧本不要写景别、机位、运镜或镜头时长，请在确认后转换为分镜脚本', beat.beat_id)
    for (const line of beat.dialogue) check(cast.has(line.speaker_id) && clean(line.text), '对白缺少有效说话人或文本', beat.beat_id + '/' + line.line_id)
  }
}
export function validateStoryboard(story: any, script: any) {
  unique(story.shots, 'shot_id')
  unique(story.shots.flatMap((shot: any) => shot.dialogue), 'line_id')
  const characters = new Set(script.characters.map((c: any) => c.character_id))
  const beats = new Map(script.beats.map((beat: any) => [beat.beat_id, beat]))
  let duration = 0
  for (const [i, shot] of story.shots.entries()) {
    check(/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(shot.shot_id) && shot.order === i + 1 && integer(shot.duration_ms, 1), '镜头顺序、编号或时长无效', 'shots/' + i)
    check(/^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(shot.scene_group_id), '每个镜头都必须指定稳定的场景组', shot.shot_id + '/scene_group_id')
    check(shot.beat_ids.every((key: string) => beats.has(key)) && shot.character_ids.every((key: string) => characters.has(key)), '镜头引用了未知节拍或角色', shot.shot_id)
    const lines = shot.beat_ids.flatMap((key: string) => (beats.get(key) as any).dialogue)
    for (const line of shot.dialogue) check(lines.some((source: any) => same(source, line)), '对白需引用当前已确认剧本', shot.shot_id + '/' + line.line_id)
    duration += shot.duration_ms
  }
  check(story.total_duration_ms === duration, '分镜合计时长与镜头时长不一致', 'total_duration_ms')
  check(story.shots.flatMap((shot: any) => shot.dialogue).length === script.beats.flatMap((beat: any) => beat.dialogue).length, '分镜遗漏已确认对白', 'shots')
}
export function manifest(input: any) {
  return {
    mode: input.mode, target_language: input.target_language, cut_ref: input.cut_ref,
    ordered_video_refs: input.cut.map((shot: any) => shot.video_ref),
    language_assets_ref: input.language_assets_ref, dubbing_refs: input.lines.map((line: any) => line.audio_ref).filter(Boolean),
    subtitle_ref: input.subtitle_ref, music_ref: input.music?.asset_ref ?? null,
    duration_ms: input.cut.reduce((sum: number, shot: any) => sum + shot.duration_ms, 0),
    missing_line_ids: [], timing_issues: [], language_confirmation_ref: input.language_confirmation_ref,
  }
}
export function validateAgent(name: string, input: any, output: any, project?: any) {
  schema(name, 'input', input)
  schema(name, 'output', output)
  if (project) {
    check(input.project_id === project.id, '项目引用不匹配', 'project_id')
    for (const source of input.sources) check(project.artifacts[source.ref] || project.assets[source.ref] || project.confirmations[source.ref], '引用不属于当前项目', source.ref)
  }
  if (output.status !== 'ok') return
  const result = output.result
  if (name === 'producer') {
    const people = result.proposed_characters
    for (const person of people) {
      const proposedName = clean(person.name)
      check(!/^(?:主角|角色|人物|女主|男主|person|character)[\s_\-]*[一二两123１２]+$/i.test(proposedName) &&
        !/(?:女性|男性|女人|男人|女孩|男孩|女士|先生)$/.test(proposedName),
      '角色姓名是身份描述，请重新生成具体姓名', 'proposed_characters/name')
    }
    if (people.length > 1) unique(people, 'name')
  }
  if (name === 'director') {
    check(result.stage === input.next_checkpoint && result.target_language === input.target_language, '导演建议的阶段或语种与当前请求不一致', 'target_language')
    const actor = input.next_checkpoint === 6 ? (input.delivery_reviewer ?? 'operations') : [1, 2].includes(input.next_checkpoint) ? 'operations' : 'director'
    check(result.next_actor === actor, '该节点的人工确认角色不正确', 'next_actor')
    check(result.required_refs.every((ref: string) => input.artifact_refs.includes(ref)), '导演建议引用了未知产物', 'required_refs')
  }
  if (name === 'creative') {
    check(result.concepts.length === input.candidate_count, '候选数量与请求不一致', 'concepts')
    unique(result.concepts, 'concept_key')
    unique(result.concepts, 'title')
    for (const concept of result.concepts) {
      unique(concept.character_goals, 'character_id')
      check(concept.character_goals.length === input.characters.length && concept.character_goals.every((g: any) => input.characters.some((c: any) => c.character_id === g.character_id)), '创意候选缺少有效主角', concept.concept_key)
    }
  }
  if (name === 'writer') validateScript(result, input.characters)
  if (name === 'storyboard') validateStoryboard(result, input.approved_script)
  if (name === 'art') {
    check(result.mode === input.mode, '美术任务模式不匹配', 'mode')
    if (input.mode === 'layout') {
      const layout = result.layout
      check(layout.room.width === 10 && layout.room.height === 8, '场景布局必须使用 10×8 坐标系', 'layout/room')
      check(layout.shots.length === input.layout_context.shots.length && layout.shots.every((shot: any) => input.layout_context.shots.some((source: any) => source.shot_id === shot.shot_id)), '场景布局遗漏了组内镜头', 'layout/shots')
      unique(layout.objects, 'object_id')
      unique(layout.clearance_zones, 'zone_id')
      let corrected = 0
      const clamp = (value: number, min: number, max: number) => {
        const next = Math.max(min, Math.min(max, Number(value)))
        if (next !== value) corrected++
        return next
      }
      for (const object of layout.objects) {
        object.w = clamp(object.w, 0.1, 10)
        object.h = clamp(object.h, 0.1, 8)
        object.x = clamp(object.x, object.w / 2, 10 - object.w / 2)
        object.y = clamp(object.y, object.h / 2, 8 - object.h / 2)
      }
      const clearanceProblems = layoutClearanceProblems(layout)
      check(!clearanceProblems.length, clearanceProblems[0], 'layout/clearance_zones')
      for (const shot of layout.shots) {
        check(shot.characters.every((person: any) => input.characters.some((source: any) => source.character_id === person.character_id)), '镜头动线引用了未知人物', shot.shot_id)
        shot.camera.x = clamp(shot.camera.x, 0, 10)
        shot.camera.y = clamp(shot.camera.y, 0, 8)
        for (const person of shot.characters) {
          for (const key of ['start_x','via_x','end_x']) if (person[key] != null) person[key] = clamp(person[key], 0, 10)
          for (const key of ['start_y','via_y','end_y']) if (person[key] != null) person[key] = clamp(person[key], 0, 8)
        }
      }
      const door = layout.objects.find((object: any) => object.kind === 'door')
      const forward: Record<string, [number, number]> = { N:[0,1], S:[0,-1], E:[1,0], W:[-1,0] }
      if (door) for (const shot of layout.shots) {
        const source = input.layout_context.shots.find((entry: any) => entry.shot_id === shot.shot_id)
        const looksAtDoor = /门|门口|入口/.test(String(source?.camera ?? ''))
        const [fx, fy] = forward[shot.camera.facing]
        const dx = door.x - shot.camera.x, dy = door.y - shot.camera.y
        if (looksAtDoor && fx * dx + fy * dy <= 0) output.issues.push({
          code:'camera_target_conflict',
          message:'机位声称朝门，但门位于镜头朝向的反方向；N=+y、S=-y、E=+x、W=-x。',
          field:'layout/shots/' + shot.shot_id + '/camera',
          shot_id:shot.shot_id,
        })
      }
      if (corrected) output.issues.push({ code:'layout_corrected', message:'已自动修正 '+corrected+' 个越界坐标，请在俯视图中复核固定物位置。', field:'layout', shot_id:null })
    } else if (input.mode === 'prop_plan') {
      unique(result.props, 'prop_id')
      for (const prop of result.props) {
        check(prop.shot_ids.every((shotId: string) => input.prop_context.shots.some((shot: any) => shot.shot_id === shotId)), '道具引用了组外镜头', prop.prop_id)
        check(prop.needs_generation === (prop.category === 'story_prop'), '道具分类与是否生成不一致', prop.prop_id)
      }
    } else {
      unique(result.reference_map, 'character_id')
      check(result.reference_map.every((item: any) => input.character_references.some((source: any) => same(source, item))), '参考图映射不属于本次输入', 'reference_map')
    }
  }
  if (name === 'vfx') {
    check(input.capabilities.first_frame && result.first_frame_ref === input.keyframe_ref && (!project || project.assets[result.first_frame_ref]?.kind === 'image'), '首帧必须是本项目已选关键帧', 'first_frame_ref')
    check(result.shot_id === input.approved_shot.shot_id && result.duration_ms === input.approved_shot.duration_ms && input.capabilities.supported_durations_ms.includes(result.duration_ms), '服务商不支持所需镜头时长', 'duration_ms')
    check(result.aspect_ratio === input.aspect_ratio && input.capabilities.aspect_ratios.includes(result.aspect_ratio), '服务商不支持所需画幅', 'aspect_ratio')
    check((!result.reference_assets.length || input.capabilities.character_references) && result.reference_assets.every((ref: string) => input.character_references.some((item: any) => item.asset_ref === ref)), '参考图不在本次输入或模型能力范围内', 'reference_assets')
  }
  if (name === 'post') {
    if (project && input.mode === 'assemble_delivery') {
      const record = project.confirmations[input.language_confirmation_ref]
      const language = project.artifacts[input.language_assets_ref]
      check(record?.step === 5 && record.language === input.target_language && record.artifact_ref === language?.ref &&
        project.active['5:' + input.target_language] === record.ref &&
        project.confirmations[record.upstream]?.artifact_ref === input.cut_ref, '“确认节点 5：语言素材”的语种、素材或画面版本不匹配', 'language_confirmation_ref')
    }
    check(same(result, manifest(input)), '后期清单与输入的固定版本或时间不一致', 'result')
  }
}
