# 剧本包格式

剧本杀的剧本是一个 ZIP 文件，扩展名 `.limea-script`，里面只有数据和图片，不含代码。剧本杀首页可以从剧本库下载，也可以导入本地文件。本文说明怎么写一个剧本包。设计背景见[游戏中心“剧本杀”设计](./mystery-script-design.md)。

## 文件结构

```text
script.json          剧本数据（必需）
assets/              图片，只允许 .webp、.png、.jpg、.jpeg
  cover.webp
  roles/<人物>.webp
  clues/<线索>.webp
```

- 包里只能有 `script.json` 和 `assets/` 下的图片，出现其他文件整包拒绝。图片的文件头必须和扩展名一致。
- 大小上限：包 48 MiB，解压后 64 MiB，单个文件 8 MiB，最多 2000 项；`script.json` 不超过 2 MiB。
- 推荐把图片压成 WebP：立绘宽 720 像素左右，线索图 1200 像素左右。

## `script.json`

格式版本 1。完整的结构定义在 `src/shared/games/mystery-script/format.ts`，安装时按它校验。

| 字段                             | 说明                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| `format`                         | 固定为 `1`                                                                          |
| `id`                             | 剧本标识，小写字母、数字、点、下划线、连字符，例如 `org.example.scripts.my-script`  |
| `version`                        | `主.次.修订`，例如 `1.0.0`                                                          |
| `title`、`author`、`summary`     | 名称、作者、简介                                                                    |
| `credits`                        | 可选，制作信息，显示在剧本详情页                                                    |
| `rating`                         | `general`、`teen` 或 `adult`                                                        |
| `contentWarning`                 | 可选；`rating` 为 `adult` 时，开本前必须确认这段提示                                |
| `durationMinutes`                | `[最短, 最长]` 分钟                                                                 |
| `cover`                          | 可选，封面图片路径                                                                  |
| `host`                           | 主持人：`name`，可选 `portrait`                                                     |
| `roles`                          | 人物，2 到 8 个，见下一节                                                           |
| `clues`                          | 线索：`id`、`title`、`text`，可选 `brief`（往幕线索在提示词里的一句要点）和 `image` |
| `texts`                          | 长文本表：开场白、日记、结局稿等，用编号在流程里引用                                |
| `flow`                           | 幕和环节，见“流程”                                                                  |
| `nudges`                         | 可选，主持人扶车台词                                                                |
| `choices`、`endings`、`epilogue` | 可选，终局抉择、结局模块、定场诗                                                    |

### 人物与角色本

```json
{
  "id": "lin-wan",
  "name": "林晚",
  "gender": "female",
  "summary": "306 宿舍大姐",
  "portrait": "assets/roles/lin-wan.webp",
  "book": [
    {
      "id": "lin-wan.act1",
      "unlock": { "act": "act1" },
      "title": "第一幕：白炽灯下的 306",
      "text": "……",
      "guide": {
        "advice": "本幕行动建议",
        "hold": [
          {
            "id": "lin-wan.act1.secret",
            "text": "暂时不能主动说出的事",
            "keywords": ["关键词"],
            "until": { "act": "act2" }
          }
        ]
      }
    }
  ]
}
```

- 角色本按片段写，每个片段有解锁条件 `unlock`。每个人物至少要有一个第一幕就能读的片段。
- 演这个人物的资料库角色和玩家都只看得到已解锁的片段；后续片段在解锁前不会进入任何模型请求。
- `guide.advice` 是行动建议；`guide.hold` 是暂时不能主动说出的事。角色发言命中 `keywords` 时会被要求重说一次；`until` 满足后不再检查。关键词要挑只有秘密里才会出现的词，不要用公开线索里也会出现的词。

### 条件

条件只能用下面几种写法，可以用 `all` 组合：

| 写法                               | 含义                                 |
| ---------------------------------- | ------------------------------------ |
| `{ "act": "act2" }`                | 第二幕已经开始读本                   |
| `{ "after": "act3.diary" }`        | 某个环节已经结束                     |
| `{ "clue": "C-01" }`               | 某张线索已经公开                     |
| `{ "choice": { "lin-wan": "A" } }` | 某个人物在抉择里选了某项（用于结局） |
| `{ "all": [ … ] }`                 | 同时满足                             |

### 流程

`flow` 是若干幕，每幕有 `id`、`title` 和 `steps`。环节类型：

| `type`    | 字段                                                     | 做什么                                                                          |
| --------- | -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `read`    | —                                                        | 解锁当前满足条件的片段，玩家读完后继续                                          |
| `narrate` | `text`                                                   | 主持人念 `texts` 里的一段                                                       |
| `clues`   | `clues`                                                  | 把线索公开到线索板                                                              |
| `discuss` | `maxLines`、可选 `nudges`                                | 全桌讨论，到条数上限、全员沉默或玩家结束时停                                    |
| `round`   | `topic`                                                  | 轮流发言（例如自我介绍）：按 `roles` 的顺序每人说一次，轮到玩家时可以说或跳过   |
| `groups`  | `groups`（组数，或写死每组的人物）、`maxLines`、`report` | 分组讨论，组内发言只有组员看得到；`report` 为真时每组派一人公开汇报             |
| `perform` | `actions`                                                | 戏码：`recite`（指定人物朗读一段文本）、`show`（公开线索）、`pause`（停顿秒数） |
| `choice`  | —                                                        | 每个人物按 `choices` 里的选项二选一，并写一句附言                               |
| `ending`  | —                                                        | 按 `endings` 逐个模块选第一条满足条件的变体，最后显示 `epilogue`                |

`search`、`vote`、`quiz`、`private` 是保留的类型名，当前版本的 LimeA 会拒绝加载用到它们的剧本。

### 扶车

```json
{
  "id": "act1.badge",
  "when": { "silentLines": 3 },
  "text": "陆沉，那枚徽章你不解释一下？",
  "address": "lu-chen"
}
```

`when` 可以是连续沉默次数 `silentLines`，或环节开始时 `stepStart: true`。在 `discuss` 环节的 `nudges` 里引用。`address` 指定的人物会优先回应。

## 发布到剧本库

剧本库放在插件仓库的 `scenarios/` 目录，和插件目录分开：

```text
scenarios/
  catalog.json
  <目录名>/
    source/              原稿（可选）
    package/             script.json 与 assets/
    <目录名>.limea-script
    cover.webp
```

在插件仓库运行打包脚本，它会生成剧本包、复制封面，并更新 `scenarios/catalog.json` 里的摘要：

```powershell
node scripts/pack-scenario.mjs <目录名>
```

提交并推送到 `main` 后，剧本杀首页的“剧本库”就能看到。本地自测用剧本杀首页的“导入剧本文件”，校验规则和下载完全相同。

## 版本与对局

- 每个版本按包的 SHA-256 摘要单独存放。更新剧本不影响已经开始的对局，对局一直用开局时的版本。
- 只要还有对局（包括已结束、需要复盘的对局）引用某个版本，这个版本的文件就会保留。
- 移除剧本只从列表里隐藏，文件在没有对局引用后的下次启动时清理。
