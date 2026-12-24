# 宣推片创作方法的改编记录

以下资料用于研究创作方法。项目内使用按本地交付格式重新编写的中文指令，未安装原包，运行时无需访问下载目录。保留原有参考资料的署名与许可说明。

## 按任务选取

| 工作环节 | 方法参考 | 在工作台的具体用法 |
| --- | --- | --- |
| [创意策划](promotion/creative.md)与[编剧](promotion/writer.md) | 影视编剧包的 `screenwriter-engine.md`、`shanyin-engine.md`，剧本创作工作室的 `01b-rhythm-matrix.md`、`03-dialogue-expert.md`，男女频短剧编剧资料中的题材动机 | 先还原人物知情和因果，再按观众判断变化安排信息。保留题材辨识度。用可感知的异常建立开场，结尾留一个未决的选择。允许纯视觉开场、沉默和单人戏。 |
| [分镜](promotion/shot-design.md)与[多镜头分组](promotion/video-segment-planning.md) | 分镜构建器的 `PROMPT_DENSITY.md`、`PROMPT_TIMING.md`、`SPATIAL_BLOCKING.md`、`STORYBOARD_ASSETS.md` | 先排观察对象和变化，再试着移除组界。反打或插入镜可以保留在同一次生成内。分组模式只在组级说明衔接。 |
| [视效](promotion/video-direction.md)与[HappyWan 拍摄单](promotion/happywan-video.md) | 情绪表达导演的 `advanced-acting-continuity.md`、`subtractive-expression-prompting.md`、`transition-patterns.md`，电影感运镜 `video-cinematography-1.0.2/references/movements.md` 与微表情案例 | 先确定触发条件，再按可见范围选择动作，并保留尚未改变的状态。运镜有明确目标才移动。程序继续负责原句、镜号与时间轴。 |
| [导演](promotion/director.md)与[首次观看](promotion/first-view.md) | `script-writing-studio` 的 `04-boundary-diagnostics.md`、`05-scene-continuity.md`、`06-advanced-director.md` | 分清观众何时获得信息、前后镜头如何剪接和故事在哪一刻接续。回到预叙时，从先前同一次动作的落幅接起。 |
| [道具规划](art/prop-planning.md)、[道具设计](art/prop-design.md)、[定妆](art/character-design.md)、[视频首帧](art/first-frame-design.md)与[视觉分镜](art/storyboard-visualization.md) | 工作室的 `05-crowd-prop.md`、`05-handoff-output.md`，人物一致性角色卡、图像提示词构建器的静态画面方法 | 按实物数量和时段分配参考。侧面与背面各检查可见特征。首帧只表现零秒，分镜草图按时间推进。沿用用户选择的版式。 |
| [文字审核](promotion/text_review.md)与[分类规则](review/) | 工作室的 `02-rules-granularity-output.md` 和本项目审核职责 | 退改要有本稿和正确上游的证据。仅有镜头偏好时不阻塞。复核机制沿用现有程序，导演对制作争议可引用同一事件的回接依据。 |

## 程序与模型的分工

- 编剧可以在前一段的 `audience_arc.transition_intent` 以“连续表演，”起句说明下一段需要接住什么。[分组建议](../../src/shot-timeline.ts)会降低在那里拆开的优先级。未标注时仍按场所、时间和估时判断。明确跳时或超出单次时长上限时仍须拆开。没有完整估时就由分镜安排。
- [开场核对](../../src/promo-audience.ts)按全片时钟检查局部时间段。起声窗口完全位于前三秒、跨第三秒、第三秒及以后分别处理。没有逐词时间，不能用一句完整回答证明开场已经交代完毕。程序只提供依据。
- 宣推多镜头需要跨组回接时，可以在本组 `continuity` 写“第3段回接 b1_hook 落幅”。段序包括延续段。仅在完整剧情段号唯一、位于更早一组的末尾且目标段存在时，[程序](../../src/promo-continuity.ts)传递 `return_cuts`。同组中间动作直接在该段写明。旧稿简写只能匹配明确句式和唯一来源。没有可靠依据时不猜测。改变被引用的落幅会影响关联视频的适用性。
- [媒体请求](../../src/dashscope.ts)按实发素材的次序标注同一道具的多张参考。合图按真实布局定位，严格首帧只发送首帧。画面中应当有几件物品由原作、道具设定和当前时段共同决定。缺少道具归属信息时不凭图片相似性自动合并。

没有引入第三方包的交互确认、固定性别模板、每镜单独请求、固定时长配额、强制多图、自动安装脚本或外部交付格式。本轮未增加模型调用或审核轮次。

回归入口包括 [开场、分组与回接](../../test/promotion-performance.test.ts)、[多视图和请求预览](../../test/segment-workflow.test.ts)、[导演裁决](../../test/review-arbitration.test.ts)和[技能目录](../../test/review-coverage.test.ts)。
