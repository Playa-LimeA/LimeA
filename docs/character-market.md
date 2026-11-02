# 角色商店

角色商店从公开仓库 `Playa-0v0/LimeA-Characters` 的 `main` 分支读取根目录 `catalog.json`。角色以作品分组，空作品不显示；仓库尚未提供清单时显示空状态，网络或清单错误时可以刷新重试。无需安装 Git 或登录。

首页直接展示角色封面、作品名、角色简介及安装入口。可按角色名、作品名、简介搜索，并组合使用作品筛选与“只看已安装”；查看详情再返回时保留筛选条件。图片继续按需加载，无封面时显示默认图标。刷新期间保留已有列表，失败时保留当前内容并提示重试；没有匹配结果时可一键清除筛选。

目录示例：

```text
catalog.json
works.json
icons/honkai-star-rail.webp
honkai-star-rail/
  characters_dev/cyrene/   原文本、世界书与图片
  characters/cyrene/
    avatar.webp
    cover.webp
    cyrene.limea
```

清单示例（摘要需要替换为实际文件的 SHA-256 十六进制值）：

```json
{
  "version": 1,
  "works": [
    {
      "id": "honkai-star-rail",
      "name": "崩坏：星穹铁道",
      "characters": [
        {
          "id": "org.limea.characters.honkai-star-rail.cyrene",
          "name": "昔涟",
          "description": "角色简介",
          "archive": "honkai-star-rail/characters/cyrene/cyrene.limea",
          "cover": {
            "path": "honkai-star-rail/characters/cyrene/cover.webp",
            "sha256": "替换为预览图的 SHA-256"
          },
          "sha256": "替换为角色卡的 SHA-256"
        }
      ]
    }
  ]
}
```

作品和角色标识使用小写字母、数字、点、下划线或连字符，角色标识和名称必须与角色卡清单一致；角色卡必须位于对应作品目录。更新角色卡后需要同时更新摘要，例如 PowerShell 使用 `(Get-FileHash -Algorithm SHA256 路径).Hash.ToLowerInvariant()`。封面预览可省略；填写时须使用作品目录中的静态 WebP 图片，最大 1 MiB，并填写图片自身的摘要。图片仅在角色进入视野时按需加载，失败时回退到默认图标。发布时将清单、角色卡和预览图一起提交、推送到仓库；单独保存在本机不会让其他用户看到。

作品清单数量上限 100，每个作品最多 500 个角色，清单最大 1 MiB，角色卡最大 32 MiB。

## 作品资料和共享图标

应用不内置作品图片或作品标识映射。独立的 `works.json` 维护名称和可选图标，不给既有严格校验的 `catalog.json` 添加字段，因此旧版市场仍能读取角色目录。

```json
{
  "version": 1,
  "works": [
    {
      "id": "honkai-star-rail",
      "name": "崩坏：星穹铁道",
      "icon": {
        "path": "icons/honkai-star-rail.webp",
        "sha256": "替换为图标的 SHA-256"
      }
    }
  ]
}
```

作品标识、名称与角色卡 `extensions["limea.work"]` 的 `{id,name}` 对应。角色身份不从文件夹、名称或标签推断。没有声明的旧卡显示未分类，未知作品或未提供图片时显示通用图标，不阻断角色使用。

后台通过受限桥接提供作品图标，路径限于角色仓库 `icons/` 内。索引最大 1 MiB、最多 500 个作品；图标为 256 KiB 内的静态 WebP，最多 400 万像素。下载先核验摘要，再用现有 Sharp 处理为界面预览。原图按摘要存入应用数据目录 `cache/character-works`，重启后离线可读；刷新使用新摘要，损坏索引不会覆盖已有缓存。索引与图标失败只影响作品展示，不修改角色数据库或会话绑定。

新增作品时，在角色仓库登记索引、可选图标及角色声明，运行仓库的 `npm run build`、`npm test`、`npm run check` 并提交 PR。构建复用 Sharp 和 yazl，自动生成正式卡、头像、封面、摘要、市场清单与首页；`characters_dev` 是唯一编辑入口。合并远程资料后应用刷新即可读取新作品，不需要更新内置映射。

查看详情时会下载并校验角色卡，展示封面、头像、介绍、作者、版本和条目数量，不会自动安装。角色卡提供 `author.url` 时，作者名可点击并在系统浏览器中打开该主页；只接受 `http` 或 `https` 地址。

安装前会重新读取清单，核对摘要、角色标识和名称，再复用角色库的导入校验。已安装的角色不会被商店覆盖；修改和删除通过角色管理操作。角色卡未绑定音色时不会朗读，商店不会替用户创建或绑定音色。

角色仓库可提供独立的 `community.json`，以 `{"version":1,"issues":{"角色标识":议题编号}}` 将角色绑定到 `Playa-0v0/LimeA-Characters` 仓库中的议题。文件不存在或未绑定时不请求议题评论，也不影响角色清单的兼容性。详情页只读取并展示对应议题的评论，不提供发表评论功能。未绑定议题时显示未开放；评论按页读取，每页最多 20 条，成功结果在后台缓存一分钟，读取失败可重试。公开接口存在访问频率限制，遇到限制或网络错误时展示失败状态。

角色关联议题后，详情页可打开 GitHub 议题点赞，并展示议题正文的 👍 数量。点赞由用户在 GitHub 登录后操作，不在 LimeA 本地伪造；浏览器返回应用时重新读取点赞数。读取失败时隐藏数量，入口仍可使用。
