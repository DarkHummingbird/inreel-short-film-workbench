# InReel 第三方资料与改编说明

以下许可分别对应表中的上游材料。项目内的中文规则、具体用途和未执行步骤见[接入说明](contracts/skill-sources/README.md)和[改编记录](contracts/skill-sources/ADAPTATIONS.md)。

| 来源与作者 | 随包材料 | 许可及使用方式 |
| --- | --- | --- |
| [agentara · video-storyboard](https://github.com/fanshuning/agentara-skills/tree/dc8888d0a5faa78aaabc35f0bf7a8d446c1854ff/skills/aigc/video-storyboard) | [原始 Skill](contracts/skill-sources/video-storyboard/SKILL.md) | [MIT，Copyright (c) 2026 agentara](contracts/skill-sources/video-storyboard/LICENSE)。连续性和节拍方法改编为[分镜指令](contracts/skill-sources/promotion/shot-design.md)，输出项目 JSON。 |
| [SHIFT-R · director-agent](https://github.com/SHIFT-R/director-agent) | [人物调度参考](contracts/skill-sources/director-agent/references/blocking-and-performance.md) | [MIT，Copyright (c) 2026 SHIFT-R](contracts/skill-sources/director-agent/LICENSE)。选用空间与表演规则。 |
| [EdwinZDZ · scene-view-planner](https://github.com/EdwinZDZ/scene-view-planner) | [指令、参考及绘图工具](contracts/skill-sources/scene-view-planner/README.md) | [MIT，Copyright (c) 2026 EdwinZDZ](contracts/skill-sources/scene-view-planner/LICENSE)。项目另写接入说明，按需生成视角，由编导确认布局。 |
| [Serge Shima · visual-skills/video](https://github.com/smixs/visual-skills/tree/main/video) | [dramaturgy](contracts/skill-sources/visual-video/references/dramaturgy.md)、[universal-rules](contracts/skill-sources/visual-video/references/universal-rules.md) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。保留两份原始参考，另以中文改编[视效执行指令](contracts/skill-sources/promotion/video-direction.md)，调整运镜、动作与收尾。原文中提及的其他模型资料见上游。 |

Node 依赖由 [package-lock.json](package-lock.json) 锁定，Python 依赖见 [requirements.txt](contracts/skill-sources/scene-view-planner/requirements.txt)。安装后的包各自保留其许可。本页只说明第三方材料的来源与适用范围。
