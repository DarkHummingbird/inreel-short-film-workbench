# InReel 的 Skill 来源与接入方式

网站的「Agent 与 Skill」按任务展示当前加载的规则。详见[创作方法与来源](ADAPTATIONS.md)。

## 原有参考资料

| 下载目录 | 来源 | 产品内状态 |
| --- | --- | --- |
| director-agent | https://github.com/SHIFT-R/director-agent | 参考，未作为独立 Agent 注入；当前仅将 blocking 参考文本登记到 layout Skill 记录 |
| video-storyboard | https://github.com/fanshuning/agentara-skills/tree/main/skills/aigc/video-storyboard | `prompt_injection`：MIT · agentara。连续性、镜头变化、动作节拍、脚本意识和场景组复用已改编进分镜 Agent；同一真实空间共用一个 `scene_group_id`；不执行 PNG/Markdown/九宫格文件输出 |
| visual-video | https://github.com/smixs/visual-skills/tree/main/video | 视效采用动作动机、可见反应、按需运镜、落幅与参考图分工。保留 Serge Shima 的 CC BY 4.0 署名，未选中的模型专属文件不加载 |
| scene-view-planner | https://github.com/EdwinZDZ/scene-view-planner | `prompt_injection`：场景包按实际需求生成主视、真实俯视、进门、反向中的必要视角，各视角独立生成并选择参考；`renderer_only`：用 `floorplan.py` 生成只供几何核对的技术坐标图。四宫格只做最终检查；未执行单图自动识图与自动批量生成；MIT |

应用加载 `src/production-skills.ts` 中登记的指令。俯视图任务读取场景 Skill 和项目已有导演调度规则并运行其绘图脚本；分镜和镜头生成使用从上述来源改编的可执行规则。每个新任务保存所用指令、版本、来源、许可证、本项目改编、未执行部分、执行模式、是否注入模型和内容指纹。

`prompt_injection` 表示指令会拼入真实 Agent 请求；`renderer_only` 表示只执行本地工具，不能把任务里的 `skill` 字段当作完整 Skill 方法论已运行。

### 宣推文字制作

`promotion/` 下的制片、创意、编剧、分镜和导演专项方法按项目目标选用。编剧按目标片长安排体量，段落估时可选。分镜按连续表演与拍摄条件分组，程序编译切点、起声编号和顺序。导演先通读，返工时只核对采纳的意见和直接影响。原创项目与宣推项目复用通用拍摄方法，各自遵守本项目的剧情和收尾要求。文字审核按产物选择 `review/` 下的核查方法。
