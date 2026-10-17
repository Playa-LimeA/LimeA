# LimeA

开源、本地运行的桌面智能体项目。当前已完成第一阶段的启动基础：Electron 桌面宿主、受限的进程桥接、可挂载和卸载的默认界面、中英国际化与基础构建。

## 开发

使用 Node.js（JavaScript 运行环境）24 和 pnpm（包管理工具）12.10.1。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安装时会通过 Electron 官方的 `install-electron` 命令下载桌面运行时。国内网络的镜像设置与首次安装说明见[开发说明](docs/development.md)。

命令沙箱还会从固定提交构建 MXC（微软进程隔离库）接口；Windows x64 的首次开发构建需要 Rust、Visual Studio C++ Build Tools 和 Windows SDK，详见[沙箱构建说明](docs/sandbox.md#固定源码构建与分发)。已验证资源可离线复用，最终用户安装应用无需编译。

```sh
pnpm check
pnpm test:tooling
pnpm typecheck
pnpm build
pnpm test
pnpm start
```

`pnpm check` 统一运行代码检查、格式检查、冻结迁移校验和类型检查。自动修复用 `pnpm lint:fix`，统一格式用 `pnpm format`；工具版本、兼容方案和排除范围见[开发说明](docs/development.md#代码检查与格式化)。

`pnpm start` 运行已有构建产物。工作界面已连接模型档案、会话仓储和单轮文本运行；Harness（智能体运行与编排内核）负责流式快照、取消、终态及退出等待。模型调用沿用现有适配层，工具和多步骤执行以后逐项接入。

## 文档

- [开发说明与启动模块](docs/development.md)
- [国际化约定](docs/i18n.md)
- [模型目录与单次调用](docs/models.md)
- [单轮运行内核](docs/harness.md)
- [模型请求重试与响应详情](docs/model-retry.md)
- [运行限制与默认值索引](docs/runtime-limits.md)
- [工作区与会话绑定设计](docs/workspaces.md)
- [命令沙箱接入与初始化设计](docs/sandbox.md)
- [命令工具设计与实施验收](docs/command-tool-design.md)
- [数据库访问方案与验证](docs/database.md)
- [第三方来源声明](NOTICE)

LimeA 自有代码使用 MIT（宽松开源许可证）许可，见 [LICENSE](LICENSE)。AI Elements 参数与结果组件的衍生文件使用 Apache-2.0（Apache 开源许可证），来源与修改见 [NOTICE](NOTICE)，完整条款见 [LICENSES/AI-Elements-LICENSE.txt](LICENSES/AI-Elements-LICENSE.txt)。
