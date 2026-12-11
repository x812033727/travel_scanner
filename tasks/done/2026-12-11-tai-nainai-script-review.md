---
id: 2026-12-11-tai-nainai-script-review
title: 恁祖媽今年18 第1-60集劇本評分審稿（100分制、A/B/C）
status: done
priority: P1
area: docs
owner: claude-opus-5-5
claimed_at: 2026-12-11T07:48:44Z
created_at: 2026-12-11T07:48:38Z
completed_at: 2026-12-11T11:15:35Z
branch:
depends_on: []
scope:
  - docs/videos/series-plans/top40-2025-2026/2025-01-tai-nainai/production/script-review
---

# 恁祖媽今年18 第1-60集劇本評分審稿（100分制、A/B/C）

## Why

站主 2026-12-11「好 1-60都審」。11-12 的審稿只審拍法（鏡位、連戲、廣告安全），沒有人替劇情與台詞打分；種田 11-12 後的新規則也沒套進第 9–60 集。第 9–60 集的 `shots-en.json` 本來就要照新稿重產，先審完再產。

## Definition of done

- [x] 第 1–60 集每集一份評分報告（100 分九項、A/B/C、第 1–8 集多標「已拍」欄），加每段彙整，傳到雲端 `AI劇/恁祖媽今年18/_共用/製作檔/script-review-20261211/`（rclone check 0 差異）。
- [x] 全季總表與要站主決定的事交站主；站主同意後改稿（同票完成，見 Notes）。

## Steps

- [x] 交辦與評分尺 `work/video-episodes/tai-nainai-script-review/BRIEF.md`（gitignored；隨報告傳雲端）。
- [x] 試審第 1–4 集、第 9–12 集，校準尺度（81–90 分，八集都 FAIL；校準寫在 BRIEF〈校準〉）。
- [x] 其餘各段獨立審稿（每段四集，看前後集接點）。
- [x] 彙整（`SUMMARY.md`）、傳雲端（78 檔，rclone check 0 差異）、交站主。
- [x] 站主 2026-12-11 回覆 11 項（見雲端 RULES 第十節）。
- [x] 第 9–60 集改稿＋四輪獨立複審（站主 2026-12-11「好」；改稿與報告都在雲端，0 GitHub commit）。

## How to verify

`rclone check work/video-episodes/tai-nainai-script-review "videobackup:AI劇/恁祖媽今年18/_共用/製作檔/script-review-20261211"` 0 差異；60 份 `reports/eNNN.md` 都有總分與結論。

## Notes

- 試審發現：第 11 集開場第四鏡在 10.0 秒才開始（A）；第 2 集阿凱碰她（已知 A）；第 3 集「三十個抽屜」爽點被 11-08 審稿改掉了；長明燈底款第一季提不提，bible 自相矛盾（待站主）；第 9–12 集 `video.json` 是舊版。
- 2026-12-11 結果：60 集平均 91.0（78–96），只有第 22、59 集及格；A 集中在已拍第 1–8 集與開場秒數、字入鏡。共通問題：讀音全缺、跨集重複、手與小道具鏡、男人近身、群戲轉頭。總表在雲端 `AI劇/恁祖媽今年18/_共用/製作檔/script-review-20261211/SUMMARY.md`。
- 審稿全程唯讀；報告不進 repo（Route B）。scope 只是佔位，這張票不改 repo 檔。
- 2026-12-11 改稿結果：第 9–60 集 13 段改稿→統整（bible/cast 副本、跨段銜接、233 處鏡號引用加括號）→複審（平均 96.6）→第二輪（97.3）→第三輪＋心裡話長度→驗收→最後修改與全季掃寫字／輪椅站起→最後複查，52 集全部 ≥95 且 0 A。
- 定稿：雲端 `AI劇/恁祖媽今年18/第0NN集/腳本定稿/script.md`＋`review/1-初審…5-最後複查.md`（52 集，rclone check 0 差異）；工作檔 `_共用/製作檔/script-revise-20261211/`、`script-rereview-20261211/`。
- 設定正本推上雲端 `_規則/短劇與漫劇/恁祖媽今年18/`：`s1-bible-e001-e060.md`（af51c591efda）、`cast.json`（7c550ffc4140）、`pronunciation.json`（d3d5f6b3cfbe，舊版進 _history）。repo 的 docs/videos 舊版不再更新。
- 主控裁定（寫進 bible〈2026-12-11 改稿統整補定的事〉）：寫字動作一律不拍；輪椅戲蹲下站起不拍；未成年女學生不蹲；心裡話每字 0.5 秒、不壓下一句、不延進下一場；同角色相鄰兩句不混用原聲與錄音（心裡話、童謠、電話影片聲例外）。
- 後續（另一張票）：第 9–60 集照雲端定稿重產 shots-en.json／video.json；第 1–8 集精修重拍（60 CU 內，先報價）；第 9 集換聲試做。
