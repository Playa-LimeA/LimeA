# 陪伴小镇住客入住宿主契约

本文说明 LimeA 为 `chat.town` 提供的入住界面、角色目录、运行授权、聊天上下文与头像投影契约。[工作区插件](./workspace-plugins.md) · [插件接口说明](../../packages/plugin-api/README.md)

插件侧的入住管理、住客目录、同场与全镇浏览、场景、日程和存储实现见[陪伴小镇插件文档](https://github.com/Playa-LimeA/LimeA-Plugins/blob/dev/plugins_dev/chat.town/README.md)。

## 宿主侧用户行为

- 在「设置 → 插件 → 陪伴小镇」详情页，插件状态为 `active` 且声明 `character:town-residents` 时显示「入住角色」。这是界面入口条件；后台住客能力还要求 `character:town-state`。
- 列表读取本地角色库并排除「空白助手」，支持忽略大小写的姓名搜索、多选和取消勾选。名单变化后才能保存；保存期间禁用复选框和保存按钮。成功后采用返回名单并显示保存成功提示。
- 普通 Chat（聊天模式）按本轮运行绑定的角色获取小镇上下文。宿主提供小镇系统指引；地点、动作、阶段、目的地、小镇时间和近期见闻中通过校验的内容，以一条「当前小镇状态」用户消息追加到本次模型请求末尾。
- `chat.town.map` 标签通过受限桥接接收角色资料和命令结果；入住选择在详情页完成。宿主不定义插件的目录布局、导航或日程规则。

入口见 [plugin-detail-page.tsx](../../src/ui/default/features/settings/plugin-detail-page.tsx) 和 [town-residents-section.tsx](../../src/ui/default/features/settings/town-residents-section.tsx)；模型请求组装见 [model-driver.ts](../../src/backend/bootstrap/model-driver.ts)。

## 能力、权限与职责

`supportsTownResidents(manifest)` 仅在插件标识为 `chat.town`，且同时声明 `character:town-state` 与 `character:town-residents` 时成立。相同权限不会让其他插件获得小镇专用后台目录或住客工具身份。

| 权限                              | 宿主提供的能力与限制                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `character:town-residents`        | 配合小镇标识开放详情页入住入口；与状态权限组合后开放后台目录和本轮住客工具身份。                                                                                                                            |
| `character:town-state`            | 允许宿主读取小镇状态；在已获得头像权限的小镇标签角色通知中附加稳定 `characterId`，空白角色为 `null`。                                                                                                       |
| `character:avatar`                | 仅在聊天模式中，向已启用且状态为 `active` 的 `chat.town.map` 提供 `onCharacterChange`，内容为会话绑定版本或草稿所选角色的姓名与头像。隐藏时暂停通知，再次可见时发送最新资料；角色身份变化会撤销并重挂实例。 |
| `character:town-resident-avatars` | 上述三项权限齐备时，为可见小镇面板的同场快照、住客目录当前页和事件参与者补充头像，不向后台目录开放头像。                                                                                                    |

宿主维护角色库、会话绑定和运行角色快照，不保存插件的入住名册和行程。后台 `context.townCharacters` 提供：

- `list(characterIds)`：接受字符串数组，可为空；每项必须是非空字符串且不超过 128 字符。宿主按标识筛选仍存在的角色并排除空白角色，仅返回 `{ characterId, name }`，不返回角色卡正文、头像或会话记录。它不是全量枚举接口。
- `onDeleted(listener)`：角色删除时发送无参目录变更通知，返回取消订阅函数。监听随插件生命周期清理；通知本身不保证插件已完成名册清理。

实现见 [tool-registry.ts](../../src/plugins/backend/tool-registry.ts)、[plugin-host.ts](../../src/plugins/backend/plugin-host.ts)、[compose-services.ts](../../src/backend/bootstrap/compose-services.ts) 和 [use-plugin-tab-panels.ts](../../src/ui/default/features/chat/use-plugin-tab-panels.ts)。

## 入住界面命令契约

宿主详情页通过通用插件命令桥调用以下方法，方法由插件注册：

| 方法                  | 请求                                           | 宿主使用的响应                                     |
| --------------------- | ---------------------------------------------- | -------------------------------------------------- |
| `list-town-residents` | 无载荷                                         | `{ revision, residents: [{ characterId, name }] }` |
| `set-town-residents`  | `{ revision, characterIds }`，版本来自上次响应 | 同上，可附 `conflict: true`                        |

界面要求 `revision` 为非负整数，住客标识和姓名为字符串。保存成功或冲突时均采用返回名单。冲突时提示按最新名单重新选择，并重新读取角色库；宿主不自动合并选择或重放保存。

## 运行授权与分层校验

### 运行准入

[compose-services.ts](../../src/backend/bootstrap/compose-services.ts) 从当前可用插件资源中寻找声明状态权限的 `chat.town`，以 `${installationId}:${digest}` 生成安装键，并保留资源实例用于提示读取期间的有效性检查。

具备入住能力时，[town-run-access.ts](../../src/backend/bootstrap/town-run-access.ts) 的探测要求：

1. 上下文模式为 `chat`；数据库中的运行仍为 `running`，所属会话与请求一致，运行记录模式也是 `chat`，且会话不是内部会话。
2. 运行角色快照不是空白角色，角色标识与当前会话绑定一致。
3. `read-town-state({ characterId })` 返回非数组对象，含正安全整数 `residentGeneration`，读取后的安装键仍相同。角色解析与读取共受默认 300ms 超时约束。

这是身份与代次检查，**不等于位置快照已通过校验**。动态工具定义使用探测出的 `townActor`；提示随后独立解析状态。

模型上下文另有入口限制：普通聊天、有效运行标识、非空白角色、无特殊 `variant`（运行变体）；模型驱动还排除上下文摘要和私有模型任务。只声明状态权限、未声明入住权限的旧版小镇保留原有状态提示路径，不获得住客工具。

### 工具暴露与执行

[tool-registry.ts](../../src/plugins/backend/tool-registry.ts) 仅在聊天模式、工具声明支持该模式且有有效 `townActor` 时暴露小镇工具。宿主不硬编码工具数量或业务清单。

每次执行前检查插件存活、模式、`runId`、`sessionId`、`executionId` 和取消信号。小镇工具还须匹配生成定义时绑定的运行与会话，并通过 `resolveTownActor` 重新核对角色和入住代次。通过后，宿主将 `characterId`、`residentGeneration` 注入 `PluginToolContext`（插件工具上下文），身份不取自模型入参；入参仍按声明的 JSON Schema（JSON 数据结构规范）校验。

工具沿用通用写入审批：`access: write` 进入写入审批路径，`read` 与 `local` 不要求写入确认。停用插件会撤销工具并中止其执行信号。

### 入住代次与授权生命周期

`town-run-access.ts` 的内存映射 `grants` 按 `runId` 保存本轮授权，持久角色事实仍来自宿主数据库与插件响应：

- 首次探测成功时绑定安装键、角色标识和代次；首次失败记为 `null`，本轮不会因中途入住而获得授权。
- 后续探测必须与首次绑定逐项一致。退住后无有效代次，或重新入住返回新代次时，旧运行的提示与工具复核不通过；新运行可以绑定新代次。宿主核对代次，不负责生成代次。
- 后续一次超时或读取失败使该次复核失败，但不会把已成功绑定的授权永久改为 `null`；再次读取仍按首次授权核对。
- 安装键变化使旧授权不匹配。提示读取还在异步读取前后比较插件资源实例，即使安装键相同，实例被替换也丢弃该次上下文。工具授权探测本身按安装键、角色与代次比较，不以实例身份作额外条件。
- 运行结束时由 `finished(runId)` 删除授权；工具定义中的绑定同时阻止跨运行或跨会话复用。

## 聊天状态的校验与降级

[town-context.ts](../../src/backend/models/town-context.ts) 严格校验状态字段，使用宿主自己的地点和活动标签，不信任插件传入的展示文案：

- 状态包含 `scene`、`point`、`activity`、`updatedAt`，以及可选的 `destination`、`paused`、`residentGeneration`；`recentEvents` 在位置解析前分离。场景须在宿主目录内，点位和活动标识须满足格式；已知活动须匹配确认的场景与点位，过街仅允许在受支持街道中出现。不一致或额外字段使位置状态返回 `null`。
- 格式合法但未知的活动只保留已知地点，不补写动作与阶段；未知的可选目的地被丢弃。
- 未暂停的行走或过街状态超过 15 秒未更新时改为 `idle` 并删除目的地；暂停状态保留最近点位。
- 住客授权通过后，宿主单独调用无载荷 `read-town-clock`，严格接受 `{ mode: 'real' | 'virtual', at }`，`at` 为非负整数且不超过 `8.64e15`，按设备本地时区显示到分钟。
- 提示中的住客探测、时钟读取和事件开关读取共用本次 300ms 信号。工具身份探测不读取时钟。
- 地点、时钟和近期见闻独立校验，单项失败仍保留其他有效信息。`recentEvents` 需要事件权限及宿主总开关，最多两条，每条最多 120 个 Unicode（统一字符编码）码点；其余边界见[随机事件宿主扩展点](./town-events.md)。

## 面板头像投影

[workspace-panel.tsx](../../src/plugins/renderer/workspace-panel.tsx) 仅在面板有效、可见、角色与资源仍匹配时补充头像，并核对异步请求的可见性代次，忽略过期投影：

- `read-town-window` 要求载荷角色与面板角色一致，为 `occupants` 中其他住客补图；当前聊天角色由角色通知提供会话绑定头像。
- `read-town-resident-directory` 同样要求载荷角色一致。宿主从响应提取非负安全整数 `revision` 和当前页至多 24 行中的有效角色标识，以 `{ revision, characterIds }` 调用 `list-town-residents` 复核，再为返回的住客补图，不为目录补图读取全量名册。
- 目录投影会去掉原行的 `avatar`，只对复核返回的住客附加宿主提供的 `data:image/` 或 `blob:` 地址。复核失败或投影条件失效时返回原命令结果。
- 事件参与者也按仍入住的名册过滤头像，见[随机事件文档](./town-events.md)。

纯投影函数见 [town-avatar-projection.ts](../../src/plugins/renderer/town-avatar-projection.ts)。缺图后的界面占位由插件负责。

## 失败路径

| 情况                                   | 宿主行为                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 名册读写抛错或响应不合法               | 显示读取或保存失败提示及「重新读取」按钮；界面卸载后丢弃迟到响应。                                                                     |
| 名册版本冲突                           | 采用返回名单，提示冲突并刷新角色库，等待用户重新选择。                                                                                 |
| 首次探测超时、抛错或无有效代次         | 本轮授权锁定为 `null`，不提供住客提示和工具；普通聊天继续。                                                                            |
| 已授权工具执行前复核失败               | 抛 `plugin-tool-unavailable`，不调用插件处理器；取消信号按取消路径中止。                                                               |
| 位置不合法，或时钟方法缺失、抛错、超时 | 丢弃对应字段，保留本轮其他已校验信息，不阻止普通聊天发送。                                                                             |
| 角色删除                               | 发出无参目录变更通知；通知异常只记警告，不阻断删除。后续目录查询不再返回该角色；插件清理进度不由通知确认。                             |
| 插件停用或卸载                         | 撤销工具与相关监听；失活目录调用抛 `plugin-town-character-unavailable`。前端撤销小镇资料读取资格，重新读取可用面板并移除不再可用标签。 |

## 宿主侧测试

以下为当前测试源码覆盖范围，不表示这些测试已在本文更新时运行。

| 测试                                                                                         | 覆盖范围                                                                                                                                       |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [town-run-access.test.ts](../../src/backend/bootstrap/town-run-access.test.ts)               | 首次绑定、退住重入、新运行授权、不在本轮中途提权、旧版兼容；扩展状态、时钟与事件组合及独立降级；时钟超时保留有效字段；同键实例替换丢弃上下文。 |
| [town-context.test.ts](../../src/backend/models/town-context.test.ts)                        | 扩展场景和活动点位、过街、过期移动与暂停；未知活动/目的地降级；时钟格式与单独显示；事件数量与长度限制。                                        |
| [plugin-host.test.ts](../../src/plugins/backend/plugin-host.test.ts)                         | 小镇专用目录、非法参数、无参删卡通知及其他插件隔离。                                                                                           |
| [tool-registry.test.ts](../../src/plugins/backend/tool-registry.test.ts)                     | 无身份隐藏工具、身份注入、伪造参数拒绝、无关插件无住客身份、跨运行/退住/代次变化拒执行、写入声明与停用撤销。                                   |
| [town-avatar-projection.test.ts](../../src/plugins/renderer/town-avatar-projection.test.ts)  | 事件头像过滤、会话头像与安全地址；目录当前页复核、24 行上限、非法版本与退住角色头像剥离。                                                      |
| [town-residents-electron.test.ts](../../tests/town-residents-electron.test.ts)               | 用测试插件在真实 Electron（桌面应用框架）窗口中验证排除空白助手、搜索、多选保存、外部修改后冲突刷新与新角色显示。                              |
| [workspace-plugin-tabs-electron.test.ts](../../tests/workspace-plugin-tabs-electron.test.ts) | 其他插件声明相同权限仍无法获得小镇角色通知。                                                                                                   |

单测入口为 `pnpm test:plugins`；桌面测试入口为 `pnpm test:plugins:electron`，脚本先执行构建。纯头像投影测试不覆盖真实窗口中的隐藏、角色切换和迟到请求；入住桌面测试不使用正式小镇插件，也不覆盖删卡联动及详情页读写失败恢复。
