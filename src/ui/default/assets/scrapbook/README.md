# 手账主题素材

从本地 `scrapbook-ui` 图标库的 `assets/icons` 中按需收录。原图与许可注释一并保留。运行、构建和分发均直接使用本目录，不需要安装技能或连接网络。

- `agent/` 保存按功能绘制的手账图标，以原文件名注册到 `components/scrapbook-icons.ts`。其中 MCP 图标参考[官方标志](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/blog/static/favicon.svg)重绘。
- `providers/` 为非官方的模型与服务商手账插画。映射在 `components/scrapbook-model-icons.ts`。用户选择的图标优先，未收录的品牌沿用默认素材。
- `ornaments/` 和 `tape/` 的装饰、纸胶带来自 AI 公寓手账素材。

新增图标时保留原始来源说明，检查是否自包含且没有脚本或外部请求。在实际使用尺寸下检查清晰度和选中、禁用状态。
