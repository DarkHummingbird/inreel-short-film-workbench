# InReel 中的场景规划

保留 [EdwinZDZ 的上游项目](https://github.com/EdwinZDZ/scene-view-planner)中供制作使用的 [Skill](SKILL.md)、[坐标约定](references/cad_symbols.md)、[机位几何](references/camera_geometry.md)、[空间推断](references/scene_inference.md)及 [MIT 许可证](LICENSE)。上游的教学示例和展示图片可在来源仓库查看。

按[安装说明](../../../README.md)在项目根目录建立 .venv-scene 并安装 [Python 依赖](requirements.txt)。运行 npm run doctor 检查配置。编导在素材页核对空间和机位，应用调用 [floorplan.py](scripts/floorplan.py) 绘制技术坐标图。供手工复核的 [make_grid.py](scripts/make_grid.py) 不会自动执行。
