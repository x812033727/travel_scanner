---
id: 2026-12-11-tai-nainai-script-review
title: 恁祖媽今年18 第1-60集劇本評分審稿（100分制、A/B/C）
status: in-progress
priority: P1
area: docs
owner: claude-opus-5-5
claimed_at: 2026-12-11T07:48:44Z
created_at: 2026-12-11T07:48:38Z
completed_at:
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
- [ ] 全季總表與要站主決定的事交站主；站主同意後另開改稿票。

## Steps

- [x] 交辦與評分尺 `work/video-episodes/tai-nainai-script-review/BRIEF.md`（gitignored；隨報告傳雲端）。
- [x] 試審第 1–4 集、第 9–12 集，校準尺度（81–90 分，八集都 FAIL；校準寫在 BRIEF〈校準〉）。
- [x] 其餘各段獨立審稿（每段四集，看前後集接點）。
- [x] 彙整（`SUMMARY.md`）、傳雲端（78 檔，rclone check 0 差異）、交站主。
- [x] 站主 2026-12-11 回覆 11 項（見雲端 RULES 第十節）。
- [ ] 開改稿票（全季讀音表、重複、高風險鏡、字入鏡升 A 的鏡）。

## How to verify

`rclone check work/video-episodes/tai-nainai-script-review "videobackup:AI劇/恁祖媽今年18/_共用/製作檔/script-review-20261211"` 0 差異；60 份 `reports/eNNN.md` 都有總分與結論。

## Notes

- 試審發現：第 11 集開場第四鏡在 10.0 秒才開始（A）；第 2 集阿凱碰她（已知 A）；第 3 集「三十個抽屜」爽點被 11-08 審稿改掉了；長明燈底款第一季提不提，bible 自相矛盾（待站主）；第 9–12 集 `video.json` 是舊版。
- 2026-12-11 結果：60 集平均 91.0（78–96），只有第 22、59 集及格；A 集中在已拍第 1–8 集與開場秒數、字入鏡。共通問題：讀音全缺、跨集重複、手與小道具鏡、男人近身、群戲轉頭。總表在雲端 `AI劇/恁祖媽今年18/_共用/製作檔/script-review-20261211/SUMMARY.md`。
- 審稿全程唯讀；報告不進 repo（Route B）。scope 只是佔位，這張票不改 repo 檔。
