# LimeA 插件契约

接口版本 9 扩展背景 `BackgroundContext`：提供所属插件的 `command`、资源基址、可见性订阅和受控 `setAppearance`。媒体就绪后激活背景，传入 `null` 或停用会恢复默认外观。需要这些能力的插件声明版本 9；旧版清单继续兼容。详细生命周期及独立回环媒体框架见 `docs/workspace-plugins.md`。

更新后的后台上下文还提供可选的 `images.thumbnail(Uint8Array)`，复用宿主图像解码库。只处理插件传入的字节，不开放路径读取。输入限制 32 MiB、64 MP，输出不超过 320×180 / 128 KiB 的静态 WebP data URL；损坏、不支持或超限返回 `null`。动图封面抽取后续帧避免开场黑屏。兼容旧宿主时先检查 `images`；停用后服务不可调用。

接口版本 4 增加工作区面板贡献，浏览器契约为 `WorkspacePanelModule` 与 `WorkspacePanelContext`，可挂入小游戏或小应用入口；后台继续复用命令、数据目录和清理接口。面板与后台均按可信插件运行，权限声明用于审计，样式隔离不构成系统沙箱。说明见 `docs/workspace-plugins.md`。

本包只提供类型：版本 1 搜索插件使用 `SearchPluginContext`、`WebSearchProvider`，版本 2 插件使用 `AbilityPluginContext`、`SpeechChannelProvider`；浏览器面板类型由 `@limea/plugin-api/browser` 导出。均通过 `import type` 引入。运行时由 LimeA 传入上下文，不需要携带 Cordis 或导入应用内部模块。

接口版本 2 支持可信本地搜索与语音渠道，版本 1 搜索接口保持兼容。搜索说明见 `docs/search-plugins.md`，语音说明见 `docs/speech-plugins.md`；可导入示例分别为 `examples/search-provider` 和 `examples/speech-plugin`。本包随源码提供，可用包管理器打包后供插件项目安装；尚未发布到公共包仓库。

接口版本 5 提供 `AbilityPluginContext.storage`：`openDatabase` 接受库名及1000起的冻结迁移，返回异步 `all`、`get`、`run`、`transaction` 和 `close`。身份、文件位置、独立线程、迁移账本、升级备份和停用关闭由宿主管理。类型见 `storage.d.ts`，说明见 `docs/plugin-storage.md`。需要此能力的插件应声明接口版本 5；旧版本接口保持兼容。

## 版本 6：模型工具和交互

`AbilityPluginContext.tools` 提供声明式注册，`sessions.isRunning()` 用于确认会话是否忙碌。处理器上下文由宿主确定，等待必须响应撤销信号。`WorkspacePanelContext.startRun()` 复用当前会话配置，`onRunStateChange()` 提供忙碌通知。详见 `tools.d.ts` 和主仓库 `docs/workspace-plugins.md`。

面板的只读 `characterName` 提供当前会话绑定版本的角色卡姓名；草稿使用所选角色，空白角色或尚未加载时为 `null`。它在每次读取时返回最新值，不会因为姓名变化重新挂载面板。兼容旧宿主时应处理该字段缺省的情况。

## 版本 7：插件设置界面

清单声明 `"apiVersion": 7, "settings": "settings.mjs"`，即可在「设置 → 插件」卡片显示「设置」按钮。模块导出 `SettingsPanelModule.mount(container, context)`；上下文提供语言、资源基址、撤销信号和自身插件的 `command`。设置不绑定会话或模式，不会自动启动模型；保存复用插件既有后台命令和托管数据库。

宿主提供弹窗、加载失败重试及关闭清理，插件只渲染设置内容，无需自行再弹出窗口。关闭、换语言或重试会撤销旧实例并调用清理函数；异步挂载应处理撤销。入口必须是包内 `.js` 或 `.mjs`，不得复用后台入口。仅启用且加载成功、无需重启的插件可打开，资源继续校验声明与摘要。版本 1—6 保持兼容，声明版本 7 的插件需要更新后的宿主。

更新后的宿主还提供可选的 `context.controls.mount(container, control)`，直接挂载本体的按钮、开关、下拉选择器和单值滑动条，主题和键盘操作跟随本体。插件不需要引入 React 或复制组件样式；挂载点必须在当前设置内容内。返回的句柄通过 `update(完整配置)` 保留控件状态更新属性，`destroy()` 主动销毁；宿主在关闭、失败或重试时自动清理。滑动条的 `onValueChange` 用于即时预览，`onValueCommit` 用于松手或键盘调整后保存。旧宿主没有 `controls`，插件应检查该字段并保留原生控件或说明需要升级。
