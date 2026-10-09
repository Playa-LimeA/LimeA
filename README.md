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
pnpm typecheck
pnpm build
pnpm test
pnpm start
```

`pnpm start` 运行已有构建产物。当前窗口是启动验证页；项目会话、模型、数据库、工具和正式工作界面将在后续阶段接入。

## 文档

- [开发说明与启动模块](docs/development.md)
- [国际化约定](docs/i18n.md)
- [第三方来源声明](NOTICE)

MIT（宽松开源许可证）许可，见 [LICENSE](LICENSE)。
