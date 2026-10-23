# 联网搜索与来源插件

模型设置中的“原生联网搜索”仅在 Responses 或 Anthropic Messages 协议下可开启。开启后，LimeA 会按所选协议向服务端发送原生搜索工具，不按模型名、渠道或地址判断服务端是否支持；服务端可能拒绝、忽略或返回错误，失败不会自动转发给第三方来源。开关关闭或使用其他协议时，才走设置中选定的第三方来源。两条路径不会同时开放。原生搜索由模型服务端执行，可能产生服务商费用，不经过本地工具的逐次审批。

## 配置搜索

打开“设置 → 服务配置”，在页面内的“联网搜索”分区选择搜索源，点击密钥行的“配置”按钮，通过弹窗填写接口密钥，保存后生效于下一轮。“启用第三方搜索”开关控制第三方来源，模型原生搜索仍由模型配置决定。内置 AnySearch 与 DeepSeek 的配置弹窗只填写密钥，不展示地址、地区或高级参数；DeepSeek 使用 DeepSeek 平台密钥，与模型渠道密钥分开保存。密钥留空保留原值，点击“清除密钥”可撤销；测试连接需先保存，会发送一次搜索请求。

默认第三方来源可以选择插件提供的服务，也可以停用。指定来源失效时，应用不会自动换回 AnySearch，也不会在一次搜索失败后自动把查询发送给其他服务。普通对话仍可继续。

“测试连接”会发送一次查询，可能消耗搜索额度；打开设置或展开来源列表不会联网探测。首版 AnySearch 要求配置密钥，不使用匿名认证，也不根据服务响应自动创建账号。

第三方搜索使用固定的 `WebSearch` 工具。请求审批和自动审批档位下，首次访问搜索服务需要批准该精确来源，授权只对当前运行有效；完全访问不逐次审批。切档只影响后续接纳的搜索请求。结果中的网址不会自动获得 WebFetch 抓取授权。

搜索结果包括标题、网址和短摘要。详情在展开工具行时从本地记录读取，需要网页正文时另用 WebFetch。来源只表示服务返回过该网页，不表示结论已经得到事实核验。原生来源也作为有界元数据保留在后续对话历史中，追问来源时无需重新发送搜索。

## 安装本地插件

1. 在“设置 → 插件”导入包含 `limea.plugin.json` 的插件目录。
2. 检查名称与版本后启用。
3. 在“联网搜索”页配置该来源，再将它选为默认第三方来源。

导入时仅检查文件并复制产物，不执行插件代码，也不自动更换默认来源。启用后的插件作为可信本地代码运行；接口约束不是系统沙箱。停用会撤销来源并取消在途宿主请求，已经保存的结果保留；移除后，原来的默认选择保留为不可用状态，等待主动选择替代来源。代码更新在下次启动时生效，不在运行中热更新。

应用校验接口版本、宿主版本范围、来源标识、入口位置和产物内容摘要。拒绝重复来源、越界入口与目录内符号链接。摘要用于核对产物，不能证明代码安全。

## 编写插件

可直接参考仓库的 `examples/search-provider/`。公开类型由 `packages/plugin-api/` 提供，本包尚未发布到公共包仓库；源码项目可以安装这个本地类型包，或将其打包后分发给插件作者。仅通过类型导入使用，不需要引入 LimeA 内部模块。

清单示例：

```json
{
  "id": "example.search",
  "name": "自定义搜索",
  "version": "1.0.0",
  "apiVersion": 1,
  "hostVersion": ">=0.1.0 <0.2.0",
  "entry": "index.mjs",
  "providers": [{ "id": "example.search", "name": "自定义搜索" }]
}
```

`limea.*` 为内置来源保留。入口必须是目录内的 `.mjs`，交付物应包含运行依赖；普通用户无需安装包管理器，应用不执行安装脚本。

```ts
import type { SearchPluginContext } from '@limea/plugin-api';

export function apply(context: SearchPluginContext) {
  context.webSearch.register({
    id: 'example.search',
    name: '自定义搜索',
    checkConfig(config) {
      return config.credentialConfigured
        ? { status: 'ready' }
        : { status: 'unconfigured', reason: 'search-key-required' };
    },
    async search(request, { credentials, http }) {
      const key = await credentials.getApiKey();
      const response = await http.post(
        'search',
        { query: request.query, limit: request.maxResults },
        { Authorization: `Bearer ${key}` },
      );
      // 按服务实际响应结构校验并转换。
      return { sources: parseSearchResponse(response) };
    },
  });
}
```

`checkConfig` 只能做本地检查；实际查询使用宿主传入的相对路径请求接口和本来源的凭据。每次工具调用最多发送一次请求，不自动跟随跳转；不能通过高级选项改写宿主管理的服务地址或权限。插件不得索取模型密钥、接管调度或绕过宿主记录。所有结果仍由应用统一校验、限额并保存。

查询最多 1,024 字符且不超过 4 KiB，默认返回 5 条、最多 10 条；网络期限 20 秒，响应体最多 1 MiB，规范化工具结果最多 20 KiB。超量摘要截断，超量来源移除并标记，不截断网址；原始服务错误正文不进入模型或常规日志。来源专属的高级选项只保存非敏感参数。

来源配置、插件记录和运行路由进 SQLite，凭据由主进程通过系统保护加密后保存。密钥每次请求前按来源和地址解析，轮换或撤销对下一请求生效；运行快照不保存明文密钥。重启只读回历史事实，不自动补发结果未知的搜索。

## 维护内置来源

内置来源在 `packages/search-providers/src/`：一个来源一个文件，导出 `WebSearchProvider`，并在 `registry.ts` 的 `builtinSearchProviders` 登记默认地址。来源名称取自 provider 的 `name`，服务层不再维护来源清单。

新增后先构建该包（`pnpm dev`、`pnpm build`、`pnpm typecheck`、`pnpm test:web-search` 已包含 `pnpm build:search-providers`），再启动应用。`dev` 期间改动来源源码需要重启，热更新只覆盖渲染进程。

内置来源的 `id` 以 `limea.` 开头，配置弹窗只要求密钥，不展示地址与高级参数。需要地区等参数时，在 `checkConfig` 和 `search` 中读取 `options`，并在设置界面补上对应控件。

## 验证

- `pnpm test:web-search`：路由、真实 SDK 事件、来源适配、取消、凭据变更、插件装卸、持久化和内容投影。
- `pnpm test:web-search:electron`：桌面设置、密钥加密、审批、来源展示、真实后台插件导入和重启恢复。

上述测试使用本机模拟服务，不依赖真实模型或搜索服务密钥，不消耗外部搜索额度。AnySearch 的实际服务可用性通过用户主动连接测试核对。

当前已在 Windows 完成开发产物与 ASAR 归档产物的桌面验证。macOS、Linux 尚未实测，不以接口的跨平台实现代替实际验收。
