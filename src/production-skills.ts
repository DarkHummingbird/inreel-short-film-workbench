import { hash } from './common.ts'
import { readFileSync } from 'node:fs'

const sceneSkill = readFileSync(new URL('../contracts/skill-sources/scene-view-planner/SKILL.md', import.meta.url), 'utf8')
const blockingSkill = readFileSync(new URL('../contracts/skill-sources/director-agent/references/blocking-and-performance.md', import.meta.url), 'utf8')

export type SkillRecord = {
  id: string, instruction: string, version?: string, source: string,
  mode: 'prompt_injection' | 'renderer_only', injected_to_model: boolean,
  executed_steps: string[], license: string, adaptation: string, not_executed: string[],
}
const skills: Record<string, SkillRecord> = {
  layout_render: {
    id:'scene-view-planner-and-director-blocking', version:'1.0.0', instruction:sceneSkill + '\n\n' + blockingSkill,
    source:'contracts/skill-sources/scene-view-planner/SKILL.md + contracts/skill-sources/director-agent/references/blocking-and-performance.md',
    mode:'renderer_only', injected_to_model:false, executed_steps:['floorplan.py'], license:'MIT + project rules',
    adaptation:'先用场景组固定物和本镜出场人物生成本镜布局初稿，再由编导拖动核对固定物、人物起终点、路线和机位；最终坐标交给本地 floorplan.py 绘制标准俯视图。',
    not_executed:['场景图自动识别','多视角反打闭环','四宫格总检'],
  },
  storyboard: {
    id: 'video-storyboard-adapted',
    version: '1.3.0',
    source:'contracts/skill-sources/video-storyboard/SKILL.md',
    mode:'prompt_injection', injected_to_model:true,
    executed_steps:['agent_prompt'], license:'来源仓库未随附独立许可证；仅在本项目内按其方法改编并保留来源',
    adaptation:'保留人物、服装、道具和空间连续，镜头变化与动作节拍要求；增加场景组复用判定；改为输出本项目分镜 JSON，不生成 PNG/Markdown 文件。',
    not_executed:['scene-XX.png 图片表格','scene-XX.md 文件导出','九宫格图片生成'],
    instruction: `按 video-storyboard 的连续性和镜头变化方法完成本次分镜：
1. 每个非空镜头必须推进动作、改变情绪或增加压力，不能只是重复构图。相邻镜头应变化景别、机位、人物姿态、手势、道具关系、前后景或运动方向，同时保持故事节奏。
2. 人物身份、脸、年龄、发型、体型、肤色、服装、鞋和配饰必须连续。关键道具的外形、颜色、数量和持物手保持一致。空间中的门窗、固定物、行动方向、光源方向、时间和天气不得无理由跳变。
3. 每个镜头写清一个主要动作节拍、起始状态、可见动作和结束状态。复杂动作拆成可分别生成的镜头，动作相位要能接上。
4. 在后镜 continuity 中记录前后镜号、为何此刻切镜、前镜最后可见画面、后镜第一帧与声音如何承接。若用反应或道具特写转移视线，写明切点动机和两侧承接锚点。
5. 保留已确认对白及 line_id、说话人和文本。
6. 同一真实空间、时间和固定物使用同一个 scene_group_id，不同景别或机位不能拆成新场景；每个镜头都必须填写 scene_group_id。只返回当前产品要求的分镜 JSON；不要创建或声称已生成 storyboard/scene-XX.png、scene-XX.md 或九宫格图片。`,
  },
  art: {
    id: 'image-prompt',
    version: '1.7.0',
    source:'src/production-skills.ts#art', mode:'prompt_injection', injected_to_model:true,
    executed_steps:['agent_prompt'], license:'project',
    adaptation:'项目内图像提示词规则。',
    not_executed:[],
    instruction: '本 Agent 统一负责人物、场景、道具和空间方案，均以已确认剧本与分镜为事实来源。主视角存在时，它还是空间布局的视觉母版：layout 输入会同时附带主视角图片，必须先实际读图，以图片中可见的门、柜台、纸箱、通道、遮挡和左右关系为准，再用 primary_view.prompt 补足画外空间；不得用另一套文字想象覆盖图片事实。坐标遵循 N=+y、S=-y、E=+x、W=-x；对象 x、y 是中心，w 是东西宽度，h 是南北深度。机位朝向必须指向它声称正在看的对象。layout 模式输出固定物、必须保留的服务区和通行区、各镜机位和人物动线，不重复规划剧情道具；每个柜台或桌子必须有服务站立区，净空区不得被实体或家具内凹误占，无法从主视角确认时要写 assumption。prop_plan 单独从剧本动作、对白、持物和状态变化中整理唯一道具，同一实物只列一次，固定陈设不单独生成，剧情手持物、特写物和跨镜复用道具只生成一次。每个道具的 shot_ids 只列需要独立参考的特写、手持、触碰、状态变化或识别关键镜头，不把仅仅处于同一场景的镜头全部绑定。角色图突出辨识点和固定服装。关键帧仅描述一张静止画面，明确入画人物、站位、机位、光源和关键道具。逐一说明参考图对应的角色，画外说话人不入画。场景包采用“一张图一个视角”：主视角必须生成，真实俯视、进门和反向只在空间移动、遮挡、入口关系或多机位确实影响连续性时按需生成；不同视角分别生成、分别重抽，不把多视角拼成一张图；技术坐标图只由本地 floorplan.py 绘制，并把净空区以虚线标出。反向与侧视按 180°/90° 机位关系推演，门窗和固定物数量不得变化。道具参考聚焦单个道具的完整外形和材质，不加入人物、手部、场景陈设或多种时间状态拼图。用避错字段列出不能换掉的外观和道具。',
  },
  scene: {
    id: 'scene-package-adapted',
    version: '1.5.0',
    source: 'contracts/skill-sources/scene-view-planner/SKILL.md + src/production-skills.ts#art',
    mode: 'prompt_injection',
    injected_to_model: true,
    executed_steps: ['agent_prompt'],
    license: 'MIT + project rules',
    adaptation: '把 scene-view-planner 的机位几何、方向换算和最终四宫格复核改成场景包工作流；每个视角独立生成，俯视图仍由 floorplan.py 确定性绘制。',
    not_executed: ['从单张照片自动识别全部空间布局', '多个视角自动批量生成'],
    instruction: `场景组工作流：
1. 一个 scene_group_id 只建立一个场景包，但视图数量和类型按镜头需求决定，不得默认四视图全生成。一次性区域、单镜头或没有明确空间移动要求的外景只需主视角；室内多镜、人物移动、多人遮挡、入口关系或多个机位确实影响连续性时，才需要技术布局、真实俯视和按需的进门/反向视角。主视角始终是视觉母版；需要技术图时必须按当前主视角反推，不能另造一套房间坐标。
2. 主视角是所有场景视角的必需视觉母版。技术俯视坐标图和真实俯视场景图是可选的几何与一致性参考；有则用于核对，没有不得阻断其他视角。技术图未记录当前主视角版本或与主视角冲突时，只能标记为待校准，不能作为后续视角的事实依据。
3. 技术俯视坐标图由本地 floorplan.py 绘制；真实俯视场景图由图像模型单独生成，必须有材质、光线、家具和空间感，不能是白底 CAD。
4. 每个视角独立生成、独立准备提示词并独立确认，每次只生成一个视角。真实俯视场景图必须以主视角为主要参考并描述完整房间边界、地面、四向墙面、门窗、通道、固定物和光照方向，不能只画一块地面；技术坐标图可选。进门和反向视角同样只需主视角，俯视场景图与技术坐标图存在时再额外接入。
5. 反向视角按原机位旋转 180°，侧视按 90°。有俯视参考时据此推导左右互换、遮挡和可见固定物；没有时只依据主视角与已确认文本保守推断，不得凭空新增门窗或陈设。
6. 同一场景包内门、窗、固定物数量与材质必须一致。不得把多视角拼进一张生图。
7. 场景布局必须同时描述实体和负空间：柜台、桌子要有关联的服务站立区；门口、柜台两侧和人物移动路径要有通行净空。服务区与固定物实体不得重叠，L 形或折角家具的内凹必须是可站人的地面，不得被当成实心台面。
8. 场景布局不重复整理道具清单。固定陈设只在布局标为场景陈设；剧情道具由同一美术 Agent 的 prop_plan 模式单独识别，手持物、剧情特写物和跨镜复用道具只生成一次，并且只绑定到真正需要独立道具参考的特写、手持、触碰、状态变化或识别关键镜头。
9. 全部视角确认后，四宫格只用于最终位置、风格和数量一致性检查；检查图不是场景事实来源。`,
  },
  vfx: {
    id: 'visual-video-adapted',
    version: '1.2.0',
    source:'contracts/skill-sources/visual-video/SKILL.md + references/dramaturgy.md + references/universal-rules.md',
    mode:'prompt_injection', injected_to_model:true,
    executed_steps:['agent_prompt'], license:'CC BY 4.0 · Serge Shima · github.com/smixs/visual-skills',
    adaptation:'只采纳戏剧公式、三细节检查、单一主动运镜、结尾画面、参考图职责和去空词规则，并适配现有 Wan/百炼单镜 JSON 契约。',
    not_executed:['Seedance/Kling/Veo 专属语法文件','多模型语法自动选择','模型能力之外的镜头拆分'],
    instruction: `按 visual-video 的可执行方法组织当前单镜：
1. 写清人物此刻想要什么、受到什么阻碍、人物与空间的关系，以及观众第一眼应看哪里。每个镜头只保留一个主要剧情变化。
2. 每个镜头至少落实三项具体细节：一个环境压力，一个身体微动作，一个声音锚点或反复出现的视觉母题。不要把“难过、紧张、压抑”直接当画面，要写成下颌收紧、呼吸停半拍、手指反复捏住提绳等可观察动作。
3. 只安排一个主要机位运动，并写出运动原因。说明主体动作如何从前段、中段走到末段，最后停在哪个可见的结尾画面。不要堆叠推、拉、摇、移。
4. 优先具体自然语言，禁止用“电影感、大片感、高级感、8K、masterpiece、stunning”等空词替代物理事实。负面约束聚焦当前镜头真实风险。
5. 每张参考图写明用途和应继承、应忽略的属性。只要求当前 capabilities 支持的输入和参数，不虚构服务商能力。
6. 相邻镜头只作为切点约束，把需要匹配的位姿、动作阶段、视线、道具和声音写进 video_prompt，不把相邻镜动作塞进当前镜头。
7. 改编自 Serge Shima 的 visual-skills，许可证 CC BY 4.0；来源 github.com/smixs/visual-skills。`,
  },
}

export function productionSkill(agent: string, task = '') {
  const skill = ['location_reference','location_view'].includes(task) ? skills.scene : skills[agent]
  return skill && { ...skill, version: skill.version ?? '1.0.0', fingerprint: hash(skill.instruction) }
}

export function composeSkillPrompt(skill?: ReturnType<typeof productionSkill>) {
  if (!skill?.injected_to_model) return ''
  return `\n本次任务工作方法（${skill.id}@${skill.version}）：\n${skill.instruction}`
}
