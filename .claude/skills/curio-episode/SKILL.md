---
name: curio-episode
description: 奇聞檔案局（curio-*）與原來如此事務所（sothatswhy-*）開工與審腳本入口（2026-11-25 路線 B 雲端唯一正本）：所有創作規則、審腳本規範、檢核表、教訓、角色設定圖、發音詞庫、題庫與單集定稿腳本皆以 Google 雲端硬碟 AI/備份/AI劇/_START-HERE.md 與 _規則/ 為唯一正本，嚴禁提交新集腳本或素材進 GitHub（0 GitHub Commit）。要做、重做、續做、修任何一集奇聞檔案局或原來如此事務所，或站主說「審腳本（奇聞）」「審腳本（原來如此）」「審稿（奇聞）」「審稿（原來如此）」「審腳本（奇聞／原來如此）」「審稿（奇聞／原來如此）」時，必先讀這個 skill 並執行 npm run vdrive -- pull-rules explainer，依雲端 _規則/解說系列共用/SCRIPT-REVIEW-RULES.md 執行三視角獨立盲審與 lint（AI 漫劇／短劇的審劇本走 animation-preproduction，不走這裡）。Make, remake, or blind-review 奇聞檔案局 (curio-*) and 原來如此事務所 (sothatswhy-*) scripts from the Google Drive SSOT rules with zero per-episode GitHub commits.
metadata:
  short-description: 奇聞檔案局／原來如此解說系列：雲端正本規則、審腳本入口（npm run vdrive）與 0 GitHub Commit
---

# 奇聞檔案局／解說系列（curio-episode — 路線 B 雲端唯一正本）

> **2026-11-25 站主拍板（路線 B）**：所有規則、教訓、鎖定角色設定圖、發音表、題庫與單集定稿腳本（`video.json`、`script.md`、`brief.md`、`flow-shot-list.json`、`i18n/*.json`、`review/`）**一律以 Google 雲端硬碟為唯一正本（SSOT），單集製作 0 GitHub Commit**。

---

## 一、開工與審腳本必跑第一步：從雲端拉取最新規則正本

不論你使用的是 Claude Code、Codex 或 Gemini（Antigravity），開工或審腳本前**必須先拉取雲端最新正本規則**（寫入 `.gitignore` 忽略的本機快取，不會進入 Git）：

```bash
npm run vdrive -- pull-rules explainer   # 一次拉奇聞 + 原來如此 + 解說系列共用（含 SCRIPT-REVIEW-RULES.md）+ 通用
npm run vdrive -- pull-rules curio       # 奇聞檔案局 + 解說系列共用 + 通用（含 lexicon.json 與 ada-canon-v2.png）
npm run vdrive -- status                 # 確認偵測到的雲端後端（本機掛載 / rclone / gdrive CLI）
```

若當前環境未掛載本機 repo，請直接讀取 Google 雲端硬碟：
- **總入口地圖**：`AI/備份/AI劇/_START-HERE.md`
- **審腳本／審稿唯一總規（必讀）**：`AI/備份/AI劇/_規則/解說系列共用/SCRIPT-REVIEW-RULES.md`
- **解說共用總規**：`AI/備份/AI劇/_規則/解說系列共用/FLOW-PRODUCTION-RULES.md`
- **奇聞實戰檢核表**：`AI/備份/AI劇/_規則/奇聞檔案局/CURIO-FLOW-CHECKLIST.md`
- **原來如此現行規格**：`AI/備份/AI劇/_規則/原來如此事務所/CURRENT.md`
- **系列教訓與設定圖**：`AI/備份/AI劇/_規則/奇聞檔案局/`（含 `curio-lessons.md`、`ada-canon-v2.png`）、`_規則/原來如此事務所/`（含 `sothatswhy-lessons.md`、`chief-canon-v2.png`、`kid-canon-v2.png`）與 `_規則/解說系列共用/explainer-lessons.md`

### 審腳本／審稿觸發口令（2026-12-19 分流）

- 當站主說 **「審腳本（奇聞）」「審腳本（原來如此）」「審稿（奇聞）」「審稿（原來如此）」「審腳本（奇聞／原來如此）」「審稿（奇聞／原來如此）」**：立即執行 `npm run vdrive -- pull-rules explainer`，完整讀取 `.cache/video-drive/rules/_規則/解說系列共用/SCRIPT-REVIEW-RULES.md` 與對應系列規範，啟動嚴格資訊隔離的全片三視角獨立盲審（`newcomer` / `scroller` / `stickler` 須同一輪全數 `≥ 9.0`、`0` 問題，並核驗 2026-12-19 選題比例／前 15 秒留存鐵律／8–10 分鐘每 60–90 秒小反轉／消滅結尾道別與中段訂閱＋片尾強片導流）。
- AI 漫劇／短劇／真人劇的審劇本請改交 `animation-preproduction` skill 與 `_規則/短劇與漫劇/` 對應 `REVIEW.md`。

> 舊版留在 repo 內的規則檔已凍結待遷出，若與雲端 `_規則/` 有差異，**一律以雲端 `_規則/` 為準**。

---

## 二、本機工作夾與工具驗證（0 GitHub Commit）

1. **獨立工作夾**：所有草稿與定稿腳本一律寫在被 `.gitignore` 忽略的本機目錄（如 `work/video-episodes/<slug>/`），**禁止寫入 `docs/videos/` 或提交到 GitHub**（`tools/video-drive-boundary.test.mjs` 會自動攔截）。
2. **腳本驗證**：使用 `--file` 直接檢查本機腳本，不需放進 repo：
   ```bash
   node tools/video/cli.mjs lint --file work/video-episodes/<slug>/video.json
   ```
3. **共用工具手冊**：配音、字幕、縮圖渲染與後台匯入指令的技術用法見 `.agents/skills/youtube-video/SKILL.md` 與 `tools/video/cli.mjs`。

---

## 三、交付雲端與上架後台

1. **成片盲審達標後直傳雲端（含 `腳本定稿/` 與 `SHA256SUMS` 0 差異驗證）**：
   ```bash
   npm run vdrive -- push-episode \
     --series curio \
     --path "<9大分類>/<代碼>/製作檔/<slug>" \
     --from work/video-episodes/<slug>
   ```
2. **推上網站後台審核與上架**（`--drive-path` 填 `push-episode` 印出的雲端資料夾，例如 `奇聞檔案局/H/H14/製作檔/curio-h14`）：
   ```bash
   node tools/video/cli.mjs import --from <import_pkg> --drive-path "<push-episode 印出的資料夾>"
   ```
   待站主在後台核准與勾選語言後，再執行 `--languages` 與 `--publish --clips ... --recordings ...`。
   - 帶了 `--drive-path`，主機的影片備份就不會再把這集複製一次（2026-12-06 起，#2254）。收據綁著這集當下的成片與語言審核：之後重出成片或補送語言，收據就失效、主機會照舊備份，要省這份就重跑 `push-episode` 再帶 `--drive-path` 匯入一次。
   - 匯入成功但收據送不上（例如網站還沒部署）只會警告，主機照舊備份，不必重跑匯入。
3. **後台不再發起這兩個系列**：2026-12-06 起漫劇請求表單與 API 都拒收 `cute-mystery`（奇聞）與 `cute-cartoon`（原來如此）的新請求，奇聞與原來如此只在對話裡做完再匯入；舊的請求與系列照常可讀。品牌故事（`story`）的主機產線不受影響。

---

## 三之一、題庫與後台題目池（雲端是正本，後台自動跟上）

後台 `/admin/videos?tab=pools` 讀的是雲端題庫，不是 repo（2026-12-06 起，#2255；repo 的 `docs/videos/*/pool` 已凍結）：

- **放哪裡**：奇聞放 `AI劇/奇聞檔案局/_共用/製作檔/題庫-奇聞檔案局-latest/admin-bundle/pools.json`，原來如此放 `AI劇/原來如此事務所/_共用/製作檔/題庫-原來如此事務所-latest/pools.json`（同層沒有 `admin-bundle/` 時才讀它）。每個檔只取自己那個系列，另一個系列照舊。
- **多久上去**：主機影片工人每輪備份後用 rclone 看兩個檔的 md5，有變才下載、驗證、上傳，約 10 分鐘內後台就是新版。題目池分頁頂端顯示同步時間、各系列版本、來源檔與上次錯誤；急的話按「立即從雲端同步」，下一輪就會整個重讀。
- **驗證失敗**（不是合法的 pool bundle、系列不對、合起來超過大小上限）時後台保留上一版並顯示原因，修好雲端的檔再同步即可。
- 改題庫不用開 PR，也不用部署。

## 三之二、念法字典

`lint` 與配音讀 `docs/videos/lexicon.json`，雲端正本是 `_規則/通用/lexicon.json`。開工先拉雲端再併進本機：

```bash
npm run vdrive -- pull-rules curio
node tools/video/cli.mjs lexicon-pull      # 雲端的念法優先，只在本機的新詞保留並列出來
```

新詞要留給下一位，用 `npm run vdrive -- push-rule docs/videos/lexicon.json --target 通用/lexicon.json --note "<新增哪些詞>"` 推回雲端（同第四節，要站主同意）。主機影片工人每次開機也會把雲端字典併進它自己的那份。

---

## 四、更新規則或新增教訓（樂觀鎖，不進 GitHub）

經站主確認要更新規則或補充系列教訓時，**不要修改 GitHub 上的舊檔**，改用樂觀鎖推回雲端 `_規則/`（會先比對遠端雜湊防止併發覆寫、自動備份舊版至 `_規則/_history/` 並追加 `_規則/CHANGELOG.md`）：

```bash
npm run vdrive -- push-rule <本機修改後檔案> \
  --target "奇聞檔案局/CURIO-FLOW-CHECKLIST.md" \
  --note "<修改原因摘要>"
```
