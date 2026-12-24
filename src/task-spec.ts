import {canonical,check,hash} from './common.ts'
import {contracts} from './contracts.ts'
import {skillCatalog} from './skill-catalog.ts'
import {reviewMethods,reviewGuide} from './review-policy.ts'
import {productionSkill} from './production-skills.ts'
import {firstViewPrompt} from './promo-audience.ts'
import {beforeSection,checkFragment,sectionText} from './rule-fragments.ts'
export {beforeSection,checkFragment,sectionText}

const duties={
  producer:['原作、人物说法、用户要求、补写建议','整理需求与人物差异','运营','E01 E02 E20'],
  creative:['制片稿、人物、必保项','提出两案和观众判断变化','编导选案','E03'],
  writer:['已选创意、角色和原作时序','编写事件、发言和知情时点','导演','E04 E05'],
  director:['本阶段的可见证据和授权目标','派工、审读或裁决，不改批准事实','编导','E01 E05 E09'],
  storyboard:['已批准的制作剧本和行号','安排切点、起声和动作','导演','E04 E05 E07'],
  art:['已选角色、场景和参考用途','产出指定类型的视觉方案','编导','E02 E06 E08 D01'],
  vfx:['已批准镜头、时间窗和参考绑定','描述相机、动作和表演','编导','E10 E11 E12'],
  text_review:['当前候选、上游证据和合规规则','报告问题与验收依据，不写入候选','程序校验与导演裁决','E09 E10 E13'],
  text_revision:['用户选区、当前版本与硬约束','只建议修改选区，等待用户采用','发起人','E02 E14'],
  post:['已确认语言、剪辑、声音、字幕和文件','执行指定交付步骤','独立审核','E15 E16'],
}
const art={
  reference:'人物身份、要求与定妆布局',prop_plan:'剧本道具及出现段落',prop_reference:'道具身份、朝向和标记面',
  location_reference:'同场主视角',location_view:'同场主视角与补视方向',layout_plan:'有实图才允许视觉校准',
  layout_render:'已确认空间坐标，仅本地绘制',blocking_plan:'本镜站位和机位',keyframe:'零时刻状态',
  visual_board:'全段切点及动作',repaint:'底图与指定重绘区域',
}
const local=new Set(['rough','music','crop','layout_render','preview','assemble','post'])
export function localTask(plan:any){
  return local.has(plan.task)||plan.task==='translate'&&plan.language==='zh-CN'
}
function duty(agent:string,task:string){
  const row=duties[agent]
  check(row&&!(agent==='art'&&!Object.hasOwn(art,task)&&task!=='art'),'缺少岗位任务规格 '+agent+'/'+task,'rules',422,'rule_incomplete')
  const [basis,action,reviewer,cases]=row
  const scope=agent==='art'?art[task]:null
  const post={translate:'按批准行号逐句翻译，保留说话人',dubbing:'只为选定行和语种配音',
    preview:'核对字幕、声音和剪辑清单后本地预览',assemble:'按已确认交付清单本地合成',
    music:'本地准备配乐',rough:'按画面基准制作本地粗剪',crop:'按指定范围本地裁切'}
  const allowed=scope?task==='layout_render'?'按已确认坐标绘制本地俯视图':action+'，限'+scope:agent==='post'?post[task]??action:action
  return {allowed:[allowed],evidence:[basis,...(scope?[scope]:[])],reviewer,
    stop:['依据失效','超出授权范围','达到预算或补正上限'],acceptance:cases.split(' ')}
}
export function catalogSnapshot(){
  return skillCatalog().map(({agent,methods})=>({agent,system:contracts[agent].fingerprint,
    methods:methods.map(({id,task,fingerprint,version,source,instruction})=>({
      id,task,fingerprint,version,source,shown:hash(instruction),acceptance:duty(agent,task).acceptance
    }))}))
}
const digest=(value:any)=>hash(canonical(JSON.parse(JSON.stringify(value))))
export function taskSpec(plan:any,skill:any,prompt:string|null,output:any){
  const task=plan.task
  const agent=task==='layout_render'?'art':plan.agent??'post'
  const goal=plan.input?.brief?.goal??plan.input?.project_settings?.goal??'general'
  const capability=localTask(plan)?'local':task==='dubbing'?'speech':
    task==='layout_plan'&&plan.input?.layout_context?.primary_view?.asset_ref?'vision':'text'
  const mode=[plan.input?.mode,plan.input?.review_type,plan.language,plan.video_mode,skill?.grouped?'grouped':skill?.id,plan.prompt_only?'prompt_only':null]
    .filter(Boolean).join('/')||capability
  const stage=capability==='local'?'local':agent==='director'?(plan.input?.review_material?'review':'dispatch'):
    agent==='text_review'?'review':'main'
  const contract=contracts[agent]
  checkFragment(contract.prompt,agent)
  const required=agent==='art'&&Object.hasOwn(art,task)||['storyboard','vfx','text_review'].includes(agent)||
    goal==='series_promotion'&&(['producer','creative','writer'].includes(agent)||agent==='director'&&stage!=='dispatch')
  if(required||skill)checkFragment(skill?.instruction,agent+'/'+task)
  if(skill)check(hash(skill.instruction)===skill.fingerprint,'规则正文与版本指纹不一致','rules',422,'rule_incomplete')
  if((plan.agent||task==='translate')&&capability!=='local'){
    check(prompt?.trim()&&output&&(!skill?.injected_to_model||prompt.includes(skill.id+'@'+skill.version)&&prompt.includes(agent==='director'?beforeSection(skill.instruction,'## 返工核对'):skill.instruction)),
      '系统指令、交付结构或工作方法不完整','rules',422,'rule_incomplete')
  }
  return {key:[agent,task,goal,mode,stage].join(':'),agent,task,goal,mode,stage,capability,...duty(agent,task),
    output_kind:capability==='speech'?'audio':capability==='local'?task:task==='translate'?'translation':agent,
    input:plan.agent?digest(contract.inputSchema):null,output:output?digest(output):null,
    prompt:prompt?hash(prompt):null,skill:skill?{id:skill.id,version:skill.version,source:skill.source,
      fingerprint:skill.fingerprint,injected:!!skill.injected_to_model&&capability!=='local'}:null}
}

// Bind each subcall to its own material. The transport separately fingerprints
// the final provider-specific system message and projected response format.
export function callSpec(role:string,request:string,system:string,input:any,parent?:ReturnType<typeof taskSpec>){
  const agent=role==='review_recheck'?'text_review':role==='translate'?'post':role
  const fragments:{id:string,fingerprint:string}[]=[]
  const add=(id:string,text:string)=>{
    check(system.includes(checkFragment(text,id)),'缺少运行规则 '+id,'rules',422,'rule_incomplete')
    fragments.push({id,fingerprint:hash(text)})
  }
  let stage='main'
  if(request.startsWith('director_first_view')){
    stage='first_view'
    check(input.task==='first_view'&&Object.keys(input).every(k=>['task','rows','opening_ids'].includes(k))&&
      Array.isArray(input.rows)&&Array.isArray(input.opening_ids)&&input.opening_ids.every(id=>typeof id==='string')&&
      input.rows.every(r=>Array.isArray(r.dialogue)&&r.dialogue.every(d=>
        Object.keys(d).every(k=>['line_id','voice','text','audio_source'].includes(k)&&(d[k]==null||['number','string'].includes(typeof d[k]))))&&
        Object.values(r.cues??{}).every(value=>typeof value==='string')&&
        Object.entries(r.opening_window??{}).every(([k,v])=>['estimated','until_ms'].includes(k)?['number','boolean'].includes(typeof v):
          ['cues','before','crossing','later'].includes(k)&&Array.isArray(v)&&v.every(value=>typeof value==='string'))&&
        Object.keys(r).every(k=>['dialogue','cues','opening_window'].includes(k)||r[k]==null||['number','string'].includes(typeof r[k]))&&
        Object.keys(r).every(k=>['id','action','sound','start_state','end_state','start_ms','end_ms','dialogue','cues','opening_window'].includes(k))),
      '首次观看只能使用匿名可见声画','first_view',422,'rule_incomplete')
    add('first-view',firstViewPrompt)
  }else if(request.startsWith('director_arbitration')){
    stage='arbitration'
    add('director-ruling',sectionText(contracts.director.prompt,'## 审核裁决'))
    add('promotion-director',sectionText(productionSkill('director','director','series_promotion')!.instruction,'## 审核裁决'))
  }else if(agent==='text_review'){
    const recheck=!!(input.repair_scope||input.director_questions||input.fact_repairs||request.includes('recheck')||request.includes('appeal')||request==='agent_format_retry')
    stage=recheck?'recheck':'review'
    const skill=productionSkill('text_review')!
    if(parent)add(skill.id,skill.instruction)
    const guide=reviewGuide(input.review_type,recheck)
    for(const method of reviewMethods)if(guide.includes(method.instruction))add(method.id,method.instruction)
  }else if(agent==='director'){
    const m=input.review_material
    stage=m?.fields||m?.links||m?.disputes?'repair':m?.previous_changes?.length&&!m.repair_context?'follow_up':m?'review':'dispatch'
    const method=productionSkill('director','director','series_promotion')!
    if(stage==='follow_up'){
      add('director-follow-up',sectionText(contracts.director.prompt,'## 返工核对','## 审核裁决'))
      add(method.id,sectionText(method.instruction,'## 返工核对','## 审核裁决'))
    }else if(system.includes(method.id+'@')&&stage!=='repair'){
      add(method.id,beforeSection(method.instruction,'## 返工核对'))
    }
  }else if(/patch|rework|fields|format/.test(request))stage='repair'
  if(stage==='repair'&&!fragments.length)
    fragments.push({id:agent+'-repair',fingerprint:hash(system)})
  const task=parent?.task??agent
  const base=duty(agent,agent===parent?.agent?task:agent)
  if(stage==='dispatch')Object.assign(base,{evidence:['确认节点、已有版本与阻碍'],allowed:['提出下一步派工建议']})
  if(stage==='first_view')Object.assign(base,{evidence:['匿名声画与起止时间'],allowed:['报告首次理解和证据']})
  if(stage==='arbitration')Object.assign(base,{evidence:['争议项与候选、上游证据编号'],allowed:['仅裁决待核争议']})
  if(parent?.skill?.injected&&system.includes(parent.skill.id+'@')&&agent===parent.agent&&!['director','text_review'].includes(agent))
    fragments.push({id:parent.skill.id,fingerprint:parent.skill.fingerprint})
  return {...base,key:[agent,task,parent?.goal,parent?.mode,stage].join(':'),agent,stage,fragments,system:hash(system)}
}
