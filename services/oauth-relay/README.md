# LimeA OAuth 授权网关

OAuth（开放授权）网关负责 Notion（笔记协作平台）的应用密钥、固定回调、令牌兑换、刷新和撤销。用户令牌只作为短期加密结果保存，桌面端落库确认后删除。网关不代理笔记业务请求，也不建立 LimeA 云账号。

本目录是主仓库中的独立服务：独立依赖、锁文件、构建和测试，不加入桌面端工作区，也不进入桌面安装包。当前交付的是网关，桌面连接管理与 Notion 插件尚未接入。自动测试使用模拟服务商响应；真实 Notion 账号授权仍需配置后联调。

## 使用的现成能力

- Cloudflare Workers（边缘函数）承载接口，Durable Objects（持久对象）及 SQLite（嵌入式关系数据库）存储协调每次授权或令牌操作。
- `@notionhq/client` 官方客户端处理 Notion 令牌协议。明确关闭自动重试和原始日志，并限制响应大小、请求期限和重定向。
- Web Crypto（标准密码学接口）提供随机数、摘要、HMAC（带密钥消息摘要）与 AES-GCM（认证加密）；Zod（数据校验库）校验输入与令牌响应。
- Cloudflare `cf` 命令行、Vite（构建工具）及官方测试插件提供构建和真实运行时测试。新项目按 Cloudflare 插件指引使用 `cf`；当前 `cf` 和对应 Vite 插件仍为测试版，已锁定版本，应在升级前重跑全部检查。没有额外实现通用授权服务器或加密算法。

## 本地验证

在本目录执行，不能在仓库根目录执行网关命令：

```powershell
cd E:\LimeA\services\oauth-relay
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

| 控制台字段              | 首次创建                                        |
| ----------------------- | ----------------------------------------------- |
| 项目名称                | `limea-oauth-relay`                             |
| 根目录                  | `services/oauth-relay`                          |
| 发布分支                | 包含本服务代码的发布分支；当前仓库使用 `master` |
| 构建命令                | `pnpm run check`                                |
| 部署命令                | `pnpm run deploy:bootstrap`                     |
| 启用预览构建            | 关闭                                            |
| 预览命令                | 关闭后不使用                                    |
| 构建变量 `NODE_VERSION` | `24.22.0`                                       |
| 构建变量 `PNPM_VERSION` | `12.10.1`                                       |

首次 `bootstrap（初始化模式）` 部署仍是同一份网关代码和持久对象结构，但不声明尚未配置的应用密钥；`/health` 返回 `disabled`，授权接口关闭。它解决“尚未创建服务就无法在控制台填写运行时密钥”的顺序问题，不会用占位密钥提供授权。

服务创建后，在 **Settings → Variables and Secrets（设置 → 变量与密钥）** 添加下面六项，均选 **Secret（密钥）** 类型。公开的地址和客户端标识也用此类型输入，以便常规代码部署保留控制台配置。不要放在构建变量中。

| 名称                   | 内容                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`        | 实际固定网关地址，例如 `https://limea-oauth-relay.<你的子域>.workers.dev`，不带末尾斜线或路径 |
| `NOTION_CLIENT_ID`     | Notion 公开应用的客户端标识                                                                   |
| `NOTION_CLIENT_SECRET` | 对应应用密钥                                                                                  |
| `RESULT_KEYRING`       | 临时结果加密密钥环，格式见下文                                                                |
| `FINGERPRINT_KEY`      | 另一份独立的随机 32 字节密钥，采用无填充 Base64URL（适合网址的二进制编码）                    |
| `DISPATCH_ENABLED`     | 初始填 `false`；应用、回调和只读能力配置核对完成后改为 `true`                                 |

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

## 桌面接入契约

所有接口位于固定网关地址。只有回调和健康检查使用读取请求，其余必须为 `POST（提交请求）` 且内容类型为 `application/json（结构化数据）`。

| 接口                                             | 用途                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `GET /health`                                    | 返回协议版本与 `ready` / `disabled`，不检查服务商密钥是否真实有效 |
| `POST /v1/registrations/notion/authorizations`   | 创建授权事务或恢复同一创建请求                                    |
| `GET /v1/registrations/notion/callback`          | 服务商回调；校验状态、阶段及重复参数                              |
| `POST /v1/authorizations/:id/result`             | 轮询、领取同一短期结果                                            |
| `POST /v1/authorizations/:id/ack`                | 确认已在本地持久保存，删除网关密文                                |
| `POST /v1/authorizations/:id/cancel`             | 取消并阻止迟到结果交付                                            |
| `POST /v1/registrations/notion/token-operations` | 创建一次刷新或撤销操作                                            |
| `POST /v1/token-operations/:id/result`           | 领取令牌操作结果                                                  |
| `POST /v1/token-operations/:id/ack`              | 确认已持久保存令牌操作结果                                        |

创建授权的请求体：

```json
{
  "protocolVersion": 1,
  "requestId": "客户端生成并持久保存的随机UUID",
  "createdAt": 1793923200000,
  "deliveryChallenge": "领取凭证字符串的SHA-256摘要，Base64URL无填充",
  "permissionSet": "notion-read"
}
```

`createdAt` 是实际创建时间，单位毫秒；示例时间不可直接使用。`requestId` 为 UUID（通用唯一标识符），建议密码学随机的第四版。桌面先持久保存请求与领取秘密，再发请求。领取秘密为 32 个安全随机字节编码成的 43 字符 Base64URL 字符串；摘要计算对象是该字符串的 UTF-8（通用字符编码）字节，和服务商授权状态完全独立。

领取与取消发送 `{"deliveryVerifier":"原始43字符领取凭证"}`；确认额外携带领取响应中的 `resultVersion`。先将令牌和连接状态原子落库，再确认。创建响应永不包含令牌；授权创建响应中的浏览器地址仍是敏感的短期材料，不能写入日志。

刷新/撤销创建使用相同公共字段，加 `operation: "refresh" | "revoke"` 和 `token`，不发送 `permissionSet`。刷新提交旧刷新令牌，撤销提交访问令牌。每项操作使用独立领取秘密。重试必须保留原始请求标识、时间与全部字段，不允许替换旧请求的领取者或令牌。

返回中包含协议、网关、注册及注册版本、状态、期限、结果版本和执行确定性。`expiresAt` 在事务摘要中表示当前阶段的期限；令牌自身的 `result.expiresAt` 可以为空，且对应 `expiryKnowledge: "unknown"`。不硬编码 Notion 的令牌寿命。

`not_sent` 表示未派发，`rejected` 表示收到明确上游拒绝，`unknown` 表示无法证明上游结果，`confirmed` 表示收到并持久记录了成功结果。`500` 或超时不能解释为未执行。结果未知时只能查询原操作，无法恢复则重新授权，不新建操作盲目重放刷新。正常轮询从 2 秒退避到 10 秒并加随机偏移，遵守 `Retry-After（重试等待时间）`。

## 运维边界

- 授权等待 10 分钟；结果最多保留 5 分钟，授权结果同时不超过事务创建后 15 分钟；派发后 30 秒仍不确定则标记未知；无令牌终态最多保留 24 小时。所有读取检查逻辑过期，清理闹钟可重复执行，绝不重放上游操作。
- 每次状态变更与清理闹钟在同一个存储事务中保存。上游请求在提交后执行，不在数据库事务内发网络请求。持久对象重启读取已有事实。
- 请求体上限 16 KiB（1024 字节单位），上游响应上限 64 KiB，上游总读取期限 10 秒。上游跳转被拒绝，不透传原始错误体。
- 平台限流按来源、创建、注册和事务配置；属于近似且按位置执行的防滥用限制，不是严格全局配额。达到限制返回 `429`。公开服务不验证“官方安装包身份”，领取凭证只证明本次事务的秘密持有者。
- 不打印请求体、令牌、授权地址或查询串。开启结构化应用日志，明确关闭自动调用日志及链路追踪，避免回调地址中的授权码进入平台记录。上线前仍需核对账号已有日志导出、请求日志和监控设置。
- 取消后不能交付令牌。若已取得可撤销的令牌，记录清理意图后尝试撤销一次；远端结果不明时保留 `cleanup: "unconfirmed"`，不在重启后重放。调用方需要提示用户检查 Notion 授权管理。
- `DISPATCH_ENABLED=false` 停止新的授权和令牌操作及回调派发，保留现有结果查询、确认和取消；已在途请求仍可能结束并进行必要清理。
- 轮换结果加密密钥：在 `RESULT_KEYRING.keys` 中同时保留新旧密钥，将 `active` 切到新值；等待旧材料超过最长期限并核对清理后再移除旧密钥。`FINGERPRINT_KEY` 在去重窗口内保持稳定。
- 恢复历史存储时先停用派发，在配置中增加 `STORAGE_EPOCH` 并把 `ACCEPT_CREATED_AFTER` 改为本次恢复切换时刻的毫秒时间戳，再启用。旧请求无法进入新命名空间执行；只增加命名空间而不设置时间门槛不足以阻止近期旧请求重建。恢复导致旧事务不可再领取，需要重新授权。
- 对存储备份、平台恢复保留期、错误率、`cleanup_failed` 和用量设置运营监控；应用删除不等于平台历史副本同步销毁。当前仓库没有账号信息，未创建远端告警和用量设置。

参考：[Cloudflare 构建配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)、[程序化配置](https://developers.cloudflare.com/cf/projects/cloudflare-config/)、[Notion 授权](https://developers.notion.com/guides/authorization/overview)、[Notion 撤销](https://developers.notion.com/reference/revoke-token)。
