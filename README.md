# LimeA

开源、本地运行的桌面智能体项目。当前已完成第一阶段的启动基础：Electron 桌面宿主、受限的进程桥接、可挂载和卸载的默认界面、中英国际化与基础构建。

## 开发

使用 Node.js（JavaScript 运行环境）24 和 pnpm（包管理工具）12.10.1。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安装时会通过 Electron 官方的 `install-electron` 命令下载桌面运行时。国内网络的镜像设置与首次安装说明见[开发说明](docs/development.md)。

```sh
pnpm check
pnpm test:tooling
pnpm typecheck
pnpm build
pnpm test
pnpm start
```

`pnpm check` 统一运行代码检查、格式检查、冻结迁移校验和类型检查。自动修复用 `pnpm lint:fix`，统一格式用 `pnpm format`；工具版本、兼容方案和排除范围见[开发说明](docs/development.md#代码检查与格式化)。

`pnpm start` 运行已有构建产物。当前窗口是启动验证页；正式数据库后台、迁移和最小会话仓储已接入启动与退出。模型目录、DeepSeek（深度求索）模型工厂与单次流式调用提供独立开发入口，后续连接持久模型运行、聊天界面和工具。

## 文档

- [开发说明与启动模块](docs/development.md)
- [国际化约定](docs/i18n.md)
- [模型目录与单次调用](docs/models.md)
- [数据库访问方案与验证](docs/database.md)
- [第三方来源声明](NOTICE)

MIT（宽松开源许可证）许可，见 [LICENSE](LICENSE)。
