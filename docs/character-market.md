# 角色商店

角色商店从公开仓库 `Playa-0v0/LimeA-Characters` 的 `main` 分支读取根目录 `catalog.json`。角色以作品分组，空作品不显示；仓库尚未提供清单时显示空状态，网络或清单错误时可以刷新重试。无需安装 Git 或登录。

目录示例：

```text
catalog.json
honkai-star-rail/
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
          "archive": "honkai-star-rail/cyrene.limea",
          "cover": {
            "path": "honkai-star-rail/cyrene-cover.webp",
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

内置作品图标对应标识 `honkai-impact-3rd`、`honkai-star-rail`、`zenless-zone-zero`、`wuthering-waves`、`aether-gazer`、`ananta`、`genshin-impact`；其他作品使用默认图标。作品清单数量上限 100，每个作品最多 500 个角色，清单最大 1 MiB，角色卡最大 32 MiB。

查看详情时会下载并校验角色卡，展示封面、头像、介绍、作者、版本和条目数量，不会自动安装。角色卡提供 `author.url` 时，作者名可点击并在系统浏览器中打开该主页；只接受 `http` 或 `https` 地址。

安装前会重新读取清单，核对摘要、角色标识和名称，再复用角色库的导入校验。已安装的角色不会被商店覆盖；修改和删除通过角色管理操作。角色卡未绑定音色时不会朗读，商店不会替用户创建或绑定音色。

角色仓库可提供独立的 `community.json`，以 `{"version":1,"issues":{"角色标识":议题编号}}` 将角色绑定到 `Playa-0v0/LimeA-Characters` 仓库中的议题。文件不存在或未绑定时不请求议题评论，也不影响角色清单的兼容性。详情页只读取并展示对应议题的评论，不提供发表评论功能。未绑定议题时显示未开放；评论按页读取，每页最多 20 条，成功结果在后台缓存一分钟，读取失败可重试。公开接口存在访问频率限制，遇到限制或网络错误时展示失败状态。

角色关联议题后，详情页可打开 GitHub 议题点赞，并展示议题正文的 👍 数量。点赞由用户在 GitHub 登录后操作，不在 LimeA 本地伪造；浏览器返回应用时重新读取点赞数。读取失败时隐藏数量，入口仍可使用。
