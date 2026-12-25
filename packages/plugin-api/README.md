# LimeA 插件契约

## 版本 19：部门群聊工具与统一连接声明

接口版本 19 继承版本 18 的全部能力，并同时开放可选的 `connections` 与显式工具 `access` 声明，使连接类插件与普通工具插件都可以按同一套清单契约接入 Team 部门群聊：

- 在 `limea.plugin.json` 的 `tools` 条目中，将 `'group'` 加入 `modes`（且不绑定 `panelId`），该工具即可自动出现在部门群「群聊设置 → 插件工具」列表中供用户按群逐项开启。
- 每个工具必须显式声明 `access`（`'read'`、`'local'` 或 `'write'`），并可填写可选的 `groupNote`（最多 300 字）在群聊设置中向用户说明使用边界。
- 后台继续使用 `ctx.tools.register(id, execute)` 注册处理器；在部门群中被调用时，`context.mode` 为 `'group'`。
- 群聊中任何 `access: 'write'` 的工具每次调用均需用户在群聊卡片人工确认；连接类插件需先连接账号并开启普通连接许可，群许可绑定账号与安装包摘要；普通工具插件绑定安装包摘要。

```json
{
  "apiVersion": 19,
  "connections": [{ "provider": "notion", "permissionSet": "notion-read-write" }],
  "tools": [
    {
      "id": "search",
      "name": "搜索页面",
      "description": "Search authorized Notion pages",
      "access": "read",
      "modes": ["chat", "work", "group"],
      "groupNote": "仅检索已授权页面，不在群里暴露账号凭据。",
      "inputSchema": { "type": "object" }
    }
  ]
}
```

## 版本 18 的独立系统窗口

在 `limea.plugin.json` 的 `windows` 数组里添加一个或多个窗口。每项必填 `id`、`title`、`entry`，可选 `width`、`height`、`resizable`。标识使用完整插件标识加点作为前缀，每个声明只打开一份。每个插件最多 4 个声明，全局最多 8 个打开的窗口。顶层后台入口仍需导出 `apply`。可直接导入[双窗秒表示例](../../examples/window-plugin/limea.plugin.json)所在目录。

```json
{
  "id": "example.stopwatch.main",
  "title": "秒表",
  "entry": "clock.mjs",
  "width": 510,
  "height": 340
}
```

启用后由用户从插件管理页打开。插件自己的页面、设置弹窗或普通工作区面板也可以在按钮点击处理函数内直接调用 `await context.windows.open('example.stopwatch.main')`。每次真实点击或键盘激活只能发起一次，调用之前不要等待其他任务。成功返回 `opened` 或 `focused`。失败时检查 `error.code`，可能为 `gesture-required`、`unavailable`、`limit-reached`、`canceled` 或 `load-failed`。

窗口模块实现 `@limea/plugin-api/browser` 的 `PluginWindowModule`。例如：

```js
export function mount(root, context) {
  const button = document.createElement('button');
  button.textContent = context.language === 'zh-CN' ? '关闭窗口' : 'Close window';
  button.onclick = () => context.close();
  root.append(button);
  return () => button.remove();
}
```

窗口可读取 `windowId`、`language`、`resourceBase`、`signal`，通过 `onVisibilityChange` 订阅可见性，通过 `command` 调用本插件后台。使用 `document.documentElement.dataset.theme` 读取打开时的明暗主题。窗口仅能加载本次入口和 `resources` 中的静态依赖，不能加载远程网页。关闭时及时清理，业务数据在操作发生时保存。详见[窗口接口与生命周期](../../docs/plugins/plugin-windows-design.md)。

### 窗口专属命令

声明窗口的版本 18 插件可以在后台使用可选的 `windowHost` 接口。宿主缺少该能力时，应提示升级并停用依赖窗口身份的操作。

```js
export function apply(ctx) {
  if (!ctx.windowHost) return;
  const { registerCommand, signal } = ctx.windowHost;
  registerCommand('sample.player.main', 'read-settings', () => ({ enabled: !signal.aborted }));
}
```

- `registerCommand` 使用本插件声明的完整窗口标识。方法名与普通命令共享命名空间，处理器仍只收载荷。后台核对实际窗口来源，主界面、其他窗口和旧启用期不能调用。
- `installationKey` 用于区分同名插件的不同安装及包内容。它在同一次安装、同一包的普通重启后保持稳定，不可当作凭据。停用、移除、更新待重启、装载失败或退出会中止 `windowHost.signal`。关闭某个窗口只中止该窗口的前端信号。

### 限定用户主动发送的工具

可选的 `ctx.tools.registerForUserRun` 沿用 `register` 的签名和写入审批规则。只有用户在绑定工作区的工作或聊天主会话中直接发送消息时，本轮才可使用这类工具。宿主不支持此接口时，应提示升级并为清单中的受限工具注册无副作用的占位处理器。

```js
export function apply(ctx) {
  if (!ctx.tools.registerForUserRun) {
    ctx.tools.register('inspect', async () => ({ code: 'host-upgrade-required' }));
    return;
  }
  ctx.tools.registerForUserRun('inspect', async (_, run) => {
    run.signal.throwIfAborted();
    return { available: true };
  });
}
```

桌面预加载脚本只接受真实点击发送或按回车。消息引用插件时，宿主检查最新目录，检查完成后仅允许原会话、模式和正文在同步回调内使用一次发送凭据。草稿变化或目录检查被取代时，取消旧提交。脚本代发、排队、自动化和委托运行均不会获得凭据。宿主在本轮结束时撤销工具访问权限。

## 其他插件接口

接口版本 9 扩展背景 `BackgroundContext`：提供所属插件的 `command`、资源基址、可见性订阅和受控 `setAppearance`。媒体就绪后激活背景，传入 `null` 或停用会恢复默认外观。需要这些能力的插件声明版本 9；旧版清单继续兼容。详细生命周期及独立回环媒体框架见 `docs/plugins/workspace-plugins.md`。

更新后的后台上下文还提供可选的 `images.thumbnail(Uint8Array)`，复用宿主图像解码库。只处理插件传入的字节，不开放路径读取。输入限制 32 MiB、64 MP，输出不超过 320×180 / 128 KiB 的静态 WebP data URL；损坏、不支持或超限返回 `null`。动图封面抽取后续帧避免开场黑屏。兼容旧宿主时先检查 `images`；停用后服务不可调用。

接口版本 4 增加工作区面板贡献，浏览器契约为 `WorkspacePanelModule` 与 `WorkspacePanelContext`，可挂入小游戏或小应用入口，版本 13 起也可注册为右侧工作区的独立标签；后台继续复用命令、数据目录和清理接口。面板与后台均按可信插件运行，权限声明用于审计，样式隔离不构成系统沙箱。说明见 `docs/plugins/workspace-plugins.md`。

本包只提供类型：版本 1 搜索插件使用 `SearchPluginContext`、`WebSearchProvider`，版本 2 插件使用 `AbilityPluginContext`、`SpeechChannelProvider`；浏览器面板类型由 `@limea/plugin-api/browser` 导出。均通过 `import type` 引入。运行时由 LimeA 传入上下文，不需要携带 Cordis 或导入应用内部模块。

接口版本 2 支持可信本地搜索与语音渠道，版本 1 搜索接口保持兼容。搜索说明见 `docs/plugins/search-plugins.md`，语音说明见 `docs/speech/speech-plugins.md`；可导入示例分别为 `examples/search-provider` 和 `examples/speech-plugin`。本包随源码提供，可用包管理器打包后供插件项目安装；尚未发布到公共包仓库。

接口版本 5 提供 `AbilityPluginContext.storage`：`openDatabase` 接受库名及1000起的冻结迁移，返回异步 `all`、`get`、`run`、`transaction` 和 `close`。身份、文件位置、独立线程、迁移账本、升级备份和停用关闭由宿主管理。类型见 `storage.d.ts`，说明见 `docs/plugins/plugin-storage.md`。需要此能力的插件应声明接口版本 5；旧版本接口保持兼容。

## 版本 6：模型工具和交互

`AbilityPluginContext.tools` 提供声明式注册，`sessions.isRunning()` 用于确认会话是否忙碌。处理器上下文由宿主确定，等待必须响应撤销信号。`WorkspacePanelContext.startRun()` 复用当前会话配置，`onRunStateChange()` 提供忙碌通知。详见 `tools.d.ts` 和主仓库 `docs/plugins/workspace-plugins.md`。

面板的只读 `characterName` 提供当前会话绑定版本的角色卡姓名；草稿使用所选角色，空白角色或尚未加载时为 `null`。它在每次读取时返回最新值，不会因为姓名变化重新挂载面板。兼容旧宿主时应处理该字段缺省的情况。

陪伴小镇标签声明 `character:avatar` 后，可通过 `onCharacterChange(listener)` 在标签可见时接收当前角色的 `{ name, avatar }`。回调注册和恢复可见时提供当前快照，返回值用于取消订阅。没有角色或图片时，对应字段为 `null`。

该标签同时声明 `character:town-state` 时，快照提供当前角色的 `characterId`，空白角色为 `null`。角色身份变化后，宿主撤销旧实例并重新挂载标签。

陪伴小镇同时声明 `character:town-state` 和 `character:town-residents` 后，宿主在插件详情页提供入住选择。后台 `townCharacters.list(characterIds)` 仅接受指定角色标识，返回有效角色的标识和当前姓名。`townCharacters.onDeleted(listener)` 仅通知目录有变更，返回取消订阅函数。普通聊天里的小镇工具上下文会获得本轮绑定的 `characterId` 和 `residentGeneration`，同一轮只使用同一次入住的授权。此接口仅向声明这两项权限的 `chat.town` 提供。

### 自定义工具调用的图标与名称

更新后的宿主允许接口版本 6 及以上的工具插件声明 `toolPresentation`。它只控制聊天中工具行的品牌名称与静态图标，功能名称继续来自 `tools[].name`：

```json
{
  "toolPresentation": { "name": "Notion", "icon": "assets/icon.png" },
  "tools": [
    {
      "id": "search",
      "name": "搜索页面",
      "description": "搜索已共享页面的标题",
      "inputSchema": { "type": "object", "properties": {} },
      "modes": ["work", "chat", "learn", "group"]
    }
  ]
}
```

显示顺序为「图标 · 品牌名称 · 功能名称 · 状态 / 耗时」。品牌名称可省略，默认用插件名；图标可省略，默认复用插件图标，再回退为通用工具图标。显式图标必须存在于包内且为 PNG/JPEG/WebP/SVG，无需重复加入 `resources`；拒绝远程地址、越界路径和脚本。新字段需要更新后的宿主，旧宿主会拒绝不认识的清单字段。

宿主按工具的注册标识匹配展示信息，运行中、失败及已完成调用都可显示；不从工具输入或输出推断品牌，也不执行插件的界面代码。折叠详情、状态、耗时、审批与错误仍由宿主管理。当前安装清单是展示信息来源，停用不影响历史记录展示，更新后使用新版品牌与功能名称；卸载或配置读取失败时回退为通用图标和已保存的结果标题，不修改历史执行记录。

## 版本 7：插件设置界面

清单声明 `"apiVersion": 7, "settings": "settings.mjs"`，即可在「设置 → 插件」卡片显示「设置」按钮。模块导出 `SettingsPanelModule.mount(container, context)`；上下文提供语言、资源基址、撤销信号和自身插件的 `command`。设置不绑定会话或模式，不会自动启动模型；保存复用插件既有后台命令和托管数据库。

宿主提供弹窗、加载失败重试及关闭清理，插件只渲染设置内容，无需自行再弹出窗口。关闭、换语言或重试会撤销旧实例并调用清理函数；异步挂载应处理撤销。入口必须是包内 `.js` 或 `.mjs`，不得复用后台入口。仅启用且加载成功、无需重启的插件可打开，资源继续校验声明与摘要。版本 1—6 保持兼容，声明版本 7 的插件需要更新后的宿主。

更新后的宿主还提供可选的 `context.controls.mount(container, control)`，直接挂载本体的按钮、开关、下拉选择器和单值滑动条，主题和键盘操作跟随本体。插件不需要引入 React 或复制组件样式；挂载点必须在当前设置内容内。返回的句柄通过 `update(完整配置)` 保留控件状态更新属性，`destroy()` 主动销毁；宿主在关闭、失败或重试时自动清理。滑动条的 `onValueChange` 用于即时预览，`onValueCommit` 用于松手或键盘调整后保存。旧宿主没有 `controls`，插件应检查该字段并保留原生控件或说明需要升级。

### 复用宿主图标

宿主控件也提供 Lucide（线条图标库）图标，不要求插件安装图标依赖或申请额外权限。通过 `controls.icons` 查询支持的名称，再挂载图标或为按钮设置 `icon`：

```js
if (context.controls?.icons?.includes('search')) {
  context.controls.mount(iconContainer, { type: 'icon', name: 'search', size: 18 });
}
context.controls.mount(buttonContainer, {
  type: 'button',
  label: '连接账号',
  ...(context.controls.icons?.includes('external-link') ? { icon: 'external-link' } : {}),
  onPress: connect,
});
```

支持的名称以 `PluginIconName` 和运行时的 `controls.icons` 为准；尺寸为 16、18（默认）、20、24。图标省略 `label` 时作为装饰，不重复朗读相邻文字；提供标签时作为图片朗读。按钮图标始终为装饰，按钮文字仍是无障碍名称。图标沿用控件的挂载范围、更新、主动销毁与撤销清理；未知名称在挂载前拒绝。旧宿主没有 `icons` 时保留文字即可。仅开放公开名称，不支持导入宿主内部模块或任意远程图标。

品牌图标由插件包提供：把 `assets/icon.png` 等 `icon` 图片加入 `resources`，宿主列表和详情页就会使用它。品牌图标与可选横幅不需要纳入宿主图标库。

## 版本 10：插件独立页面与账号连接

完整插件页使用 `page`，从插件卡片的名称或「打开插件」进入应用内新页面，不创建系统窗口。示例：

```json
{
  "apiVersion": 10,
  "page": {
    "entry": "page.mjs",
    "description": "插件简介",
    "author": "开发者",
    "illustration": "assets/cover.webp"
  },
  "connections": [{ "provider": "notion", "permissionSet": "notion-read" }]
}
```

`page` 与 `connections` 独立可选。没有插图时不预留空间；`illustration` 必须是包内 PNG/JPEG/WebP/SVG 图片，不接受外部网址。图片损坏时收起。页面入口必须是包内浏览器模块，不能复用后台入口；入口与插图均经过资源声明、路径和摘要校验。

## 版本 12：工具显式声明写入级别

在版本 11 的基础上，`tools` 的每一项必须声明 `access`：

- `read`：只读，不产生外部副作用。
- `local`：只写插件自身存储（`fs:plugin-data` 或托管数据库），不产生外部副作用。
- `write`：可能写入外部服务。宿主在“请求审批”档位逐次确认；“自动审批”和“完全访问”档位自动放行。

`modes` 仍为必填，决定该工具在哪些会话模式可用。接口版本 6–11 仍可省略 `access`，未声明时按 `read` 处理。

宿主无法核实 `access` 的真实性，取值由插件自行声明并受市场审核；**已登记的**连接写工具即使声明为 `read` / `local`，仍按连接写入路径授权并核对，宿主策略优先于清单声明。

## 版本 13：右侧工作区独立标签

在版本 12 的基础上，`panels` 的 `placement` 可取 `tab`。这样的面板不再挂在“小游戏”“小应用”入口里，而是出现在右侧工作区的入口页和加号菜单中，打开后成为独立标签：

```json
{
  "apiVersion": 13,
  "panels": [
    {
      "id": "example.tools.notes",
      "name": "笔记",
      "entry": "panel.mjs",
      "icon": "icon.png",
      "placement": "tab",
      "modes": ["work", "chat"]
    }
  ]
}
```

面板模块与上下文沿用 `WorkspacePanelModule` / `WorkspacePanelContext`，无需改写。`tools` 可省略，只注册面板的插件也可以工作；声明工具时仍须按版本 12 填写 `access`。版本 4–12 声明 `tab` 会被拒绝。

标签只决定入口和挂载位置，不扩大插件能力：模式须同时开放插件标签并包含在 `modes` 中；面板上下文不提供聊天历史。同一面板只保留一个标签，切走时通过 `onVisibilityChange(false)` 通知暂停；关闭标签、切换会话、停用、移除或更新插件时撤销实例。绑定该面板的工具被调用时，若用户正在查看其他标签，宿主只显示更新提示，不切换焦点。

## 版本 14：有界记忆贡献

在版本 13 的基础上，提供可选 `AbilityPluginContext.memory`，类型见 `memory.d.ts`。清单声明：

```json
{
  "apiVersion": 14,
  "memory": { "sources": ["profile"], "suppress": [] }
}
```

`'profile'` 表示内置记忆中的全局偏好范围，原有个人资料由独立入口管理。`'workspace'` 表示工作区约定，`'character'` 表示角色相处记忆。后台通过以下接口注册贡献：

```js
context.memory.register({
  async contribute(request, signal) {
    return { contributions: [{ source: 'profile', text: '有限参考文本' }] };
  },
});
```

宿主只提供步骤、模式和不透明范围键；不开放宿主历史、内置记忆或写回。空、失败、超时、卸载和超预算贡献不能抑制内置内容。完整约束见主仓库 `docs/conversation/memory.md`。

## 版本 11：工具或外观插件独立页面

没有账号连接的工具或外观插件使用同一 `page` 与 `mount` 契约，并继承版本 8 的工具、面板、可选 `settings`、`privateModel` 与背景能力；`tools` 可省略：

```json
{
  "apiVersion": 11,
  "tools": [
    {
      "id": "play",
      "name": "开始游戏",
      "description": "说明",
      "inputSchema": {},
      "modes": ["chat"]
    }
  ],
  "page": {
    "entry": "page.mjs",
    "description": "插件简介",
    "author": "开发者",
    "illustration": "assets/cover.webp"
  }
}
```

页面上下文提供语言、资源基址、撤销信号、宿主控件和后台命令，但不提供 `connections`。

模块导出 `PluginPageModule.mount(container, context)`。上下文复用语言、资源基址、撤销信号、宿主控件和所属插件的后台命令；插件负责自己的说明、登录入口与设置。宿主提供返回导航、名称、开发者、版本、可选插图和管理菜单。返回、停用、升级、移除或切换语言时撤销旧实例，停止订阅并调用清理函数；重新启用才加载新实例。旧设置弹窗与新页面复用同一装载器。

声明受支持连接的页面还获得 `context.connections.request({action})`，动作是 `view / authorize / resume / cancel / refresh / disconnect`，返回脱敏状态；`subscribe(listener)` 接收宿主权限操作后的状态更新。页面不能调用 `grant`；连接成功后宿主自动为当前安装创建许可，用户可在宿主页面里的「数据访问权限」查看或撤销。界面请求绑定真实插件标识、安装标识及产物摘要，旧页面不能操作新安装。

Notion 可信服务注册支持 `connectors.notion`，许可集合可为 `notion-read` 或 `notion-read-write`，当前一个账号槽位；声明不会自动授予权限。旧只读许可不能自动升级，变更插件后须由用户在宿主重新允许，旧运行不获得新增权限。Notion 集成后台还须开启实际需要的读取、插入、更新和评论能力，既有令牌能力不足时需重新授权。宿主继续维护网关协议、系统加密凭据、刷新、断开、审计和运行绑定。

工具处理函数获得 `PluginToolContext.connections?.request({provider,url,method,headers?,body?})`，返回 `{status,headers,body}`。插件可携带服务商官方客户端，通过其自定义请求接口调用该能力。宿主仅允许登记的读取及写入端点与有界输入，在请求时注入凭据，禁止重定向和认证头覆盖。读取覆盖页面、块、数据源、数据库、评论、用户、视图及模板等受限端点；文件上传、下载和异步写入尚未开放。一次上游响应最多 1 MiB，每个工具处理函数最多 16 次请求；后续数据整理和输出限额由插件实现，宿主原有工具结果上限仍生效。

Notion 写入限于宿主登记的工具；宿主从操作及参数确定唯一请求：方法限定 `POST`、`PATCH`、`DELETE`，路径限定 Notion 已登记的写入端点；`DELETE` 不带正文，其他方法的对象正文序列化后不超过 24,000 字节，不支持 `allow_async: true`。宿主按会话权限决定是否展示聊天内确认卡片，并持久化批准及写入意图，派发前按执行标识重新核验批准内容、目标与摘要；每次执行只能发出一次写请求。插件应按原批准输入构造请求，不能更改方法、目标或正文。

发出后结果无法确认时，宿主记录 `unknown`（结果未知），停止当前轮并阻止新的写入；它不会由插件或重启自动解除。用户应在 Notion 核对目标，在宿主插件详情页查看待核对的完整请求并确认解除，再经新一轮审批才能重试。明确的请求无效、未授权、能力不足、目标不可用或限流作为失败处理，超时、连接中断与服务端错误仍按未知处理。

账号连接、插件许可和运行绑定分别管理。停用、更新或断开立即使现有连接能力失效；重新授权不会给旧任务增加权限。插件界面、后台命令不能获得工具运行连接句柄。Notion 网关协议里的 `permissionSet` 及令牌摘要里的 `requestedPermissionSet` 仍固定为 `notion-read`，是网关注册标识，不代表本地许可或服务商实际能力。类型见 `browser.d.ts`、`connections.d.ts`，详细协议与恢复见主仓库 `docs/plugins/oauth-gateway.md`。

## 插件技能与会话权限

现有插件清单可增加 `skills`（接口版本 3 及以上）和工具的 `access`（接口版本 6 及以上）。需要更新后的宿主支持这些字段：

```json
{
  "skills": ["skills/notion-workspace/SKILL.md"],
  "tools": [
    {
      "id": "append_blocks",
      "name": "追加内容",
      "description": "向目标页面追加内容，先读取插件技能。",
      "access": "write",
      "inputSchema": { "type": "object" },
      "modes": ["work"]
    }
  ]
}
```

上面是清单片段，仍需提供插件标识、入口等既有字段。技能使用标准 SKILL.md 和 references 结构，宿主按 `插件标识:技能名` 隔离身份。入口必须随包存在，目录名与技能名一致，停用和版本变更会撤销旧运行的加载能力。

`access: "write"` 让工具复用宿主会话审批：请求审批档位逐次确认；自动审批和完全访问按当前运行保存的策略执行。`read` 和未声明字段不新增普通插件工具审批。该声明是行为分类，不能替代能力入口校验；Notion 等受限连接会按实际目标和请求重新验证写入，不能通过声明 read 绕过。可信本地插件代码仍运行在用户本地权限范围内，此约定不等同于操作系统沙箱。

审批使用聊天内的宿主独立视图。角色名在请求创建时保存，品牌来自已安装插件声明；插件无法通过公开批准桥替用户批准。完全访问不显示卡片，后台仍记录自动批准来源、实际请求及执行结果。UI 读取的 Skill 文本不是宿主策略，不能提高权限。

### Gmail 连接

`connectors.gmail` 可声明 `connections: [{ provider: "google", permissionSet: "gmail-modify" }]`。宿主为各注册分别绑定账号与运行，通过 `context.connections.request` 转发受支持的邮箱操作。发送和草稿工具声明 `access: "write"`，使用与审批一致的收件人、主题和纯文本。`connectors.todoist` 可声明 `connections: [{ provider: "todoist", permissionSet: "todoist-read-write" }]`，通过宿主受限代理访问 Todoist API v1 任务、项目与评论读写。`connectors.dida365` 可声明 `connections: [{ provider: "dida365", permissionSet: "dida365-read-write" }]`，通过宿主受限代理访问滴答清单 Open API v1 清单与任务读写。`connectors.baidu-netdisk` 可声明 `connections: [{ provider: "baidu-netdisk", permissionSet: "baidu-netdisk-read-write" }]`，通过宿主受限代理访问百度网盘 Open API 授权目录读写与文件整理。详见[网关协议](../../docs/plugins/oauth-gateway.md)。

工作区面板还可选使用 `insertPrompt({ label, content }): boolean` 向当前草稿追加紧凑提示，不自动发送。标签上限 40 字符、正文上限 6000 字符；失效、隐藏、忙碌或已切换草稿时拒绝。旧宿主无此方法时需提示升级。完整原文始终用于复制、持久化与模型输入，标签点击可查看正文。详见 [工作区插件](../../docs/plugins/workspace-plugins.md)。

## 团队办公室（接口版本 15）

声明 `placement: "teamOffice"` 和 `modes: ["group"]` 的面板使用 `@limea/plugin-api/browser` 导出的 `TeamOfficePanelModule`。宿主提供团队快照订阅和成员私聊导航。字段与生命周期见[工作区插件](../../docs/plugins/workspace-plugins.md)。

## 陪伴小镇随机事件（接口版本 16）

接口版本 16 允许 `chat.town` 在同时具备 `character:town-state` 和 `character:town-residents` 的前提下声明 `character:town-events`（旧版本声明会被清单校验拒绝）。宿主向后台上下文注入可选的 `AbilityPluginContext.townEvents`（类型见 `town-events.d.ts`）：

- `getSettings()`：读取宿主托管的总开关与每日润色上限（默认关闭，默认上限 3，可选 0 / 1 / 3 / 5）。
- `polish(input)`：对插件生成的公开事件模板做单次受控润色（输出 1–2 句、不超过 200 字符、`maxOutputTokens <= 256`、15 秒超时），按 `eventKey` 幂等并受宿主每日配额硬上限约束；超额、关闭、无模型、住客无效或失败时返回明确降级状态，不抛出未处理异常。

详见[陪伴小镇随机事件](../../docs/plugins/town-events.md)与[工作区插件](../../docs/plugins/workspace-plugins.md)。

## 本机模型渠道扩展点（接口版本 17）

接口版本 17 允许插件声明可选的 `modelProviders`（上限 4 个），用于在「设置 → 模型」与聊天模型选择器中提供本机回环网关的动态模型档案（如 Magpie）。凡声明非空 `modelProviders` 的插件必须同时在 `permissions` 中声明 `model-provider:local-gateway`（旧版本声明该权限会被清单校验拒绝）：

```json
{
  "apiVersion": 17,
  "permissions": ["model-provider:local-gateway"],
  "resources": ["assets/icon.png"],
  "modelProviders": [
    {
      "id": "models.magpie.gateway",
      "name": "Magpie",
      "icon": "assets/icon.png",
      "managedProfile": true
    }
  ]
}
```

- 渠道 `id` 须以 `${plugin.id}.` 开头且长度不超过 96 字符，宿主以 `plugin:<id>` 作为统一 `providerId` / `profileId`，以 `plugin:<id>:<apiModelId>`（总长不超过 256 字符）隔离动态模型命名空间。
- 后台入口 `apply()` 中通过 `context.modelProviders.register(handler)` 同步注册 `resolveConnection(signal)` 与 `listModels(signal)`（禁止在 `apply()` 中阻塞发起网络请求），类型见 `model-providers.d.ts`。
- 宿主无条件强制校验返回的 `baseURL` 必须为本机回环 HTTP 地址（`http://127.0.0.1:<port>/...` 或 `http://localhost:<port>/...`，拒绝凭据、查询串与片段），网络请求、流式解析、工具调用、重试与取消仍完全由宿主模型工厂与运行内核负责。
- 插件停用或卸载时宿主立即注销渠道并推送界面刷新，不影响用户其他静态模型档案。
