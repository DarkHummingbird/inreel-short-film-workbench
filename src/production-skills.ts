import {checkFragment} from './rule-fragments.ts'
import {beatGuide} from './promotion-contract.ts'
import {paceWindows,promoTiming,returnCuts} from './promo-continuity.ts'
import {openingEvidence} from './promo-audience.ts'
import { hash } from './common.ts'
import { boardCutIssues } from './shot-timeline.ts'
import { readFileSync } from 'node:fs'

const sceneSkill = readFileSync(new URL('../contracts/skill-sources/scene-view-planner/SKILL.md', import.meta.url), 'utf8')
const blockingSkill = readFileSync(new URL('../contracts/skill-sources/director-agent/references/blocking-and-performance.md', import.meta.url), 'utf8')

export type SkillRecord = {
  id: string, instruction: string, version?: string, source: string,
  mode: 'prompt_injection' | 'renderer_only', injected_to_model: boolean,
  executed_steps: string[], license: string, adaptation: string, not_executed: string[],
}
const skills: Record<string, SkillRecord> = {
  text_review: {
    id:'promo-evidence-review', version:'4.6.1', source:'contracts/skill-sources/promotion/text_review.md',
    instruction:readFileSync(new URL('../contracts/skill-sources/promotion/text_review.md',import.meta.url),'utf8'),
    mode:'prompt_injection', injected_to_model:true, executed_steps:['agent_prompt'], license:'project',
    adaptation:'按宣推声画和生成组核对依据', not_executed:[],
  },
  layout_render: {
    id:'scene-view-planner-and-director-blocking', version:'1.0.0', instruction:sceneSkill + '\n\n' + blockingSkill,
    source:'contracts/skill-sources/scene-view-planner/SKILL.md + contracts/skill-sources/director-agent/references/blocking-and-performance.md',
    mode:'renderer_only', injected_to_model:false, executed_steps:['floorplan.py'], license:'MIT + project rules',
    adaptation:'先用场景组固定物和本镜出场人物生成本镜布局初稿，再由编导拖动核对固定物、人物起终点、路线和机位；最终坐标交给本地 floorplan.py 绘制标准俯视图。',
    not_executed:['场景图自动识别','多视角反打闭环','四宫格总检'],
  },
  storyboard: {
    id: 'video-storyboard-adapted',
    version: '4.6.0',
    source:'contracts/skill-sources/video-storyboard/SKILL.md + contracts/skill-sources/promotion/shot-design.md',
    mode:'prompt_injection', injected_to_model:true,
    executed_steps:['agent_prompt'], license:'MIT · Copyright (c) 2026 agentara · github.com/fanshuning/agentara-skills',
    adaptation:'保留人物、服装、道具和空间连续，镜头变化与动作节拍要求；增加场景组复用判定；改为输出本项目分镜 JSON，不生成 PNG/Markdown 文件。',
    not_executed:['scene-XX.png 图片表格','scene-XX.md 文件导出','九宫格图片生成'],
    instruction: readFileSync(new URL('../contracts/skill-sources/promotion/shot-design.md', import.meta.url),'utf8').trim(),
  },
  art: {
    id: 'image-prompt',
    version: '4.0.0',
    source:'src/production-skills.ts#art', mode:'prompt_injection', injected_to_model:true,
    executed_steps:['agent_prompt'], license:'project',
    adaptation:'项目内图像提示词规则。',
    not_executed:[],
    instruction: '按本次 mode 读取对应任务规则。人物、场景与道具共用已确认的事实，以实际可见面和时段为准。',
  },
  scene: {
    id: 'scene-package-adapted',
    version: '4.0.0',
    source: 'contracts/skill-sources/scene-view-planner/SKILL.md + contracts/skill-sources/art/scene-package.md',
    mode: 'prompt_injection',
    injected_to_model: true,
    executed_steps: ['agent_prompt'],
    license: 'MIT + project rules',
    adaptation: '把 scene-view-planner 的机位几何、方向换算和最终四宫格复核改成场景包工作流；每个视角独立生成，俯视图仍由 floorplan.py 确定性绘制。',
    not_executed: ['从单张照片自动识别全部空间布局', '多个视角自动批量生成'],
    instruction: readFileSync(new URL('../contracts/skill-sources/art/scene-package.md', import.meta.url),'utf8').trim(),
  },
  vfx: {
    id: 'visual-video-adapted',
    version: '4.6.0',
    source:'contracts/skill-sources/visual-video/references/dramaturgy.md + contracts/skill-sources/visual-video/references/universal-rules.md + contracts/skill-sources/promotion/video-direction.md',
    mode:'prompt_injection', injected_to_model:true,
    executed_steps:['agent_prompt'], license:'CC BY 4.0 · Serge Shima · github.com/smixs/visual-skills',
    adaptation:'保留原有视觉叙事方法，按取景范围、刺激与反应设计表演，补充动机明确的运镜、回接与多视图核对。',
    not_executed:['Seedance/Kling/Veo 专属语法文件','多模型语法自动选择','模型能力之外的镜头拆分'],
    instruction: readFileSync(new URL('../contracts/skill-sources/promotion/video-direction.md', import.meta.url),'utf8').trim(),
  },
}

const happyBoard=readFileSync(new URL('../contracts/skill-sources/promotion/happywan.md', import.meta.url),'utf8')
const originalBoard=readFileSync(new URL('../contracts/skill-sources/promotion/original-segment.md',import.meta.url),'utf8')
const happyVideo=readFileSync(new URL('../contracts/skill-sources/promotion/happywan-video.md', import.meta.url),'utf8')
const promoMethods = new Map(['producer','creative','writer','storyboard','director'].map(agent => [
  agent, readFileSync(new URL('../contracts/skill-sources/promotion/' + agent + '.md', import.meta.url), 'utf8'),
]))

// Suggested editorial beats only. Never stretch, trim or otherwise rewrite an accepted draft.
export function promotionBudgets(ms: number) {
  if (!Number.isInteger(ms) || ms < 12000 || ms > 180000) return []
  const slots = [3000, 3000]
  let remaining = ms - 6000
  const rhythm = [5000, 8000, 6000, 7000, 4000, 9000]
  while (remaining > 10000) {
    const slice = rhythm[(slots.length - 2) % rhythm.length]
    slots.push(slice)
    remaining -= slice
  }
  if (remaining >= 6000) slots.push(remaining - 3000, 3000)
  else slots.push(remaining)
  return slots
}

const artMethods = new Map(Object.entries({'reference': 'character-design', 'location_reference': 'scene-master', 'location_view': 'scene-view', 'prop_plan': 'prop-planning', 'prop_reference': 'prop-design', 'keyframe': 'first-frame-design', 'visual_board': 'storyboard-visualization', 'repaint': 'image-editing', 'layout_plan': 'spatial-planning', 'blocking_plan': 'spatial-blocking'}).map(([task,id])=>{
  const source='contracts/skill-sources/art/'+id+'.md'
  return [task,{id,source,text:readFileSync(new URL('../'+source,import.meta.url),'utf8').trim()}] as const
}))
const segmentMethod=readFileSync(new URL('../contracts/skill-sources/promotion/video-segment-planning.md',import.meta.url),'utf8')
export function productionSkill(agent: string, task = '', goal?: string, duration?: number, video?: string) {
  const happy=video==='happywan' || video==='happywan-prime'
  const skill = ['location_reference','location_view'].includes(task) ? skills.scene : skills[agent]
  const artMethod=agent==='art' && artMethods.get(task)
  if (artMethod) {
    checkFragment(artMethod.text,artMethod.id)
    if(skill===skills.scene)checkFragment(skill.instruction,'scene-package')
    const scene=skill===skills.scene
    const instruction=(scene ? skill.instruction+'\n' : '')+artMethod.text
    return {...skill,id:scene?skill.id:artMethod.id,version:['reference','prop_plan','prop_reference','keyframe','visual_board'].includes(task)?'4.6.0':'4.0.0',instruction,fingerprint:hash(instruction),
      adaptation:artMethod.text.split('。')[0],source:(scene?skill.source+' + ':'')+artMethod.source}
  }
  if(agent==='storyboard' && happy && goal!=='series_promotion'){
    const instruction=[skill.instruction,segmentMethod,originalBoard].map(text=>checkFragment(text,'原创组镜')).join('\n')
    return {...skill,id:'video-segment-planning',grouped:true,version:'4.6.0',instruction,fingerprint:hash(instruction),
      source:skill.source+' + contracts/skill-sources/promotion/video-segment-planning.md + contracts/skill-sources/promotion/original-segment.md'}
  }
  const method = goal === 'series_promotion' && promoMethods.get(agent)
  if(goal==='series_promotion'&&promoMethods.has(agent))checkFragment(method,agent)
  if (method) {
    const clock = agent==='writer' && duration ? '目标总时长 '+duration+' 毫秒。据此控制内容体量，自定段数，budget_ms 为可选粗估。若提供估时，核对全篇合计，按目标安排足够的冲突发展和人物反应，具体秒数交给分镜。前三秒内冲突已可感知，首段可超过三秒。末问后仅保留有信息的反应。' : ''
    const grouped=happy && agent==='storyboard'
    if(grouped)for(const part of [skill.instruction,segmentMethod,happyBoard])checkFragment(part,'宣推组镜')
    const instruction = [skill?.instruction, method, agent==='writer' && beatGuide, clock, grouped && segmentMethod, grouped && happyBoard].filter(Boolean).join('\n')
    const version=agent==='producer'?'4.4.0':'4.6.0'
    const adaptation={
      producer:'从一句设想、剧本与补充要求中提取人物和约束，区分原文依据与创作建议',
      creative:'用原作证据设计两种开场与不同的揭示顺序',
      writer:'核对角色知情、观众判断、因果和连续表演',
      director:'核对前三秒证据、跨组回接和已确认的修改项',
      storyboard:'按可见变化切镜，按连续表演和制作条件组织视频请求',
    }[agent]
    return { id:'promotion-' + agent, grouped, version, instruction, fingerprint:hash(instruction),
      source:[skill?.source, 'contracts/skill-sources/promotion/' + agent + '.md', grouped && 'contracts/skill-sources/promotion/video-segment-planning.md + contracts/skill-sources/promotion/happywan.md'].filter(Boolean).join(' + '),
      mode:'prompt_injection' as const, injected_to_model:true, executed_steps:['agent_prompt'],
      license:skill?.license ?? 'project', adaptation:adaptation??'按宣推目标提取事实、组织信息和审稿', not_executed:skill?.not_executed ?? [] }
  }
  if (agent==='vfx' && happy) {
    const instruction=checkFragment(skill.instruction,'基础视频')+'\n'+checkFragment(happyVideo,'HappyWan 拍摄单')
    return {...skill,id:'happywan-video',version:'4.6.1',instruction,fingerprint:hash(instruction),
      source:skill.source+' + contracts/skill-sources/promotion/happywan-video.md'}
  }
  return skill && { ...skill, version: skill.version ?? '1.0.0', fingerprint: hash(skill.instruction) }
}

export function composeSkillPrompt(skill?: ReturnType<typeof productionSkill>) {
  if (!skill?.injected_to_model) return ''
  return `\n本次任务工作方法（${skill.id}@${skill.version}）：\n${skill.instruction}`
}

// Cumulative landmarks preserve relative beat weights without imposing cuts.
export function promotionClock(beats:any[],target?:number){
  if(!target || target<=0)return ''
  const goal='全片目标 '+target/1000+' 秒。先按全片安排动作、对白与反应，再分组。核对各组时长之和，避免逐段压缩或空等凑时。'
  if(!beats?.length||!beats.every(b=>Number.isSafeInteger(b.budget_ms)&&b.budget_ms>0))return goal
  const sum=beats.reduce((n,b)=>n+b.budget_ms,0)
  let elapsed=0
  const marks=beats.map(b=>Math.round((elapsed+=b.budget_ms)*target/sum/100)/10)
  return goal+'按剧本段落顺序换算的全片累计秒数参考 '+JSON.stringify(marks)+'。可调整，不指定切点或组界。每组内部仍从零计时。'
}

// 只标出值得回看的位置。静默、声音先入或长镜头本身都不构成退回理由。
export function promotionReadback(data: any, beats: any[] = data.beats ?? [], brief?:any): string[] {
  const parts = data.shots ?? beats
  const notes: string[] = []
  if (!parts.length) return notes
  const timed=parts.every((part:any) => (part.duration_ms ?? part.budget_ms) > 0)
  let ms = 0
  let spoken = false
  const opening: string[] = []
  const rooms=new Map<string,Map<string,string[]>>()
  for (const part of parts) {
    const id = part.shot_id ?? part.beat_id
    if (timed && ms < 3000) {
      opening.push(id)
      const openingEvidenceForRow=openingEvidence(part,ms)
      if (openingEvidenceForRow) {
        const {cues,before,crossing,later}=openingEvidenceForRow
        notes.push(id+' 前三秒涉及的时间段 '+cues.join(' ').slice(0,320))
        if(before.length)notes.push('前三秒内起声，不能预设说完 '+before.join('、'))
        if(crossing.length)notes.push('起声窗口跨过第3秒，尚不能确定 '+crossing.join('、'))
        if(later.length)notes.push('从第3秒起或更晚才起声，排除为开场依据 '+later.join('、'))
        if(before.length||crossing.length)spoken=true
      } else if (part.dialogue?.length) spoken = true
    }
    if(timed)ms += part.duration_ms ?? part.budget_ms
    if (!part.shot_id) {
      if (/最终决定保密|不得剧透|结局保密|不可揭晓/.test(part.action) && /字幕|小字|显示|上屏/.test(part.action))
        notes.push(id+' 核实是否把保密要求写成了片尾文案，若无原作要求则移除。')
      continue
    }
    for(const m of String(part.action??'').matchAll(/\[(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)s\]([^[]*)/g)) {
      if(Number(m[2])-Number(m[1])<=3 && /站起|起身/.test(m[3]) && /坐下|坐回/.test(m[3]) && /台词|对白/.test(m[3]))
        notes.push(id+' '+m[1]+'–'+m[2]+' 秒内有起身、坐下和台词。核对表演时长，优先保留一次动作或借同组停顿。')
    }
    if(/(?:递到|递向|递给)[^]*?(?:手中|攥紧|攥住|抢夺)/.test(part.action)&&!/接过|接住|接稳|接下|松手|取走/.test(part.action))
      notes.push(id+' 递出后出现持有或争抢，核对交接瞬间及持有人。若画面已交代清楚，无需补镜。')
    for(const cut of returnCuts(parts,part))
      notes.push(id+' 第'+cut.segment+'段接续 '+cut.source_id+' 落幅，核对动作进度及物件归属。'+cut.source_end)
    notes.push(...boardCutIssues([part]))
    const first=String(part.action??'').split(/(?=\[\d+(?:\.\d)?-\d+(?:\.\d)?s\])/)[0]
    const over=/过肩|越.{1,10}肩/
    if (over.test(part.framing) && /俯拍|顶视/.test(first) && !over.test(first))
      notes.push(id+' 首镜构图为「'+part.framing+'」，第一段为「'+first.trim().slice(0,100)+'」。核对是否同一机位。若不一致优先保留第一段证据特写，让 framing、camera 和 start_state 服从它。')
    if (part.scene && part.scene_group_id) {
      const room=rooms.get(part.scene) ?? new Map<string,string[]>()
      room.set(part.scene_group_id,[...(room.get(part.scene_group_id)??[]),id])
      rooms.set(part.scene,room)
    }
    if (/最终决定保密|不得剧透|结局保密|不可揭晓/.test(part.action) && /字幕|小字|显示|上屏/.test(part.action))
      notes.push(id+' 可能把制作要求当成可读文案。若已在上游剧本中，只向 human_decision 报告，保留原文等待决定。')
    if (!/\[\d+(?:\.\d)?-\d+(?:\.\d)?s\]/.test(part.action) && /快速闪现|依次闪现|蒙太奇|交替切换|快速切换/.test(part.action))
      notes.push(id+' 疑似包含多个剪切点，核对是否应分列并分配时长。')
    if (!part.dialogue?.length || !/说出|张嘴|开口|念出/.test(part.action)) continue
    const sounds = beats.filter(b=>part.beat_ids?.includes(b.beat_id)).map(b=>b.sound).join(' ')
    if (part.dialogue.every((line:any)=>line.audio_source ? line.audio_source !== 'live' : /画外音|回放|录音播放/.test(sounds)))
      notes.push(id+' 有现场说话动作，核对画外声音或回放是否被安排成现场口型。')
  }
  for(const [scene,groups] of rooms) if(groups.size>1)
    notes.push('同一场景「'+scene+'」有多个 scene_group_id：'+Array.from(groups,([key,ids])=>key+' 对应 '+ids.join('、')).join('；')+'。若仅机位或景别变化，请统一场景组并保留各镜自己的取景。')
  notes.push(...promoTiming(parts),...paceWindows(parts))
  if (timed && !spoken) notes.unshift(opening.join('、')+' 覆盖开头三秒，未列对白或未标明该段起声。请核对画面或声音能否独立传达矛盾。')
  if(brief?.target_duration_ms && timed)
    notes.unshift('全片目标 '+brief.target_duration_ms/1000+' 秒，'+(data.shots?'分镜合计 ':'剧本粗估 ')+ms/1000+' 秒。核对是否压缩了必要表演，单凭秒差不退稿。')
  if(brief?.ending_constraint){
    const tail=parts.at(-1)
    notes.unshift('收尾要求 '+brief.ending_constraint+' 核对实际最后动作和落幅 '+String(tail.action??'').slice(-220)+' '+(tail.end_state??''))
  }
  return notes
}

// Only surface explicit inscriptions for the requested object. Never infer a side from a shot.
export function inscriptionFacts(source:string, request:string) {
  const name=request.match(/「([^」]+)」/)?.[1] ?? request
  const facts=[...source.matchAll(/(圣旨|诏书|卷轴|碗|杯|瓶|盘|盒|袋|照片|合照|卡片|信封|相框|手表|吊坠|戒指)(底部?|背面|正面|侧面|内侧|外侧|内壁|外壁)(?:上)?(?:分别|各)?(?:写|印|刻|绣|标)(?:着|有)[^，。；！？\n]{1,60}/gu)]
  return facts.filter(m=>name.includes(m[1]) || (m[1]==='合照' && name.includes('照片')))
    .map(m=>({quote:m[0],surface:m[2].replace(/^底部$/,'底')}))
}

export function ambiguousMasterLight(prompt:string) {
  const light='(?:吊灯|壁灯|顶灯|台灯|落地灯|日光|月光|窗光|自然光|光源|灯光)'
  return new RegExp(light+'(?:或是?|或者|／|/)[^。，、；\\n]{0,6}'+light).test(prompt.replace(/\s/g,''))
}

// Framing instructions such as “鼻梁和下巴居中” do not describe an individual's features.
export function missingPortraitDetails(body:string, checks:string[]) {
  const visible=body.replace(/鼻梁和下巴居中|双眼直视镜头|完整保留发际线、下巴与耳朵/g,'')
  const regions:[string,RegExp][]=[
    ['脸部轮廓',/脸型|脸形|脸部轮廓|面部轮廓|下颌|颧骨|方脸|圆脸|长脸|鹅蛋脸|瓜子脸/],
    ['眉眼',/眉|眼型|眼形|眼距|眼尾|眼角|眼皮|双眼睑|单眼睑|杏眼|丹凤眼/],
    ['鼻唇',/鼻头|鼻尖|鼻翼|鼻子|鼻梁|唇形|嘴唇|唇峰|薄唇|厚唇|上唇|下唇/],
  ]
  const missing=regions.filter(([,pattern])=>!pattern.test(visible) && checks.some(c=>pattern.test(c)))
  return missing.map(([name])=>name)
}

// Extract only explicit, single-holder openings. Never infer ownership from a name on a prop.
export function openingFacts(start:string, characters:{name:string}[] = []) {
  const names=characters.map(c=>c.name).filter(Boolean)
  const facts:{holder:string,quantity:string,object:string,separate:boolean}[]=[]
  for (const sentence of start.split(/[。；！？\n]/)) {
    const pair=sentence.match(/(?:拿起|捧着|拿着|握住|端着|举起|手持)(两[只张个本杯把瓶枚件块])([^，。；]{1,35}?)(?:缓缓|慢慢|逐渐|向|往|靠拢|靠近|[，。；]|$)/u)
    if (!pair) continue
    const subject=sentence.slice(0,pair.index)
    const owners=names.filter(n=>subject.includes(n))
    if (owners.length!==1 || /各自|分别|每人|两人|一起|没有|并未|尚未|让|请|要求/.test(subject)) continue
    const object=pair[2].split('的').at(-1)?.trim()
    if (!object || object.length>8 || /[和与、]/.test(object)) continue
    const separate=/靠拢|靠近/.test(sentence) && !/向|往|朝|走近/.test(sentence.slice(pair.index)) && !/已.*(?:相碰|接触|碰到)/.test(sentence)
    facts.push({holder:owners[0],quantity:pair[1],object,separate})
  }
  return facts
}

export function holdingConflict(facts:ReturnType<typeof openingFacts>, prompt:string, names:string[]) {
  for(const {holder,quantity,object,separate} of facts) {
    const noun=object.at(-1)!
    const parts=prompt.split(/[。；，\n]/).filter(part=>!/(?:未|不|没有|禁止|避免|并非|尚无)/.test(part))
    const shared=parts.some(part=>part.includes(noun) && /(?:两人|双方|二人).{0,6}(?:各|分别).{0,5}(?:拿|捧|握|持|端)/.test(part))
    const other=parts.some((part,i)=>names.some(name=>{
      if(!name || name===holder || !part.includes(name) || part.includes(holder)) return false
      const after=part.slice(part.indexOf(name)+name.length)
      return /^(?:的)?(?:左手|右手|手|双手)?(?:正|紧紧|轻轻|分别|则|也)?(?:握持|握住|拿着|拿起|捧着|端着|手持)/.test(after) &&
        (after.includes(noun) || after.includes('另一'+quantity[1]) || (part.startsWith('由') && parts[i-1]?.includes(noun)))
    }))
    if(shared || other) return '起幅由'+holder+'单独拿着'+quantity+object+'，不要分给其他人。'
    if(separate && parts.some(part=>part.includes(noun) && /(?:已经|刚刚|刚|已|正|轻轻)(?:相碰|接触|碰撞|贴合|碰到)|碰撞瞬间/.test(part) && !/即将|快要|将要|之前|手指/.test(part)))
      return '起幅时'+quantity+object+'仍在靠近，边缘留出可见间隙，接触放在后续动作。'
  }
  return ''
}

// Require a positive account only for a visible close-up of a pair coming together.
export function visiblePairIssue(facts:ReturnType<typeof openingFacts>, framing:string, body:string, composition:string, action:string) {
  const first=framing.split(/随后|再拉|之后|→|->/)[0]
  for (const {holder,quantity,object,separate} of facts) {
    if (!separate || !/特写|近景/.test(first) || !first.includes(object)) continue
    const held=body.split(/[。；\n]/).some(part=>part.includes(holder) && part.includes(object) &&
      /拿|握|托|捧|端|持|扶|抓/.test(part) && (part.includes(quantity) || /各一|各自一|各.{1,4}一|一手一|左右各|分别.{0,8}左右/.test(part)))
    if (!held) return '首帧须明确持物人及全部数量。可写「'+holder+'独自握着'+quantity+object+'，左右手各一'+quantity[1]+'，边缘留有窄缝」。'
    if (/覆[盖上].{0,14}手背/.test(action) &&
        (body+'。'+composition).split(/[。；，\n]/).some(p=>!/(?:未|没有|不|避免|即将)/.test(p) && /交叠的手|手.{0,4}交叠|指尖.{0,4}触.{0,10}手指/.test(p)))
      return '手与手的接触在随后发生，首帧和构图均只呈现持物人的双手。'
  }
  return ''
}

// Flag explicit contradictions only. The reviewer handles uncertain visibility.
export function openingConflict(framing:string, prompt:string, premise='', start='', action='') {
  const visible=prompt.replace(/(?:不可见|不出现|未见|看不到|禁止|避免|不展示|不露|看不清)[^，。；\n]*/g,'')
  for (const clause of visible.split(/[，。；\n]/)) {
    if (/未|不|没有|禁止|避免|[“「]/.test(clause)) continue
    if (/(?:手|指尖|手臂|脚|身体|头部|视线|肩膀|姿势|站位).{0,28}或(?:者)?(?:刚|正|已|轻|自然|仍|悬|搭|放|握|垂|落|靠|抬|低|停|离|触|扶|撑|坐|站|转|朝|看)/.test(clause))
      return '同一时刻只写一个可见姿态。删除备选并明确接触点，原句「'+clause.slice(0,85)+'」'
  }
  if (/接触或悬|接触或靠近|(?:对面|左侧|右侧|一侧|前景|中景|后景|坐姿|站姿)[（(]?或(?:侧后方|前景|中景|后景|左侧|右侧|站姿|坐姿)/.test(visible))
    return '首帧须选定唯一站位和接触状态，删除未选的替代方案'
  if (/过肩|肩后/.test(framing) && visible.split(/[。；\n]|对面|远处|后景|背景|中景|另一人|画面另|反射|镜中|转头|回头|侧脸|而她|而他/).some(part=>
    /(?:背影|背对镜头|后脑勺).{0,100}(?:眉头紧锁|双眼含泪|嘴角上扬)/.test(part)))
    return '过肩镜头只写背向人物可见的肩背、后脑与姿态，面部表情留给对面人物'
  const cover=/覆[盖上].{0,14}手背|盖在.{0,12}手背/
  if (/靠拢|靠近|尚未接触/.test(start) && !cover.test(start) && cover.test(action) &&
      cover.test(visible.replace(/(?:未|没有|即将|尚未|还没|准备)[^。，；]*/g,'')))
    return '首帧仍处在靠近阶段，覆盖手背属于后续动作，起幅保留间隙'
  const first=framing.split(/随后|再拉|之后|→|->/)[0]
  if (/特写/.test(first) && /手部|桌面|手指|手背/.test(first) &&
    /双手.{0,7}(?:膝上|腿上)|面部清晰可见|双手自然下垂.{0,20}眼神/.test(visible))
    return '起幅为桌面手部特写，只保留画框中的手、物件和接触点，拉远后再写人物全身与眼神'
  for(const fact of inscriptionFacts(premise,visible)){
    const object=fact.quote.split('底')[0]
    if(fact.surface==='底' && new RegExp(object+'(?:沿|身|壁|口|外侧|侧面)[^。，；\\n]{0,12}(?:写有|写着|手写|刻着|标有|印有|字样|字迹|汉字)').test(visible))
      return '标记位置与原作冲突，原文「'+fact.quote+'」。被遮挡时省略字样，禁止挪到其他表面'
  }
  return ''
}
