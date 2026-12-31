# 《谁是模王》本机陪玩

Windows 桌面版 LimeA 后台为独立 Unity 客户端提供一句角色回应。玩家进入「AI 对战 → 1V1」后可以选择人设。游戏引擎负责对手的所有行动。观战、人机对战及 2V2V2 不使用这个接口。

## 运行

使用含有本次改动的 LimeA，配置当前聊天模型并保持后台运行。Unity 的「随对手」使用游戏角色性格，也可切换至 LimeA 角色库中的人设。模型请求使用当前聊天模型，可能产生用量。只读取角色当前修订，不载入世界书，不写聊天记录或存档。无可用模型、连接中断或超时均不阻塞对局。

## 本机协议 v1

- [后台装配](../../src/backend/bootstrap/compose-services.ts)随服务启动和退出。[HTTP 服务](../../src/backend/bootstrap/ai-wars-companion.ts)只监听 `127.0.0.1` 的随机端口。发现文件 `%LOCALAPPDATA%\LimeA\AIWars\bridge.json` 仅包含 `port` 和随机的 `token`，退出时清理当前实例的文件。请勿把该文件放进日志或安装包。
- 客户端以 `Authorization: Bearer <token>` 调用，固定使用发现文件中的端口及回环地址，不经过代理或重定向。服务检查 Host，拒绝带 Origin 的请求。凭据用于隔离其他用户和网页，不能隔离同一账户下有权读取文件的程序。
- `GET /v1/characters` 返回 `matchContext: true` 和 `characters` 数组，每项有 `id`、`name` 和两个布尔值 `avatar`、`voice`，分别表示存在头像、已启用语音并绑定有效音色。空数组仍然可以用游戏内置人设。
- `GET /v1/avatar?id=角色标识` 按需返回 `base64`，只读取角色库内的 PNG（最多 160 KiB，宽高各不超过 1024 像素）。无头像时由游戏显示名字首字。
- `POST /v1/react` 使用 JSON，最多 64 KiB。`characterId` 为空字符串时使用内置人设。非空时由 LimeA 查询角色名及修订号，角色不存在返回 404。其他字段为 `round`、`player`、`ai`、`recent`。双方只传 `hero, hp, hand, power, form`，hand 是数量。最近一至五个已公开事件按时间排列，每项为 `side, kind, title, amount`。kind 取 card、attack、skill、block、hp、transform。未声明字段会被拒绝。
- `POST /v1/chat` 在上述字段外接受 `message`（最多 160 个 UTF-16 代码单元）和 `history`（本局对话，字段为 `side` 和 `text`）。开局未行动时 `recent` 可以为空。玩家主动发言和自动回应分别限制并发，聊天可在自动回应进行时提交。
- 支持 `matchContext` 时，短评和聊天均接收 `armor`（双方公开护甲）、`summary`（旧对话摘要，至多 1000 个 UTF-16 代码单元）和 `history`（之后的本局对话，含短评，按时间排列，最多 96 条，单条 160、合计 7200 个代码单元）。本次提问只放在 `message`。旧客户端可省略新增字段。
- `POST /v1/summary` 接收旧 `summary` 和非空 `history`，返回合并后的 `summary`。这是独立的模型调用，可能产生额外用量，不触发语音。Unity 在未整理内容达到 64 条或 4000 个代码单元后后台整理，至少保留最新 20 条原文。只有收到有效摘要才推进整理范围，失败时保留旧摘要和原文，发送时优先保留最近消息。完整聊天仅留在 Unity 本局内存中，结算或离局清空。
- 成功返回 `text` 和 `emotion`。文本最多 40 个 UTF-16 代码单元，情绪可为 happy、surprised、confident、worried、calm。每种请求同一时间各允许一次，占用时返回 429。客户端断开或后台退出会中止请求。服务不返回模型错误原文。

## 角色语音

在 LimeA 语音设置中启用合成并给角色绑定音色。玩家选择该人设后，可在聊天面板开关朗读。语音和模型都可能产生服务用量。玩家输入的原文不会作为朗读请求提交。

角色回复可附带 `voiceId`。客户端打开朗读时，调用 `GET /v1/voice?id=语音票据`，成功时返回 `format`（wav 或 mp3）及 `base64`。票据仅能兑换一次，20 秒内有效，最多保留 12 条。服务只合成票据对应的模型回复，按角色绑定选择音色。独立的游戏语音通道处理完成、失败与取消，主窗口不接收陪玩音频。未绑定、服务繁忙或失败时保留文字。

设置页的 `POST /v1/voice-test` 仅接受 `{"characterId":"角色标识"}`，核对角色及音色绑定后直接合成一条固定问候，返回与取回对局语音相同的音频。试听不调用聊天模型，不占用对局语音票据，和对局朗读共用语音通道。无效人设返回 404（role-missing），音色不可用返回 422，忙碌返回 429，合成失败返回 502，超时返回 504。客户端取消时停止对应任务。

## 联调

使用独立的 `LIMEA_USER_DATA_DIR` 时，默认不会写正式发现文件。将两端的 `LIMEA_AI_WARS_DIR` 指向同一隔离目录即可联调。用 `node --test src/backend/bootstrap/ai-wars-companion.test.ts` 验证授权、角色解析、格式检查、取消和退出清理。
