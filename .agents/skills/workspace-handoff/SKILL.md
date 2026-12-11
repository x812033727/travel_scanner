---
name: workspace-handoff
description: 跨環境、跨 AI 接手工作：每件沒做完的工作在 Google 雲端硬碟 AI/工作區 底下有自己的任務資料夾（任務.md、進度.md、持有.json、git 膠囊 code/、工作檔 檔案/ 與 SHA-256 清單），本機、VPS、雲端 session 與 Claude、Codex、Gemini 的任何對話都用 npm run ws 的 list、start、save、take、release、done 接手。開工前、額度快用完、要換機器或換 AI、接別人停下的工作、或站主說「交給 VPS／雲端／另一個 AI」時，先讀這個 skill。Hand work between the PC, the VPS, cloud sessions and Claude, Codex or Gemini through per-task Google Drive folders.
metadata:
  short-description: 雲端工作區：存檔、放手、接手
---

# 雲端工作區接手（workspace-handoff）

每件還沒做完的工作，在雲端硬碟 `AI/工作區/<id>/` 有一個資料夾。雲端是交接點，不是工作目錄：
實際工作在本機或 VPS 磁碟（工具預設的本機工作資料夾，`WORKSPACE_LOCAL_ROOT` 可改；git 工作在 worktree），
每完成一段就存回雲端。工具是 `tools/workspace-sync.mjs`（`npm run ws`）。

## 開工

```bash
npm run ws -- list                       # 有哪些任務、誰拿著、最後一筆進度（同時重寫 _索引.md）
npm run ws -- take <id>                  # 接手：拉 code/ 套到分支、拉 檔案/ 逐檔驗 SHA、印 任務.md 與最近進度
npm run ws -- start <id> --title "..." [--files <既有資料夾>] [--code|--no-code]   # 新工作
```

- `<id>`：有 `tasks/open` 的票就用票 id；沒有就用 `<slug>-<YYYYMMDD>`，可以用中文。
- `--code`：存檔時一併打包目前分支的未提交變更（在 main 以外的分支上開任務時預設開）。
  影片、文章、研究這類不在 git 的工作用 `--no-code`，只同步 `檔案/`。
- `--files`：這台機器上的工作檔資料夾；工具會記在本機工作資料夾的 `.links.json`，之後同一台不用再給。
- 接手後先讀印出來的「最近進度」最後一行，它就是上一個對話留下的「做到哪、下一步」。

## 做的時候

```bash
npm run ws -- save <id> --note "做到哪、下一步"
```

每完成一段就存。note 只寫兩件事：已經完成什麼（有檔名或數字更好）、下一步要做什麼。
下一個對話沒有這段對話的記憶，只看得到這行。存檔也是心跳：持有者心跳 3 小時內，別人 `take` 會被擋。

## 停下或交出去

```bash
npm run ws -- release <id> --note "停在哪、下一步、注意事項"   # 存檔並放手
npm run ws -- done <id>                                     # 整件做完：移到 _完成/
```

額度快用完、要換環境、要交給另一個 AI：一定 `release`。沒來得及 release 就斷掉的，
心跳超過 3 小時別人可以直接 `take`；更早要接，確認對方真的停了再用 `take <id> --force`（進度會記「take --force」）。

## 規矩

1. 不要直接在 `G:\我的雲端硬碟\AI\工作區` 裡改檔，也不要把 `.git`、`node_modules`、`.venv` 放進去。
2. 金鑰、`.env`、token 檔不會上傳（`classifyPath` 排除），也不要手動放進 `檔案/`。
3. `檔案清單.json` 是每次存檔的 SHA-256；接手時不符就拒絕，不要手動改清單繞過，請上一位重新 `save`。
4. 已定稿的影片照舊用 `npm run vdrive -- push-episode` 放 `AI/備份/AI劇/`；工作區只放進行中的。
5. `持有.json` 是提醒，不是鎖（雲端硬碟沒有原子鎖）：兩個環境不要同時 `save` 同一個任務。

## 各環境怎麼連到雲端

| 環境 | 目標 | 設定 |
| --- | --- | --- |
| 站主 PC | `G:/我的雲端硬碟/AI/工作區`（雲端硬碟桌面版掛載） | 不用設定 |
| VPS、雲端 session | rclone remote `aiworkspace:` | `root_folder_id` 是 `AI/工作區` 的資料夾 ID，範例在 `ops/video/rclone-videos.conf.example` |
| 其他 | `WORKSPACE_DRIVE_TARGET` 指定路徑或 remote | `--dest` 也可以 |

第一次在 VPS 或雲端環境設定 `aiworkspace`：照 `.agents/skills/workspace-handoff/references/setup.md` 做（站主電腦授權一次、VPS 放設定檔、雲端環境加六個環境變數）。
不要用 `videobackup:工作區`：`videobackup` 被鎖在 `AI/備份`，那是另一個資料夾。
`WORKSPACE_AGENT`、`WORKSPACE_ENV` 可以覆寫自動判斷的 AI 與環境名稱，`npm run ws -- status` 看判斷結果。

## Windows 上的坑

Node 24 在 Windows 上，`fs.cpSync` 從中文資料夾複製會讓整個程序直接死掉（沒有例外，exit 127），
`fs.rmSync` 在中文路徑下會靜靜地什麼都不刪。工具裡一律用 `copyTree`／`removeTree`，改工具時別換回去。
