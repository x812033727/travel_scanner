---
id: 2026-12-11-tai-nainai-review-rules
title: 恁祖媽今年18 補評分終審流程與種田規則教訓
status: in-progress
priority: P1
area: docs
owner: claude-opus-5-5
claimed_at: 2026-12-11T07:48:44Z
created_at: 2026-12-11T07:48:39Z
completed_at:
branch:
depends_on: []
scope:
  - docs/videos/series-plans/top40-2025-2026/2025-01-tai-nainai/production/RULES.md
  - docs/videos/series-plans/top40-2025-2026/2025-01-tai-nainai/production/REVIEW.md
  - docs/videos/lessons/tai-nainai.md
---

# 恁祖媽今年18 補評分終審流程與種田規則教訓

## Why

站主 2026-12-11：祖媽「應該要跟種田一樣要評分跟最後優化與審核」，並要補種田有、祖媽沒有的規則與教訓。種田真人版的終審（100 分、95+ 且 0 項 A、A/B/C）只寫在雲端各集 REPORT 裡；祖媽 RULES/REVIEW 停在 11-12，第 6–8 集教訓沒進雲端教訓檔。

## Definition of done

- [x] `production/RULES.md` 第九節（評分、最後優化、終審）與第八節列出要站主決定的七項。
- [x] `production/REVIEW.md` 第〇節（已定案不再挑）、第三／五／六節補第 6–8 集教訓、第九節終審評分門檻；第八節剪接表位置更新。
- [x] 雲端 `_規則/短劇與漫劇/tai-nainai-lessons.md` 補第 6–8 集與種田對齊的教訓（push-rule，舊版在 `_history/20261211T075155Z-…`）。
- [x] 站主 2026-12-11 回覆（全部照建議、第 1–8 集必要＋爽點鏡都重拍）；**祖媽 RULES、REVIEW 改以雲端為正本**：`_規則/短劇與漫劇/恁祖媽今年18/RULES.md`、`REVIEW.md`（新檔，第十節是這次的決定），舊的雲端副本改成指標。站主：「現在都存雲端了不存PR」，所以 repo 的 RULES／REVIEW 不再更新、這個分支不開 PR。

## Steps

- [x] 比對種田雲端 RULES、REVIEW、真人版教訓、R5 終審報告與祖媽各檔（獨立代理，唯讀）。
- [x] 寫 RULES、REVIEW、雲端教訓。
- [x] 等站主七項決定。

## How to verify

讀 RULES 第八、九節與 REVIEW 第〇、九節；`npm run vdrive -- pull-rules shorts` 後看 `tai-nainai-lessons.md` 開頭兩節。

## Notes

- 種田的「95 分、A/B/C」本身也只在 REPORT 裡，種田自己的 REVIEW 沒寫成條文；建議另開票補成兩部共用（`docs/videos/drama/REVIEW.md`）。
- 矛盾待站主選：換聲、合輯、推近遮錯、送後台暫停、精修重拍額度、相鄰句響度門檻、人群聲與標題格式。
