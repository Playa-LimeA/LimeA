# LimeA OAuth 授权网关

OAuth（开放授权）网关负责 Notion（笔记协作平台）的应用密钥、固定回调、令牌兑换、刷新和撤销。用户令牌只作为短期加密结果保存，桌面端落库确认后删除。网关不代理笔记业务请求，也不建立 LimeA 云账号。

本目录是主仓库中的独立服务：独立依赖、锁文件、构建和测试，不加入桌面端工作区，也不进入桌面安装包。当前交付的是网关，桌面连接管理与 Notion 插件尚未接入。自动测试使用模拟服务商响应；真实 Notion 账号授权仍待联调。当前状态、完整协议、状态语义和验证范围见[公开实现说明](../../docs/plugins/oauth-gateway.md)，本文提供开发与部署操作入口。

## 使用的现成能力

- Cloudflare Workers（边缘函数）承载接口，Durable Objects（持久对象）及 SQLite（嵌入式关系数据库）存储协调每次授权或令牌操作。
- `@notionhq/client` 官方客户端处理 Notion 令牌协议。明确关闭自动重试和原始日志，并限制响应大小、请求期限和重定向。
- Web Crypto（标准密码学接口）提供随机数、摘要、HMAC（带密钥消息摘要）与 AES-GCM（认证加密）；Zod（数据校验库）校验输入与令牌响应。
- Cloudflare `cf` 命令行、Vite（构建工具）及官方测试插件提供构建和真实运行时测试。新项目按 Cloudflare 插件指引使用 `cf`；当前 `cf` 和对应 Vite 插件仍为测试版，已锁定版本，应在升级前重跑全部检查。没有额外实现通用授权服务器或加密算法。

## 本地验证

从仓库根目录进入服务目录后执行：

```sh
cd services/oauth-relay
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm run deploy:dry-run
```

锁定 `pnpm@12.10.1` 与 `Node.js（JavaScript 运行环境）@24.22.0`。pnpm 根据 `devEngines.runtime` 下载并使用本服务的运行环境，不升级桌面端的运行环境。Windows（视窗操作系统）上的脚本为 workerd（Cloudflare 本地运行时）使用本目录 `.tmp`，避免系统临时目录重定向造成缓存创建失败。

`pnpm check` 包含生成平台类型、业务与测试类型检查、静态检查、格式检查、真实 Workers 运行时测试。测试覆盖并发回调、结果重复领取、确认幂等、密文、取消与迟到结果、刷新不重放、持久对象重启、过期清理与限流。所有上游请求由测试替身截获，意外外连会使测试失败。

`pnpm run dev` 启动开发服务。复制 `.dev.vars.example` 为 `.dev.vars.development` 后填开发应用配置；本地健康检查可直接访问 `/health`。真实授权需先部署开发服务并登记固定 HTTPS（加密网页传输协议）地址；本地回调与应用深链接不在首版范围中。本地 `/v1` 请求同样校验固定来源地址，不会因为处于开发环境而放开来源检查。

## Cloudflare 控制台填写

先将本目录和锁文件推送到 GitHub（代码托管平台）的 `Playa-LimeA/LimeA` 仓库。Cloudflare 只能读取已推送的内容。

| 控制台字段              | 首次创建                                            |
| ----------------------- | --------------------------------------------------- |
| 项目名称                | `limea-oauth-relay`                                 |
| 根目录                  | `services/oauth-relay`                              |
| 发布分支                | 包含本服务代码的发布分支；当前仓库使用 `master`     |
| 构建命令                | `pnpm run check`                                    |
| 部署命令                | `pnpm run deploy:bootstrap`                         |
| 启用预览构建            | 关闭                                                |
| 预览命令                | 若表单要求非空，填写 `pnpm run build`，保持预览关闭 |
| 构建变量 `NODE_VERSION` | `24.22.0`                                           |
| 构建变量 `PNPM_VERSION` | `12.10.1`                                           |

首次 `bootstrap（初始化模式）` 部署仍是同一份网关代码和持久对象结构，但不声明尚未配置的应用密钥；新服务在未配置时，`/health` 返回 `disabled`，授权接口关闭。它解决“尚未创建服务就无法在控制台填写运行时密钥”的顺序问题。此模式不会强制清除已有密钥或覆盖派发开关，停用已有服务应使用 `DISPATCH_ENABLED=false`。

服务创建后，在 **Settings → Variables and Secrets（设置 → 变量与密钥）** 添加下面六项，均选 **Secret（密钥）** 类型。公开的地址和客户端标识也用此类型输入，以便常规代码部署保留控制台配置。不要放在构建变量中。

若 `PUBLIC_ORIGIN` 或 `DISPATCH_ENABLED` 已被创建为普通变量，应按同名密钥重新配置，值保持不变，以匹配正常部署的必需密钥声明。控制台提示同步 Wrangler（Cloudflare 部署工具）配置时，以本项目的 `cloudflare.config.ts` 为配置来源，不另建一份配置文件。

| 名称                   | 内容                                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`        | 实际固定网关地址，LimeA 正式服务使用 `https://oauth.playalimea.cn`，不带末尾斜线或路径 |
| `NOTION_CLIENT_ID`     | Notion 公开应用的客户端标识                                                            |
| `NOTION_CLIENT_SECRET` | 对应应用密钥                                                                           |
| `RESULT_KEYRING`       | 临时结果加密密钥环，格式见下文                                                         |
| `FINGERPRINT_KEY`      | 另一份独立的随机 32 字节密钥，采用无填充 Base64URL（适合网址的二进制编码）             |
| `DISPATCH_ENABLED`     | 初始填 `false`；应用、回调和只读能力配置核对完成后改为 `true`                          |

密钥环格式：

```json
{ "active": "v1", "keys": { "v1": "独立生成的随机32字节密钥，Base64URL无填充" } }
```

用密码管理器或本机安全随机源生成两份独立密钥。不要采用测试里的固定值，不要把密钥发进聊天或写入 Git。

随后将构建与部署命令改为：

| 控制台字段 | 正常自动部署                       |
| ---------- | ---------------------------------- |
| 构建命令   | `pnpm run check && pnpm run build` |
| 部署命令   | `pnpm run deploy`                  |

后续推送由 Cloudflare 原生构建服务处理，不另外维护一条自动发布流水线。仓库里的 `.github/workflows/oauth-relay.yml` 仅进行无密钥检查，不执行云端发布。

构建观察路径设置为 `services/oauth-relay/*`。本服务没有根目录或共享包依赖；未来添加共享依赖时同步增加观察路径。不要使用根目录的 `pnpm run build`，不要沿用控制台默认的 `npx wrangler deploy`。

`pnpm run deploy:dry-run` 只验证产物与部署配置，不证明远端密钥、账号权限或 Notion 回调已经正常。首次上线后先查看 `/health`，再进行真实授权、刷新与撤销验证。

## Notion 应用配置

1. 在 Notion 开发者入口建立公开 OAuth 应用。开发与正式应用使用不同注册和密钥；初期仅启用内容读取能力。
2. 正式回调地址精确登记为 `PUBLIC_ORIGIN` 加 `/v1/registrations/notion/callback`。开发部署名称为 `limea-oauth-relay-dev`，注册标识为 `notion-dev`，回调路径也相应使用 `notion-dev`。
3. 固定使用 `Notion-Version: 2026-03-11`。不发送未经 Notion 文档支持的 PKCE（授权码交换证明）参数；不把 Notion 能力开关伪装成授权地址的权限字符串。
4. 用专门的测试工作区验证：首次允许、拒绝授权、重复回调、重新授权身份、刷新换发令牌对、远端撤销的影响范围。市场上架与此授权开发分开处理。

`notion-read` 只是本应用预定义的请求配置标识，不能证明 Notion 后台实际配置了哪些能力。因此返回 `capabilitiesVerified: false`；必须核对 Notion 应用配置，不能向用户宣称可访问整个工作区。

## 协议与运维

正式接入契约在[公开实现说明](../../docs/plugins/oauth-gateway.md)中维护，包含：

- 公开接口、创建与领取字段、结果确认、刷新与撤销请求。
- 状态与执行确定性、结果未知、重复请求、取消及迟到结果处理。
- 数据保留、加密与限流、日志、密钥轮换和历史存储恢复。
- 桌面端与插件的后续接入边界、当前验证范围和实现入口。

维护部署参数时同步核对公开实现说明。服务目录的自动化测试与构建流程见[检查流程](../../.github/workflows/oauth-relay.yml)。

### Google 邮箱注册

同一个生产 Worker 服务 `notion` 与 `google` 两个注册。Google 使用 Web 应用的 `GOOGLE_CLIENT_ID` 与 `GOOGLE_CLIENT_SECRET` 运行时密钥，回调为 `https://oauth.playalimea.cn/v1/registrations/google/callback`。保留原有 REGISTRATION_ID 和 Notion 的配置。

桌面端向 `/v1/registrations/google/authorizations` 提交固定 `permissionSet: "gmail-modify"`，并在同一注册路径下领取、确认或取消事务。例如领取路径为 `/v1/registrations/google/authorizations/a.<requestId>/result`。刷新与撤销使用同一前缀的 token-operations。既有 Notion 领取地址继续定位原持久对象。不同注册间即使请求标识相同，也不能相互领取结果。

### Todoist 注册

同一个生产 Worker 同时承载 `todoist` 注册。在 Cloudflare 控制台 **Settings → Variables and Secrets** 新增 `TODOIST_CLIENT_ID` 与 `TODOIST_CLIENT_SECRET` 两个 **Secret（密钥）**，并在 [Todoist App Management Console](https://developer.todoist.com/appconsole.html) 将 OAuth Redirect URL 精确配置为 `https://oauth.playalimea.cn/v1/registrations/todoist/callback`。

桌面端向 `/v1/registrations/todoist/authorizations` 提交固定 `permissionSet: "todoist-read-write"`，在同一前缀下完成领取、确认、取消以及刷新与撤销操作。

### 滴答清单（Dida365）注册

同一个生产 Worker 同时承载 `dida365` 注册。在 Cloudflare 控制台 **Settings → Variables and Secrets** 新增 `DIDA365_CLIENT_ID` 与 `DIDA365_CLIENT_SECRET` 两个 **Secret（密钥）**，并在[滴答清单开发者中心](https://developer.dida365.com/manage)将 OAuth 重定向地址精确配置为 `https://oauth.playalimea.cn/v1/registrations/dida365/callback`。

桌面端向 `/v1/registrations/dida365/authorizations` 提交固定 `permissionSet: "dida365-read-write"`，在同一前缀下完成领取、确认与取消；滴答清单 Open API 不提供刷新与远程撤销接口，`/v1/registrations/dida365/token-operations` 直接返回 `400 invalid_operation`。

### 百度网盘（Baidu Netdisk）注册

同一个生产 Worker 同时承载 `baidu-netdisk` 注册。在 Cloudflare 控制台 **Settings → Variables and Secrets** 新增 `BAIDU_NETDISK_CLIENT_ID` 与 `BAIDU_NETDISK_CLIENT_SECRET` 两个 **Secret（密钥）**，并在百度网盘开放平台应用配置中将授权回调地址精确配置为 `https://oauth.playalimea.cn/v1/registrations/baidu-netdisk/callback`。

桌面端向 `/v1/registrations/baidu-netdisk/authorizations` 提交固定 `permissionSet: "baidu-netdisk-read-write"`，在同一前缀下完成领取、确认、取消与 `refresh` 刷新操作；因百度网盘开放平台无稳定标准远端撤销接口，`revoke` 操作直接返回 `400 invalid_operation`。
