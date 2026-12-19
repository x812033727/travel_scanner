# Mokaair Google Flow Music 本機 MCP（`mokaair-flow-music` · Lyria 3.5）

專為 Mokaair 解說雙系列（`curio` / `sothatswhy`）、AI 劇（`drama-16x9` / `drama-9x16`）與零台詞 Shorts（`shorts`）打造的零外部依賴本機 Google Flow Music（`https://www.flowmusic.app` / Lyria 3.5）MCP Server 與 CLI。

- **零外部二進位依賴**：純 Node.js >= 22 ESM + 原生 WebSocket Chrome DevTools Protocol（CDP）＋本機 FFmpeg。
- **憑證不離開 Chrome**：每個帳號隔離在獨立的 `%LOCALAPPDATA%\mokaair-flow-music\chrome-profiles\profile_<name>`，透過頁面內同源 `fetch()` 呼叫 `/__api/clips/auth-user`（依 `limit`／`offset` 分頁；舊的 `/__api/clips/user/<id>` 與頁面 `/song/` 連結只是後備，結果的 `source` 會寫 `api` 或 `dom`）與 `/__api/download/audio/<id>?format=m4a|mp3|wav`，繞過瀏覽器多次下載封鎖與背景分頁凍結。2026-12-15 改版後 `/__api/*` 只認 `Authorization: Bearer <Supabase access token>`：driver 在頁面內從網站自己的 `sb-*-auth-token` cookie 組出這個標頭，token 不離開頁面、不回傳、不寫 log。
- **生曲走改版後的 Producer 聊天**：聊天框 `+`（Add audio or image）→ Style 填描述 → Done → Send message，Producer 會執行 `audio__create_song`（一次 A／B 兩首）；舊版 compose panel（Sound description + Generate）仍支援。兩者都找不到就以 `selector_drift` 停下並附上畫面上的欄位與按鈕，不再亂按「看起來像送出」的按鈕。完成與否只用 API 的新 clip id 判斷；API 清單拿不到時以 `clip_list_unavailable` 停在送出前。`generation_timeout` 帶 `diagnostics`（頁面網址、送出方式、清單來源、前後筆數、畫面提示、Producer 最後幾則回覆、截圖路徑 `<runtimeHome>/diagnostics/*.png`）。另一個 Chrome 正占用同一個設定檔時回 `profile_busy`。
- **送出沒被接受就不等（2026-12-16）**：送出後 driver 看三件事：頁面打出去的 `/__api` POST 的 HTTP 狀態（只記路徑與狀態）、送出後才出現的提示（toast 幾秒就消失，所以用 MutationObserver 記下來）、對話或新 clip 有沒有動靜。
  - **配額／限流**：HTTP 402 或頁面出現「out of credits／limit reached」類文字 → `quota_exhausted`；送出的請求回 429 或出現「Slow down!」→ `rate_limited`。兩者都是 fail-fast，錯誤帶 `diagnostics.notices`（畫面上的提示文字）、`notice`、`resetHint`（頁面原文）、`resetAt`（頁面給時間長度或日期、`Retry-After`、或 `/__api/billing/credits` 有寫才有）、`credits`、`apiPosts` 與截圖。送出前畫面上已經有這類提示就不送。
  - **卡住的對話**：45 秒內頁面完全沒把訊息送出去（`no_send_seen`），或送出去了但 120 秒內沒有新 clip、對話也沒多一則（`no_progress`），先截圖存證，把這個對話記成 retired，開一個新的 Producer 對話（頁面的 New chat／New side chat／New session，找不到再試 `/session?t=true`），同一首**只重送一次**。新對話也沒反應，或開不了新對話 → `submit_not_accepted`（fail-fast，`diagnostics.rotation` 寫了試過什麼、畫面上有哪些按鈕）。整個過程不會等滿 240 秒。
  - **主動換對話**：同一個對話送滿 120 首（`MOKAAIR_FLOW_MUSIC_ROTATE_AFTER`，0 為關閉；以對話裡的 user 訊息數與 driver 自己的計數取大者）就先開新對話再送。目前用的對話記在 profile 的 `.mokaair_profile.json`（`conversation`、`retiredConversations`），下一首直接回到那個對話，不再靠 `/session` 落到「最近的那個」。
  - 佇列遇到 `auth_expired`、`rate_limited`、`quota_exhausted`、`selector_drift`、`submit_not_accepted` 會立刻停下、跳過剩下的曲目，不重試。等待時間可用 `MOKAAIR_FLOW_MUSIC_ACCEPT_TIMEOUT_MS`（預設 45000）與 `MOKAAIR_FLOW_MUSIC_PROGRESS_TIMEOUT_MS`（預設 120000）調整。
- **Route B（0 GitHub Commit）**：所有暫存、下載、剪輯與簽核檔全部鎖在 `.gitignore` 的 `work/music-library/<collection>/`，完成後經 SHA-256 0 差異驗證同步至 Google 雲端硬碟。

---

## 一、Windows 本機首次安裝

```powershell
powershell -ExecutionPolicy Bypass -File tools\video\flow-music-mcp\install-windows.ps1 -WriteSetup
```

手動開啟隔離 Chrome 視窗登入 Flow Music（不碰日常 Chrome 與密碼），登入後關閉該視窗即可：

```powershell
npm run flow-music -- login
npm run flow-music -- status
```

多帳號隔離登入：

```powershell
npm run flow-music -- login --profile member-2
npm run flow-music -- profiles
```

---

## 二、17 個 MCP 工具

| 階段 | 工具 | 說明 |
| :--- | :--- | :--- |
| **環境與帳號** | `music_status` / `music_profiles` | 檢查 Chrome/FFmpeg、`www.flowmusic.app` 登入態、帳號 handle 與 profile 鎖檔 |
| **建庫／匯入** | `music_init_collection` | 建立 `work/music-library/<collection>/` 或直接匯入既有雲端資料夾（如 `flow-music-20261117`） |
| **提示詞把關** | `music_preflight_plan` | 檢查底樂禁人聲／禁大爆點混音規範、版權藝人詞、重複檔名與 Lyria 3.5 短音樂／音效切段提醒 |
| **生曲與拉取** | `music_generate` / `music_list_remote` / `music_download` | 透過 Chrome CDP 送 Lyria 3.5 提示詞、列雲端曲目、批次下載（自動 `-take1/-take2/-take3` 防覆蓋） |
| **音訊量測與切段** | `music_measure` / `music_detect_slices` / `music_cut` | FFmpeg 完整解碼長度、EBU R128（`lufs_i`、`lufs_m`、`peak_dbtp`）、近靜音／削波警訊、`silencedetect` 找切點與淡入淡出裁切 |
| **試聽與簽核** | `music_qa_gallery` / `music_approve` | 產出內含 `<audio>` 播放器與響度標章的 `qa-gallery.html`，一鍵複製 JSON 簽核可用／不用與理由 |
| **接產線與備份** | `music_export_sfx_set` / `music_stage_for_episode` / `music_push_drive` | 匯出通過 `sfxSetProblems` 驗證的第 2 版 `_sfx/<set>/manifest.json`（可自動跑 `assemble sfx-measure`）、部署 `_music/`＋`video.json` 片段、SHA-256 0 差異回傳雲端硬碟 |
| **非同步排程** | `music_wait` / `music_cancel` | 分段等待批次生曲／下載任務或中途安全取消 |
