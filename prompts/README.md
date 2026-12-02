# 提示词与输出示例

| 文件                                       | 用途                                   | 是否随普通模型请求加载     |
| ------------------------------------------ | -------------------------------------- | -------------------------- |
| `system_zh.md` / `system_en.md`            | 桌面任务身份、工具使用和真实性规则     | 工作模式使用               |
| `output_zh.md` / `output_en.md`            | 工作、聊天、学习共用的简短输出格式规则 | 是，按实际回复语言只选一份 |
| [output-examples.md](./output-examples.md) | 供维护者讨论、预览和验收的完整输出示例 | 否，不打包、不注入请求     |

`loadSystemPrompts()` 读取系统与输出规则，模型驱动在普通回答中分别组合模式规则和输出规则。输出规则不取代角色语气、用户偏好或动态文件引用规则，也不进入上下文压缩或插件私有模型任务。私有任务仍只按原契约选择是否继承角色提示词。修改后需要重新构建并重启应用，当前运行不会热更新提示词。

基础规则描述当前消息渲染器支持的 Markdown（轻量标记语言）。网络图片沿用 Streamdown（流式 Markdown 渲染库）的图片组件，应用资源策略开放 HTTPS（加密网络连接）图片，不放开远程脚本和任意网络请求。[本地图片](../docs/chat/local-images.md)通过受控桥接核对消息引用、工作区和读取授权，保存快照后展示，点击打开右侧预览。不增加图片搜索、上传、生成或任意本机图片读取能力。正文中的 `limea-view` 围栏现已支持图文列表、时间线和数值分配；模型提供数据，前端统一展示。其他图表和有状态交互仍不在首版范围内。

卡片生成规则随内置 `limea-view`（正文展示卡片技能）交付。已绑定工作区且模型支持工具调用的工作、学习主会话可按需加载技能索引，再读取对应类型的参考文件。聊天模式、侧边对话和无法调用技能的会话沿用普通 Markdown，支持卡片的界面仍能回放历史中的合法围栏。[技能索引](../skills/limea-view/SKILL.md) · [聊天输出展示](../docs/chat/chat-output-design.md)

四份常规提示词通过 `electron.vite.config.ts` 的文件名单打包。维护用示例留在 `prompts/`，供预览与验收。

验证：

```sh
pnpm build:model-catalog
node --test src/infrastructure/filesystem/system-prompts.test.ts src/backend/models/characters.test.ts
pnpm test:skills
pnpm test:output-views
pnpm test:output-views:electron
```
