# 输出示例与首版范围

本文件供开发与产品讨论使用，不注入模型请求。代码块表示模型应输出的原始文本；普通回答应直接输出其中的内容，不再套一层代码块。示例中的学习时长、人物和任务均为演示数据。

## 1. 简短回答

适用于日常聊天和一句话就能解释的问题，不强制加入标题。

```markdown
可以，图片可以直接显示在对话正文里。只要拿到可访问的图片直链，就能用 Markdown 图片语法展示。
```

## 2. 网页链接与来源

保留原系统提示词中的中英文示例。链接说明用途，来源放在对应段落旁；不在每次回答中重复无关来源。

```markdown
- [DeepSeek 官网](https://deepseek.com/)
- [OpenAI 官方开发者网站](https://developers.openai.com/)
```

```markdown
- [DeepSeek official website](https://deepseek.com/)
- [OpenAI developer documentation](https://developers.openai.com/)
```

## 3. 对话正文中的图片

已有可访问的 HTTPS（加密网络连接）图片直链即可显示，不需要新的模型工具。下面使用插件仓库已经发布的图片作为可预览示例；它只是演示素材，不意味着模型应在无关回答中使用它。

```markdown
这是你画我猜插件的图标：

![你画我猜插件图标](https://raw.githubusercontent.com/Playa-LimeA/LimeA-Plugins/main/icons/games.draw_guess/0.1.2.png)

来源：[LimeA 插件仓库](https://github.com/Playa-LimeA/LimeA-Plugins)
```

英文写法：

```markdown
![Draw & Guess plugin icon](https://raw.githubusercontent.com/Playa-LimeA/LimeA-Plugins/main/icons/games.draw_guess/0.1.2.png)
```

预览：

![你画我猜插件图标](https://raw.githubusercontent.com/Playa-LimeA/LimeA-Plugins/main/icons/games.draw_guess/0.1.2.png)

边界：

- 地址必须返回图片内容。仓库文件浏览页、普通网页或搜索结果页不能直接代替图片直链；普通 HTTP 网络图片未开放。
- 网络图片是否显示取决于图片是否仍然存在、网络、登录要求及来源站的外链限制。保存聊天保留的是图片地址，不保证离线可见。
- 本地图片支持工作区相对路径与 `file:///` 绝对地址，经过后端核对后保存消息快照；工作区外须先由本会话的读图工具成功读取，不能任意读盘。详见[本地图片预览](../docs/chat/local-images.md)。
- 图片语法只负责展示已有图片，不会自动搜索、生成、上传图片。
- 单张图片沿用现有组件；左图右文列表使用下方的展示协议，不使用原始网页标记指定宽高。

本地图片示例（使用实际存在的文件替换示例路径）：

```markdown
这是本轮生成的页面预览，点击可在右侧放大查看。

![页面预览](output/preview.png)

![设计稿](file:///E:/project/design%20preview.png)
```

本地快照首次成功保存后，即使原文件改变或删除仍可查看；右侧的“查看当前文件”打开磁盘上的最新版本。旧消息只能在首次预览时读取当时文件，无法追溯安装此功能前的文件版本。

## 4. 图文介绍

普通图片语法使用上下图文排版。先说明结论，再展示相关图片，避免无意义地堆图。

```markdown
### 你画我猜

适合轮流创作和轻松互动：一方画，另一方猜。

![你画我猜插件图标](https://raw.githubusercontent.com/Playa-LimeA/LimeA-Plugins/main/icons/games.draw_guess/0.1.2.png)

- 用户作画时，角色根据画面猜词。
- 角色作画时，用户可以边看边猜。
```

## 5. 步骤与阶段

```markdown
可以分三步完成：

1. 先确认要展示的内容和来源。
2. 根据内容选择文字、列表、图片或表格。
3. 检查渲染结果，再补充必要的说明。
```

阶段安排可使用编号列表；需要更清晰的视觉顺序时使用下方的时间线协议。

## 6. 比较与时间分配

```markdown
每天安排 **240 分钟**，可以先按下面的比例尝试：

| 内容       |     时长 | 重点           |
| ---------- | -------: | -------------- |
| 数学       | 120 分钟 | 基础与练习     |
| 英语       |  30 分钟 | 阅读与词汇     |
| 编程       |  45 分钟 | 小项目实践     |
| 物理与电子 |  30 分钟 | 概念与实验     |
| 复盘       |  15 分钟 | 整理错题与笔记 |

坚持一周后，根据实际完成情况调整。
```

此例是表格。需要比例条时，可将同样的数据交给下方的 `distribution` 类型；合计由前端计算。

## 7. 代码与引用

````markdown
用 `Array.map()` 转换每个元素：

```typescript
const doubled = [1, 2, 3].map((value) => value * 2);
```

返回值是 `[2, 4, 6]`。
````

引用格式示例，前提是用户确实提供了这句话：

```markdown
你刚才提到：

> 我希望每天练习半小时。

可以先安排一个固定时段，再根据完成情况调整。
```

## 8. 数学公式与金额

```markdown
圆的面积为 $A = \pi r^2$。

当 $r = 3$ 时：

$$
A = \pi \times 3^2 = 9\pi
$$

如果讨论的是金额，写成 \$5 到 \$10。
```

只采用当前支持的美元符号分隔符，完整能力与边界见 [数学公式文档](../docs/chat/markdown-math.md)。

## 9. 正文展示组件

下面三个例子现已支持。实际回答直接输出外层 `markdown` 围栏里面的内容，`limea-view` 块须独立顶格书写，不放在列表、引用或另一层代码块中。普通图片与普通回答无需使用该协议。

图文列表：

````markdown
可以先从这个小游戏开始：

```limea-view
{
  "v": 1,
  "type": "image-list",
  "title": "你画我猜",
  "items": [{
    "title": "轮流画，轮流猜",
    "description": "用户和角色轮流作画，画得抽象也有乐趣。",
    "image": {
      "url": "https://raw.githubusercontent.com/Playa-LimeA/LimeA-Plugins/main/icons/games.draw_guess/0.1.2.png",
      "alt": "你画我猜插件图标"
    }
  }]
}
```
````

时间线：

````markdown
可以把学习分成两个阶段：

```limea-view
{
  "v": 1,
  "type": "timeline",
  "title": "从基础到实践",
  "items": [
    {"label":"第一阶段","title":"打好基础","description":"熟悉类型、函数与模块。"},
    {"label":"第二阶段","title":"动手实践","description":"完成一个小项目，再复盘遇到的问题。"}
  ]
}
```
````

数值分配：

````markdown
下面是一个每天两小时的示例安排：

```limea-view
{
  "v": 1,
  "type": "distribution",
  "title": "学习时间分配",
  "unit": "分钟",
  "items": [
    {"label":"数学","value":60},
    {"label":"编程","value":45},
    {"label":"复盘","value":15}
  ],
  "caption": "示例数据，可以根据当天的情况调整。"
}
```
````

前端会计算合计，保留数值列表；零合计不显示比例条。需要展示独立评分、负值或不同单位时使用普通表格。生成未完成时显示占位，停止或格式有误时保留原始代码；复制整条消息和朗读时将合法组件转换为可读列表。

本页的完整示例供维护者预览与验收。工作、学习主会话开放技能读取时，模型可通过内置 `limea-view`（正文展示卡片技能）按需读取索引和对应类型的参考。[技能索引](../skills/limea-view/SKILL.md) · [聊天输出展示说明](../docs/chat/chat-output-design.md)

## 后续讨论，不进入当前提示词

| 表达方式                   | 当前替代方式       | 后续需要补的能力                     |
| -------------------------- | ------------------ | ------------------------------------ |
| 多序列图表、独立指标条形图 | 表格与明确数值     | 对应数据契约与图表组件               |
| 流程图                     | 编号步骤与关系说明 | 图表渲染器及流式支持                 |
| 可以点击的画板或演示       | 文字说明与已有图片 | 独立交互组件、状态保存与受控宿主通信 |

参考：[GitHub 的 Markdown 图片语法](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax#images)。
