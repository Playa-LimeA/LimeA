# 数据库迁移索引

新增 `0116_team_member_onboarding.sql`：记录成员首次入驻询问标记，保证邀请、私聊建档和宿主输入原子入队；移出团队后保留一次性标记。

本文按编号列出全部数据库迁移，说明每个迁移的用途。迁移一经执行即冻结，只能追加；编号缺失表示该编号未使用，编号重复表示并行分支合入后共用同一编号的多个迁移。

| 编号 | 数据库名                                  | 用途                                                                 |
| ---: | ----------------------------------------- | -------------------------------------------------------------------- |
|    1 | `0001_initial`                            | 初始结构：会话、运行、消息、模型步骤与工具执行等基础表。             |
|    2 | `0002_message_parts`                      | 消息正文与可见推理的有序分块。                                       |
|    3 | `0003_read_tools`                         | 新增 Read 工具与工作区根路径字段。                                   |
|    4 | `0004_workspaces`                         | 新增工作区表，会话与运行绑定工作区、权限档位。                       |
|    5 | `0005_tool_approvals`                     | 工具审批记录。                                                       |
|    6 | `0006_sidebar_navigation`                 | 会话置顶、归档、未读标记与工作区排序。                               |
|    7 | `0007_model_attempts`                     | 模型请求尝试与重试状态。                                             |
|    8 | `0008_command_tools`                      | 新增命令工具契约与命令执行记录。                                     |
|    9 | `0009_command_approval_scopes`            | 命令审批范围与诊断字段。                                             |
|   10 | `0010_tool_execution_policies`            | 逐次保存工具执行的实际权限与解释器策略快照。                         |
|   11 | `0011_file_mutation_tools`                | 新增 Edit / Write 文件修改工具。                                     |
|   12 | `0012_search_tools`                       | 新增 Glob / Grep 本地搜索工具。                                      |
|   13 | `0013_web_fetch_tools`                    | 新增 WebFetch 网页抓取工具。                                         |
|   14 | `0014_web_search`                         | 联网搜索来源配置、路由与结果观察。                                   |
|   15 | `0015_speech`                             | 语音合成配置、付费请求意图与音频索引。                               |
|   16 | `0016_speech_voices`                      | 音色引用与凭据作用域。                                               |
|   17 | `0017_speech_channels`                    | 语音渠道配置与账号绑定。                                             |
|   18 | `0018_image_read`                         | 新增 ReadImage 工具与图片快照元数据。                                |
|   19 | `0019_image_context`                      | 记录图片在上下文中的省略决定。                                       |
|   20 | `0020_image_uploads`                      | 图片上传意图与远端文件缓存。                                         |
|   21 | `0021_usage_stats`                        | 模型用量的标量列与历史数据回填。                                     |
|   22 | `0022_character_settings`                 | 角色相关设置。                                                       |
|   23 | `0023_skills`                             | 技能启用状态与 Skill 工具。                                          |
|   24 | `0024_ask`                                | Ask 询问工具与持久问题记录。                                         |
|   25 |                                           |                                                                      |
|   26 | `0026_character_library`                  | 角色库、角色修订与库状态。                                           |
|   27 | `0027_conversation_characters`            | 会话绑定角色与运行角色快照。                                         |
|   28 | `0028_file_change_checkpoints`            | Edit / Write 的文件改动快照与整轮撤销。                              |
|   29 | `0029_session_todos`                      | Todo 工具与会话待办快照。                                            |
|   30 | `0030_automations`                        | 定时任务定义、调度状态与触发记录。                                   |
|   31 | `0031_tool_automation`                    | Automation 定时任务工具。                                            |
|   32 | `0032_model_retry_limit`                  | 扩大单步骤模型尝试次数上限。                                         |
|   33 | `0033_session_reasoning_level`            | 会话级思考强度档位。                                                 |
|   34 | `0034_context_compaction`                 | 会话摘要与上下文压缩。                                               |
|   35 | `0035_conversation_modes`                 | 会话与运行的会话模式字段。                                           |
|   36 | `0036_pop_quiz`                           | 学习抽查 PopQuiz 工具。                                              |
|   37 | `0037_learn_mode`                         | 新增学习模式并扩展模式约束。                                         |
|   38 | `0038_pop_quiz_grading`                   | 抽查批改与角色显示名持久化。                                         |
|   39 | `0039_pop_quiz_continue`                  | 用户确认阅读后继续批改。                                             |
|   40 | `0040_unbounded_model_steps`              | 取消每运行模型步骤的固定次数上限。                                   |
|   41 | `0041_plugin_tools`                       | 插件工具的稳定命名空间。                                             |
|   42 | `0042_message_images`                     | 消息图片与图片二进制缓存。                                           |
|   43 | `0043_subagents`                          | 子代理工具与持久调度。                                               |
|   44 | `0044_subagent_event_positions`           | 子代理观察事件在助手输出中的实际位置。                               |
|   45 | `0045_browser`                            | 会话浏览器与网页读取、交互记录。                                     |
|   46 | `0046_browser_approvals`                  | 浏览器登录态访问授权。                                               |
|   47 | `0047_subagent_preset_names`              | 重命名内置子代理预设，保留自定义名称。                               |
|   48 | `0048_subagent_descriptions`              | 为内置子代理补充发现描述。                                           |
|   49 | `0049_user_terminals`                     | 用户手动终端记录。                                                   |
|   50 | `0050_command_lifecycle`                  | 命令生命周期、容量预留与单租约。                                     |
|   51 | `0051_command_legacy_notices`             | 旧命令未送达记录的一次性提示。                                       |
|   52 | `0052_command_lifecycle_reconcile`        | 对齐已执行的 0050 版本，不重写旧账本。                               |
|   53 | `0053_knowledge`                          | 本地知识库资料、来源与检索。                                         |
|   54 | `0054_context_archive`                    | 会话私有归档的只读工具。                                             |
|   55 | `0055_knowledge_reconcile`                | 补齐早期执行的 0053 版本。                                           |
|   56 | `0056_context_compaction_reconcile`       | 补齐早期执行的 0034 版本。                                           |
|   57 | `0057_plugin_settings`                    | 插件安装状态独立保存。                                               |
|   57 | `0057_reasoning_recovery`                 | 失败尝试与分块原文的恢复隔离。                                       |
|   58 | `0058_context_compaction_progress`        | 每次运行的上下文压缩进度。                                           |
|   59 | `0059_remove_builtin_persona`             | 移除内置角色，保留历史会话与角色卡。                                 |
|   60 | `0060_connections`                        | 第三方连接状态、运行绑定与读取记录。                                 |
|   61 | `0061_connection_writes`                  | 第三方连接写入请求与审批。                                           |
|   62 | `0062_connection_write_reconciliation`    | 连接写入核对与明确拒绝。                                             |
|   63 | `0063_connection_write_workspace`         | 写入审计中的服务方工作区身份。                                       |
|   64 | `0064_approval_actor`                     | 审批人名称字段。                                                     |
|   65 | `0065_google_connections`                 | Google 连接状态与运行绑定。                                          |
|   66 | `0066_github_connections`                 | GitHub 连接状态与运行绑定。                                          |
|   67 | `0067_subagent_english_presets`           | 内置子代理预设文本英文化。                                           |
|   68 | `0068_workspace_modes`                    | 工作区按模式隔离列表、排序与归档。                                   |
|   69 | `0069_workspace_mode_cleanup`             | 清理无归属的工作区登记。                                             |
|   70 | `0070_plugin_quarantine`                  | 插件数据的隔离区与容错读取。                                         |
|   71 |                                           |                                                                      |
|   72 |                                           |                                                                      |
|   73 |                                           |                                                                      |
|   74 |                                           |                                                                      |
|   75 |                                           |                                                                      |
|   76 |                                           |                                                                      |
|   77 |                                           |                                                                      |
|   78 |                                           |                                                                      |
|   79 |                                           |                                                                      |
|   80 | `0080_image_annotations`                  | 图片标注文档与快照关联。                                             |
|   81 | `0081_conversation_branches`              | 会话分支及其来源会话、来源运行。                                     |
|   81 | `0081_memory`                             | 有界记忆的设置、来源、任务、条目与配额。                             |
|   82 | `0082_side_chats`                         | 侧边聊天会话及主会话归属。                                           |
|   83 | `0083_mcp`                                | MCP 服务、工作区绑定、独立调用审计与工具审批约束。                   |
|   84 | `0084_message_input_contexts`             | 用户消息的知识库任务上下文，与正文分别保存。                         |
|   85 | `0085_approval_origin`                    | 审批来源：区分命令被沙箱拦截后补充的目录授权。                       |
|   86 | `0086_conversation_commands`              | 会话命令回执、尝试身份、取消、派发与只读消息来源。                   |
|   87 | `0087_context_history_projection`         | 区分按命令可见性过滤生成的摘要，兼容旧摘要读取。                     |
|   88 | `0088_session_inputs`                     | 会话输入队列、运行中引导、调度代次与暂停原因。                       |
|   89 | `0089_message_attachments`                | 输入框附件草稿、所有者撤销、附件快照与图片省略状态。                 |
|   90 | `0090_moments`                            | 朋友圈设置、成员排期、动态互动及生成意图。                           |
|   91 | `0091_moments_user_reactions`             | 保存朋友圈「只回应我」模式及用户发言触发的待回应机会。               |
|   92 | `0092_image_generation`                   | 生图服务设置、执行发送记录及工具名称约束。                           |
|   93 | 0093_team_member_messages                 | 公司入职名册、助理选择与私聊成员留言                                 |
|   94 | `0094_team_automations`                   | 私聊提醒负责人、排队身份与实际运行结算。                             |
|   95 | `0095_team_work_dispatch`                 | 团队私聊交办意图和首次工作运行绑定。                                 |
|   96 | `0096_team_work_questions`                | 交办中角色答复和转问用户的关联。                                     |
|   97 | `0097_team_work_projects`                 | 按角色保存默认交办项目，项目归档或移除时清除。                       |
|   98 | `0098_project_folders`                    | 本地项目名称、目录成员及会话和运行的目录绑定。                       |
|   99 | `0099_project_dispatch_bindings`          | 固化定时任务和团队交办的项目目录绑定。                               |
|  100 | `0100_conversation_memory_tools`          | 新增全局偏好工具名称，并区分由插件发起的运行。                       |
|  100 | `0100_todoist_connections`                | Todoist 连接状态、运行绑定及独立写入审计归属。                       |
|  101 | `0101_team_member_list`                   | 注册查询公司成员工具，保留历史工具记录。                             |
|  102 | `0102_team_character_skills`              | 按角色保存技能名称、来源和内容摘要，注册技能安装工具。               |
|  103 | `0103_dida365_connections`                | 滴答清单连接状态、运行绑定及独立写入审计归属。                       |
|  104 | `0104_baidu_netdisk_connections`          | 百度网盘连接状态、运行绑定及独立写入审计归属。                       |
|  105 | `0105_team_skill_list`                    | 登记团队私聊的技能查询工具，保留历史工具执行记录。                   |
|  106 | `0106_team_read_access`                   | 保存角色可读目录、文件权限档位及修订号。                             |
|  107 | `0107_team_read_work_project`             | 撤回独立目录授权，将私聊读取授权关联到角色现有工作区。               |
|  108 | `0108_team_read_archive_visibility`       | 停止向模型提供可能含有团队私聊文件原文的旧索引与摘要。               |
|  109 | `0109_team_office_seats`                  | 为团队办公室保存普通成员的稳定工位编号。                             |
|  110 | `0110_team_group_chats`                   | 保存部门、群消息、成员回复及运行尝试。                               |
|  111 | `0111_team_group_reply_modes`             | 保存每群的回复模式与尚待选择的自动回复批次。                         |
|  112 | `0112_team_group_schedules`               | 保存群聊定时计划的发言范围、创建回执和群消息来源。                   |
|  113 | `0113_speech_auto_part`                   | 将自动朗读唯一索引细化到消息与正文分块组合。                         |
|  114 | `0114_town_events`                        | 保存小镇随机事件总开关、每日润色上限与润色意图台账。                 |
|  115 | `0115_event_polish_dispatch`              | 保存小镇润色发送日，保留取消请求已经占用的配额。                     |
|  116 | `0116_team_member_onboarding`             | 保存成员首次入驻询问标记，防止重复邀请后重复发问。                   |
|  117 | `0117_generated_image_outputs`            | 保存图片工作区写入意图、已生成快照及写入恢复状态。                   |
|  118 | `0118_session_auto_titles`                | 保存会话标题生成的领取状态，避免覆盖手动标题或重启重发。             |
|  119 | `0119_speech_reference_audio`             | 保存音色档案的参考音频二进制数据。                                   |
|  122 | `0122_moments_interaction`                | 保存角色互评选择、点名、持久反应队列与每日调用账本。                 |
|  123 | `0123_plugin_team_direct_access`          | 保存连接类插件是否允许在团队成员私聊使用的开关状态。                 |
|  124 | `0124_plugin_team_direct_grants`          | 将团队私聊许可绑定到当前连接和插件安装，清除旧开关。                 |
|  125 | `0125_team_group_tool_snapshots`          | 保存群回复首次领取时的同轮前序工具摘要。                             |
|  126 | `0126_team_group_plugin_grants`           | 保存群连接工具许可及其执行绑定。                                     |
|  127 | `0127_game_matches`                       | 保存游戏中心对局、座位、动作、模型调用、画作和聊天。                 |
|  128 | `0128_game_model_call_purpose`            | 重建 `game_model_calls`，放宽模型调用用途的长度约束。                |
|  129 | `0129_draw_guess_word_banks`              | 保存你画我猜由模型生成的自定义主题题库。                             |
|  130 | `0130_undercover_word_banks`              | 保存谁是卧底由模型生成的自定义主题词对库。                           |
|  131 | `0131_mystery_scripts`                    | 保存剧本杀的剧本安装记录和每局讨论发言。                             |
|  132 | `0132_context_pressure_compaction`        | 保存压力裁剪标记和运行步骤压缩检查点。                               |
|  133 | `0133_context_pressure_compaction_schema` | 重建压力裁剪标记表主键并调整步骤检查点外键。                         |
|  134 | `0134_image_generation_protocols`         | 扩展图像生成服务配置，记录协议、参考图传输方式、张数上限与清晰度。   |
|  135 | `0135_world_transfers`                    | 记录澄湾商业市场逐笔收付与原单退款，随动作和对局级联删除。           |
|  136 | `0136_world_transfer_days`                | 放宽澄湾流水日期约束，支持跨月连续经营，保留旧流水和退款关联。       |
|  137 | `0137_team_group_default_everyone_reply`  | 将未手动更改过回复模式的部门群默认回复模式更新为所有人都回复。       |
|  138 | `0138_team_group_generic_plugin_grants`   | 放宽群插件授权表的连接字段非空约束，支持非连接类工具插件接入部门群。 |
|  139 | `0139_ai_wars_decks`                      | 保存《谁是模王！》自建牌组与草稿的角色、牌名、卡牌编号和修订版本。   |
|  140 | `0140_computer_actions`                   | 扩展电脑工具名，单独保存写入回执、全局待核对状态与人工核对结果。     |
|  141 | `0141_computer_pointer`                   | 保留原有电脑操作回执，增加前台鼠标移动类型。                         |
