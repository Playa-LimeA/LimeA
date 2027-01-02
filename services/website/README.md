# LimeA 官网

官网源码随 LimeA 主仓库公开。网站使用 React（界面组件库）、TypeScript 和 Vite（构建工具），依赖和锁文件独立于桌面端。发布时只需静态目录 `dist/`。

[站点配置](src/site.ts) 将官网设为 `https://playalimea.cn`，将账号服务设为 `https://account.playalimea.cn`。官网向账号服务查询当前会话，访客仍可直接浏览。此目录不包含账号服务、凭据或域名部署配置。

## 本地预览

使用 Node.js 24 和 pnpm 12.10.1，在仓库根目录执行以下命令。

```sh
cd services/website
pnpm install --frozen-lockfile
pnpm dev
```

浏览器打开终端给出的地址即可。运行 `pnpm build` 检查类型并构建静态文件，再用 `pnpm preview` 验证构建结果。

## 手账首页

- 访问官网直接显示[首页](src/Home.tsx)，可以连续滚动。顶部[导航](src/Navigation.tsx)按「首页」「功能说明」「文档」「游戏」「小铺」排列。「功能说明」跳到观星会（`#features`），向下滚动到认识伙伴（`#friends`）和模型服务商（`#providers`）时保持高亮。「游戏」跳到卡带收藏册（`#play`）。「文档」打开公开文档，右侧 GitHub 按钮打开主仓库。窄屏下点右上角的菜单展开导航，按 Esc 可以收起。
- [观星会](src/FeatureStory.tsx)用正常比例插画和桌面版实机截图展示聊天、学习、工作、团队四种模式。旧链接 `#work` 直接选中工作模式。点击截图下方的场景名换图，点击截图或放大镜打开大图。用「查看原图」查看原始尺寸，按 Esc 或点右上角关闭。切换模式会回到该模式的第一张图。
- 首页左上角显示 DeepSeek 头像，相册从「开工啦，一起写代码！」开始。点击照片、左右箭头或圆点可切换合照，相册获得焦点后也可以用左右方向键。窄屏上显示当前照片附近的五个圆点。图片加载失败时改用同组角色的头像。
- 在「认识伙伴」点头像可以查看她的问候和合照。这里介绍了自定义角色的形象、人设和世界书。「逛逛角色商店」打开公开角色仓库，「角色卡格式说明」打开 `.limea` 文件格式文档。
- 「下载 Windows 版」打开 GitHub 最新发布页。「使用指南」「角色商店」「插件市场」分别打开公开文档、角色仓库和插件仓库。链接集中维护在[站点配置](src/site.ts)中。

## 模型服务商

[模型邮票](src/ProviderAlbum.tsx)位于「认识伙伴」与游戏区之间，可以用 `#providers` 直达。点邮票查看模型示例。有多个接入渠道时，可以切换地区或套餐。官网只展示桌面端目录信息，实际可用性取决于渠道和账号权限。网站不收集密钥，也不调用模型。

[平台清单](src/providers.json)只包含服务商、渠道和示例名称。网站独立构建时直接读取清单。更新桌面端模型目录后，在已安装主仓库依赖的环境中，从仓库根目录运行以下命令，按[桌面端模型服务列表](../../src/application/models/model-service-catalog.ts)重新生成清单。

```sh
pnpm build:model-catalog
node services/website/scripts/sync-providers.mjs
```

新增服务商时在 [ProviderAlbum.tsx](src/ProviderAlbum.tsx) 中补充对应贴纸，再按下方说明更新中文字体。聚合平台图标沿用桌面端的 Lobe Icons，[许可声明](public/Lobe-Icons-LICENSE.txt)随网站发布。

## 游戏卡带收藏册

[游戏区](src/GameShelf.tsx)默认展示开发中的《我要上线！》。点卡带切换游戏和邀约，点头像看她推荐的游戏，再点同一头像看下一款。骰子会从其余卡带里随机抽一张。点掌机屏幕可以放大画面，按 Esc 关闭。邀约文案与游戏资料都在[收藏册清单](src/gameCollection.tsx)中，页面不调用模型或启动游戏。

[卡带图标和预览](src/assets/games/)取自 LimeA 游戏中心、聊天插件和独立游戏项目。标为「实机截图」的画面来自《我要上线！》原型、《谁是模王！》Unity 独立版和 LimeA 桌面版。「游戏插画」来自首页相册或五子棋插件。《谁是模王！》的两个版本和《你画我猜》的两种玩法分别共用一张卡带。底部下载链接只指向 LimeA 桌面版。

## 小铺

点「小铺」或打开 `#products` 进入 [LimeA 小铺](src/Shop.tsx)。点商品封面、名称或箭头进入独立详情页。点「返回小铺」或顶部「小铺」回到列表。

### 免费分享

[免费资源](src/FreeResources.tsx)可直接切换示例、复制安装命令或前往项目仓库，无需登录。浏览器拒绝写入剪贴板时，可以手动选择命令。网站不会运行这些命令。

- `#products/anime-chibi-head-icons` 展示 [Q 版头像 Skill](https://github.com/Playa-LimeA/anime-chibi-head-icons) 的 9 枚角色头像。
- `#products/scrapbook-ui` 用首页相册演示[手账风 UI Skill](https://github.com/Playa-LimeA/scrapbook-ui) 的照片、贴纸与胶带搭配。
- `#products/scrapbook-icons` 是独立的「开源分享」商品。详情页提供 [npm 包](https://www.npmjs.com/package/scrapbook-icons)入口，点「全部图标」或打开 `#products/scrapbook-icons/guide` 可直达[图标一览](src/IconGallery.tsx)。默认展示 15 类共 234 枚，支持按名称、别名和分类筛选。点击图标可放大、下载原始 SVG，按 Esc 关闭。

图标一览按需加载随官网构建的 [Scrapbook Icons](https://github.com/Playa-LimeA/Scrapbook-Icons) 1.1.0，无需运行时访问 npm。升级图标包时同步检查商品介绍中的数量、字形和许可。[MIT 许可](public/Scrapbook-Icons-LICENSE.txt)、[Lucide 许可](public/Scrapbook-Icons-Lucide-LICENSE.txt)与[第三方声明](public/Scrapbook-Icons-THIRD-PARTY.txt)随网站发布。品牌图标为非官方手绘版本，角色设计参考 [ZipZipPipe](https://space.bilibili.com/4168597)。

### 银狼系列

银狼商品卡和[付费预览详情页](src/ProductPage.tsx)共用[商品清单](src/shopProducts.ts)，逛小铺时会保留每件银狼商品上次选中的预览，刷新后恢复默认。

- `#products/silver-wolf-cursor` 默认播放银狼 LV.999 的整套演示。主图由商品视频转成 432 × 576、16.8 秒的无声循环 WebP 动图。小铺列表只用「正常选择」「忙碌」「链接选择」三张 GIF，进入详情页才加载主图。开启系统的减少动态效果选项或主图加载失败时，默认显示 17 款指针的静态图鉴。
- `#products/silver-wolf-pet` 展示银狼桌宠的六个实机场景。

银狼系列详情页地址末尾加 `/guide` 可直达全套图鉴或管理工具、使用说明和购买流程预览。点图片可放大，按 Esc 关闭大图。

[银狼展示素材](src/assets/shop/)包含指针的单项预览、全套演示与图鉴、PetDock（桌宠管理工具）的图标和实机截图。全套指针用「我的指针小屋」导入，桌宠用 PetDock 导入。预览不会创建订单、跳转付款或发放资源。请勿把安装包、付费资源文件、激活码或支付凭据放入官网。

## 账号注册与登录

点导航栏「登录」或打开 `#login` 进入[登录页](src/LoginPage.tsx)。输入 8 位数字 ID 或邮箱和密码，登录成功后返回原来的官网栏目或商品页。点右上角头像可查看 ID 和邮箱、修改昵称、重设密码或退出登录。

- 新用户在 `#register` 验证邮箱，设置密码，可选填昵称。注册成功后可以复制系统分配的固定 ID。昵称可重名，修改昵称不影响登录。
- 忘记密码或旧账号首次设置密码时，在 `#reset` 验证原邮箱。设置成功后所有旧会话失效，需用新密码登录。
- 只有注册和找回密码需要图形验证码及邮件验证码。两种用途的验证码不能混用。

按[账号服务本地运行说明](../account/README.md)启动服务，再在本目录运行 `pnpm dev --host localhost --port 5173 --strictPort`，打开 [本地登录页](http://localhost:5173/#login)。本地验证码只打印在账号服务终端，不发送邮件。其他开发端口的登录按钮会前往上述地址。加上 `?preview=account` 仍可单独预览登录后的导航样式，这个开发选项不会访问账号服务。

[网页客户端](src/account.ts)按[账号接口](../../docs/account/account-service.md)携带 Cookie 请求，刷新时查询当前会话。网页不在本地存储中保存密码、验证码或会话令牌。小铺仍只展示购买流程。

## 功能说明素材

[实机截图](src/assets/features/)取自 LimeA 桌面版的手账主题。九张 PNG 来自独立演示档案，使用本地脚本提供对白和批改内容，界面、学习抽查、工作区文件修改和群聊由桌面端执行。小镇和办公室分别展示「陪伴小镇」和「团队办公室」插件。原图随网站打包，页面不会调用模型或连接桌面端。

更换截图时，使用无私人信息的演示档案并更新 [FeatureStory.tsx](src/FeatureStory.tsx) 中对应的替代文字。当前学习与工作三张原图保留了演示环境中的「沙箱未就绪」提示，正式发布前建议在已配置沙箱的环境下重拍。

## 素材

[模型贴纸](src/assets/marks/)沿用[桌面端手账图标库](../../src/ui/default/assets/scrapbook/providers/)的非官方插画。各服务商对应的邮票在 [ProviderAlbum.tsx](src/ProviderAlbum.tsx) 中维护。

角色名单与[桌面端图标](../../src/shared/contracts/appearance.ts)一致。导航、认识伙伴和游戏邀约共用 [AI 娘 Q 版原版头像](public/cast/)，角色设定参考 [ZipZipPipe](https://space.bilibili.com/4168597)。[角色名单与问候](src/Cast.tsx)由首页各区共用。手写字标沿用 LimeA Hand。纸胶带与流星贴纸来自 AI 公寓。署名见[项目声明](../../NOTICE)。

[首页相册](src/assets/home/)的 12 张合照使用 Seedream 5.5 参考 AI 娘角色三视图绘制。合照采用正常人物比例。每张合照有四位角色，[Album.tsx](src/Album.tsx) 中每组 `cast` 的第一位是这张的主角。每个角色都应恰好担任一次主角。[Chapters.tsx](src/Chapters.tsx) 复用相册中的合照，章节图片延迟加载。

Fredoka 与站酷快乐体均由本站提供，使用 SIL 开源字体许可证。许可证随构建产物分发。为了减少首次加载体积，中文仅保留官网需要的字形。修改中文文案后，在本目录用 PowerShell 和 uvx 更新字形子集，再重新构建。

```powershell
$text = ((Get-ChildItem -Path 'src/*.tsx', 'src/shopProducts.ts', 'src/account.ts', 'src/providers.json' | Get-Content -Encoding utf8) -join '') -replace '[\x00-\x7F]', ''
$icons = Get-Content 'node_modules/scrapbook-icons/catalog.json' -Encoding utf8 -Raw | ConvertFrom-Json
$text += (($icons.name + $icons.group) -join '') -replace '[\x00-\x7F]', ''
uvx --with brotli --from fonttools pyftsubset node_modules/@fontsource/zcool-kuaile/files/zcool-kuaile-chinese-simplified-400-normal.woff2 --flavor=woff2 --output-file=src/assets/zcool-kuaile.woff2 --text="$text"
```
