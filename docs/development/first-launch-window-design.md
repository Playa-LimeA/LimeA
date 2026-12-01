# 首次启动引导窗口设计

状态：已实施。当前行为以[首次启动配置](./first-launch-setup.md)为准，本文件保留方案与分工记录。

## 1. 目标与范围

当前实现在主窗口内挂载 `FirstLaunchGate`：`pending` 时用一整页表单代替工作区。用户希望改为：

- 首次配置在**独立的引导窗口**中进行，完成或跳过后关闭引导窗口、打开主窗口。
- 分成几步，不把所有选项堆在一页。
- 首屏是一张横幅插图加欢迎语，右下角是「跳过」和「配置基础项」。
- 欢迎语中英双语并列；引导窗口默认界面语言跟随**系统语言**：中文系统用简体中文，其他用英文。

不变的部分：`first-launch.json` 状态机、`completeFirstLaunch` / `skipFirstLaunch` 的字段与错误码、已有安装判定、`LIMEA_SKIP_FIRST_LAUNCH` 测试开关。

## 2. 窗口与启动流程（后端）

### 2.1 启动分流

`start-main.ts` 当前顺序：读首启状态 → `composeHost` → `windows.openOrFocus()`（主窗口）→ `backend.start()` → `shell-ready`。

改为：首启状态为 `pending` 时，`openOrFocus()` 打开**引导窗口**而非主窗口；后台照常启动，`shell-ready` 照常发布（引导页的权限、记忆、下载源仍要等它）。其余状态行为不变。

### 2.2 引导窗口

由 `src/main/windows/` 新增的 `first-launch-window.ts` 负责创建，`WindowManager` 不承担它：

- 固定尺寸约 960×640，不可调整大小、不可最大化，居中；无边框，沿用主窗口的 `frame: false`、预加载脚本、`sandbox`、`contextIsolation`、外链拦截和导航限制。
- 加载同一份渲染入口，以查询参数 `?surface=first-launch` 区分；不新增 HTML 入口和 Vite 输入。
- 背景色取 `readBackgroundColor()`，与主窗口一致，避免白闪。
- 不保存窗口位置（`window-state.json` 只属于主窗口）。

### 2.3 完成、跳过与关闭

- 完成或跳过成功后，主进程**先打开主窗口，再关闭引导窗口**（主窗口 `ready-to-show` 后再关，避免中间无窗口）。渲染进程只收到成功回执，不需要自己请求切换窗口。
- 用户点关闭按钮或 Alt+F4：等同退出应用（`app.quit()`），首启状态保持 `pending`，下次启动仍显示引导。引导窗口不走主窗口“关闭即隐藏到托盘”的逻辑，否则用户会找不到它。
- 托盘「打开」、二次启动（`second-instance`）和 macOS `activate`：首启仍为 `pending` 时聚焦引导窗口，不打开主窗口。`registerLifecycle` 的 `activate` 需要据此分流。

### 2.4 IPC 归属

当前 `assertMainFrame` 只接受主窗口的主框架，首次配置相关的 `getFirstLaunchState`、`chooseFirstLaunchAvatar`、`completeFirstLaunch`、`skipFirstLaunch` 以及选图弹窗的父窗口都绑定主窗口。

需要调整：

- 首次配置 IPC 接受**引导窗口**的主框架；`ownRequest` 的归属代次按发送方 `webContents` 计算。
- 引导页还会调用只读或窗口类接口：`getUserProfile`、`getUserAvatar`、`getAppearanceSettings`、`getStartupState` / `onStartupStateChanged`、`getCommandSettings`、`getCharacterMarketPreferences`、`getModelSettings`、`memory.getOverview`、`getWindowState` / `onWindowStateChanged`、`minimizeWindow`、`closeWindow`、`getSystemLanguage`（新增）。这些也需接受引导窗口来源。建议做法：把“允许的发送方”从单一主窗口改成 `{ 主窗口, 引导窗口 }` 的集合，其余写入类接口仍只接受主窗口。
- 窗口控制接口（最小化、关闭、窗口状态）按发送方窗口执行，不能固定作用于主窗口。
- 选图弹窗父窗口改为发出请求的窗口。
- 主窗口打开后，引导窗口已关闭；首次配置 IPC 对主窗口返回原有行为（状态非 `pending` 时直接回原状态）。

### 2.5 系统语言

新增 `getSystemLanguage(): Promise<InterfaceLanguage>`，主进程用 `resolveLanguage(app.getLocale())`（与 `tHost` 一致）。渲染端在引导窗口启动时：若 `localStorage` 没有用户已选语言，用它作为初始语言；有则沿用用户选择。

### 2.6 测试开关

`LIMEA_SKIP_FIRST_LAUNCH=1` 保持现状：新目录直接记为 `skipped`，不打开引导窗口，现有 Electron 用例无需改动。

## 3. 引导页面（前端）

### 3.1 入口

`src/ui/default/index.tsx` 读取 `location.search` 中的 `surface`：

- `first-launch`：挂载 `FirstLaunchWizard`，不挂载 `WorkspacePage`。
- 其他：挂载 `WorkspacePage`。主窗口不再需要 `FirstLaunchGate`，移除它，避免两处入口。

外观上下文、主题和翻译实例与主窗口共用同一套 Provider。

### 3.2 步骤

| 步骤     | 内容                                                                 | 底部操作               |
| -------- | -------------------------------------------------------------------- | ---------------------- |
| 欢迎     | 顶部横幅插图（满宽、按 1061:450 比例裁切）；中英双语欢迎语；一行简介 | 跳过 · 配置基础项      |
| 关于你   | 头像、昵称、称呼、性别、回复语言                                     | 跳过 · 上一步 · 下一步 |
| 界面     | 界面语言、过程展示、活动动画（带预览）                               | 跳过 · 上一步 · 下一步 |
| 工作方式 | 默认权限档位、商店下载源                                             | 跳过 · 上一步 · 下一步 |
| 记忆     | 记忆开关与整理模型                                                   | 跳过 · 上一步 · 完成   |

- 欢迎页按示意图：插图占上半部分，下方居中依次为主标题、副标题、简介；右下角「跳过」和「配置基础项」。欢迎语主行使用当前界面语言，另一语言作为副行，例如“欢迎来到 LimeA / Welcome to LimeA”。
- 第 2–5 步顶部显示步骤进度（4 个点或“2 / 4”），窄条插图或纯色背景，避免每页重复大图。
- 任一步可直接「跳过」整个首次配置，调用 `skipFirstLaunch()`。
- 只在最后一步「完成」时提交一次 `completeFirstLaunch()`，中间步骤不保存，草稿全在页面状态。这与现在的单页实现一致，`first-launch-draft.ts` 与其单元测试直接复用。
- 界面语言在第 3 步切换后立即生效，后续步骤跟着变；欢迎页的双语欢迎语不受影响。
- 本地服务未就绪时，第 4、5 步的字段禁用并提示；用户仍可「下一步」和「完成」，未读到的字段不提交。

### 3.3 错误回到对应步骤

提交失败时跳回出问题的步骤并在字段旁提示：头像失效回到「关于你」；记忆模型失效或版本冲突回到「记忆」；其余错误停在最后一步，在操作栏旁提示，可重试。

### 3.4 资源

插图放入 `src/ui/default/assets/first-launch/twilight-train.png`（约 680 KB）。建议转为 WebP 压到 200 KB 以内，图片随应用打包，不联网。插图加 `alt` 空值（装饰性），欢迎语承担语义。需要确认插图的版权与再分发许可，许可写入 `LICENSES/` 或资源说明。

### 3.5 复用与清理

保留：`first-launch-draft.ts`、`use-first-launch-initial-values.ts`、`ProcessActivityIndicator` 的 `animation` 预览属性、文案模块。
重写：`first-launch-page.tsx` 拆为 `first-launch-wizard.tsx`（步骤状态与提交）和各步骤组件；`first-launch-gate.tsx` 删除。

## 4. 状态与副作用

| 状态               | 归属                                                  |
| ------------------ | ----------------------------------------------------- |
| 首启标记           | 主进程 `first-launch.json`（不变）                    |
| 引导窗口生命周期   | 主进程 `first-launch-window.ts`                       |
| 当前步骤、表单草稿 | 引导页渲染状态，关闭即丢弃                            |
| 暂存头像           | 主进程 `first-launch-setup`（不变），重载或关窗后失效 |
| 界面语言偏好       | 引导窗口 `localStorage`；与主窗口同源，主窗口直接读到 |

副作用只有三处：选图（暂存）、完成、跳过，与现在一致。

## 5. 关键路径

- 正常完成：提交成功 → 主进程打开主窗口 → 关闭引导窗口 → 主窗口读到已保存设置。
- 跳过：同上，状态记为 `skipped`。
- 关闭引导窗口：应用退出，状态保持 `pending`。
- 提交失败：留在引导窗口，按错误码跳到对应步骤。
- 宿主退出中：提交返回 `first-launch-closed`，页面禁用操作。
- 二次启动或托盘打开：聚焦引导窗口。
- 主窗口在引导期间被其他路径请求打开：`pending` 时一律转为聚焦引导窗口。

## 6. 验证

后端：

- Electron 用例：空目录启动只有引导窗口（`application.windows()` 为 1，URL 带 `surface=first-launch`）；完成和跳过后引导窗口关闭、主窗口出现；关闭引导窗口后应用退出，重启仍为引导窗口。
- 首次配置 IPC 从主窗口和引导窗口两个来源各自校验；写入类接口拒绝引导窗口来源。
- 二次启动时聚焦引导窗口，不新建主窗口。
- `getSystemLanguage` 在中英系统语言下的映射单元测试。

前端：

- `first-launch-draft.test.ts` 保持。
- 新增步骤导航用例：上一步保留已填内容；任一步跳过；失败码跳回对应步骤。
- 现有首次配置 Electron 用例改为操作引导窗口。

## 7. 待定

1. 引导窗口尺寸固定还是可调整。本文按固定 960×640。
2. 关闭引导窗口时直接退出，还是弹确认。本文按直接退出，状态保持 `pending`。
3. 插图的版权与许可。
4. 第 2–5 步顶部是否保留窄条插图。本文按不保留，只在欢迎页用大图。
