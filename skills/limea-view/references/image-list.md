# 图文列表

在 Work（办公）或 Learn（学习）主会话中介绍多个软件、书籍、地点或其他对象，每项都有简短说明时，可用图文列表。其他场景使用普通正文。需要横向对比多个属性时优先用表格，用户指定格式时遵从。

在正文段落之间独立顶格写一个 `limea-view` 围栏代码块，将合法 JSON（结构化数据格式）写在围栏内并闭合。说明放在块前后，避免重复列出全部条目。演示语法时用普通 `json` 围栏。

- 根对象使用 `v: 1`、`type: "image-list"`、`title`、`items`，可选 `caption`。原始数据最多 64 KiB（二进制千字节）。
- `items` 包含 1 至 24 个对象，每项需要 `title` 和 `description`，可选 `image` 和 `source: {label, url}`。
- 网络图片用 `image: {url, alt}`，`url` 填已知的 HTTPS（加密网络连接）图片直链。来源使用已知的 HTTP（网页传输协议）或 HTTPS 网页地址。网络地址最多 2048 字符，并去掉用户名和密码。
- 本地图片用 `image: {path, alt}`，两种图片写法择一。`path` 可填工作区相对路径 `output/preview.png`，或绝对地址 `file:///E:/project/design%20preview.png`，最多 4096 字符。空格可以直接写，字面的 `%` 写成 `%25`。
- 只引用已确认存在的 PNG、JPEG、WebP 或 GIF 图片。工作区外的图片须先由本会话的 `ReadImage`（读图工具）成功读取。没有合适的图片或来源时省略对应字段。
- 文字使用回复语言和纯文本。标题、图片替代文字和来源标签最多 120 字符，描述和 `caption` 最多 800 字符。
- 只使用上述字段。界面负责颜色和布局。

以下示例假设工作区中已保存页面预览。

```limea-view
{
  "v": 1,
  "type": "image-list",
  "title": "两种页面方案",
  "items": [
    {
      "title": "图文版",
      "description": "在首屏展示产品图片和简介。",
      "image": { "path": "output/design preview.png", "alt": "图文版页面预览" }
    },
    { "title": "文字版", "description": "先列关键规格，适合快速浏览。" }
  ]
}
```
