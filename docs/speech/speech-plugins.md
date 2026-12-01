# 语音渠道插件

语音渠道使用通用插件接口版本 2，与搜索来源共用安装记录、启停状态和版本更新。内置 MiniMax、MiMo 与插件渠道显示在同一“语音引擎”区域。现有版本 1 搜索插件继续可用。

## 安装与配置

在服务配置的插件管理入口导入包含 `limea.plugin.json` 的产物目录，随后启用插件。打开语音合成设置，选择新增渠道，填写并保存其参数。选择渠道与启用语音是两个独立设置；安装插件不会开启朗读或发送文字。

每个渠道保留自己的参数和凭据。切换前有未保存修改时，可以保存、放弃或取消。当前合成固定使用接纳请求时的渠道和配置，保存新选择只影响之后的请求。当前渠道停用或丢失时保留选择，不自动将文字发送给 MiniMax 或其他渠道。

仓库的 [`examples/speech-plugin`](../../examples/speech-plugin) 是可直接导入的本地示例，贡献两个渠道：基础表单和专属面板。它只生成 WAV 提示音，无需密钥、不访问网络，也不是可朗读文字的语音模型。

## 清单与后台入口

公共后台类型由 `@limea/plugin-api` 导出，浏览器面板类型使用 `@limea/plugin-api/browser`。插件自行构建依赖，后台交付 `.mjs` 入口；浏览器产物不得依赖 Node 或应用内部组件。

清单采用以下结构，完整可运行值见示例：

```json
{
  "id": "example.speech",
  "name": "Example speech",
  "version": "1.0.0",
  "apiVersion": 2,
  "hostVersion": ">=0.1.0 <1.0.0",
  "entry": "backend.mjs",
  "providers": [],
  "resources": ["panel.mjs", "speaker.svg"],
  "speech": [
    {
      "id": "example.speech.cloud",
      "name": { "default": "Example", "zh": "示例渠道", "en": "Example" },
      "serviceType": "cloud",
      "serviceIdentity": "https://speech.example.com",
      "schemaVersion": 1,
      "capabilities": { "streaming": false },
      "fields": [
        { "key": "apiKey", "type": "secret", "label": "API Key", "required": true },
        { "key": "voiceId", "type": "text", "label": "Voice", "required": true }
      ]
    }
  ]
}
```

渠道标识必须位于插件自己的命名空间下，`limea.*` 保留给内置渠道。后台通过 `context.speech.register(provider)` 注册相同标识，不能覆盖已注册渠道。声明的可选能力必须与实现一致；初始化失败撤销该插件本次搜索和语音贡献。

`checkConfig` 与 `validateConfig` 只进行本地校验，返回 `ready`、`unconfigured` 或 `invalid`。两者不接收明文凭据。字段错误使用字段键及有界错误标识。`migrateConfig` 可按版本转换普通选项；转换失败保留原配置，不联网、不修改凭据。

`synthesize` 接收文本、流式偏好和分块回调，操作上下文提供取消信号、配置快照、按槽读取凭据与读取已选择文件的入口。返回 `{ audio: Uint8Array, format: 'mp3' | 'wav' }`。MP3 可以分块播放，WAV 使用完整音频；流式渠道仍须返回同一次请求的完整结果，不另行合成回退音频。

音色查询、模型列表、参考音频上传和复刻均为可选方法。私人音色目录按渠道与凭据作用域存储，模型、区域或端点会影响目录时通过 `scopeFields` 声明。改变这些服务条件会清除旧凭据的沿用状态，需要重新提供适用凭据。

## 字段与专属面板

需要把音色或模型列表接到基础表单时，分别用 `voiceField`、`modelField` 指向该渠道自己的字段键，不要求使用 MiniMax 的字段名。

字段支持 `text`、`textarea`、`secret`、`number`、`select`、`toggle`、`file`。可声明分组、默认值、长度、数值范围、选项和有界 `visibleWhen` 条件。字段描述不代替后台校验，隐藏项也需要合法。密钥不能放进普通选项。

复杂交互可声明 `panel`，模块导出 `mount(container, context)` 并返回清理函数。宿主把内容容器和浮层容器放在独立影子树内。样式只写入该树，下拉与弹窗放进 `context.overlayContainer`，不往页面全局写样式或浮层。主题变量和字体按约定继承。监听器建议绑定 `context.signal`，挂载失败或卸载时及时结束订阅。

面板可更新普通参数草稿、设置或清除凭据槽、选择文件并调用声明动作。`context.action` 的标准动作包括 `listVoices`、`listModels`、`uploadReference` 和 `cloneVoice`；这些名称不能被专属动作覆盖。上传参数使用 `context.chooseFile` 产生的引用，复刻参数使用上传得到的文件标识。`context.preview(text)` 和 `context.stopPlayback()` 复用宿主播放器；保存仍由宿主完成。面板初始化只获得凭据是否存在，不会读回已保存密钥。动作使用已保存配置；先保存当前渠道与参数，再执行扫描、上传或试听。

专属动作在清单声明名称、只读属性、期限及输入输出字节上限；后台提供 `validateInput`、`validateOutput` 和 `run`。验证失败不执行动作。动作记录保存名称、配置快照和输入大小，不原样持久保存专属动作输入；凭据始终通过声明的凭据槽提供，不放进普通选项或动作参数。`run` 可通过 `context.reportProgress` 返回进度；宿主每个动作最多转发 64 条，文案最多 512 字符，比例限定为 0 至 1。面板的 `context.action` 可传入进度回调，卸载后取消自己的等待。

面板、图标及依赖通过 `limea-plugin:` 装载。依赖文件须列入 `resources`；声明的面板和图标入口自动允许。资源处理层核对启用状态、摘要、路径和类型，不提供后台入口、清单、任意磁盘文件或网络代理。更新包等待重启，当前版本不在运行中替换。模块检查、导入和初始化共用每插件 5 秒期限；清理最多等待 5 秒。启动时插件装载总预算为 10 秒，未完成的渠道显示失败，不阻止进入应用。超时后撤销注册并拒绝迟到回调，相关插件需要重启后再核对，不能把返回超时理解为已强制终止其代码。

插件属于可信本地代码。影子树只封装样式，协议和窄接口不构成恶意代码沙箱。

## 运行与限制

- 所有渠道共用一个合成、上传、复刻或有副作用动作槽，以及一个独立只读查询槽。两者可并行，同类槽位占用时明确返回忙碌。
- 同一作用域的音色刷新合并；一个订阅者取消不影响其他订阅者，最后一个退出时取消底层等待。取消合成不连带取消独立查询。
- 合成最多 8000 字符。流式累计和完整音频分别最多 16 MiB，不重复相加；超限不转发越界块，不缓存为成功结果。
- 音频缓存总量最多 256 MiB；标准合成、上传、复刻最多 60 秒。音色查询最多 30 秒、5000 项、4 MiB，参考文件最多 20 MiB。
- 每渠道最多 64 个字段、128 KiB 描述；普通配置最多 64 KiB；每配置最多 16 个凭据槽，单项输入最多 8192 字符。
- 先保存有副作用的请求意图，再调用渠道。重启后未确认请求标为未知，不自动重放或换渠道重试。忽略取消的插件操作未结束前，不准入该渠道的新操作。

## 验证入口

```sh
pnpm test:speech
pnpm test:speech:electron
pnpm test:web-search
pnpm check:database-migrations
```

本地示例和回归不需要真实凭据，不调用付费服务。平台支持范围及已完成的实测记录见[语音合成](./speech.md)。
