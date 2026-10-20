# MiniMax 错误码与 LimeA 提示

官方错误码表：

- [MiniMax 错误码查询（中文）](https://platform.minimax.cn/docs/api-reference/errorcode)
- [MiniMax Error Codes（English）](https://platform.minimax.io/docs/api-reference/errorcode)

MiniMax 的响应通常在 `base_resp.status_code` 里返回数字码；`0` 表示成功，非 `0` 表示失败。LimeA 会把它显示为 `minimax-<code>`，例如 `minimax-1004`。

## LimeA 当前明确识别的错误

| 显示           | 含义                                   | 让用户做什么                                                  |
| -------------- | -------------------------------------- | ------------------------------------------------------------- |
| `minimax-1004` | 密钥无效、无权限，或 HTTP 401          | 检查 MiniMax API Key 是否填对、是否有语音接口权限；保存后重试 |
| `minimax-2049` | 密钥无效或无权限（LimeA 归为密钥问题） | 同上；不要反复重试同一个 Key                                  |
| `minimax-1008` | 账户余额不足                           | 到 MiniMax 账户充值或换可用账户                               |
| `minimax-2056` | 余额不足（LimeA 归为余额问题）         | 同上                                                          |

其他数字码以官方错误码表为准；把原始码和用户看到的界面提示一起核对，不要猜测含义。

## LimeA 本地错误

这些不是 MiniMax 返回的数字码，而是 LimeA 在请求前后做的校验：

| 显示/错误                      | 常见原因                                                | 处理                                      |
| ------------------------------ | ------------------------------------------------------- | ----------------------------------------- |
| `speech-key-required`          | 还没保存 MiniMax 密钥                                   | 在语音合成 → MiniMax 配置里填写并保存     |
| `speech-reference-invalid`     | 音频扩展名不是 `.mp3` / `.m4a` / `.wav`，或文件无法读取 | 换合规文件后重新上传                      |
| `speech-invalid-input`         | 音色 ID 不符合 8–256 位规则，或文件标识无效             | 检查音色 ID；重新上传文件                 |
| `speech-response-too-large`    | 返回内容超过上限                                        | 缩短试听文字或换更短的文本                |
| `speech-timeout`               | 语音操作超时                                            | 核对网络/账户后手动重试，不要连续快速重试 |
| `speech-provider-rejected`     | MiniMax 返回非成功 HTTP 状态                            | 结合官方错误码和账户状态排查              |
| `speech-invalid-response`      | 返回结构不符合预期                                      | 稍后重试；持续出现时记录时间和服务商状态  |
| `speech-operation-unsupported` | 当前渠道不支持上传/复刻                                 | 确认使用的是支持音色复刻的 MiniMax 渠道   |

## 排查顺序

1. **先看用户看到的界面提示**：是密钥、余额、音频、音色 ID，还是网络超时。
2. **再看 MiniMax 数字码**：用官方错误码表核对 `code` 和 `status_msg`。
3. **确认权限和余额**：密钥有效不等于账户有余额；余额足够也不等于 Key 有接口权限。
4. **确认文件**：扩展名、大小、时长、单人清晰音频。
5. **最后再重试**：不要在密钥/余额/音频明显不合规时反复提交复刻请求，可能产生费用。

## 不要做

- 不要把用户密钥写进技能、日志、工作区文件或聊天回复。
- 不要把 `minimax-1004` 直接说成「网络问题」；它通常是鉴权/权限。
- 不要承诺「重试一定成功」；先让用户核对账户和文件。
