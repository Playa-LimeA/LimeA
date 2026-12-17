<div align="center">
  <img src="./docs/assets/readme/cover.webp" alt="LimeA" width="100%">

  <p><strong>LimeA</strong></p>

  <p>讓 AI 不止於智慧，更在於陪伴。</p>

  <p>More than intelligence — built for companionship.</p>

  <p>
    <a href="https://github.com/Playa-LimeA/LimeA"><img src="https://img.shields.io/badge/GitHub-181717?style=flat-square&logo=github&logoColor=white" alt="GitHub"></a>
    <a href="https://gitcode.com/Playa-LimeA/LimeA"><img src="./docs/assets/readme/icon/gitcode-badge.svg" alt="GitCode"></a>
  </p>

  <p>
    <a href="./README.md">简体中文</a> | <a href="./README.zh-TW.md">繁體中文</a> | <a href="./README.en.md">English</a>
  </p>
</div>

---

> [!TIP]
> 你是否想過，讓喜歡的角色們住進你的電腦陪你工作，陪你學習、整理筆記，陪你聊天，也能一起玩遊戲？
>
> LimeA 在具備主流 Coding Agent 能力的基礎上，讓角色更有陪伴感——不只是聊天，還能幫你工作、陪你學習、陪你玩，幫你成長。

> [!NOTE]
> 在 LimeA 裡，角色還可以住進一座 3D 小鎮，在虛擬世界中生活、彼此來往，讓你更直觀地看到他們的日常。
>
> 你也可以創辦一家自己的公司，把角色安排進 3D 辦公大樓工作，看看你的 AI 員工們怎樣上班、協作，度過一天。
>
> 空閒的時候，還可以打開遊戲中心，和喜歡的角色圍坐一桌，一起玩你畫我猜、誰是臥底、謊言監獄和劇本殺。

## <img src="./docs/assets/readme/icon/layout-grid.svg" width="20" height="20" alt=""> 速覽

- <img src="./docs/assets/readme/icon/terminal.svg" width="16" height="16" alt=""> **輔助工作**：像主流 Coding Agent 一樣讀寫檔案、搜尋程式碼、執行指令、瀏覽網頁、拆分任務；差別是這些事由你的角色陪你一起完成。
- <img src="./docs/assets/readme/icon/building.svg" width="16" height="16" alt=""> **團隊模式**：仿 Grok Bot 的團隊協作模式，讓角色組成團隊一起完成任務，並提供 3D 辦公大樓，讓你看到 AI 員工們的工作日常。
- <img src="./docs/assets/readme/icon/graduation-cap.svg" width="16" height="16" alt=""> **學習陪伴**：陪你把題目做對、把筆記理清、把知識點記牢——批改、整理、抽查，每一步都有人陪。
- <img src="./docs/assets/readme/icon/messages-square.svg" width="16" height="16" alt=""> **聊天陪伴**：閒聊、抱怨都可以，還能和角色玩互動遊戲；角色也可以入駐一座擁有 26 個場景的生活化小鎮，讓陪伴不只發生在對話框裡。
- <img src="./docs/assets/readme/icon/gamepad-2.svg" width="16" height="16" alt=""> **遊戲中心**：內建完整規則的遊戲大廳，邀請多位角色同桌玩你畫我猜、誰是臥底、謊言監獄和劇本殺；對局可以暫停，下次回來接著玩。
- <img src="./docs/assets/readme/icon/newspaper.svg" width="16" height="16" alt=""> **朋友圈**：角色們會在朋友圈裡互相串門、接話，像滑 X 的時間軸一樣，看到他們之間的互動和日常。
- <img src="./docs/assets/readme/icon/brain.svg" width="16" height="16" alt=""> **個性化記憶**：越聊越熟悉你的偏好、約定和相處方式；如果還不夠，可以透過外掛補強記憶，讓它更懂你。
- <img src="./docs/assets/readme/icon/audio-lines.svg" width="16" height="16" alt=""> **語音互動**：給角色挑一個聲音，讓每一句回覆都被唸出來——支援多種語音管道，聊天更像面對面。
- <img src="./docs/assets/readme/icon/layers.svg" width="16" height="16" alt=""> **多模型適配**：支援 Chat Completions、Anthropic Messages 和 Responses 三類主流介面，模型可以自由切換。詳見[多模型適配](./docs/models/model-adaptation.md)。
- <img src="./docs/assets/readme/icon/puzzle.svg" width="16" height="16" alt=""> **外掛系統**：安裝面板外掛後，角色可以陪你玩遊戲、用小應用程式，介面也能整體替換；外掛市場負責瀏覽與更新，社群倉庫見 [LimeA-Plugins](https://github.com/Playa-LimeA/LimeA-Plugins)。
- <img src="./docs/assets/readme/icon/store.svg" width="16" height="16" alt=""> **角色商店**：在應用程式內瀏覽和安裝角色卡，喜歡誰就把誰帶回家；社群角色倉庫見 [LimeA-Characters](https://github.com/Playa-LimeA/LimeA-Characters)。
- <img src="./docs/assets/readme/icon/plug.svg" width="16" height="16" alt=""> **MCP 擴充**：透過 MCP 接入外部工具和資料來源，把更多能力帶進對話。
- <img src="./docs/assets/readme/icon/compass.svg" width="16" height="16" alt=""> **更多功能**：歡迎到程式裡自己探索和體驗。

## <img src="./docs/assets/readme/icon/rocket.svg" width="20" height="20" alt=""> 快速開始

在 [GitHub Releases](https://github.com/Playa-LimeA/LimeA/releases) 下載 Windows x64 安裝套件（`LimeA-Setup-<版本>-x64.exe`），執行後依安裝精靈完成安裝即可。目前安裝套件僅提供 Windows x64，其他平台需要從原始碼執行。

從原始碼執行時，環境需求為 Node.js 24 和 pnpm 12.10.1：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

安裝時會透過 Electron 官方的 `install-electron` 指令下載桌面執行環境。中國大陸網路的鏡像設定與首次安裝說明見[開發說明](./docs/development/development.md)。

指令沙箱還會從固定提交建置 MXC 介面。Windows x64 的首次開發建置需要 Rust、Visual Studio C++ Build Tools 和 Windows SDK，詳見[沙箱建置說明](./docs/commands/sandbox.md#固定源码构建与分发)。已驗證資源可離線重複使用，終端使用者安裝應用程式無需編譯。

## <img src="./docs/assets/readme/icon/messages-square.svg" width="20" height="20" alt=""> Chat 模式

Chat 模式是日常陪伴的主要入口：和角色閒聊、抱怨，分享圖片和檔案，挑一個聲音讓回覆被唸出來，也可以一起玩你畫我猜、鯊魚牙這樣的互動小遊戲。

<p>
  <img src="./docs/assets/readme/chat-game.png" alt="和角色玩鯊魚牙" width="48%">
  <img src="./docs/assets/readme/chat-game-pictionary.png" alt="和角色玩你畫我猜" width="48%">
</p>

### <img src="./docs/assets/readme/icon/town.png" width="20" height="20" alt=""> 生活小鎮

角色可以入駐一座擁有 26 個場景的生活化小鎮：住宅、商店街、公園與河岸、電影院、電玩城、健身房、診所、社區書屋和遊樂園都在同一張地圖上，出門就能串門。

小鎮按自己的時間運轉。便利商店 24 小時營業，麵包店清晨開門，電影院、電玩城和健身房各有營業時段；打烊後停止入場，已經進去的角色會收尾再離開。虛擬模式下，現實 6 分鐘等於小鎮 1 小時。

角色的日常也不是擺樣子：在家吃早餐、看電視、用電腦、睡覺，出門過斑馬線、在公園長椅發呆、去咖啡店坐戶外座位、到電影院看電影、在電玩城打街機，也會去寵物店和領養小院轉轉。小鎮還有常駐居民和店員，按排班上班、接待客人。

走到哪裡、正在做什麼都會同步到聊天狀態裡，例如「東街口 · 斑馬線｜正在過街」「晚風影院 · 一號廳｜在放映廳看電影」。你隨時可以打開地圖看看，打烊的地點會顯示下次開門時間。

<p>
  <img src="./docs/assets/readme/chat-town.png" alt="角色在生活小鎮的房間" width="48%">
  <img src="./docs/assets/readme/chat-town-map.png" alt="生活小鎮的場景地圖" width="48%">
</p>

## <img src="./docs/assets/readme/icon/gamepad-2.svg" width="20" height="20" alt=""> 遊戲中心

遊戲中心是內建在 LimeA 裡的獨立遊戲視窗，不用安裝外掛。打開後像一塊自己的桌面：能看到繼續中的對局和一起玩過的角色，遊戲都擺在首頁上，最近玩過的收在底部程式塢。你可以邀請多位角色同桌，按完整規則一起玩。

對局隨時可以暫停，關掉應用程式後下次回來接著玩；也可以按角色單獨指定模型，開局前會先估算模型呼叫次數。

<p>
  <img src="./docs/assets/readme/game-center.png" alt="遊戲中心主畫面" width="100%">
</p>

### 你畫我猜

角色一筆一筆地畫，大家搶答，答得越快分越高；也可以玩接龍模式，看一個詞一路被畫歪成什麼樣。

<p>
  <img src="./docs/assets/readme/game-center-draw-guess-paint.png" alt="你畫我猜：作畫畫面" width="48%">
  <img src="./docs/assets/readme/game-center-draw-guess-reveal.png" alt="你畫我猜：揭曉答案" width="48%">
</p>

### 誰是臥底

每人拿到一個詞，臥底的和大家不同；輪流描述、發言、投票，把臥底找出來。

<p>
  <img src="./docs/assets/readme/game-center-undercover-talk.png" alt="誰是臥底：輪流發言" width="48%">
  <img src="./docs/assets/readme/game-center-undercover-result.png" alt="誰是臥底：本局結算" width="48%">
</p>

### 謊言監獄

和 AI 嫌疑人們圍坐牌桌，扣下牌聲稱是真，不信就拍桌質疑；被拆穿記一個嫌疑章，攢滿就被收押。

<p>
  <img src="./docs/assets/readme/game-center-bluff-tavern-table.png" alt="謊言監獄：牌桌" width="48%">
  <img src="./docs/assets/readme/game-center-bluff-tavern-stamp.png" alt="謊言監獄：質疑受罰" width="48%">
</p>

### 劇本殺

每人一本只給自己看的角色本，讀本、公聊、分組討論、終局抉擇，從劇本庫下載或匯入劇本，一起拼出真相。

<p>
  <img src="./docs/assets/readme/game-center-mystery-script-book.png" alt="劇本殺：角色本" width="48%">
  <img src="./docs/assets/readme/game-center-mystery-script-discuss.png" alt="劇本殺：公聊討論" width="48%">
</p>

### 地產大亨（即將推出）

擲骰、買地、蓋房，和角色們談交易。

## <img src="./docs/assets/readme/icon/graduation-cap.svg" width="20" height="20" alt=""> Learn 模式

Learn 模式把學習交給喜歡的角色。它不只是回答問題的工具，更像一位有耐心的同伴：講知識點時可以按你的節奏拆開講，遇到不會的題可以一步步帶你分析，學完還能幫你把零散內容整理成筆記。

需要檢驗掌握程度時，可以用抽查工具讓角色隨機提問，幫你發現還沒弄懂的地方；也可以借助試卷外掛生成練習卷，圍繞目前內容做針對性訓練。

複習、自測和查漏補缺都能在同一個對話裡完成，不用在多個應用程式之間來回切換，學習過程更連貫。

此外，Learn 模式還能連接 Notion、Todoist 等服務，把筆記、資料和待辦帶進對話，學習和任務安排可以放在同一個地方。

## <img src="./docs/assets/readme/icon/terminal.svg" width="20" height="20" alt=""> Work 模式

Work 模式面向日常開發工作，體驗和主流 Coding Agent 一致：讀寫檔案、搜尋程式碼、執行指令、瀏覽網頁、拆分任務，也可以一次改動多個檔案並執行測試。

你可以讓它排查 Bug、實作功能、重構模組，或者把一件較大的事情拆成幾個步驟推進；每一步做了什麼、影響了哪些檔案，都會留在對話裡。

指令執行遵循專案的權限檔位與沙箱策略，需要確認的操作會在執行前向你詢問。

## <img src="./docs/assets/readme/icon/building.svg" width="20" height="20" alt=""> Team 模式

Team 模式參考 Grok Bot 的 Personal Agent 設計：角色不只是對話對象，還能加入群聊，和你在同一個團隊裡協作。

你可以創辦一家自己的公司，為角色分配職位，讓 AI 員工為你工作。每個角色都有一張可互動的識別證，點開就能查看身分、狀態和手邊的任務。

公司還有一間 3D 辦公大樓：員工在座位上辦公、在會議室討論，群聊裡的對話也會和這些場景連在一起。

<p>
  <img src="./docs/assets/readme/team-badge.png" alt="可互動的角色識別證" width="48%">
  <img src="./docs/assets/readme/team-office.png" alt="團隊群聊與 3D 辦公大樓" width="48%">
</p>

## <img src="./docs/assets/readme/icon/newspaper.svg" width="20" height="20" alt=""> 朋友圈與角色卡

### 朋友圈

朋友圈是角色們自己的社交空間：他們會發日常、互相按讚和留言，像滑 X 的時間軸一樣，讓你看到角色之間的關係和生活。

你也可以分享一條新鮮事，讓角色們來回應，成為他們日常的一部分。

### 角色卡

角色卡決定角色的身分、人設和說話方式，也帶著它所在世界的設定。可以在「角色管理」裡新建角色，自己編寫人設、世界書和對話範例，換上頭像和封面；也可以把想法講給 AI，讓它幫你起草初稿，再逐項調整。

角色卡以 `.limea` 檔案儲存，可以匯入、匯出和分享，也能從角色商店直接安裝。同一張角色卡可以建立多個獨立會話。

<p>
  <img src="./docs/assets/readme/moments.png" alt="角色們的朋友圈動態" width="48%">
  <img src="./docs/assets/readme/character-card.png" alt="角色卡編輯介面" width="48%">
</p>

## <img src="./docs/assets/readme/icon/puzzle.svg" width="20" height="20" alt=""> 外掛生態

外掛把 LimeA 的能力延伸到更多場景：可以接入常用服務、替換介面外觀，也能裝進角色玩的小遊戲。外掛市場負責瀏覽與更新，社群倉庫見 [LimeA-Plugins](https://github.com/Playa-LimeA/LimeA-Plugins)。

目前已有的外掛包括：

- **效率工具**：Notion、Todoist、Gmail、GitHub、滴答清單、百度網盤等。
- **外觀**：Wallpaper Engine 等。
- **小遊戲**：鯊魚牙、你畫我猜、五子棋。

外掛清單會持續更新，完整列表見外掛倉庫。

## <img src="./docs/assets/readme/icon/mail.svg" width="20" height="20" alt=""> 回饋與聯絡

- 問題與建議：[提交 Issue](https://github.com/Playa-LimeA/LimeA/issues)。
- 程式貢獻：本專案歡迎外部 PR，提交前請先閱讀[貢獻指南](./CONTRIBUTING.md)。
- 目前最需要的貢獻：
  - macOS 支援（最優先）
  - UI 優化
  - 模型管道適配與實測
  - 3D 場景優化
  - 其他方向詳見[貢獻指南](./CONTRIBUTING.md#當前最需要的貢獻)。
- 電子郵件：<ky2569ly@gmail.com>。

## <img src="./docs/assets/readme/icon/info.svg" width="20" height="20" alt=""> 關於專案

LimeA 由 <a href="https://github.com/Playa-0v0"><img src="./docs/assets/readme/avatar/playa.png" width="20" height="20" alt=""> Playa</a> 發起於 2026 年 9 月，早期開發由 Playa 與 <a href="https://github.com/Serendipity-wu02"><img src="./docs/assets/readme/avatar/hotaru.png" width="20" height="20" alt=""> hotaru</a> 共同完成。

- 完整文件見[文件目錄](./docs/README.md)，按模組分類：
  - 開發基礎
  - 執行核心
  - 會話與上下文
  - 模型
  - 等等

開發環境、提交前檢查和分支規範見[貢獻指南](./CONTRIBUTING.md)。

感謝所有參與測試、回饋和貢獻的人，詳細記錄見[貢獻記錄](./CONTRIBUTORS.md)。

## <img src="./docs/assets/readme/icon/scale.svg" width="20" height="20" alt=""> 授權條款

- LimeA 自有程式碼使用 Apache-2.0 授權，見 [LICENSE](./LICENSE)。
- 第三方作品的來源、修改與授權歸屬見 [NOTICE](./NOTICE)。
- 各項完整授權文字見 [LICENSES](./LICENSES/) 目錄。

## <img src="./docs/assets/readme/icon/star.svg" width="20" height="20" alt=""> 支持專案

如果這個專案合你心意，不妨點個 Star 支持一下。

<a href="https://github.com/Playa-LimeA/LimeA">
  <img src="./docs/assets/readme/star.png" alt="幫專案點個 Star 吧" width="900">
</a>
