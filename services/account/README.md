# LimeA 账号服务

邮箱注册、ID 或邮箱密码登录、密码重设和昵称管理的独立服务，依赖和锁文件独立于桌面端。接口、限流和隐私见[账号服务文档](../../docs/account/account-service.md)。

## 本地运行

Node.js 24，pnpm 12.10.1。在本目录执行：

```sh
pnpm install --frozen-lockfile
cp .dev.vars.example .dev.vars.development
pnpm db:local
pnpm dev
```

服务在 `http://localhost:8787`，只放行 `http://localhost:5173`（官网开发服务）这一个网页来源。开发模式不发信，验证码打印在终端里。网页和服务都用 `localhost`，混用 `127.0.0.1` 时 Cookie 发不出去。

按[官网登录说明](../website/README.md#账号注册与登录)启动前端后，打开 [本地登录页](http://localhost:5173/#login)。开发服务器的内置跨域中间件已关闭，预检与实际请求都由 Worker 校验来源。

检查与构建：

```sh
pnpm check
pnpm build
pnpm run deploy:dry-run
```

## 已有账号升级

新增迁移 `0002_password_accounts.sql` 需要在停写窗口内应用。先备份数据库并保留当前服务版本，确认暂停旧版注册和发码。执行数据库迁移后，检查每个账号都对应一个 `profiles` 记录，再一同发布新账号服务与官网。若需回退，保持停写并同步恢复备份和旧版服务，避免新旧两种登录接口混用。原账号不需要重新注册，首次通过找回密码设置登录密码。

## 运行资源

入口 Worker 完成限流和验证码检查后，通过 `PASSWORDS` 调用同一服务中的 `PasswordObject`。对象用 `node:crypto` 执行 scrypt，不保存密码或账号数据。密码记录继续存放在 D1，已有哈希可以直接使用。注册与重置按验证请求分配对象，登录按账号分配对象，避免所有用户排同一队。

[Workers 免费档](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)每次 HTTP 请求的 CPU 额度为 10 毫秒。此前单独测试密码计算，18 次平均用时约 138 毫秒 CPU。[Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/) 默认每次有 30 秒 CPU 时间，另有[请求数和运行时长额度](https://developers.cloudflare.com/durable-objects/platform/pricing/)。入口 CPU、对象 CPU、端到端耗时应分别观察。

发布前运行 `pnpm build` 和 `pnpm run deploy:dry-run`，确认 `PASSWORDS` 绑定到当前服务的 `PasswordObject`，并保留 [cf 配置](cloudflare.config.ts)中 SQLite 类型的对象导出。首次发布需要创建这个对象类。它不需要新的 D1 表。若从旧版邮箱验证码服务升级，仍须按上文应用 `0002`。

### 免费档实测（2027-01-02）

使用临时 Worker、SQLite 类型的 Durable Object、独立 D1 和独立限流命名空间。测试入口仅对持有临时凭据的客户端开放。浏览器加载本地构建的官网，域名替换为测试地址。图形验证码使用预设测试值，邮件投递替换为测试收件箱。邮箱验证码生成、校验、限流、密码计算、会话和数据库请求均在云端执行。未测试真实邮件投递或生产域名。

浏览器跑通注册、ID 回填与登录、返回商品页、修改昵称、刷新、退出、邮箱登录和找回密码。重设密码后，旧 Cookie 和旧密码被拒绝，ID 与昵称不变。

下表统计测试客户端到 Cloudflare TPE 节点的 `POST /v1/sessions` 耗时，单位为毫秒。每次成功后另行核对 Cookie 对应的账号并退出，这两次请求不计入耗时。每轮遵守现有限流窗口，ID 和邮箱混合使用，P95 按最近秩取值。

| 同时请求 | 场景     | 成功 / 总数 | 平均 |  P95 | 最慢 |
| -------- | -------- | ----------: | ---: | ---: | ---: |
| 1        | 串行     |       3 / 3 |  710 |  935 |  935 |
| 2        | 不同账号 |       6 / 6 |  757 | 1374 | 1374 |
| 4        | 不同账号 |     12 / 12 |  767 | 1213 | 1213 |
| 8        | 不同账号 |     24 / 24 |  859 | 1297 | 1863 |
| 16       | 不同账号 |     16 / 16 | 1109 | 1901 | 1901 |
| 8        | 同一账号 |       8 / 8 | 2686 | 3240 | 3240 |

69 次成功登录按请求 ID 关联到 Cloudflare 的入口日志，入口 CPU 平均 2.9 毫秒、P95 为 5 毫秒、最高 10 毫秒。此数值不包括对象内的 scrypt 运算。同账号第 9 次另测，按预期返回 429，其他账号仍可登录。以上为短时样本，16 并发仅一轮，不能推算持续吞吐量。测试资源已清理。

## 首次部署

仅用于全新环境。已有旧版服务请先阅读上面的升级说明，保留原数据库和密钥。

1. 在 Cloudflare 建 D1 数据库 `limea-account`，把它的 ID 填到 `cloudflare.config.ts` 正式环境的 `DB` 绑定里。
2. 用 `cf d1 migrations apply <数据库 ID>` 建表。
3. `pnpm run deploy:bootstrap` 创建服务。这时接口返回 503。
4. 在控制台添加密钥 `CODE_KEY`、`IP_KEY`（各自独立的 32 字节以上随机串）和 `RESEND_API_KEY`。密钥不要写进仓库或发进聊天。
5. 在 Resend 验证发信域名 `mail.playalimea.cn`。发件地址在 `MAIL_FROM`。
6. `pnpm build && pnpm run deploy` 正式部署，绑定自定义域名 `account.playalimea.cn`。
7. 向 QQ、163、Gmail 各发几封，确认能收到且不进垃圾箱；在不开代理的国内网络确认服务可达。
