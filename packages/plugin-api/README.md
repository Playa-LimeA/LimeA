# LimeA 插件契约

本包只提供类型：版本 1 搜索插件使用 `SearchPluginContext`、`WebSearchProvider`，版本 2 插件使用 `AbilityPluginContext`、`SpeechChannelProvider`；浏览器面板类型由 `@limea/plugin-api/browser` 导出。均通过 `import type` 引入。运行时由 LimeA 传入上下文，不需要携带 Cordis 或导入应用内部模块。

接口版本 2 支持可信本地搜索与语音渠道，版本 1 搜索接口保持兼容。搜索说明见 `docs/search-plugins.md`，语音说明见 `docs/speech-plugins.md`；可导入示例分别为 `examples/search-provider` 和 `examples/speech-plugin`。本包随源码提供，可用包管理器打包后供插件项目安装；尚未发布到公共包仓库。
