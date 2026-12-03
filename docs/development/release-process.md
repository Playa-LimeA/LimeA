# LimeA 桌面版发布流程

本流程供桌面主应用维护者使用。源码在 `dev` 集成，由 `main` 发布。Windows x64（64 位）安装版可使用应用内更新。macOS 和 Linux 沿用现有打包目标，按各自平台验证并提供手动下载安装。当前仓库的持续集成负责检查和构建，GitCode（国内代码托管平台）镜像工作流负责同步源码分支。发行附件和应用更新清单由维护者发布。 [开发说明](./development.md) · [分支镜像工作流](../../.github/workflows/mirror-gitcode.yml)

## 1. 准备源码和版本

1. 在 `dev` 集成待发布改动，更新根目录 [package.json](../../package.json) 的版本号，准备 UTF-8（统一字符编码）发行说明。Windows 稳定版使用 `X.Y.Z`，发行标签使用 `vX.Y.Z`。版本号应高于已发布的稳定版。
2. 运行 `pnpm check` 和本次改动涉及的专项测试。已有正式发行版时，取**源码仓**上次发行标签或对应提交，额外运行 `pnpm check:database-migrations <上一发行版引用>`，核对历史数据库迁移。首次发行以普通迁移门禁为准。
3. 将通过检查的 `dev` 合入 `main`。在干净的发布工作区检出本次 `main` 提交，记录其提交标识，从该提交构建。源码仓的发行标签指向这次构建的提交。
4. 在两个公开发行仓各自创建并推送同名标签。公开标签指向**发行仓自身可公开的提交**，版本与源码标签一致。更新地址由 GitHub（代码托管平台）和 GitCode 的公开发行仓提供，源码仓继续承担代码管理。内部发布记录关联源码提交、发行标签和两处发行链接。

## 2. 准备 Windows 发布环境

使用 Windows x64 环境、Node.js（应用运行时）24、pnpm（包管理器）12.10.1 以及[开发说明](./development.md)中的本机构建工具。下载源选择作用于检查、发行说明和下载安装包，两个公开发行仓都需要可匿名访问。

在构建和签发使用的同一个 PowerShell（命令行环境）会话中设置 `LIMEA_APP_UPDATE_TRUST`。变量为 JSON（结构化文本格式），包含以下字段。

| 字段                | 值                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `publicKey`         | LimeA 的 Ed25519（数字签名算法）更新公钥。使用 PEM（文本密钥格式）公钥，或使用 Base64（二进制转文本编码）表示的公钥 DER（二进制密钥格式）。 |
| `githubRepository`  | GitHub 的公开发行仓，填写 `所有者/仓库`。                                                                                                   |
| `gitcodeRepository` | GitCode 的公开发行仓，填写 `所有者/仓库`。                                                                                                  |
| `gitcodeRef`        | GitCode 用于提供最新清单的单段分支名，例如 `stable`。                                                                                       |

构建包只嵌入公钥和三个来源字段。缺少配置的构建可以运行，但应用内更新不可用。无效配置会中止构建。首发时在受控发布环境准备一对 Ed25519 密钥，后续发行沿用已嵌入应用的公钥及其配对私钥。`LIMEA_RELEASE_SIGNING_KEY_PATH` 指向受限目录中的私钥 PEM 文件。该密钥用于认证清单，Windows 安装包的系统代码签名是另一项能力。

以下示例中的路径和仓库名均需替换为发布环境的实际值。

```powershell
$env:LIMEA_APP_UPDATE_TRUST = @{
  publicKey        = Get-Content -LiteralPath 'D:\release-keys\limea-update-public.pem' -Raw
  githubRepository = 'OWNER/GITHUB-RELEASE-REPO'
  gitcodeRepository = 'OWNER/GITCODE-RELEASE-REPO'
  gitcodeRef       = 'stable'
} | ConvertTo-Json -Compress
$env:LIMEA_RELEASE_SIGNING_KEY_PATH = 'D:\release-keys\limea-update-private.pem'
```

## 3. 构建、验证和签发

在源码仓根目录逐条运行以下命令。任一步失败时，先修复并重新验证该步。发行说明文件通过 `$releaseNotes` 指定。安装包出现任何字节变化时，从该产物重新生成并核对构建元数据和清单。签发输出使用新目录。

```powershell
$releaseVersion = (Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
$releaseTag = "v$releaseVersion"
$releaseNotes = 'D:\release-input\release-notes.txt'
$installer = "release/LimeA-Setup-$releaseVersion-x64.exe"
$manifestDir = "release/signed-$releaseTag"
$githubManifest = Join-Path $manifestDir 'github/update.json'
$gitcodeManifest = Join-Path $manifestDir 'gitcode/update.json'

pnpm install --frozen-lockfile
pnpm build
pnpm exec electron-builder --win nsis --x64 --publish never
node scripts/sign-app-update.mjs --tag $releaseTag --installer $installer `
  --metadata 'release/latest.yml' --notes $releaseNotes `
  --private-key $env:LIMEA_RELEASE_SIGNING_KEY_PATH --out-dir $manifestDir
```

electron-builder（桌面打包工具）生成完整的 NSIS（Windows 安装包制作系统）安装包。签发脚本核对标签、安装包产品版本、文件名、大小、SHA-512（文件哈希算法）和公私钥配对，再通过客户端的验签逻辑校验两份输出。 [打包配置](../../electron-builder.yml) · [签发脚本](../../scripts/sign-app-update.mjs)

只被渲染界面引用、且已由 Vite（前端构建工具）编译进界面的库放在 `devDependencies`，安装包交付编译后的代码、静态资源和许可文本。主进程、后台和独立工作线程按包名加载的库放在 `dependencies`。调整分类后，同时比较同版本安装器的下载字节数和解包目录大小，并用打包版验证受影响的功能。

Windows 安装向导为当前用户安装。首次可以浏览选择父目录，路径框会直接填入实际的 `LimeA` 子目录。选中末级为 `LimeA` 的目录时只保留一层。目录页显示安装所需空间的估算值，以及当前用户在目标卷上的可用空间。安装器核实已登记的当前用户安装后在原目录升级。应用内更新跳过路径确认，并在成功后自动启动新版本。沙箱辅助程序由首次启动的沙箱准备流程部署到独立的受保护目录。[命令沙箱准备](../commands/sandbox.md#4-普通用户流程)

未签名的 Windows 安装包可通过 Windows 用户账户控制（UAC）准备沙箱。验收时用独立的 Windows 测试环境检查确认和取消提权两条路径，再核对沙箱状态。应用内更新继续使用签名清单与安装包摘要。

| 文件                                            | 去向                                                                       |
| ----------------------------------------------- | -------------------------------------------------------------------------- |
| `LimeA-Setup-X.Y.Z-x64.exe`                     | 以原文件名上传到两个公开发行仓的同一版本。两边上传同一次构建的同一个文件。 |
| `github/update.json`                            | 作为 GitHub 该版本发行版的附件，与安装包一起上传。                         |
| `gitcode/update.json`                           | 安装包附件验收后，发布到 GitCode 固定分支根目录，文件名为 `update.json`。  |
| `release/latest.yml`                            | 保存在构建记录中，供签发和排查使用。                                       |
| `release/win-unpacked/resources/app-update.yml` | 随应用打包的更新配置。检查该文件存在且有更新缓存目录。                     |

推进最新版本前，用实际安装包验证安装、启动、版本显示和数据保留。升级用例从上一版用户数据的测试副本开始。对这次构建的 `release/win-unpacked` 运行 `pnpm test:packaged`，核对界面依赖的收录范围、许可文件和解包应用的命令隔离行为。安装和重启使用实际安装包验证。

## 4. 暂存发行版并匿名验收

先记录两个固定清单入口当前返回的版本。首次发行时尚无旧清单。

1. **GitHub**。在公开发行仓用 `$releaseTag` 创建发行版草稿，上传安装包和 GitHub 清单。以预发布状态公开，供匿名验证版本化附件，正式最新入口继续指向旧版本。可用下列命令发布到已建好标签的发行仓。 [GitHub 创建发行版](https://cli.github.com/manual/gh_release_create)
2. **GitCode**。在公开发行仓的发行版页面选择对应标签，填写同版发行说明，上传同名安装包并公开。验证前保留固定分支上的上一版清单。 [GitCode 发行版操作](https://docs.gitcode.com/docs/help/home/org_project/project_manage/release_management/release_operations/)
3. 从两个带标签的附件直链匿名完整下载安装包。从 GitHub 带标签的直链另下载 `update.json`。核对下载文件与本地签发原件的大小和哈希相同。GitCode 清单先保留本地签发文件，固定地址检查在下一步进行。发布账户能下载，仍需执行匿名检查。

```powershell
$trust = $env:LIMEA_APP_UPDATE_TRUST | ConvertFrom-Json
gh release create $releaseTag $installer $githubManifest `
  --repo $trust.githubRepository --verify-tag --draft --notes-file $releaseNotes
if ($LASTEXITCODE -ne 0) { throw "GitHub 发行版草稿创建失败 $releaseTag" }
gh release edit $releaseTag --repo $trust.githubRepository `
  --draft=false --prerelease --latest=false
if ($LASTEXITCODE -ne 0) { throw "GitHub 预发布失败 $releaseTag" }
```

如果同标签的发行版已经存在，先核对它的状态和附件，再从对应步骤恢复。Windows 发布机可用以下命令校验匿名下载。默认在忽略的 `release/` 目录下保留校验副本。

```powershell
$assetName = Split-Path -Leaf $installer
$githubAssets = "https://github.com/$($trust.githubRepository)/releases/download/$releaseTag"
$gitcodeAssets = "https://gitcode.com/$($trust.gitcodeRepository)/releases/download/$releaseTag"
$verifyDir = New-Item -ItemType Directory -Path "release/verify-$releaseTag-$([guid]::NewGuid())"

function Confirm-ReleaseAsset($url, $downloadName, $expectedFile) {
  $download = Join-Path $verifyDir.FullName $downloadName
  curl.exe --disable --fail --location --silent --show-error --output $download $url
  if ($LASTEXITCODE -ne 0) { throw "匿名下载失败 $url" }
  if ((Get-Item -LiteralPath $download).Length -ne (Get-Item -LiteralPath $expectedFile).Length) {
    throw "文件大小不匹配 $url"
  }
  $downloadHash = (Get-FileHash -LiteralPath $download -Algorithm SHA512).Hash
  $expectedHash = (Get-FileHash -LiteralPath $expectedFile -Algorithm SHA512).Hash
  if ($downloadHash -ne $expectedHash) { throw "文件校验失败 $url" }
}

Confirm-ReleaseAsset "$githubAssets/$assetName" 'github.exe' $installer
Confirm-ReleaseAsset "$gitcodeAssets/$assetName" 'gitcode.exe' $installer
Confirm-ReleaseAsset "$githubAssets/update.json" 'github-versioned.json' $githubManifest
```

## 5. 推进最新版本并验收

匿名校验通过后，去除 GitHub 发行版的预发布标记并设为最新。同时在 GitCode 公开发行仓，将已签发的清单原样提交到 `gitcodeRef` 分支根目录并推送。两边可能短时不同步。分别确认两个固定入口返回目标版本。 [GitHub 编辑发行版](https://cli.github.com/manual/gh_release_edit) · [GitHub 最新资产地址](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)

```powershell
gh release edit $releaseTag --repo $trust.githubRepository --prerelease=false --latest
if ($LASTEXITCODE -ne 0) { throw "GitHub 设置最新版本失败 $releaseTag" }
$githubLatest = "https://github.com/$($trust.githubRepository)/releases/latest/download/update.json"
$gitcodeLatest = "https://raw.gitcode.com/$($trust.gitcodeRepository)/raw/$($trust.gitcodeRef)/update.json"
Confirm-ReleaseAsset $githubLatest 'github-latest.json' $githubManifest
Confirm-ReleaseAsset $gitcodeLatest 'gitcode-latest.json' $gitcodeManifest
```

- **首个带更新公钥的版本**。在干净的 Windows 环境从两边分别下载安装，确认当前版本，然后在「设置 → 常规 → 应用更新」分别选择两源，检查已是最新。没有更新入口或可信公钥的旧版通过官方发行页手动升级一次。
- **后续版本**。准备两个可恢复的上一版测试环境，分别使用 GitHub 或 GitCode，走完检查、说明、下载、完整性校验、重启和再次启动。记录实际版本、用户配置与数据保留结果。另确认下载完成后普通退出不会触发安装。
- **发布记录**。保存源码提交、源标签、两个发行链接、安装包大小及哈希、迁移检查和两边的升级结果。只有验收过的包才作为对应平台的正式下载产物。

## 6. 发布异常与修正

推进前如果附件缺失、哈希不符或清单校验失败，保留原最新入口，重新核对本地包、签发输入和上传文件。推进后如果只有一处仍返回旧清单，先核对最新标记或固定分支提交，等匿名地址返回目标内容再记录该来源通过。

发现坏版本时，把 GitHub 的最新版本指回上一个可用发行版，GitCode 通过新提交恢复上一个可用的已签发清单。首次发行没有可恢复的版本时，将 GitHub 目标版改回预发布并取消最新标记，GitCode 通过新提交移除固定入口的 `update.json`。随后匿名核对两个最新入口。恢复入口只影响之后的检查，已经缓存的安装包和已升级的客户端需要单独处理。修复先回到 `dev`，再经 `main` 发布更高版本。发生过数据库迁移的用户数据按[数据库恢复约定](./database.md)处理。

## 单独发布公告

消息中心从所选下载源的公开仓库固定分支读取公告。可以沿用现有公开发行仓。构建前在同一 PowerShell 会话设置 `LIMEA_ANNOUNCEMENT_SOURCES`，其中 `github` 和 `gitcode` 均可省略。`repository` 填 `所有者/仓库`，`ref` 填单段固定分支名。变量未设置、为空或为 `{}` 时，构建不配置公告来源。公告来源与应用更新公钥独立。首次启用公告或变更内置的仓库与分支时，发布带相应配置的应用版本。日常更新公告直接推送分支即可。

```powershell
$env:LIMEA_ANNOUNCEMENT_SOURCES = @{
  github  = @{ repository = 'OWNER/GITHUB-RELEASE-REPO'; ref = 'stable' }
  gitcode = @{ repository = 'OWNER/GITCODE-RELEASE-REPO'; ref = 'stable' }
} | ConvertTo-Json -Depth 3 -Compress
```

分支下的 `announcements/` 目录包含 `zh-CN.md`、`en-US.md` 和 `manifest.json`。两份 Markdown（轻量标记文本）各最多 64 KiB，使用 UTF-8；没有英文翻译时提交空的 `en-US.md`。首次要先提供空公告时，两份正文均可为空，`revision` 从 1 开始，`noticeRevision` 为 0。

1. 核对两源当前清单和发布记录。决定一个高于两源已发布版本的 `revision`。有需要提醒用户的新公告时提高 `noticeRevision`，勘误、补译或调整排版时可以保留原值。恢复旧内容时沿用旧正文，并用新的 `revision` 发布。`noticeRevision` 不能低于已发布值，且不得超过 `revision`。
2. 将两份正文准备在同一输入目录，运行下方命令生成本批的三份文件。脚本对正文原始字节计算 SHA-256（内容哈希），并生成客户端可校验的清单。在发布期间保留暂存目录。某一源发布失败时，用同批原件恢复该源的发布。
3. 将同批三份文件按原始字节复制到各公开仓固定分支的 `announcements/` 目录，在每个仓提交并推送。通过同一个提交更新一处来源的三份文件。先确认 Git 属性不会转换这些文件的换行符。可在两个公开仓根目录的 `.gitattributes`（Git 文件属性配置）给 `announcements/*.md` 和 `announcements/manifest.json` 设置 `-text`。
4. 从两边固定地址分别匿名获取三份文件，使用下方命令与暂存原件逐字节比较，并记录 `revision`、两源提交标识和验收结果。首次启用公告时，在发布配置了新来源的应用之前先完成此验收。两源短时不同步时，等两个固定入口都返回相同的目标文件后再结束发布。

```powershell
$announcementRevision = 2
$noticeRevision = 1
$announcementBatch = "release/announcement-r$announcementRevision/announcements"
pnpm prepare:announcements --input-dir 'D:\release-input\announcements' --out-dir $announcementBatch `
  --revision $announcementRevision --notice-revision $noticeRevision
if ($LASTEXITCODE -ne 0) { throw '准备公告失败' }
```

推送后，使用与正式构建一致的来源配置验收。下例同时校验清单格式、两份正文的哈希和三个文件与暂存批次的字节一致性。

```powershell
$announcementSources = $env:LIMEA_ANNOUNCEMENT_SOURCES | ConvertFrom-Json
$announcementEndpoints = @{
  github  = "https://raw.githubusercontent.com/$($announcementSources.github.repository)/refs/heads/$($announcementSources.github.ref)/announcements"
  gitcode = "https://raw.gitcode.com/$($announcementSources.gitcode.repository)/raw/$($announcementSources.gitcode.ref)/announcements"
}
$verifyAnnouncements = New-Item -ItemType Directory -Path "release/verify-announcements-$([guid]::NewGuid())"
foreach ($source in 'github', 'gitcode') {
  if (-not $announcementSources.$source) { continue }
  $downloaded = New-Item -ItemType Directory -Path (Join-Path $verifyAnnouncements.FullName $source)
  foreach ($file in 'zh-CN.md', 'en-US.md', 'manifest.json') {
    $target = Join-Path $downloaded.FullName $file
    $httpCode = curl.exe --disable --fail --silent --show-error --max-time 15 `
      --output $target --write-out '%{http_code}' "$($announcementEndpoints[$source])/$file"
    if ($LASTEXITCODE -ne 0 -or $httpCode -ne '200') { throw "匿名下载公告失败 $source/$file" }
  }
  pnpm prepare:announcements --check-dir $downloaded.FullName --expected-dir $announcementBatch
  if ($LASTEXITCODE -ne 0) { throw "公告验收失败 $source" }
}
```

## 其他平台

在对应平台先验证应用运行，再用 `pnpm dist` 生成现有配置的 DMG（macOS 磁盘映像）或 AppImage（Linux 便携应用包）。分别验证平台要求、实际启动和覆盖安装，在已验收的平台发行页附上手动安装说明。应用内更新清单只列 Windows x64 安装包。
