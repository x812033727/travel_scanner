---
id: 2026-12-11-tai-nainai-next-production
title: 恁祖媽今年18：照雲端定稿重產第9-60集 shots-en/video.json，第1-8集精修重拍與第9集換聲試做
status: in-progress
priority: P2
area: docs
owner: claude-opus-5-5
claimed_at: 2026-12-11T11:22:58Z
created_at: 2026-12-11T11:15:38Z
completed_at:
branch:
depends_on: []
scope:
  - docs/videos/series-plans/top40-2025-2026/2025-01-tai-nainai/production/next-production
---

# 恁祖媽今年18：照雲端定稿重產第9-60集 shots-en/video.json，第1-8集精修重拍與第9集換聲試做

## Why

第 9–60 集劇本 2026-12-11 改稿並經四輪獨立複審，52 集全部 ≥95 分且 0 A，定稿在雲端 `AI劇/恁祖媽今年18/第0NN集/腳本定稿/`。repo 與雲端舊的 `shots-en.json`／`video.json` 都是改稿前的版本，照舊檔開拍會拍錯。第 1–8 集站主已決定精修重拍（RULES 第十節），第 9 集要先試換聲再決定全季。

## Definition of done

- [ ] 第 9–60 集照雲端定稿重產 `shots-en.json`／`video.json`（e060 `speaker_overrides` 為 `"c56": "guchenglin"`），存雲端各集 `製作檔/`，0 GitHub commit。
- [ ] 新道具圖 `prop-banzhang-zhao-t1`（一條粗麻花辮照片）、`shengtong-dingceng` 素面舊木板牆、`anyangyuan-bingfang` 不帶床角度、`gaozhong-cesuo` 拿掉鏡子，照雲端 `cast.json` 重畫。
- [ ] 第 1–8 集精修重拍清單（RULES 第十節 + 第 8 集 c28 小滿姿勢接第 9 集 c02）先報價，60 CU 內，站主核可後拍。
- [ ] 第 9 集換聲試做，交站主決定全季。

## Steps

- [ ] `npm run vdrive -- pull-rules shorts`，讀 `_規則/短劇與漫劇/恁祖媽今年18/` 的 RULES、REVIEW、s1-bible、cast.json、pronunciation.json。
- [ ] 下載各集 `腳本定稿/script.md`，用 `parse_script.py` 產生台詞、再產 shots-en。
- [ ] 錄音後量心裡話長度（零餘裕的句子列在各集 review 與 `_共用/製作檔/script-revise-20261211/notes/fix3-monologue.md`、`fix4-final.md`）。

## How to verify

各集 `製作檔/` 有新 `shots-en.json`、`video.json`，與 `腳本定稿/script.md` 鏡號一致；rclone check 0 差異。

## Notes

- 改稿全過程（notes、四輪報告）在雲端 `_共用/製作檔/script-revise-20261211/` 與 `script-rereview-20261211/`。
- 已接受超長的集數以雲端 bible〈片長〉表為準；e041 c12、c19 為備刪鏡。
- `tools/video/cli.mjs lint` 在雲端 session 缺 node 依賴（pinyin-pro），要在有 node_modules 的環境跑。
