# GitHub（代码托管平台）连接

LimeA 使用自有 GitHub App（GitHub 应用）LimeA Connector。用户安装应用、选择仓库，并在浏览器授权自己的账号；不需要自行注册应用或填写密钥。插件源码及发布包在独立的 [LimeA 插件仓库](https://github.com/Playa-LimeA/LimeA-Plugins/tree/main/plugins_dev/connectors.github)维护。

## 安装与连接

1. 使用包含 GitHub 适配的新版宿主，安装并启用 `connectors.github`。开发时可从插件管理导入该插件构建出的 `dist` 目录。
2. 在插件页点击「管理授权仓库」，安装 [LimeA Connector](https://github.com/apps/limea-connector)，选择允许访问的仓库。组织可能需要管理员批准。
3. 点击「连接 GitHub」，将插件页的一次性验证码输入系统浏览器打开的 GitHub 页面，确认应用名称后授权。账号会自动显示在插件页。
4. 从下一次发送消息开始，模型获得当前安装和连接绑定的工具能力。先列出授权仓库，再读取目标内容；写入确认沿用当前会话的权限设置。

应用安装决定仓库范围，用户授权决定以哪个账号执行。实际访问还受该用户权限和 GitHub 应用权限共同限制；宿主的完全访问档位不会扩大 GitHub 端权限。

## 授权与凭据边界

GitHub 使用 Device Flow（设备授权流程），直接采用 [GitHub 官方桌面授权机制](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app#using-the-device-flow-to-generate-a-user-access-token)。应用注册必须开启 Enable Device Flow（启用设备授权流程）。宿主只包含公开的 Client ID（客户端标识），不包含应用客户端密钥或私钥。当前授权和令牌刷新不经过 LimeA 的 Cloudflare（边缘云平台）授权网关，无需增加服务端 GitHub 密钥或登录回调适配。

宿主复用 Octokit（GitHub 官方客户端工具集）的授权方法和请求库；插件复用其客户端，经宿主受限请求入口执行操作。设备凭据、用户令牌和刷新令牌由宿主使用系统加密能力保存，插件、渲染页面及模型都不能读取。仓库内容和工具结果会进入当前对话，并可能交给用户选定的模型服务。

宿主遵守 GitHub 返回的轮询间隔。重启恢复待授权状态；如果令牌兑换或刷新可能已完成却没有可靠结果，则标记为未知并要求重新授权，不自动重放一次性凭据。收到令牌后先加密落盘，再获取账号资料，资料读取失败可以恢复。取消操作不会把迟到结果恢复成连接。

「断开连接」删除本地凭据并撤销插件许可。「管理 GitHub 授权」打开 GitHub 的账号授权管理页；需要彻底撤销时，由用户在该页面操作。本地断开不宣称远程授权已经撤销。

## 插件工具与权限

清单使用接口版本 10：

```json
{
  "apiVersion": 10,
  "connections": [{ "provider": "github", "permissionSet": "github-repository" }]
}
```

插件提供 `list_repositories`（列出授权仓库）、`read`（查询）和 `write`（修改）三个工具，并携带 `github` 技能与接口参考。覆盖仓库信息和文件、分支与提交、议题与评论、拉取请求与审查、发布、部署和自动化运行的已登记接口。

宿主固定请求目标为 `https://api.github.com`，校验方法、路径、分页和正文上限，注入令牌并禁止重定向与认证头覆盖。写入审批绑定完整方法、路径和正文；保存写入意图后才发送，结果未知时先核对外部状态，不能自动重发。连接记录、运行绑定和写入审计通过 `0066_github_connections` 与其他账号提供方隔离，升级保留已有审计记录。

分页默认每页 10 条，上限 30 条。目录接口在插件内分页，返回条目元数据和下一页；达到 GitHub 单目录 1000 项上限时标明可能不完整。单次上游响应上限 1 MiB，单个工具最多请求 16 次，插件结果上限 24,000 字节。正文与文件内容在预算内完整返回，超限明确失败；不能把部分文件与当前版本标识组合后当成完整文件覆盖写回。

当前仅支持 GitHub.com；超大单文件、GraphQL（图查询接口）讨论和项目看板、二进制附件、运行日志下载及自动通知尚未接入，也不配置本地 Git（版本控制工具）凭据。未来自动通知需要另行实现事件回调接收服务。

## 验证

宿主相关回归运行 `pnpm test:connections`，完整静态、格式及类型检查运行 `pnpm check`。桌面连接与审批回归运行 `pnpm test:connections:electron`；有正在运行的开发构建时，应先在独立目录构建，再通过 `LIMEA_TEST_APP_DIR` 指定入口执行桌面测试，避免竞争同一个输出目录。

插件目录运行 `npm ci`、`npm test` 和 `npm run build`。自动化覆盖官方授权请求、轮询与刷新错误、取消和重启、凭据隔离、审批绑定、受限请求、分页及内容完整性。真实设备验证码申请与桌面入口已验证；完整用户登录、真实仓库读写及令牌到期刷新仍需真实账号联调，不能用模拟请求代替验收。
