import {castProblems} from './promotion-contract.ts'
import {filmingTerm} from './writer-repair.ts'
import { shotCount, boardCutIssues, dialogueWindows, timeline } from './shot-timeline.ts'
import { readFileSync } from 'node:fs'
import Ajv from 'ajv/dist/2020.js'
import { Problem, array, canonical, check, clean, hash, integer } from './common.ts'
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
    const failures=validate.errors.filter(e=>e.keyword!=='anyOf'&&!(e.params.type==='null'&&data?.result))
    const details=failures.map(e=>[direction+e.instancePath,e.params.missingProperty,e.params.additionalProperty].filter(Boolean).join('/')+' '+e.message)
    check(false, 'Schema 校验失败 · ' + ([...new Set(details)].join('。').slice(0,2400)||error.message), path)
  }
}
const same = (a: any, b: any) => canonical(a) === canonical(b)
function unique(items: any[], key: string) {
  check(new Set(items.map(item => item[key])).size === items.length, '标识必须唯一', key)
}
function interval(value: any, duration: number, field: string) {
  check(integer(value.start_ms) && integer(value.end_ms) && value.start_ms < value.end_ms && value.end_ms <= duration, '证据区间超出素材', field)
}
export function validateScript(script: any, characters: any[] = script.characters, targetMs?: number) {
  unique(script.characters, 'character_id')
  unique(script.beats, 'beat_id')
  unique(script.beats.flatMap((beat: any) => beat.dialogue), 'line_id')
  const ids = new Set(characters.map(c => c.character_id))
  check(script.characters.length >= 1 && script.characters.every((c: any) => ids.has(c.character_id)), '剧本至少需要一个有效角色', 'characters')
  const cast = new Set(script.characters.map((c: any) => c.character_id))
  if (script.beats.some(b=>b.budget_ms!=null || b.audience_arc)) for (const b of script.beats) {
    check((b.budget_ms==null || integer(b.budget_ms,1)) && clean(b.sound) && clean(b.reveal) && clean(b.source_event),
      '宣推段落需要声音、信息变化和原作依据，选填的估时须为正整数毫秒', b.beat_id)
  }
  for (const beat of script.beats) {
    const term = filmingTerm.exec([beat.scene,beat.action].join(' '))?.[0]
    check(!term, '剧情剧本不要写景别、机位、运镜或镜头时长。请把「' + term + '」改成可见动作，拍法留给分镜', beat.beat_id)
    for (const line of beat.dialogue) check(cast.has(line.speaker_id) && clean(line.text), '对白缺少有效说话人或文本', beat.beat_id + '/' + line.line_id)
  }
}
// Keep generated boards, manual editing and submission on the same ID contract.
const shotPattern=contracts.storyboard.outputSchema.properties.result.anyOf[0].properties.shots.items.properties.shot_id.pattern
export const shotIdPattern=new RegExp(shotPattern)
export function storyboardIssues(story:any,script:any,limit:number|null=null,grouped=false,segmentSeconds?:number) {
  const problems:{field:string,actual:any,expected:string}[]=[]
  const add=(field:string,actual:any,expected:string)=>{
    problems.push({field,actual:actual===undefined?null:typeof actual==='string'?actual.slice(0,300):actual,expected})
  }
  const shots=Array.isArray(story?.shots)?story.shots:[]
  if(!shots.length) {add('shots',null,'需要非空镜头数组');return problems}
  if(limit!=null && shots.length>limit) add('shots',shots.length,'超过 Brief 的镜头数上限 '+limit+' 镜')
  const seen=new Set(),covered=new Set(),spoken=new Set()
  const cast=new Set(script.characters.map(c=>c.character_id))
  const beats=new Map<string,any>(script.beats.map(b=>[b.beat_id,b]))
  let duration=0,count=0
  for(const [i,shot] of shots.entries()) {
    const path='shots/'+i+'/'
    if(!shot || typeof shot!=='object'){add('shots/'+i,shot,'需要镜头对象');continue}
    const {shot_id:id,order,duration_ms:ms,scene_group_id:scene}=shot
    if(typeof id!=='string'||!shotIdPattern.test(id)) add(path+'shot_id',id,'英文字母开头，共 1–96 位，仅限英文字母、数字、下划线及连字符')
    else if(seen.has(id)) add(path+'shot_id',id,'镜头编号必须唯一')
    seen.add(id)
    if(order!==i+1) add(path+'order',order,'按数组顺序填整数 '+(i+1))
    if(!integer(ms,1)) add(path+'duration_ms',ms,'时长为正整数毫秒')
    else duration+=ms
    if(typeof scene!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(scene))
      add(path+'scene_group_id',scene,'每个镜头都必须指定稳定的场景组')
    const ids=Array.isArray(shot.beat_ids)?shot.beat_ids:[]
    const actors=Array.isArray(shot.character_ids)?shot.character_ids:[]
    if(!ids.length || ids.some(key=>!beats.has(key))) add(path+'beat_ids',shot.beat_ids,'有效段号 '+[...beats.keys()].join('、'))
    ids.forEach(id=>covered.add(id))
    if(!Array.isArray(shot.character_ids)||new Set(actors).size!==actors.length||actors.some(key=>!cast.has(key))) add(path+'character_ids',shot.character_ids,'有效角色 '+[...cast].join('、'))
    const lines=ids.flatMap(key=>beats.get(key)?.dialogue??[])
    const dialogue=Array.isArray(shot.dialogue)?shot.dialogue:[]
    if(grouped){
      const order=dialogue.map(l=>lines.findIndex(s=>s.line_id===l?.line_id))
      if(order.some((n,j)=>j>0&&n>=0&&n<order[j-1]))
        add(path+'action',dialogue.map(l=>l?.line_id),'按制作版台词顺序安排各句起声 '+lines.map(l=>l.line_id).join('、'))
    }
    for(const [n,line] of dialogue.entries()){
      if(!line || spoken.has(line.line_id)||!lines.some(source=>same(source,line)))
        add(path+'dialogue/'+n,line?.line_id,'对白不得重复，逐字引用本组对应剧本段落中的对白')
      if(line) spoken.add(line.line_id)
    }
    let labels:string[]=[]
    try { labels=timeline(shot.action,ms,path+'action',grouped) }
    catch(e) {
      if(!(e instanceof Problem)) throw e
      add(path+'action',shot.action,e.message)
    }
    count+=shotCount(shot.action,labels)
    if(grouped){
      // Dialogue arrays are protected during a rewrite. A preserved array alone
      // cannot prove the actual timeline still supplies the start cue.
      const tokens=String(shot.action).split(/[^A-Za-z0-9_-]+/)
      const missing=dialogue.filter(l=>l?.line_id&&!tokens.includes(l.line_id)&&!(l.text&&String(shot.action).includes(l.text)))
      if(missing.length)add(path+'action',missing.map(l=>l.line_id),'在时间轴标出已确认台词 '+missing.map(l=>l.line_id).join('、')+' 的起声位置，保留原说话人和原句')
      if(labels.length&&dialogue.every(Boolean)){
        const starts=dialogueWindows(shot).filter(Boolean)
        for(let j=1;j<starts.length;j++)if(starts[j].start<starts[j-1].start)
          add(path+'action',starts[j].line_id,'按制作版顺序起声，'+starts[j].line_id+' 不能早于 '+starts[j-1].line_id+'，尾音可以跨切')
      }
      for(const message of boardCutIssues([shot])) {
        const key=message.includes('start_state')?'start_state':'action'
        add(path+key,shot[key],message)
      }
      const question=dialogue.at(-1)
      if(i===shots.length-1 && labels.length && question && /[？?]/.test(question.text) &&
          script.beats.at(-1)?.dialogue?.at(-1)?.line_id===question.line_id &&
          dialogue.every(Boolean) && !dialogueWindows(shot).at(-1))
        add(path+'action',shot.action,'请标出末问编号 '+question.line_id+' 的起声时间段，留出说完的时间')
    }
  }
  if(limit!=null && count>limit) add('shots',count,'包含组内切镜，超过镜头数上限 '+limit+' 镜')
  if(script.beats.some(b=>b.budget_ms!=null || b.audience_arc || b.source_event)){
    const missing=script.beats.filter(b=>!covered.has(b.beat_id))
    if(missing.length) add('shots',missing.map(b=>b.beat_id),'补齐所列遗漏的宣推段落')
  }
  if(story.total_duration_ms!==duration) add('total_duration_ms',story.total_duration_ms,'应等于各组实际之和 '+duration+' ms')
  const scriptLines=script.beats.flatMap(b=>b.dialogue)
  const missingLines=scriptLines.filter(l=>!spoken.has(l.line_id))
  if(grouped && !missingLines.length && [...spoken].some((id,i)=>id!==scriptLines[i]?.line_id))
    add('shots',[...spoken],'各组按已确认的对白顺序起声 '+scriptLines.map(l=>l.line_id).join('、'))
  if(missingLines.length) add('shots',missingLines.map(l=>l.line_id),'补齐所列遗漏的已确认对白')
  return problems
}
export function validateStoryboard(story:any,script:any,maxShotCount:number|null=null) {
  const problems=storyboardIssues(story,script,maxShotCount)
  check(!problems.length,problems.map(p=>p.field+' '+p.expected+'（收到 '+JSON.stringify(p.actual)+'）').join('；'),problems[0]?.field)
}
export function boardFeedback(candidate:any,input:any,grouped:boolean) {
  const problems=storyboardIssues(candidate?.result??{},input.approved_script,input.max_shot_count,grouped,input.segment_seconds)
  const validate=contracts.storyboard.output
  if(!validate(candidate)) for(const error of validate.errors) {
    if(error.keyword==='anyOf'||(error.instancePath==='/result' && error.params.type==='null')) continue
    const path=[error.instancePath,error.params.missingProperty,error.params.additionalProperty].filter(Boolean).join('/')
    const field=path.replace(/^\/result\//,'')
    if(problems.some(p=>p.field===field)) continue
    const value=path.split('/').slice(1).reduce((v,k)=>v?.[k],candidate)
    problems.push({field,actual:typeof value==='object'?JSON.stringify(value).slice(0,250):value??null,expected:error.message})
  }
  return problems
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
    const theme = input.project_settings.theme
    check(theme == null || result.normalized_brief.theme === theme, '制片摘要须保留运营选择的人物结构', 'normalized_brief/theme')
    const people = result.proposed_characters
    for (const person of people) {
      const proposedName = clean(person.name)
      check(!/^(?:主角|角色|人物|女主|男主|person|character)[\s_\-]*[一二两123１２]+$/i.test(proposedName) &&
        !/(?:女性|男性|女人|男人|女孩|男孩|女士|先生)$/.test(proposedName),
      '角色姓名是身份描述，请重新生成具体姓名', 'proposed_characters/name')
    }
    check(people.length > 0, '请提供至少一个角色，信息不足时返回 needs_input', 'proposed_characters')
    unique(people, 'character_id')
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
    const problems=castProblems(result.concepts,input.characters)
    check(!problems.length,'创意目标须逐一对应角色卡。'+JSON.stringify(problems),'character_goals')
  }
  if (name === 'writer') validateScript(result, input.characters, input.brief?.goal === 'series_promotion' ? input.brief.target_duration_ms : undefined)
  if (name === 'storyboard') validateStoryboard(result, input.approved_script, input.max_shot_count)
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
        const visible = input.layout_context.shots.find((s: any) => s.shot_id === shot.shot_id).character_ids
        unique(shot.characters, 'character_id')
        check(shot.characters.every((person: any) => visible.includes(person.character_id) &&
          input.characters.some((source: any) => source.character_id === person.character_id)), '镜头动线引用了未入画人物', shot.shot_id)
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
        const scheduled:any[]=[]
        for(const v of prop.views??[]){
          check(!scheduled.some(a=>a.shot_id===v.shot_id&&a.start_s<v.end_s&&v.start_s<a.end_s),'同一道具的规划时段不能重叠',prop.prop_id)
          scheduled.push(v)
          const shot=input.prop_context.shots.find(s=>s.shot_id===v.shot_id)
          check(shot && prop.shot_ids.includes(v.shot_id) && clean(v.view) && v.end_s>v.start_s && v.end_s*1000<=shot.duration_ms,'道具视图需要有效片段与起止时间',prop.prop_id)
        }
        check(prop.shot_ids.every((shotId: string) => input.prop_context.shots.some((shot: any) => shot.shot_id === shotId)), '道具引用了组外镜头', prop.prop_id)
        check(prop.needs_generation === (prop.category === 'story_prop'), '道具分类与是否生成不一致，story_prop 必须为 true，scene_dressing 必须为 false', prop.prop_id)
      }
    } else {
      unique(result.reference_map, 'character_id')
      check(result.reference_map.every((item: any) => input.character_references.some((source: any) => same(source, item))), '参考图映射不属于本次输入', 'reference_map')
    }
  }
  if (name === 'vfx') {
    if(input.video_mode==='references'){
      check(input.keyframe_ref===null && result.first_frame_ref===null && input.video_references?.length &&
        input.video_references.every(r=>!project || project.assets[r.ref]?.kind==='image'),'多素材模式只使用本次参考图，first_frame_ref 应为 null','first_frame_ref')
    }else check(input.capabilities.first_frame && !!input.keyframe_ref && result.first_frame_ref === input.keyframe_ref && (!project || project.assets[result.first_frame_ref]?.kind === 'image'), '首帧必须是本项目已选关键帧', 'first_frame_ref')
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
