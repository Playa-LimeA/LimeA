# 贡献指南

感谢参与 LimeA。提交改动前，先阅读[仓库施工规范](./AGENTS.md)和[开发说明](./docs/development/development.md)。

## 开发环境

需要 Node.js 24 和 pnpm 12.10.1。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

环境准备、镜像设置、启动模块和沙箱构建的完整说明见[开发说明](./docs/development/development.md)。

## 提交前检查

```sh
pnpm check
```

`pnpm check` 统一运行代码检查、格式检查、冻结迁移校验和类型检查。按改动范围补充对应的测试；涉及真实窗口、IPC（进程间通信）或数据库生命周期的用例使用 Electron 测试脚本。

## 分支与提交

- 从 `dev` 拉出任务分支，合并目标也是 `dev`。
- 提交标题使用单行 `type(scope): 中文描述`，只说明一件事。
- 只提交本次改动涉及的文件，不带上工作区里无关的未提交内容。

完整规则见[仓库施工规范](./AGENTS.md)。

## 反馈

问题和建议请提交 [Issue](https://github.com/Playa-LimeA/LimeA/issues)。公开文档入口见[文档目录](./docs/README.md)。
