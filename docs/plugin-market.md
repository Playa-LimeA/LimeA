# 插件市场

从「设置 → 插件市场」浏览社区插件。支持关键词搜索、分类、已安装筛选、详情、安装和更新；「管理插件」进入已有的启停页面。插件安装在应用数据目录中，不写入主仓库。

新安装默认停用。启用代表信任插件代码，权限声明用于说明用途，不构成沙箱。更新保留原启用状态，沿用现有插件安装器的重启生效机制。

## 数据源和发布

固定目录源为 `https://raw.githubusercontent.com/Playa-0v0/LimeA-Plugins/main/catalog.json`，发布脚本在独立的 [LimeA-Plugins](https://github.com/Playa-0v0/LimeA-Plugins) 仓库。主应用不携带游戏代码、模型或安装包。

目录格式见 `src/shared/contracts/plugin-market.ts`：版本 1 的 `plugins` 数组，每项声明 id、名称、作者、简介、版本、宿主版本范围、分类、能力声明、ZIP 相对路径与 SHA-256 摘要，可选图标路径与摘要。分类为 games、appearance、tools、other；包内清单格式和面板约定见 [工作区插件](workspace-plugins.md)。

仓库没有目录时返回空市场；网络失败明确提示刷新。安装时重新获取目录，拒绝旧选择、校验不符、不兼容及降级。清单和安装包中的标识、名称、版本、宿主版本范围、能力声明必须一致。所有下载限时且限大小，禁止跳转到其他源。

插件 ZIP 与角色卡共享基于 yauzl 的解包模块，检查路径、重复名称、文件类型、展开大小及 CRC。插件压缩大小和展开大小各不超过 32 MiB，最多 5000 项。检查通过后交给现有插件服务导入及 SQLite 持久记录；临时目录随后清理。新安装过程中不会执行插件代码。

## 验证

```powershell
pnpm test:plugin-market
pnpm test:plugin-market:electron
pnpm check
```

服务测试覆盖真实插件安装、启用、更新、重启恢复及错误拒绝；桌面测试覆盖设置页入口、加载失败与空状态、搜索分类、详情、安装失败重试、更新提示和管理入口。角色卡回归测试覆盖共享解包模块。
