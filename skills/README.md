# 内置技能目录

本目录维护随 LimeA 应用交付的官方技能。技能是模型按需读取的任务指令，每个技能以独立子目录中的 `SKILL.md` 为入口；本文件供读者查找技能和配套资料。

技能格式、发现规则、设置页操作和运行边界见[技能说明](../docs/plugins/skills.md)，其他功能文档见[完整文档目录](../docs/README.md)。

## 技能一览

| 技能                                                                        | 适用场景                                                               | 配套资料                                       |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------- |
| [limea-guide（应用使用指南）](./limea-guide/SKILL.md)                       | 解答模型配置、工作区、审批、技能安装和语音使用问题。                   | 基础使用、音色复刻与错误排查。                 |
| [limea-browser（浏览器操作）](./limea-browser/SKILL.md)                     | 指导模型使用侧边浏览器阅读和操作网页，处理控制权、过期观察及人工协助。 | 操作流程和恢复规则直接保存在技能正文中。       |
| [limea-character-creator（角色卡制作）](./limea-character-creator/SKILL.md) | 创建、编辑和检查角色卡，整理人设、世界书、台词、音色绑定及发布资料。   | 角色文件格式、作品资料整理与角色仓库发布流程。 |
| [limea-view（正文展示卡片）](./limea-view/SKILL.md)                         | 在工作、学习主会话中按场景展示结构化内容。                             | 图文列表、时间线和数值分配。                   |
| [skill-creator（技能编写）](./skill-creator/SKILL.md)                       | 创建或修改可复用的技能目录，编写触发说明、操作步骤和资源指引。         | 格式与编写规则直接保存在技能正文中。           |

## 配套参考资料

### 应用使用指南

- [基础使用](./limea-guide/references/limea-basics.md)：快速开始、设置入口、模型、工作区、审批和技能安装。
- [MiniMax（语音服务商）音色复刻](./limea-guide/references/minimax-voice-cloning.md)：音频准备、操作步骤与失败排查。
- [语音服务错误码](./limea-guide/references/minimax-error-codes.md)：错误含义、本地提示和排查顺序。

### 角色卡制作

- [角色卡文件和写作](./limea-character-creator/references/character-files.md)：清单、人设、台词、世界书、打包和检查。
- [音色绑定与作品资料整理](./limea-character-creator/references/voice-and-research.md)：本机音色档案、原作资料与引用核对。
- [发布角色卡](./limea-character-creator/references/publishing.md)：角色仓库结构、目录清单、发布检查和更新流程。

### 正文展示卡片

工作、学习主会话绑定工作区且模型支持工具调用时，模型可按需从技能索引选择下列参考。[聊天输出展示](../docs/chat/chat-output-design.md)

- 用缩略图、标题和简述介绍多个条目。[图文列表](./limea-view/references/image-list.md)
- 按时间或阶段展示事件、学习路线和里程碑。[时间线](./limea-view/references/timeline.md)
- 用同一单位展示某个总量的各组成部分。[数值分配](./limea-view/references/distribution.md)

## 如何使用

内置技能随应用构建复制到 `out/main/skill-resources`，在安装包中作为官方技能提供。用户可在“设置 → 技能”中查看、启用或禁用；模型先看到已启用技能的名称和描述，任务匹配后通过 `Skill`（技能读取工具）加载正文及所需参考文件。

个人技能通过“设置 → 技能 → 导入技能”安装到用户数据目录下的 `storage/skills`。用户技能与官方技能同名时，用户版本优先；官方版本在应用中只读。新增、启用或禁用技能后，在下一次运行生效。

技能提供操作指引，可用工具和操作范围仍由应用决定。技能附带的脚本不会自动执行，执行时仍受当前权限档位约束。

## 目录组织与维护

```text
skills/
  README.md
  <技能目录>/
    SKILL.md
    references/   # 可选：规范、示例与排错资料
    scripts/      # 可选：辅助脚本
    assets/       # 可选：配套资源
```

- 官方技能直接放在本目录的下一层，扫描器只发现这一层的技能目录。技能身份取 `SKILL.md` 中的 `name`，维护时建议保持目录名与名称一致。
- `SKILL.md` 使用 YAML（结构化数据格式）文件头声明 `name` 和 `description`，正文说明使用条件、执行步骤和完成标准；详细字段规则见[技能格式](../docs/plugins/skills.md#目录格式)。
- 长示例和专项规范放入 `references/`，在技能正文中说明何时读取。参考文件和脚本按直接子文件发现，避免依赖更深层资源自动出现在清单中。
- 调整应用入口、工具行为或角色卡格式时，同步核对相关技能与参考资料；文件内的操作说明应与当前实现一致。
- 新增、改名或移除官方技能时，同步更新本页索引。个人路径、密钥和本机配置留在用户环境中。

修改技能内容后，可用已有专项检查验证解析、发现、导入和工具读取行为：

```sh
pnpm test:skills
```

涉及设置页或安装包中的实际加载时，再运行 `pnpm test:skills:electron`。构建与开发环境说明见[开发文档](../docs/development/development.md)。
