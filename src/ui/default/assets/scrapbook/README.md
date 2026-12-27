# 手账主题素材

从本地 `scrapbook-ui` 图标库的 `assets/icons` 中按需收录，保留许可注释。运行、构建和分发均直接使用本目录，不需要安装技能或连接网络。

- `agent/` 保存按功能绘制的手账图标，以原文件名注册到 `components/scrapbook-icons.ts`。其中 MCP 图标参考[官方标志](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/blog/static/favicon.svg)重绘。
- `agent/` 中的 `side-chat.svg`、`quote-message.svg`、`restore-chat.svg`、`wrap-code.svg`、`heart.svg` 和 `comment.svg` 为项目补绘。爱心通过 `#sb-liked` 区分已赞状态，思考图标增加了静态状态 `#sb-still`，复制、播放和置顶图标沿用素材内置的状态切换。
- `providers/` 为非官方的模型与服务商手账插画。映射在 `components/scrapbook-model-icons.ts`。用户选择的图标优先，未收录的品牌沿用默认素材。
- `ornaments/` 和 `tape/` 的装饰、纸胶带来自 AI 公寓手账素材。

新增图标时保留原始来源说明，检查是否自包含且没有脚本或外部请求。在实际使用尺寸下检查清晰度和选中、禁用状态。
