# 账号服务

`services/account` 是 LimeA 账号的独立服务，部署在 Cloudflare Workers，数据存在 D1（Cloudflare 的 SQLite 数据库）。它负责注册、密码登录、邮箱找回、昵称和会话，与 [OAuth 授权网关](../plugins/oauth-gateway.md)分开部署，密钥不共用。

## 当前状态

账号服务已通过本地运行时测试，[官网登录页](../../services/website/README.md#账号注册与登录)已接入。已在 Cloudflare 免费档的隔离环境中[实测登录与并发](../../services/account/README.md#运行资源)。正式域名升级与真实发信尚未验证。桌面端尚未接入。购买记录、设备绑定和激活码不在本服务当前范围内。

在官网点「登录」或访问 `#login`，用 8 位数字 ID 或邮箱加密码登录。首次使用点「注册账号」（`#register`），验证邮箱并设置密码，成功后记下 ID。点头像可以查看 ID、修改昵称、设置密码或退出。昵称可重名、可修改，不用作登录凭据。

原邮箱验证码用户已分配 ID，旧会话继续有效。如果尚未设置密码，在头像菜单点「设置登录密码」，或从登录页点「忘记密码」（`#reset`），用原邮箱完成验证。设置或重设密码后，该账号所有旧会话失效，后续用新密码登录。

## 接口

正式服务地址为 `https://account.playalimea.cn`。请求体是 JSON，`POST`、`PATCH` 必须带 `Content-Type: application/json`。

| 接口                          | 输入                                                                      | 成功输出                         |
| ----------------------------- | ------------------------------------------------------------------------- | -------------------------------- |
| `POST /v1/captchas`           | `{}`                                                                      | `captchaId`、`image`（SVG 文本） |
| `POST /v1/codes`              | `email`、`purpose`（`register` 或 `reset`）、`captchaId`、`captchaAnswer` | `challengeId`、`resendAt`        |
| `POST /v1/registrations`      | `challengeId`、`code`、`password`、可选 `nickname`                        | `userId`、`nickname`             |
| `POST /v1/password-resets`    | `challengeId`、`code`、`password`                                         | `userId`、`nickname`             |
| `POST /v1/sessions`           | `identifier`（ID 或邮箱）、`password`                                     | 用户信息及下文的会话凭据         |
| `GET /v1/me`                  | 会话凭据                                                                  | 用户信息                         |
| `PATCH /v1/me`                | 会话凭据、`nickname`                                                      | `nickname`                       |
| `DELETE /v1/sessions/current` | 会话凭据                                                                  | 204                              |

用户信息包含 `userId`（字符串）、`nickname`、`email`、`hasPassword` 和 `expiresAt`。时间均为 Unix 毫秒。邮箱会去掉首尾空白并转为小写。密码按原文校验，设置时要求 15 至 128 个 Unicode 码点，不能全为空白。昵称去除首尾空白后为 1 至 24 个码点，注册时留空则显示「青柠」加 ID 后四位。

注册和找回密码都需要先获取图形验证码，再申请对应用途的邮件验证码。这两个操作不会签发会话。`POST /v1/sessions` 不再支持验证码。发码时不透露邮箱是否注册，只有邮箱验证成功后才提示重复注册或账号不存在。

失败响应为 `{ "error": "<错误码>" }`。

| 错误码                | 状态 | 含义                                               |
| --------------------- | ---- | -------------------------------------------------- |
| `captcha_invalid`     | 400  | 图形验证码错误、过期或已用过                       |
| `code_invalid`        | 400  | 邮件验证码错误、用途不匹配、过期、已用过或尝试超限 |
| `invalid_request`     | 400  | 字段缺失或格式不对                                 |
| `invalid_credentials` | 401  | 登录凭据错误或尚未设置密码                         |
| `unauthorized`        | 401  | 会话无效或已过期                                   |
| `invalid_origin`      | 403  | 网页来源不是官网                                   |
| `not_registered`      | 404  | 找回密码时邮箱尚未注册                             |
| `already_registered`  | 409  | 注册邮箱已被使用                                   |
| `rate_limited`        | 429  | 触发限流，带 `Retry-After`                         |
| `mail_failed`         | 502  | 发信失败，本次验证码作废                           |
| `unavailable`         | 503  | 密钥尚未配置或密码计算服务暂时不可用               |

## 两类客户端

服务按请求有没有 `Origin` 头区分。

|          | 网页（带 `Origin`）                                   | 桌面主进程（不带 `Origin`）  |
| -------- | ----------------------------------------------------- | ---------------------------- |
| 准入     | 必须等于 `WEB_ORIGIN`，否则 403                       | 不检查                       |
| 登录成功 | `__Host-session` Cookie（`HttpOnly`），响应体没有令牌 | 响应体带 `sessionToken`      |
| 认证     | 只认 Cookie                                           | 只认 `Authorization: Bearer` |

网页请求带 `credentials: 'include'`。桌面请求应设 `credentials: 'omit'`。会话有效 90 天，每次 `GET /v1/me` 续期。

## 密码计算

入口 Worker 先验证注册或找回密码的邮件验证码，登录时先检查来源和账号限流，再通过内部 `PASSWORDS` 绑定调用 `PasswordObject`。该 Durable Object 只提供生成和校验密码哈希的 RPC 方法，不写入自己的存储，不记录密码。注册和重置按验证请求 ID 分配对象，登录按账号限流键分配对象。ID 和邮箱登录同一账号时使用同一个对象。未知账号也执行一次密码校验。

计算服务不可用时返回 503，入口不自行重算。验证尝试仍计入限流。D1 在计算完成后再次确认验证码未被消费，或登录时核对当前密码哈希仍与校验前一致，避免旧密码在并发重置期间产生新会话。密码记录格式和已有账号数据均无需为本次计算迁移而修改。

## 验证码与限流

- 密码登录采用 60 秒固定窗口，每个账号最多 8 次，每个来源 IP 最多 20 次。ID 和邮箱共用账号计数，成功也计入。
- 图形验证码 5 位，大写字母和数字，不含 `0 O 1 I L` 和 `B G Q S V Z`，不分大小写，5 分钟过期，只能提交一次。字形是本项目自绘的折线。它只能挡住简单脚本，挡不住文字识别或 AI 识图。
- 邮件验证码 6 位，10 分钟过期，最多试 5 次。发新码后旧码作废。
- 发码限额：同一邮箱 60 秒一次、24 小时 5 次；同一 IP 24 小时 20 次；全站 24 小时 90 次、30 天 2700 次。发信失败同样计数。全站限额按 Resend 免费版设置，可能被恶意请求耗尽。
- 另有按 IP 的短时限流，由 Workers 限流绑定执行，是近似限制。

## 数据与隐私

保存邮箱、账号创建时间、昵称和公开 ID 对应的序号。内部 UUID 继续关联会话。公开 ID 从 10000000 开始递增，删除账号不回收编号。密码仅保存带独立随机盐和参数的 scrypt 哈希，使用 N=16384、r=8、p=5，参考 [OWASP 密码存储建议](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt)。会话保存令牌哈希和有效期。验证码和会话令牌不存明文。为防刷另存 IP 的 HMAC（带密钥摘要），不存原始 IP，最长 30 天。邮件经境外服务商 Resend 发送。定时任务每小时清理过期数据。不记录调用日志和链路追踪。

目前没有自助注销。删除账号时，`profiles`、`sessions` 由外键级联清除，需另行清理该邮箱的 `challenges` 记录。
