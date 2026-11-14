# 图片标注与草稿插入

用户可以在消息图片快照上框出区域、编号并写备注，然后把「原图路径 + 百分比坐标清单」插入输入框，让模型按坐标定位用户所说的位置。本页面向开发和维护者，说明契约、存储、判定规则和扩展边界；操作步骤与界面行为见[本地图片与右侧预览](./local-images.md)。

## 当前范围

- 只标注**已保存的消息快照**，即助手正文里以 Markdown 图片语法引用的本地图片。文件树打开的工作区图片、输入框附件和视频帧不在首版范围。
- 标注文档与插件画布是两条独立链路：`packages/plugin-api/canvas.d.ts`、`canvas-editor.ts` 和 `WorkspacePanelContext.canvas.mount()` 都不读也不写标注文档，修改标注不得改变插件画布契约。
- 首版**不生成烧录派生图**：框线只存在于编辑器画面，发给模型的只有清单文本；序号在图片像素上不可见，定位依赖百分比坐标。
- 主要文件：`src/ui/default/features/annotation/`（编辑器、面板、保存状态机、撤销）、`src/shared/contracts/image-annotation.ts`、`src/shared/annotation-list.ts`、`src/application/images/image-annotation-service.ts`、`src/infrastructure/database/image-annotations.ts`、迁移 `0080_image_annotations`。

## 数据模型

标注按消息与图片来源归属，一个快照只有一份文档：

```sql
PRIMARY KEY (message_id, source),
FOREIGN KEY (message_id, source)
  REFERENCES message_images(message_id, source) ON DELETE CASCADE
```

- `document_json` 必须是合法 JSON，且序列化后不超过 256 KiB（`ANNOTATION_DOCUMENT_MAX_BYTES`）。表里 `bytes` 的默认 0 只是兜底，仓储每次写入都显式填文档的 UTF-8 字节数。
- 外键只保证快照记录存在。快照服务先写 `pending` 记录、再写终态，因此**写入前必须由仓储确认 `state === 'ready'` 且预览可取**，`pending`、`unavailable`、缺预览各有独立错误码。
- 读取会刷新 `last_accessed`；写入同时更新 `last_accessed` 与 `updated_at`。当前没有标注清理任务，`image_annotations_accessed` 是给后续清理预留的索引；实现清理时应按 `last_accessed` 排序，不要只看 `updated_at`。
- 删除消息或快照时标注随外键级联清理；不要用 `INSERT OR REPLACE` 写 `message_images`，SQLite 的 REPLACE 会隐式删除父行并连带清空标注。

文档约束（`annotationDocumentSchema`，全部为硬校验）：

| 字段                 | 约束                                                                |
| -------------------- | ------------------------------------------------------------------- |
| `version`            | 固定为 `1`                                                          |
| `target`             | 必须与写入时的 `(messageId, source)` 一致                           |
| `box`                | `x`/`y`/`width`/`height` 为 0–1 比例，最小 0.2%，且不得越出图片边界 |
| `items`              | 最多 64 条；`id` 为 UUID；`index` 唯一且小于 `nextIndex`            |
| `note`               | 最多 200 字；换行与连续空白在生成清单时压成单空格                   |
| `nextIndex`          | 文档级单调计数器，删除与撤销都不回收空号                            |
| `image.width/height` | 1–32768，记录创建标注时预览的尺寸                                   |

## 图片标识归一

界面拿到的图片标识与快照表里的 `source` 可能不是同一种写法：Markdown 渲染器会百分号编码中文和空格，而快照按消息正文里的原文保存。两者直接比较会读不到、也写不进标注。

因此标注的读、写、插入核对都先经过 `canonicalSource()`：从消息正文解析本地图片源，按解码后的形式匹配回原文，再用原文访问存储。保存时同步改写 `document.target.source`，否则仓储会判成“文档与目标快照不一致”。

需要留意的 Markdown 细节：含空格的路径必须写成 `![预览](<测试 image.png>)` 或百分号编码；`![预览](测试 image.png)` 这种裸空格写法不会被现有解析器识别，也不会生成快照。

## 撤销与保存

- 撤销栈保存整份文档快照，只有**新增与删除**会入栈。备注是连续输入，不逐字入栈。
- 撤销/重做经过 `restoreDocument()`：`nextIndex` 取当前与目标的最大值，编号只增不减；备注按条目 id 合并当前文档里的最新值。这样撤销不会把已经发给模型的编号重新分配，也不会抹掉仍存在条目上的备注。
- 保存由 `createAnnotationSaver()` 负责：变更后 800 ms 防抖，写入串行排队（单飞队列），失败的文档保持 dirty 并允许重试。
- 强制落库时机：关闭面板、插入草稿前。卸载时把未保存文档交给队列但不等待结果。关闭面板期间编辑器进入只读，避免保存过程中继续改动；放弃修改会等旧队列结束后重新读取已保存版本。
- 保存失败时保留内容与错误提示，提供「重试」和「放弃更改并关闭」；失败不会静默丢弃，也不会在重新打开时假装成功。

## 插入草稿

插入前必须先把当前文档落库，再向后台请求一次判定（`plan-image-annotation-insert`）。只有下面这些条件全部满足才把原图相对路径写进草稿，否则只写清单并给出原因：

| 顺序 | 条件                                           | 不满足时的原因码         |
| ---- | ---------------------------------------------- | ------------------------ |
| 前置 | 快照状态为 `ready`                             | `preview-missing`        |
| 1    | 快照属于会话当前绑定的工作区                   | `workspace-mismatch`     |
| 2    | 快照有工作区相对路径                           | `no-relative-path`       |
| 3    | 快照预览可取                                   | `preview-missing`        |
| 4    | 磁盘文件与快照是同一版本                       | `version-changed`        |
| 5    | 原图符合读图限制                               | `source-too-large`       |
| 6    | 会话模式允许 `ReadImage`，模型能调工具且能收图 | `read-image-unavailable` |

判定细节：

- 版本一致用**同一归一化流程产出的预览**逐字节比较（`image.dataUrl`），不追补源文件字节摘要；重读失败、文件不可读统一归为 `version-changed`。
- 源图限制按**本次重新读取的原文件**判断：不超过 20 MiB、单边不超过 8192 像素、不超过 6400 万像素，与[图片路径读取](./image-read-design.md)的 `ReadImage` 限制一致。注意快照捕获本身的上限更宽（单边 32768），两套限制不能混用；预览可能已被缩小，不能用预览尺寸代替，`MessageImage.sourceSize` 会随读取返回并写入快照元数据，仅供排查，判定一律用本次读取的值。
- “能调用 `ReadImage`”分两层：先看会话模式是否开放该工具（`modeAllowsTool`，会话未设置模式时按 `work`，见[会话模式](../conversation/conversation-modes.md)），再由 `resolveCallCapabilities()` 用与运行期相同的 `createModelBinding` 判断 `tools.calling` 与图片输入。目录里存在“能收图但不能调工具”的模型（如部分 OCR 模型），不能只看视觉能力位。
- 模型连接由宿主在主进程解析，设 3 秒上限；未配置模型、无应答或解析失败都只影响“能不能写路径”，不会阻断插入清单。

草稿文本形如：

```text
图片标注（共 2 处，坐标为相对图片宽高的百分比，编号可能不连续）：
原图：output/preview.png（插入时已核对，请用 ReadImage 读取）
#1 区域 [x 12.0%–30.5%, y 44.0%–58.2%] 备注：这个按钮点不动
#3 区域 [x 5.0%–96.0%, y 80.0%–98.5%] 备注：无备注
```

没有路径时标题会注明“本次只插入清单”。界面承诺只到“插入时已核对”：插入后用户仍可能改动文件，模型读到的是调用工具那一刻的磁盘内容。

输入框和发送后的用户消息将完整标注清单显示为逐条的“图标＋图片标注：区域1 备注内容”，沿用原编号，不再显示独立长标题、坐标、“备注：”字段名、原图路径与给模型的读图提示。标签与知识库任务标签保持一致，点击或用键盘打开可查看标注数量、坐标说明及是否仅插入清单，界面标签与说明随中英文切换，备注保留原文。代码围栏中的示例和格式被修改、内容不完整的清单保留原文；知识库标签落在待替换文字内部时，该份清单也保留原文，避免隐藏标签或移动其位置。

输入框复用现有 Sender 行内插槽：每份完整清单是一个可删除块，前后可继续输入普通文本；备注继续在右侧标注面板编辑。复制或剪切触及标注块时按整块处理，保留隐藏的坐标和标题，粘贴后重新显示为紧凑块。仅在新清单出现、外部草稿变化或标签位置变化时同步插槽，普通打字不重建编辑器；知识库标签位置按完整原文长度计算。此调整只影响前端渲染，草稿、保存的消息、复制消息和模型输入仍使用原始完整文本。

含标注草稿的剪切、粘贴替换、普通编辑与换行支持撤销和重做，恢复完整原文、区域标签、知识库标签位置及选区。历史按当前草稿隔离，删空后仍可撤销；发送成功或外部清空后清理历史，发送失败继续保留。未出现标注的普通草稿沿用浏览器原生撤销。

插入期间的三个保护，分别覆盖不同窗口：

- **修订号**：同一面板实例内，保存与核对期间继续编辑 → 中止并提示“标注已修改，未插入；请再点一次”，不写旧清单。
- **实例失效标记**：面板关闭、切换图片或切会话后，旧实例的请求返回时直接作废，不写草稿。
- **草稿会话**：比较对象是草稿所属会话（右栏会话），不是图片所属会话。子代理消息的图片属于子会话，但草稿仍在主会话，不能因此误判“会话已切换”。

## 跨进程链路

| 渲染层方法                  | IPC 通道                      | 后台操作                       | 服务                    |
| --------------------------- | ----------------------------- | ------------------------------ | ----------------------- |
| `getImageAnnotation`        | `limea:image-annotation:get`  | `get-image-annotation`         | `imageAnnotations.get`  |
| `saveImageAnnotation`       | `limea:image-annotation:save` | `save-image-annotation`        | `imageAnnotations.save` |
| `planImageAnnotationInsert` | `limea:image-annotation:plan` | `plan-image-annotation-insert` | `imageAnnotations.plan` |

- 主进程只做 zod 校验与 `assertMainFrame`，业务判定在后台服务；保存时间戳由服务盖章，渲染进程不能影响 `last_accessed`。
- 读写都要求消息属于该会话、且角色为助手消息；渲染进程不能跨会话读写。同一快照的并发保存以最后落库者为准，`ON CONFLICT DO UPDATE` 不做版本比较；“串行排队”只保证同一面板实例内的写入顺序。
- 标注服务依赖消息读取、会话、快照读取、当前文件重读与模型能力解析；这些依赖在 `compose-services` 装配，测试里可以注入假实现。
- 除六个插入原因码外，服务与仓储还可能返回 `image-reference-missing`、`image-annotation-invalid`、`image-annotation-target-mismatch`、`image-annotation-too-large`、`image-annotation-not-ready`、`image-annotation-pending`、`image-annotation-unavailable`、`image-annotation-preview-missing`、`image-annotation-corrupt`，未装配核对依赖时为 `image-annotation-insert-unavailable`；这些在界面上显示通用失败提示。新增原因码要同时改契约枚举、面板的 `REASON_KEYS` 与中英文文案，否则会退回通用提示。
- 预览契约新增两处字段：`PreviewResult` 的 image 变体带必填 `source`（原图尺寸），`MessageImage` 带可选 `sourceSize`。它们只服务源图限制判断，不改变预览归一化策略。

## 测试与未覆盖

按改动层次选脚本：

| 脚本                              | 覆盖                                                                                                                                                             | CI                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `pnpm test:annotations`           | 清单与草稿文本、几何归一、撤销合并、保存队列（用例统一 `delay: 0`，验证顺序与失败保留，不验证 800 ms 时序）、插入判定与原因码、路径归一、仓储读写与 `ready` 门禁 | 是（`Test - annotations`）     |
| `pnpm test:database`              | 迁移 0080 的 DDL：复合键、外键级联、非法 JSON、256 KiB 上限                                                                                                      | 是                             |
| `pnpm test:local-images`          | 消息图片服务与图片视口（同链路的非窗口部分）                                                                                                                     | 是                             |
| `pnpm test:local-images:electron` | 窗口交互：缩放后框选坐标、抽屉与折叠、保存失败与退出锁定、丢弃后重开、退出标注使在途插入作废、会话切换、文件更新与删除后的回放                                   | 否，需 `pnpm build` 后本机运行 |

仍需人工确认的部分：

- 真实模型端到端：窗口测试使用本地模拟模型，不调用付费服务；模型是否按清单坐标定位需要人工验收。
- 子代理消息图片插入主会话草稿：已按草稿会话判定，但没有对应的自动化用例。
- 徽标可读性与烧录派生图：首版不生成派生图，相关验收属于后续阶段。

## 扩展点

- **烧录派生图**：需要二进制写入与导出来源归属。现有 `file-mutation-store.write` 只按 UTF-8 写文本，不能直接写 PNG；意图登记还要求运行、消息与工具执行上下文。徽标可读性要按路由的图片预算重编码后验收。
- **工作区图片标注**：文件版本每次读取都会重新生成（见[文件浏览](../workspace/file-browser.md)），预览摘要无法还原像素；要承诺“导出当时看到的版本”，必须另存底图，属于独立设计。
- **消息图片通道**：`ChatMessagePart` 目前没有 image 类型，用户消息不能直接带图；扩展前先评消息契约与请求预算。
- **迁移编号**：`0080` 已被本功能占用，`0071`–`0079` 由并行开发占用且不回收；新增迁移继续向后顺延，只追加、不改历史 SQL 与清单摘要。迁移冻结规则见[数据库](../development/database.md)。
