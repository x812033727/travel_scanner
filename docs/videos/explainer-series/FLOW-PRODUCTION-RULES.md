# 解說雙系列（原來如此事務所／奇聞檔案局）Google Flow 動畫化長片新規則

- **版本日期**：2026-12-04（依 P02 實戰定案，並納入 2026-12-04 奇聞 10 集 v2 重製與 `/admin/videos` 37 檔上架包完整性規則）
- **適用系列**：《原來如此事務所》（`sothatswhy`）、《奇聞檔案局》（`curio`）
- **沿用基準**：保留 2026-11-14 V2 畫風（劇場級動畫光影 × 厚塗水粉；雙系列頭身比與人物嚴格分家）、2026-11-24 腳本與封面規格（`intro_at: "none"`、0 秒直接進鉤子、`heimao-left` 縮圖、`lint` 0 error / 0 warning、全片零燒錄字幕）。

---

## 一、去 GitHub 化：雲端硬碟單一權威原則（2026-11-25 起強制）

1. **新集 0 GitHub Commit**：
   - 成片經獨立盲審通過後，**定稿腳本、分鏡表、多語翻譯、盲審報告與製作檔一律直接存 Google 雲端硬碟，不再推入 GitHub**。
   - GitHub 僅保留網站與工具程式碼（`apps/`、`tools/video/`、`ops/`）與極小共用設定（`lexicon.json`、`theme.css`）。
2. **單集雲端標準結構**（`G:\我的雲端硬碟\AI\備份\AI劇\<系列>\<分類>\<代碼>\製作檔\<slug>\`）：
   - `腳本定稿/`：`video.json`、`script.md`、`brief.md`、`flow-shot-list.json`、`PLAN-*.md`、`i18n/*.json`、`timeline.json`
   - `review/`：`full-review-result.json`、`opening-review.json`、`audience-review.md`、`master-qa.json`、`qa-master-12frames.jpg`、`qa-thumbnails-9langs.jpg`
   - `flow-clips/`（720p 原片＋1080p30 升頻片＋4 格 QA 表＋`manifest.json`）
   - `stills/`（1376×768 靜態厚塗插畫）
   - `audio_raw/`、`dubs/`（8 語 MiniMax 配音 `.m4a`、逐句原始 WAV、對時 `.srt`、`description.<l>.txt`、`dub-qa-summary.json`）
   - `thumbnails/`（9 語系 `heimao-left` 封面）
   - `import_pkg/`（可直接重送 37 檔上架包的完整交付包）、`metadata.json`、`SHA256SUMS` 與 `SHA256SUMS.extra`（0 差異校驗清單），並同步更新頂層 `<代碼>/` 交付檔（重製時舊版先歸檔至 `_舊版/pre-v2-remake-<YYYYMMDD>/`）。
3. **新規則存放**：規則正本同步存於各系列 `_共用\製作檔\規則與規範\`（不受 `rules-sync` 單向同步覆蓋）與 `_規則與教訓\規則\`。

---

## 二、方案 B 動靜混剪與點數控管

| 項目 | 《原來如此事務所》（`sothatswhy`） | 《奇聞檔案局》（`curio`） |
| :--- | :--- | :--- |
| **目標片長** | 6–8 分鐘（16:9 寬螢幕） | 8–10 分鐘（16:9 寬螢幕） |
| **Flow 動態鏡頭數** | 35–40 支（動態佔比 **≥ 45%**，P02 實測 52.4%） | 40–48 支（動態佔比 **≥ 40%–45%**） |
| **單集 Flow 點數上限** | **≤ 500 點**（P02 實測 468 點、0 重拍） | **≤ 550–600 點** |
| **靜態場景數** | 35–45 張 `1376×768` 厚塗插畫（`beat-motion-v5`） | 55–85 張 `1376×768` 厚塗插畫（`beat-motion-v5`） |
| **下載與升頻規格** | 統一用 `Omni 1.2 Flash`（4s 24fps 12 點/支），**0 額外點數下載 720p 原檔** → `ffmpeg` Lanczos 升 1080p30、`bt709`、`-an` 抽離模型原聲 | 同左 |
| **共用片尾封存** | 1 支無文字紅章片尾（`_shared/stamp-outro-1080p30.mp4`），每集省 12 點 | 封存 2 支無文字檔案章片尾（結案章／未解章），每集省 12 點 |

---

## 三、開拍前「全片」三視角獨立盲審

1. 不再只審前 300 秒：須由三名未參與撰寫的獨立讀者（`newcomer` 新手、`scroller` 速滑族、`stickler` 較真派）審閱**完整 `00:00` 至片尾**腳本與縮圖兌現承諾。
2. 硬性過關條件：三份皆 **≥ 8.5 分**、`would_stay_300: true`、`would_stay_full: true`、`swipe_at: null`、`thumbnail_payoff_ok: true`、`problems: []`，且 `cli.mjs lint --file <local video.json>` 達 **0 error / 0 warning** 才准開拍。

---

## 四、Google Flow 0 點數前置把關與防雷規則

1. **雙專案嚴格隔離**：
   - **有角色專案**：只上傳鎖定角色設定圖與固定場景底圖（原來如此：`chief-canon-v2.png` + `kid-canon-v2.png`；奇聞：`ada-canon-v2.png` + 過世滿 70 年之單集 3.5 頭身歷史角）。
   - **無人科普／歷史空景專案**：**零角色參考圖**，專責物理圖解、雲層微距、古地圖、器物、無人船隻與建築，杜絕角色特徵污染純畫面（兩系列無人鏡佔比皆維持 45%–65%）。
2. **先 0 點數 `Nano Banana 2.1` 生圖 QA，全過才花 12 點生片**：
   - 所有 Flow 首格／尾格與靜態插畫皆先用 `Nano Banana 2.1`（0 點數）出 `16:9`（`1376×768`），逐張確認構圖、五指、角色特徵、科學／時代細節無誤後，才進 `Omni 1.2 Flash` 生片。
3. **16:9 比例靜默重置防雷**：
   - 從 Video 切回 Image 模式時 Flow 常自動重設為 `1:1`（`□`），每次生圖必確認寬銀幕（`▭` / `16:9`），下載後以程式驗 `1376×768`。
4. **安全過濾詞避雷**：
   - **原來如此（小問）**：影片提示詞禁寫 `"8-year-old"`、`"girl"`、`"child"`、`"bare face"`、`"thrusts"`，一律改寫 `"the cute 2D cartoon mascot character in a navy coat with yellow hood"`。
   - **奇聞（H／G／F 軸懸案怪談）**：禁寫血腥、屍體、暴力直擊、武器傷害等詞（連否定句如 `"zero gore or violence"` 亦禁寫，避免觸發字面安全掃描器誤殺），改以懸疑冷暖光影、剪影、物證道具特寫與 `Ada` 驚訝反應呈現；若涉及兒童歷史角色同樣套用中性卡通描述。
5. **0 點數生圖必檢構圖地雷**：
   - 角色不可站立於書桌或陽台護欄頂端（須安全站於欄杆內側或地面）。
   - 嚴禁任何亂碼文字、街道招牌字或刻度數字；所長必露耳無耳筆、小問必無眼鏡、Ada 必維持 3.5 頭身修長比例與暗酒紅細圓框眼鏡；科學細節（如水壺壺嘴透明水蒸氣間隙）與時代道具（無現代穿越物）須 100% 精準。

---

## 五、多鏡位剪輯與留存節奏規則

1. **依故事拍（Unique Story Beats）切鏡**：不依自動拆分的零碎子句反覆切反應鏡，讓每支 4 秒 Flow 完整跑完動作弧線。
2. **長 Flow 鏡（> 7.5 秒）自動多鏡位**：全景原速播完（~4.2s）→ 切 `1.24x` 關鍵動作高潮慢放特寫（~3.6–4.4s）→ 尾格 `beat-motion-v5` 平順收尾，絕不單格死停。
3. **長靜圖自動切段運鏡**：`6.5–9.5s` 切 2 段、`> 9.5s` 切 3 段交替 `beat-motion-v5`（`push-in / pan-right / pull-out / pan-left / tilt-up`）。
4. **章節留存與組裝齊幀紅線（P03+ 與奇聞 Flow 全面適用）**：
   - 單一章節**不可連續出現超過 3 顆靜圖**；DP 挑片排程中強制鎖死的 `MUST` 數量上限設為 `K - 10`（如 `35/45`），保留 ≥ 10 個彈性槽位確保排程恆有解。
   - 單張靜圖時長規劃上限壓在 **≤ 8 秒**。
   - 全面改接**乾淨無廣告干擾片尾 V5**（`mokaair-brand-package-v5-ad-safe`，hash `10416c2f489e1e05b3698f1b7891fa0459953701f7deded2a575e0e59b40cf6b`，`630` 幀 / `21.000s`，零訂閱／按讚 UI 雜訊）；各段組裝必加 `tpad=stop_mode=clone:stop_duration=4,trim=end_frame=<frames>` 確保母片與 8 語音軌誤差 `0` 幀。

---

## 六、配音、CPS 自動巡檢與雙引擎 `-14 LUFS` 混音

1. **聲線配置**：
   - **原來如此**：中文 Gemini `Sulafat`（所長）＋`Leda`（小問）；8 語外語（`en, ja, ko, es, pt, id, vi, th`）走官方 `DUB_MINIMAX_VOICES` 雙聲線（越文小問依 `DUBS.md` 沿用 Gemini `Leda`）。
   - **奇聞檔案局**：單人說書，中文 Gemini `Sulafat`；8 語外語全走 `DUB_MINIMAX_VOICES` 第一聲線（全 8 語純 MiniMax；額度／餘額不足時一律暫停回報站主，**未經授權嚴禁靜默改用 Gemini**）。
   - **跨語系發音正規化（`_shared/dub_normalize.mjs` 強制前置）**：日文全小數轉假名、分數規則先於分鐘、量詞＋`超` 排於 `円`/`倍` 後、難讀日期與漢字先單句試聽確認零誤讀與零句中斷音；印尼文英文同源月份＋年份展開為完整印尼語年份；泰文 `กษัตริย์` 正規化為 `กะสัด`；韓越文保留型號前導零（`DA 001`/`DC01`）。
   - **Ultra 冷卻備援**：主機 Ultra 槽位冷卻中，經站主授權可改走網站 `SITE` 金鑰完成中文合成，不阻塞產線。
2. **逐句 CPS 異常自動巡檢（必跑）**：
   - 全片合成後自動掃描每句字速，凡 `cps < 3.5` 或 `cps > 7.0` 必抽聽音檔，即時攔截雙重朗讀或截斷（P02 成功攔截並修剪 `p088`）。
3. **多語對時與雙引擎響度驗收**：
   - 短鏡（`< 1.8s`）於翻譯工作表強制壓縮字元上限。
   - 全音軌（含 8 語 `.m4a`）採 `sothatswhy/curio` 背景配樂（`-23 dB` 側鏈壓低）＋蓋章音效 → 雙階段線性 `loudnorm`（目標 `I=-14, TP=-1.5` 預留 AAC 編碼裕度），**同時通過 `loudnorm` 與 `ebur128` 雙驗證**（`-14.0 ± 1.0 LUFS`、`TP ≤ -0.8 dBTP`、音畫時長差 `< 0.1s`）。

---

## 七、零燒錄文字、`heimao-left` 字體鎖定與驗收上架

1. **全片零燒錄文字**：影片、圖解、蓋章片尾皆無燒錄文字，9 語系共用同一支 1080p 影像母帶；外掛 `.srt` 超過 22–24 字之長句補手動換行。
2. **9 語 `heimao-left` 封面字體鎖定與邊界安全區**：使用 `templates.mjs` 渲染封面時，將 `https://video.local/...` 改指本機 `@fontsource-variable/noto-sans-*`（TC/JP/KR/Thai）與 `theme.css`，左側文字區限縮在 `left: 40px; max-width: 480px; sub font-size: 32px` 內（確保副標尾端與右側角色髮絲／肩膀留有清晰留白，西語大數避寫歧義 `B`），輸出 3×3 九語總覽圖逐張肉眼驗收。
   - **奇聞專屬封面規定**：左上第一行（九語皆然）必點名具體人物／事件／品牌／器物（禁代名詞），左下放 3.5 頭身 `Ada` 誇張反應，右半幅放去文字特徵物／紋章／禁制章 `✕`。
3. **YouTube 硬上限檢查（標題與說明欄）**：
   - 全 9 語標題必驗 **`<= 100` 字元**；全形豎線 `｜` 僅留 `zh-TW`/`ja`，其餘 7 語統一 ASCII ` | `。
   - 全 9 語說明欄（`zh-TW` 與 8 語 `description.<lang>.txt`）必以 **UTF-8 bytes** 檢核 **`<= 4,850` bytes**（含標題 `<= 4,900` B，嚴守 YouTube / `import.mjs` 5,000 bytes 硬上限）；超長時優先縮短來源標題並刪減中段次要來源，保留開頭與結尾高潮核心來源。
4. **成片獨立 6 維盲審（含 WAV 實聽）→ 零缺口雲端備份 → 完整 37 檔後台上架**：
   - 未參與製作之獨立代理進行 6 維度盲審（畫面/主片、9 語縮圖、中文主音軌與片尾 V5 轉場實聽、**全 8 語高風險數字/日期 WAV 直接實聽**、9 語字幕、Metadata/標題/說明欄 bytes 上限），須 **平均 ≥ 9.0/10、0 Blocker** 才封版。
   - 先完成 Google 雲端硬碟雙層零缺口備份（`製作檔/<slug>/` 含 `SHA256SUMS`＋`SHA256SUMS.extra` 0 差異，以及頂層 `<CODE>/` 交付檔＋舊版移入 `_舊版/`），再推上 `/admin/videos`。
   - **37 檔完整上架包硬門檻**：推完 `importPublish` 後必補齊為完整 **37 檔上架包**（`final.mp4` + 9 縮圖 + 9 說明欄 `.txt` + 9 字幕 `.srt` + 8 配音 `.m4a` + 含 `thumbnails`/`descriptions` 鍵的 `metadata.json`）並核定，**推完必實測 VPS 磁碟 `diskMissing === 0`**。若屬重製曾綁定舊 YouTube ID 之舊集，須先解除舊綁定或確認未被 VPS 清道夫刪檔。
   - **本機清理紅線**：僅在 **(1) 雲端清單 0 缺檔、(2) DriveFS `active_uploads: 0`、(3) `/admin/videos` 37 檔 `diskMissing === 0`** 三重確認後，始可刪除單集本機暫存，絕不動 `_shared`／`_templates`／`_branding`。
