# MiniMax 音色复刻（LimeA）

LimeA 已经把 MiniMax 的上传、复刻和音色填入流程封装在 **设置 → 语音合成** 里。用户通常只需要准备一个合规的音频文件；不需要自己调用接口。

官方文档：

- [音色复刻 API](https://platform.minimax.cn/docs/api-reference/voice-cloning-clone)
- [错误码查询](https://platform.minimax.cn/docs/api-reference/errorcode)
- 英文镜像：[Voice Clone](https://platform.minimax.io/docs/guides/speech-voice-clone) / [Error Codes](https://platform.minimax.io/docs/api-reference/errorcode)

## 用户需要准备什么

### 1. 一个有权使用的音频文件

- 时长：**10 秒至 5 分钟**。
- 格式：**MP3、M4A 或 WAV**（扩展名必须是 `.mp3`、`.m4a` 或 `.wav`）。
- 大小：**不超过 20 MB**。
- 内容：单人、清晰、连续说话；尽量无背景音乐、无噪声、无其他人声、无长时间静音。
- 版权：必须是用户自己拥有或已获得授权的声音。不要复刻未经授权的他人声音。

### 2. MiniMax API Key 和可用余额

- 在 LimeA 的 **设置 → 语音合成 → MiniMax 配置** 里由用户自己填写并保存密钥。
- 复刻和试听可能产生费用；先确认账户有可用额度。
- 不要向用户索要密钥，也不要让用户把密钥发到聊天里。

### 3. 一个新音色 ID

- 长度 **8–256** 个字符。
- 以**英文字母**开头，以**字母或数字**结尾。
- 中间可以包含字母、数字、下划线和短横线。
- 例：`LimeVoice001`、`my-voice-01`。
- 不要使用中文、空格或 `/`、`\` 等路径字符。

## 在 LimeA 里操作

1. 打开 **设置 → 语音合成**。
2. 开启 **语音合成**。
3. 新建并命名音色档案，在 **MiniMax 配置** 中填写 API Key，选择语音模型（如 `Speech 2.8 Turbo` 或 `Speech 2.8 HD`），保存档案。
4. 确认「试听文字」不为空。LimeA 会用这段文字做复刻时的试听文本，也会在复刻请求里带上它。
5. 在 **音色复刻** 区域点 **选择并上传音频**，选中准备好的文件；界面会显示文件名和上传后的文件标识。
6. 在 **新音色 ID** 中填入符合规则的 ID。
7. 点 **音色复刻**。成功后音色 ID 会填入设置，并提示「已填入音色」。
8. 保存音色档案；用「试听」验证。新复刻的音色通常需要先成功合成一次，才会出现在音色查询结果里。
9. 在 **设置 → 角色管理** 中选择角色，将“朗读音色”绑定到这个档案并保存。未绑定音色的角色不朗读；全局开关只控制朗读行为。

> 文件选择、上传和复刻按钮都在 LimeA 界面里；用户不需要手动构造 multipart 请求或填写 `file_id`。

## 复刻失败时先看什么

| 现象                     | 优先检查                                                                   |
| ------------------------ | -------------------------------------------------------------------------- |
| 上传按钮不可用           | 语音合成是否开启、MiniMax 配置是否已保存、密钥是否有效                     |
| 选择文件后没有结果       | 扩展名是否为 `.mp3` / `.m4a` / `.wav`；文件是否超过 20 MB                  |
| 提示音频无效             | 时长是否在 10 秒–5 分钟；是否单人、清晰、无明显噪声                        |
| 音色 ID 被拒绝           | 是否 8–256 位、字母开头、字母/数字结尾，是否含非法字符                     |
| 提示密钥无效/无权限      | 检查 MiniMax Key 是否填对、是否有该接口权限；参考 `minimax-error-codes.md` |
| 提示余额不足             | 让用户到 MiniMax 账户充值或换可用账户                                      |
| 复刻成功但列表没有新音色 | 先用该音色成功合成一次，再刷新音色列表                                     |
| 试听没有声音             | 检查语音总开关、音色 ID 是否保存、系统输出设备和音量                       |

## LimeA 内部怎么调用（高级说明）

普通用户不需要看这一节。LimeA 当前封装的两步是：

1. **上传参考音频**：`POST /v1/files/upload`，multipart 字段包含 `purpose=voice_clone` 和音频文件，返回 `file_id`。
2. **复刻音色**：`POST /v1/voice_clone`，JSON 包含 `file_id`、`voice_id`、`text` 和 `model`。

LimeA 会校验扩展名、文件大小、音色 ID 规则和返回结构；接口地址、鉴权和文件标识由应用处理。不要在技能里写死用户的密钥、文件路径或 `file_id`。

## 费用与合规

- 复刻、试听和合成都可能计费；以 MiniMax 账户的实际账单为准。
- 只使用用户有权使用的声音；不要帮助复刻未经授权的真人声音，也不要用复刻音色冒充他人。
- 音频可能包含个人信息；不要把它复制到工作区、技能目录或聊天记录里。

## 官方文档

- [音色复刻 API（中文）](https://platform.minimax.cn/docs/api-reference/voice-cloning-clone)
- [错误码（中文）](https://platform.minimax.cn/docs/api-reference/errorcode)
- [Voice Clone（English）](https://platform.minimax.io/docs/guides/speech-voice-clone)
- [Error Codes（English）](https://platform.minimax.io/docs/api-reference/errorcode)
