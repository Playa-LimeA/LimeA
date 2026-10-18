# LimeA 插件契约

本包只提供类型，插件使用 `import type` 引入 `SearchPluginContext`、`WebSearchProvider`。运行时由 LimeA 传入上下文，不需要携带 Cordis 或导入应用内部模块。

首版接口版本为 1，仅支持可信本地搜索来源插件。完整说明见仓库 `docs/search-plugins.md`，可导入示例见 `examples/search-provider`。本包随源码提供，可用包管理器打包后供插件项目安装；尚未发布到公共包仓库。
