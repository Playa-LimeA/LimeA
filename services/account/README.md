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

当前配置使用 Workers 中的 `node:crypto` 执行 scrypt。使用独立的免费档 Worker 和虚构数据实测，注册、登录、重设密码的密码计算各 6 次，全部成功。Cloudflare 记录的单次 CPU 用量为 123 至 210 毫秒，平均约 138 毫秒。测试未连接正式数据库，也未发送邮件。

[Workers 免费档](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)每次 HTTP 请求的 CPU 额度为 10 毫秒，持续超限可能导致请求被终止。公开上线前应选择计算资源充足的运行环境，并在预发布环境验证完整的注册、登录和重置流程。请保留密码哈希强度。

## 首次部署

仅用于全新环境。已有旧版服务请先阅读上面的升级说明，保留原数据库和密钥。

1. 在 Cloudflare 建 D1 数据库 `limea-account`，把它的 ID 填到 `cloudflare.config.ts` 正式环境的 `DB` 绑定里。
2. 用 `cf d1 migrations apply <数据库 ID>` 建表。
3. `pnpm run deploy:bootstrap` 创建服务。这时接口返回 503。
4. 在控制台添加密钥 `CODE_KEY`、`IP_KEY`（各自独立的 32 字节以上随机串）和 `RESEND_API_KEY`。密钥不要写进仓库或发进聊天。
5. 在 Resend 验证发信域名 `mail.playalimea.cn`。发件地址在 `MAIL_FROM`。
6. `pnpm build && pnpm run deploy` 正式部署，绑定自定义域名 `account.playalimea.cn`。
7. 向 QQ、163、Gmail 各发几封，确认能收到且不进垃圾箱；在不开代理的国内网络确认服务可达。
