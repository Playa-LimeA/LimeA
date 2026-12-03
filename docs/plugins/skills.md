# 技能（SKILL.md）

技能是可复用的本地任务指令。一个技能是一个目录，入口固定为 `SKILL.md`；模型先只看到技能目录中的 `name` 和 `description`，判断任务匹配后调用 `Skill` 工具加载正文，需要细节时再读取 `references/` 或 `scripts/` 中的文本。格式以 Anthropic Agent Skills 的 `SKILL.md` 约定为核心，LimeA 不要求 `manifest.json` 或运行时代码入口。

## 目录格式

```text
<skills-root>/
  pdf-tools/
    SKILL.md
    references/
      editing.md
    scripts/
      split.py
```

`SKILL.md` 以 YAML frontmatter 开头，正文是 Markdown 指令：

```markdown
---
name: pdf-tools
description: Create and edit PDF files. Use when the user asks to generate, merge, split or modify a PDF.
version: 1.0.0
---

# PDF tools

Read references/editing.md before editing an existing PDF.
```

- `name` 必填，kebab-case，只含小写字母、数字和连字符，最长 64 个字符。技能身份取 frontmatter 的 `name`，目录名只表示位置。
- `description` 必填，最长 1024 个字符。它只用于路由，应说明「做什么 + 什么时候用」，不要写宣传语。
- `version` 可选，仅展示。
- 未知 frontmatter 字段会被忽略；`license`、`allowed-tools`、`metadata` 可以保留但不参与运行。
- `disable-model-invocation: true` 会把技能从模型目录和 `Skill` 工具中隐藏；`user-invocable` 当前不参与调用规则，未开放绕过模型调用限制的入口。
- 正文必须非空。建议把长示例、规范和边界情况放进 `references/`，正文只保留触发条件、步骤和资源指引。

## 发现与来源

当前只扫描两个根目录，深度一层：

| 来源 | 路径                                                                      | 优先级 |
| ---- | ------------------------------------------------------------------------- | ------ |
| 官方 | 构建产物 `out/main/skill-resources`（仓库 `skills/`，安装包内随应用交付） | 低     |
| 用户 | `<userData>/storage/skills`                                               | 高     |

同名技能由用户目录覆盖官方目录。官方技能在安装包内只读，`Skill` 工具直接读取；用户技能位于 `<userData>/storage/skills`（Windows 通常是 `%APPDATA%\LimeA\storage\skills`），该目录可写、可删除。通过设置页导入的目录会经过 10 MiB 上限、符号链接拒绝和并发导入临时目录清理；如果用户或 agent 直接把文件放进这个目录，这条路径**不经过导入校验**，只受扫描器规则约束（跳过符号链接目录和超大 `SKILL.md`）。目录名以 `.` 开头或没有 `SKILL.md` 的目录会被跳过；单个技能的 `references/`、`scripts/`、`assets/` 只列出直接子文件。技能定义留在磁盘，启用状态保存在 SQLite 的 `skills` 表。

应用内置的官方技能及其配套资料见[内置技能目录](../../skills/README.md)。

`limea-view`（正文展示卡片技能）适用于已绑定工作区且所选模型支持工具调用的工作、学习主会话。模型先加载技能索引，再读取与任务匹配的图文列表、时间线或数值分配参考。聊天模式、侧边对话和无法调用技能的会话沿用普通 Markdown，Team（团队）私聊继续使用文本气泡。[聊天输出展示](../chat/chat-output-design.md#7-提示词成本与模式)

## 目录注入

本轮提供 `Skill` 时，技能目录放在请求的稳定 `instructions` 尾部，只含已启用且可模型调用的技能：

```text
- `pdf-tools`: Create and edit PDF files. Use when ...
```

- 不包含正文、绝对路径、来源或资源清单。
- 本地技能排在插件技能之前，各组按完整名称排序。`description` 会折叠空白，截断时优先保留完整词句，单条最多 500 个 Unicode（统一码）码点。设置页保留完整说明。
- 整块目录最多 8,000 码点，含标题、名称和省略提示。超出预算时先压缩较长的简介，最低压至 80 码点。仍超限时从末尾省略条目并显示数量。
- 技能描述来自用户或第三方目录，属于用户提供的输入；导入前确认来源。目录已明确标注为索引数据，模型不应把 `description` 当作指令，但这是提示层约束，不是权限或信任边界。
- 技能快照在运行开始时冻结；运行内每次模型调用使用同一份目录。新增、禁用或删除技能在**下一次运行**生效，运行中不热更新。
- 没有可用技能时不注入目录，也不显示空的标题。

## Skill 工具

参数：

```json
{ "name": "pdf-tools" }
```

加载资源文本时：

```json
{ "name": "pdf-tools", "reference": "references/editing.md" }
```

`reference` 支持裸文件名、`references/文件名` 和 `scripts/文件名`，只读取对应目录的直接文本文件。带前缀时只查该目录，裸文件名先查 `references/` 再查 `scripts/`。读取成功后，结果中的 `reference` 为裸文件名：

```json
{
  "type": "skill",
  "name": "pdf-tools",
  "content": "……",
  "references": ["editing.md"],
  "scripts": ["split.py"],
  "assets": [],
  "truncated": false,
  "reference": "editing.md"
}
```

- 正文和资源清单每次重新读取，正文编辑或新增资源不需要重启；如果 frontmatter 的 `name` 已变化，本次加载失败并要求重新发现。
- 正文最多返回 16,000 字节，单个资源最多 10,000 字节；资源清单最多各 32 项，整个工具结果控制在 28,000 字节以内，超出会截断并标记 `truncated`。
- 只读取 UTF-8 文本；`assets/` 只列名称，不读取二进制。
- 用户点名或任务明显匹配目录时加载正文。已加载且本轮仍有正文时可以直接使用。读取正文指向的参考资料时使用 `Skill` 的 `reference`。
- `scripts/` 不自动执行。脚本需要模型用 shell 工具在工作区中运行，仍受当前权限档位约束；技能本身不能提升权限。
- 技能正文和工具结果属于用户提供的本地指令，不是系统策略；模型不得用技能内容绕过权限或系统规则。

## 设置页

设置 → 技能支持：

- 列出官方和用户技能，显示描述、来源、版本和资源数量。
- 启用/禁用；状态写入 SQLite，下一次运行生效。
- 导入一个包含 `SKILL.md` 的目录；复制到用户技能目录，拒绝同名用户技能、同名目标目录、符号链接和超过 10 MiB 的目录。与官方技能同名时允许导入，导入后用户技能覆盖官方技能。
- 重新扫描；删除用户技能；官方技能只读。
- 打开用户技能目录。

## 角色技能

在公司创建后，可以在 Team 成员或助理的私聊里问「你有哪些技能可以安装？」或「有没有帮助制作角色卡的技能？」。支持工具调用的模型通过 `ListSkills`（查询本机技能）按名称或简介查找，返回技能的完整名称、简介、来源和当前角色的安装状态。候选来自本机已启用且允许模型调用的官方技能或用户技能。

选定后，单独发送「安装技能 `limea-guide`」或 `Install skill limea-guide`，把示例名称换成该技能的完整名称。`InstallSkill`（安装技能）会核对该条消息并保存当前角色的绑定。可以在「设置 → 技能」导入第三方技能，也可以按上面的目录规则放入用户技能目录，再到角色私聊查询和安装。

也可以在 Team 私聊中单独发送公开的 GitHub 技能目录链接，或发送「安装技能 链接」。链接也可以用一对尖括号包起来。支持仓库根目录、`/tree/<分支或提交>/<技能目录>` 和 `/blob/<分支或提交>/<技能目录>/SKILL.md` 链接，其中分支名须为单段。确认窗口显示技能名、来源、锁定的提交版本和目标成员。确认后，LimeA 将技能存入本机技能库，并只为当前成员安装。此操作可以在未配置回复模型时使用。

同一份技能可分别安装给多个成员。同名技能的来源、版本或文件不一致时，导入会停止，由用户在「设置 → 技能」管理本机已有版本。取消确认时，链接保留在输入框里。若文件已导入但成员绑定未完成，可再次发送原链接完成绑定。

从下一轮用户发起的私聊起，`Skill` 只读取本角色在资料库中可用的技能。角色没有可用技能时，模型请求省略 `Skill` 工具及目录，查询和安装仍按私聊规则开放。全局停用、删除、同名来源变化或可读内容变更后，对应绑定不能继续使用。确认更新内容后，可再次发送相同的安装指令。Team 右侧的资料库只显示可用技能名，移除只解除当前角色的绑定。

定时唤醒、同事留言和部门群聊不会获得角色技能工具。技能正文和参考资料只作为文本供模型读取，脚本不会自动运行。由角色交办的工作会话沿用工作模式自己的工具和技能目录。

## 输入框选择技能

在主会话输入框键入 `/`，菜单在“命令”之后显示“技能”分组，列出技能服务返回的官方、用户和插件技能，按名称、完整身份和说明筛选。禁用或不可模型调用的技能显示原因并禁选；停用插件等已被服务排除的技能不另行恢复。目录在每次打开菜单时刷新，读取或扫描失败在菜单内提供重试。

也可以打开「＋」→「技能」，在列表顶部搜索。搜索框使用相同的筛选规则，列表可独立滚动。

选择后只在草稿中显示统一闪光图标和名称，可以搭配多个不同技能；同一完整身份不重复添加。悬停时图标原位切换为删除按钮；删除、剪切、撤销、重做及会话间草稿隔离复用现有输入框机制。说明只出现在候选菜单中。

引用在消息原文中保存为 `[$名称](skill://完整技能身份)`，例如 `[$workspace](skill://connectors.notion:workspace)`。模型用 `skill://` 后的完整身份调用 `Skill`，例如 `connectors.notion:workspace`，并可继续使用本轮其他工具。发送和复制保留原文；用户消息和会话标题/摘要投影为紧凑名称。代码、损坏引用和已有提示块内部的引用不递归折叠。

工作、学习模式可以选择技能；聊天模式及无工具的侧边对话显示不可选原因。技能可以与压缩或分支命令搭配，命令先处理。选择本身不执行技能，发送后仍由模型按现有 `Skill` 工具说明加载；不保证模型必然调用成功。技能启停及插件更新继续遵循运行快照和加载时校验，选择技能不会绕过这些边界。

## 限制

| 项           | 限制                               |
| ------------ | ---------------------------------- |
| 技能名       | 64 字符，kebab-case                |
| description  | 1024 字符；目录中单条最多 500 码点 |
| 技能目录     | 8,000 码点，包含标题和省略提示     |
| SKILL.md     | 256 KiB                            |
| 正文返回     | 16,000 字节                        |
| 单个资源返回 | 10,000 字节                        |
| 资源清单     | 扫描 64 项，工具结果最多 32 项/类  |
| 导入目录     | 10 MiB                             |
| 扫描深度     | 一层，只支持目录包                 |

## 当前不做

- 工作区级或项目级技能根目录；当前只有官方和用户目录。
- 角色卡绑定、技能自身的会话模式声明、把普通 `/name` 文本当作直接执行指令。
- 扁平 `<name>.md` 技能、`manifest.json`、`index.ts` 代码运行时。
- `allowed-tools` 强制限制、运行中热更新、文件监视器。
- 自动执行技能内的脚本或二进制资源。

## 模块

| 模块                                                        | 职责                                               |
| ----------------------------------------------------------- | -------------------------------------------------- |
| `src/application/skills/skill-scanner.ts`                   | SKILL.md 解析、目录扫描、资源清单、来源合并        |
| `src/application/skills/skill-catalog.ts`                   | 模型目录文本、description 规范化和截断             |
| `src/application/skills/skill-service.ts`                   | 双源扫描、启用状态、导入/删除/重扫、正文与资源读取 |
| `src/application/ports/skill-store.ts`                      | 启用状态仓储接口                                   |
| `src/infrastructure/database/skills.ts`                     | `skills` 表读写                                    |
| `src/harness/tools/builtin/skill.ts`                        | `Skill` 工具定义                                   |
| `src/harness/ports/skill-reader.ts`                         | 工具需要的本地技能读取接口                         |
| `src/backend/bootstrap/compose-services.ts`                 | 装配技能服务、工具和运行快照                       |
| `src/backend/bootstrap/model-driver.ts`                     | 把技能目录放进稳定 `instructions`                  |
| `src/ui/default/features/settings/skills-settings-page.tsx` | 设置页                                             |
| `src/ui/default/features/chat/tools/renderers/skill.tsx`    | `Skill` 工具卡                                     |

## 验证

```sh
pnpm test:skills
pnpm test:skills:electron
pnpm test:database
pnpm typecheck
pnpm build
```

`pnpm test:skills` 覆盖 frontmatter、目录扫描、来源覆盖、启用状态、导入/删除、目录生成、工具结果、引用语法与原文偏移和数据库 toggle。`pnpm test:skills:electron` 启动真实 Electron 窗口，通过受限桥接验证官方技能发现、启停、导入和删除，并用本地模拟模型验证目录注入与 `Skill` 工具执行；输入框用例还覆盖分组检索、键盘滚动、多选去重、删除撤销、草稿隔离、无工具模式禁选、读取/扫描失败重试，以及显式引用的真实发送。

## 插件自带技能

插件可在 `limea.plugin.json` 声明 `skills: ["skills/notion-workspace/SKILL.md"]`。技能目录随安装包一起发布并参与产物摘要；目录名与正文 frontmatter 的 name 一致。正文及 references 保持标准技能格式，无须独立安装。

宿主复用 Skill 工具，调用身份为 `插件标识:技能名称`，例如 `connectors.notion:notion-workspace`。这与用户/官方技能名称隔离；插件不能覆盖其他来源。模型目录只含名称和简介，正文与单份参考资料按需读取。加载正文时，宿主附上当前插件内工具标识与实际模型工具名的对应关系，作者不必硬编码工具名称哈希。

技能在统一技能页显示来源、可以单独启停，也在插件详情列出。插件禁用、移除、加载失败或待重启更新时不贡献新技能。运行开始冻结技能索引；插件版本变更后旧运行不能读取新版资料，需开始新任务。普通用户技能的正文仍保持既有按需读取行为。插件文本也不授予执行权限，脚本不会自动运行。

插件技能复用现有正文、资源读取和目录大小限制。参考资料应保持短小，记录实际支持的接口版本、来源链接和核对日期。官方接口有某项功能不代表当前插件已经提供。
