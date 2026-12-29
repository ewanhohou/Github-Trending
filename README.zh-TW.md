# GitHub Trending 報告

[English](README.md) | **繁體中文**

[![線上報告](https://img.shields.io/badge/%E7%B7%9A%E4%B8%8A%E5%A0%B1%E5%91%8A-ewanhohou.github.io-2ea44f?logo=github)](https://ewanhohou.github.io/Github-Trending/)
[![Trending report](https://github.com/ewanhohou/Github-Trending/actions/workflows/report.yml/badge.svg)](https://github.com/ewanhohou/Github-Trending/actions/workflows/report.yml)

**👉 每天看今天的熱門 repo：<https://ewanhohou.github.io/Github-Trending/>**

| | 繁體中文 | English |
|---|---|---|
| 首頁 | [所有報告](https://ewanhohou.github.io/Github-Trending/) | [All reports](https://ewanhohou.github.io/Github-Trending/en/) |
| 最新日報 | [daily/latest](https://ewanhohou.github.io/Github-Trending/daily/latest.html) | [en/daily/latest](https://ewanhohou.github.io/Github-Trending/en/daily/latest.html) |
| 最新週報 | [weekly/latest](https://ewanhohou.github.io/Github-Trending/weekly/latest.html) | [en/weekly/latest](https://ewanhohou.github.io/Github-Trending/en/weekly/latest.html) |

每天掃描 [GitHub Trending](https://github.com/trending)，整理每個熱門 repo「是什麼、用在哪、有什麼亮點」並附上圖片，產生網頁報告發佈到 GitHub Pages，再用 Telegram 通知。手機上可以「加入主畫面」當 App 使用。

## 功能

- 每日報告：台北時間 08:30，全語言 Top 25
- 每週精選：每週日 09:00，週榜 Top 10，加上本週最常上每日榜的 repo
- 每日精選：每天挑一個最值得推薦的 repo，90 天內不重複，做成可以直接發 Threads 的圖文送到 Telegram
  - 先用規則取前 5 名（今日星數、AI 相關、大公司或知名團隊出品、一天暴增上千顆星、首次上榜、新專案加分，清單與教學類、不是大公司但總星數已破 3 萬的扣分），再讓 Workers AI 挑一個並寫推薦理由；大公司和暴增的專案觀看數明顯比較高，貼文開頭也會點出來（名單在 `trending/pick.py` 的 `BIG_ORGS`）
  - 1080×1350 深色說明圖（Threads／IG 直式 4:5）：鉤子、是什麼、3 個重點、適合誰，背景由 Workers AI（FLUX）生成，生成後再請 Gemma 看一次，畫出文字就重畫（最多 3 次，仍有字就改用漸層背景）。圖上不放日期，哪天忘了發，改天還能用
  - Threads 貼文用聊天口吻：開頭鉤子、3 個重點、結尾提問引導留言。貼文只送到 Telegram，不存進 repo、也不放上網站，你發文前別人看不到
  - Telegram：日報那則最後附上精選的 repo 和推薦理由；精選是說明圖加一則留言。圖說是完整貼文，不放 # 標籤（Threads 一篇只算一個主題標籤，由發文按鈕選的頻道決定）；留言那則是「🔗 留言區連結」。兩則都按「複製」就能直接貼
  - 設定好 [發到 Threads](#發到-threads選用) 之後，說明圖下面會有發文按鈕：看過貼文，按「⏰ 排到最佳時段」或「🚀 現在發」，發完會把連結貼在第一則回覆。發文時段會依你自己的成效數據調整，每週一送週報
  - 口吻依序用 `VOICE_PROMPT` Secret、本機的 `voice.local.md`、通用範本 `templates/voice.md`（見[設定自己的口吻](#設定自己的口吻)）
  - 貼文和留言回覆草稿的標點會改成口語的：句中的逗號、冒號、分號換成空白，句尾的句號和驚嘆號拿掉，讀起來比較不像 AI 寫的（`pick.py` 和 `worker/src/index.js` 的 `casual`）
  - 當天日報最上方與首頁都會顯示，說明圖可以直接下載
- 其他類型的貼文（`trending/extras.py`），一樣送到 Telegram、用按鈕發，一天最多多一篇：
  - 每週日：這週 Top 5 的輪播（封面加每個 repo 一張），Threads 和 IG 都發成多張圖，第一則留言放 5 個 GitHub 連結、第二則放完整週報（Threads 一則最多 5 個連結）
  - 每週三、六：Hugging Face 這週最熱門的開源 AI 模型（略過別人轉檔重傳的版本，60 天內不重複），說明圖和貼文跟每日精選同一套
  - 其他平日：之前介紹過的 repo 星數破 1,000、5,000、1 萬…而且比介紹那天多 30% 以上時，發一篇里程碑（附重畫的說明圖，當天那篇精選的連結放在留言）；記錄在 `data/milestones.json`，同一個門檻不會再發
  - demo 影片（`trending/video.py`）：里程碑和大公司的每日精選，會把專案 README 裡的動畫、影片或截圖合成一支 15 秒內的直式短片（`docs/picks/<id>.mp4`），在 Telegram 多送一則預覽，按了「🎬 影片加原圖一起發」才會跟說明圖一起發。只用專案公開的素材，不會執行專案的程式；只做寬鬆授權（MIT、Apache、BSD…）的專案，影片上標明來源和授權，聲音拿掉；每個素材抽幾格請 Gemma 看，是操作畫面或成果才用，出現證件、卡片等敏感畫面就不用。README 沒有合適的素材就沒有影片。不會超出免費額度：今天的 Workers AI 用量過半就不為影片用 AI，一支最多 6 MB，30 天前的影片會自動從網站刪掉。想替某一篇補做（不限大公司）：到 Actions 手動跑 `video`，`post_id` 填那篇的 id，會做好並把預覽送到 Telegram
  - 同一天兩篇用「⏰ 排到最佳時段」時，會自動錯開至少 3 小時；`/stats` 可以比較各類型的成效
- 摘要用規則從 README 擷取，再用 Cloudflare Workers AI 翻成繁體中文。AI 產生的文字都會再檢查一次，混進來的簡體字會轉成繁體與台灣用語：
  - **是什麼**：README 的第一段介紹（會略過 badge、貢獻說明、公告等段落）
  - **用在哪**：依 topics、描述、README 的關鍵字判斷分類（AI Agent、Web 前端、DevOps…）與專案類型
  - **亮點功能**：README 中 Features／Highlights 段落的清單
  - **圖片**：README 中第一張非 badge 的圖片；沒有就用 GitHub 自動產生的預覽圖
- 網頁有繁體中文與英文兩種版本，右上角可以切換：
  - 中文版顯示翻譯，英文原文收在每張卡片的「英文原文」裡；沒設定 Cloudflare 時顯示英文
  - 英文版顯示 README 原文，放在 `/en/` 底下
  - 首頁會記住你選的語言；沒選過的話，瀏覽器不是中文就會開英文版
- 上榜歷史記錄在 `data/history.json`：標示 🆕 首次上榜、🔥 連續上榜天數；同一個 repo 7 天內不重抓 README，翻譯也會快取
- 支援手機閱讀與 PWA：
  - iPhone 用 Safari 分享 → 加入主畫面；Android／桌面 Chrome 會出現「安裝」按鈕
  - 首頁、最新一期日報週報與看過的報告可以離線閱讀，圖片也會快取最近 80 張

## 設定

想自己架一份？Fork 這個 repo 後照下面設定，報告會發佈到 `https://<你的帳號>.github.io/<repo 名稱>/`。

1. **GitHub Pages**：Settings → Pages → Source 選 **GitHub Actions**
2. **Cloudflare Workers AI 翻譯**（Settings → Secrets and variables → Actions → New repository secret）
   - 到 Cloudflare dashboard → AI → Workers AI → **Use REST API**
   - `CLOUDFLARE_API_TOKEN`：選 **Create a Workers AI API Token** 建立
   - `CLOUDFLARE_ACCOUNT_ID`：同一頁的 **Account ID**
   - 免費方案每天 10,000 Neurons，每個 repo 翻譯約用 20 Neurons
   - 選用備援 `GEMINI_API_KEY`：到 [Google AI Studio](https://aistudio.google.com/apikey) 建立免費金鑰。Workers AI 當天額度用完時，翻譯、貼文、說明圖文案、留言回覆草稿改用 Gemini（預設 `gemini-3.5-flash-lite`，可以用 `GEMINI_MODEL` 換）；背景圖只能用 Workers AI，額度用完那天改用漸層。免費版的內容 Google 可能拿去改進產品，這裡送過去的都是公開的 repo 資料和貼文草稿。設定後也要跑一次 **Deploy Threads worker**，Worker 才拿得到
   - 設定好之後到 Actions 用 `translate` 跑一次，可以替既有報告補上中文
3. **Telegram 通知**（同樣放在 repo Secrets）
   - `TELEGRAM_BOT_TOKEN`：在 Telegram 找 @BotFather，用 `/newbot` 建立 bot 後取得
   - `TELEGRAM_CHAT_ID`：先傳任意訊息給你的 bot，再開啟
     `https://api.telegram.org/bot<TOKEN>/getUpdates`，回應裡的 `message.chat.id` 就是
   - 沒設定的話流程照常跑，只是不發通知
   - 每日精選是第二則訊息：說明圖加上貼文，貼文放在有「複製」按鈕的區塊裡
4. **準時跑報告**（選用，要先設定好下面的 [發到 Threads](#發到-threads選用) 的 Worker）：GitHub 自己的排程常常晚好幾個小時，可以改由 Cloudflare Worker 在台北 08:30（週報週日 09:00）觸發
   - GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
   - Repository access 只選這個 repo；Permissions → Repository permissions → **Actions** 選 Read and write，其他不用；期限選最長
   - 存成 repo Secret `GH_DISPATCH_TOKEN`，再到 Actions 跑一次 **Deploy Threads worker**
   - GitHub 自己的排程還是會跑，當天的報告已經有了就跳過；token 過期時 Telegram 會通知
   - 設定 [發到 Threads](#發到-threads選用) 之後 bot 會改用 webhook，`getUpdates` 就查不到訊息了，chat id 要先查好
4. 到 Actions → Trending report → Run workflow 手動跑一次確認

Public repo 使用 GitHub Actions 不計費，每次執行約 1～2 分鐘。

## 發到 Threads（選用）

`worker/` 是一個 Cloudflare Worker（免費方案就夠），用 Threads API 發出說明圖和貼文，再把「🔗 留言區連結」貼成第一則回覆，完成後按鈕會變成貼文的連結。說明圖下面的按鈕：

- **⏰ 排到最佳時段**：排到下一個最佳時段發（台北時間，括號裡附上你那邊的時間）。自己的貼文累積 10 篇有成效資料之前，照台灣 Threads 的高峰（平日晚上 9 點最好，再來是 8、10、7 點）排，之後改用你自己觀看中位數最高的時段；但會跳過你那邊太晚、沒辦法在發文後 1 小時內回留言的時段。排好之後再按一次可以取消
- **🕒 選時間**：自己挑接下來 3 天的時段，排好之後變成「🕒 改時間」，不用先取消。前面是台北時間，括號是你那邊的時間；⭐ 是建議的時段，✅ 是現在排的，⚠️ 是離別篇不到 3 小時
- **🚀 現在發**：1 分鐘內發出（交給每分鐘跑的排程發，Telegram 那邊不用等）
- **🔄 換一版**：AI 用同一份素材換個角度重寫
- **🎣 換開頭**：AI 給 3 個開頭，選一個換掉第一行
- **✏️ 改稿**：打字說要怎麼改，例如「短一點」；打 `/text` 再接全文就直接用你寫的。直接回覆貼文那則也一樣
- **↩️ 回上一版**：改過才會出現，最多退回 5 版
- **🎬 影片加原圖一起發**：在影片預覽那則（有做出影片才有）。按了之後，貼文那則不管是排程還是現在發都會帶影片：Threads 發成輪播，影片第一張、說明圖第二張；IG 只發影片（Reels 會推給沒追蹤的人，輪播不會）。再按一次改回只發圖。影片要轉檔，發出去會比圖片慢幾分鐘
- **🏷 頻道**：選這篇要發到哪個頻道（主題標籤），預設 `AI Threads`

改稿會直接改 Telegram 上那則貼文，發出去的就是你看到的文字；已經排程的，時間不變、發新的那版。

發文後 Worker 會提醒你在前 30 分鐘回留言，1 小時後回報觀看、分享、留言、讚和轉發數。

發文後 48 小時內有新留言（手動發的貼文也算），Worker 每 15 分鐘會把留言送到 Telegram，附上 Workers AI 用你的口吻草擬的回覆：按「✅ 用這個回」就送出，「🔄 換一個」重寫，「🙈 不回」略過；想自己寫就直接回覆那則 Telegram 訊息。沒有你按下去，什麼都不會自動回。看起來像廣告的留言，AI 會建議不回；被你隱藏的留言不會通知。

有人留言 tag @meta.ai 問問題時，會等 Meta AI 回答（最多 30 分鐘）再通知你，通知裡附上 Meta AI 的回答，草稿以它為準、只補充或更正，Meta AI 已經答得很完整時會建議不回。Meta AI 自己的回覆不會另外通知。

Worker 開了 Workers Logs（免費方案每天 20 萬筆、保留 3 天），發文或通知失敗時，可以到 Cloudflare 後台 Workers → github-trending-threads → Logs 查原因。

它每小時更新一次帳號所有貼文（手動發的也算）的成效，每週一早上 8 點在 Telegram 送週報：追蹤者變化、這週表現最好的一篇、各時段和各頻道的觀看中位數。

`/stats` 隨時可以看成效統計、今天的 AI 用量（產生報告加上留言草稿和改稿，估算占免費額度的幾成）和 Threads token 到期日。產生報告的用量記在 `data/ai_usage.json`，只有次數和估算的 Neurons。

發文失敗會在 Telegram 說原因，修好可以再按一次，不會重複發文；貼文被你刪掉的話，再按就會重新發。發到一半被中斷的，10 分鐘後會自動處理：貼文已經在 Threads 上就接著補留言和通知；找不到就提醒你再按一次，不會自動重發。要重送今天的精選，Actions 手動跑 `repost`（同一個 repo，貼文重寫、說明圖重畫）。

網站部署偶爾會因為 GitHub 那邊的問題失敗，workflow 會自動重試一次，還是失敗就在 Telegram 提醒；這時圖片還沒上線，發文會抓不到圖，先到 Actions 手動跑 `deploy` 重新部署再發。因為部署失敗而漏掉的 Telegram 通知，可以手動跑 `resend` 重送今天的日報、精選和其他貼文。貼文不進 repo，所以重送時精選會用同一個 repo 重寫一次，里程碑和每週 Top 5 用存下來的資料照原樣組回，AI 模型則重寫。

1. 到 [Meta for Developers](https://developers.facebook.com/apps/) 建立 app，用途選 **Access the Threads API**
2. 用途的設定裡：
   - 權限加上 `threads_basic`、`threads_content_publish`、`threads_manage_replies`（回覆）、`threads_read_replies`（讀留言）和 `threads_manage_insights`（讀成效）
   - 三個 callback URL（Redirect、Uninstall、Delete）都填 `https://github-trending-threads.<你的子網域>.workers.dev/auth/callback`
   - 記下 **Threads app ID** 和 **Threads app secret**
3. App roles → Roles → Add People → **Threads Tester**，加入要發文的 Threads 帳號；再用那個帳號到 Threads 網站 → 設定 → 帳號 → 網站權限 接受邀請。開發中的 app 只有測試人員能授權，不需要送審
4. 把 app ID 和 secret 存進 repo Secrets（在終端機輸入，不會留在畫面上）：

   ```bash
   gh secret set THREADS_APP_ID
   gh secret set THREADS_APP_SECRET
   ```

5. 部署用的 Cloudflare token 要有 Workers 權限。翻譯用的那把沒有的話，用 **Edit Cloudflare Workers** 範本另外建一把，存成 `CLOUDFLARE_WORKERS_TOKEN`
6. Actions → **Deploy Threads worker** → Run workflow。之後 `worker/` 有改動會自動部署
7. 打開 `https://github-trending-threads.<你的子網域>.workers.dev/auth`，用 Threads 帳號登入並允許。這一步也會設定 Telegram webhook
8. 打開按鈕：

   ```bash
   gh variable set THREADS_PUBLISH --body 1
   ```

### 同步發到 Instagram（選用）

設定好之後，每篇發到 Threads 時，同一張說明圖也會發到 IG。IG 的圖說是同一篇貼文，接上「🔗 GitHub github.com/…」（IG 的圖說連結點不了）和最多 5 個跟這個專案有關的標籤。IG 沒發成功不影響 Threads，Telegram 會說原因，按鈕會變成「📸 重試」。不需要 Facebook 粉專；想讓 FB 粉專也跟著發，到 IG 的帳號管理中心打開「分享到 Facebook」就好，不用改程式。

要把設定 IG 之前就發到 Threads 的貼文補發到 IG，在 Telegram 傳 `/ig_backfill` 給機器人。它會從最舊的開始，每小時發一篇，圖說用 Threads 上那篇的文字；只有透過按鈕發的貼文會補。傳 `/ig_backfill stop` 可以停掉，再傳一次 `/ig_backfill` 會從沒發的接著補。

新建的 Meta app 只能用 Instagram API 的 **Unified login**，它要求 app 屬於一個商業資產管理組合（business portfolio）。

1. IG 帳號切換成**專業帳號**（IG → 設定 → 帳號類型和工具，商業或創作者都可以，免費）
2. 同一個 Meta app → Use cases → Add use cases → **Instagram API** → Customize → **API setup with Unified login**：
   - 權限加上 `instagram_basic` 和 `instagram_content_publish`
   - 把你的 IG 帳號加成 **Instagram Tester**，到 IG 網站 → 設定 → 應用程式和網站 → 測試人員邀請 接受
   - 按 **Generate token**，選你的 IG 帳號，複製產生的 token（只會顯示一次，預設不會過期）
3. 存進 repo Secrets，push 或手動跑 **Deploy Threads worker** 讓 Worker 拿到：

   ```bash
   gh secret set INSTAGRAM_TOKEN
   ```

token 失效時（例如你在商業設定裡移除了這個 app），Telegram 會通知，重新產生一組存進 `INSTAGRAM_TOKEN` 再部署就好。

Threads 的 token 60 天到期，Worker 每天自動更新一次；更新失敗會在 Telegram 通知，重新打開 `/auth` 授權就好。頻道清單在 `worker/topics.json`，第一個是預設，改完 push 就會重新部署。頻道名稱最多 50 字，不能有 `.` 和 `&`。你所在的時區和方便回留言的時段在 `worker/wrangler.jsonc` 的 `OWNER_TZ`、`OWNER_HOURS`（預設雪梨 8～24 點），排程只會挑發文後 1 小時你都方便回留言的時段。每 8 篇排程會有 1 篇改排到 14～21 點（台北）裡資料最少的時段，累積各時段的數據；排程一天最多排 2 篇，第三篇排到隔天（「🚀 現在發」不受限）；在 Telegram 傳 `/stats` 給機器人可以看全部貼文依時段、星期、頻道、內容類型的成效。之後要加權限時，在 Meta 加好再重新打開 `/auth` 授權一次。

## 環境變數

在 GitHub Actions 裡，標示「Secret」的要放在 repo Secrets，其他的 workflow 已經設好。本機執行時用一般的環境變數設定。

| 變數 | 用途 | 預設值 | 沒設定時 |
|---|---|---|---|
| `GITHUB_TOKEN` | 呼叫 GitHub API 取得 repo 資訊與 README。也可以用 `GH_TOKEN`。Actions 會自動提供；本機可用 `$(gh auth token)` | — | 未登入的 API 每小時只有 60 次，一份報告就可能用完 |
| `CLOUDFLARE_ACCOUNT_ID` | Secret。Cloudflare 帳號 ID，用來呼叫 Workers AI 翻譯 | — | 不翻譯，中文版也顯示英文 |
| `CLOUDFLARE_API_TOKEN` | Secret。有 Workers AI 權限的 Cloudflare API token | — | 同上 |
| `CLOUDFLARE_AI_MODEL` | 翻譯用的 Workers AI 模型 | `@cf/google/gemma-4-26b-a4b-it` | 用預設模型 |
| `GEMINI_API_KEY` | Workers AI 額度用完時的文字備援（Secret） | — | 只用 Workers AI |
| `GEMINI_MODEL` | 備援用的 Gemini 模型 | `gemini-3.5-flash-lite` | 用預設模型 |
| `TELEGRAM_BOT_TOKEN` | Secret。發送通知的 Telegram bot token，向 @BotFather 取得 | — | 不發通知，只把訊息印在 log |
| `TELEGRAM_CHAT_ID` | Secret。通知要送到的聊天室 ID（個人、群組或頻道） | — | 同上 |
| `PAGES_URL` | 網站的公開網址，用在通知裡的報告連結與網頁的語言對照連結。Actions 會依 repo 自動設定 | `https://ewanhohou.github.io/Github-Trending/` | 用預設網址 |
| `DAILY_LIMIT` | 每日報告收錄幾個 repo | `25` | 用預設值 |
| `WEEKLY_LIMIT` | 每週精選收錄幾個 repo | `10` | 用預設值 |
| `NOTIFY_TOP` | Telegram 通知列出前幾名 | `5` | 用預設值 |
| `PICK_DEDUPE_DAYS` | 每日精選幾天內不重複 | `90` | 用預設值 |
| `CLOUDFLARE_IMAGE_MODEL` | 產生說明圖背景的 Workers AI 模型 | `@cf/black-forest-labs/flux-1-schnell` | 用預設模型 |
| `THREADS_PUBLISH` | Repo 變數（Variables），選填。設成 `1` 時精選的說明圖下面會有「發到 Threads」按鈕，見[發到 Threads](#發到-threads選用) | — | 沒有按鈕 |
| `VOICE_PROMPT` | Secret，選填。你自己的 Threads 貼文口吻說明，不會出現在公開的 repo | — | 有 `voice.local.md` 就用它，否則用 `templates/voice.md` |

## 設定自己的口吻

`templates/voice.md` 是通用範本。想用自己的口吻又不公開：

1. 把範本複製成 repo 根目錄的 `voice.local.md`（已列在 `.gitignore`）再修改，本機執行會自動使用
2. 上傳成 `VOICE_PROMPT` Secret，讓 Actions 也用它：

   ```bash
   gh secret set VOICE_PROMPT < voice.local.md
   ```

3. 之後每次修改再執行一次上面的指令，下一次執行就會套用。想馬上試：Actions → Run workflow → 選 `pick`

## 本機執行

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
GITHUB_TOKEN=$(gh auth token) .venv/bin/python -m trending daily --no-notify
.venv/bin/python -m trending pick --no-notify   # 說明圖用本機安裝的 Google Chrome 截圖
.venv/bin/python -m http.server 8790 --directory docs
```

| 指令 | 說明 |
|---|---|
| `python -m trending daily [--no-notify]` | 產生今日報告、重建網頁、發通知 |
| `python -m trending weekly [--no-notify]` | 產生本週精選 |
| `python -m trending pick [--no-notify] [--redo] [--render-only] [--repost]` | 挑今天的每日精選並產生說明圖與貼文。`--redo` 重新挑選，`--render-only` 只重畫說明圖，`--repost` 沿用同一個 repo，重寫貼文與標籤並重畫說明圖（Actions 手動跑 `repost` 會重送到 Telegram） |
| `python -m trending extra auto\|weekly\|model\|stars [--no-notify]` | 產生其他類型的貼文；`auto` 照星期幾決定（Actions 手動跑 `top5`、`model`、`stars` 也可以） |
| `python -m trending render` | 只依 `data/` 重建網頁（改模板後用） |
| `python -m trending translate` | 替既有報告補上中文翻譯並重建網頁 |
| `python -m trending notify daily\|weekly\|pick` | 傳送最新一份報告或每日精選的通知 |
| `python -m trending notify extra <id>` | 傳送 `extra` 產生的那篇 |

## 結構

```
trending/
  github.py     # 解析 Trending 頁面（失敗時改用 Search API）、呼叫 GitHub API
  summarize.py  # 規則式摘要、分類、選圖
  translate.py  # Cloudflare Workers AI 翻譯
  zh.py         # 把混進來的簡體字轉成繁體
  report.py     # 產生報告 JSON、維護上榜歷史
  pick.py       # 每日精選：挑選、說明圖文案、Threads 貼文、AI 背景圖、說明圖
  extras.py     # 其他貼文：每週 Top 5 輪播、Hugging Face 熱門模型、星數里程碑
  i18n.py       # 網頁介面文字與分類名稱的中英對照
  render.py     # 輸出 docs/ 網頁（中文在根目錄，英文在 docs/en/）
  notify.py     # Telegram 通知
worker/         # Cloudflare Worker：按下 Telegram 按鈕後發到 Threads
templates/      # Jinja2 模板、CSS、service worker（sw.js）、App 圖示（static/）、
                #   說明圖版面（card.html、輪播 carousel.html）與貼文口吻（voice.md）
data/           # 報告 JSON、每日精選（picks/）與歷史（由 Actions 自動 commit）
docs/           # 產生的網頁
```

要加其他語言：在 `trending/i18n.py` 的 `LANGS`、`STRINGS`、`LABELS` 各加一組，網頁會輸出到 `docs/<語言>/`。
