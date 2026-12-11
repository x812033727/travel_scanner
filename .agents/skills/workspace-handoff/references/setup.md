# 讓 VPS 與雲端 session 連到 AI/工作區

站主電腦用 `G:\我的雲端硬碟\AI\工作區`，不用設定。VPS 和雲端 session 沒有 G:，要一個 rclone remote
`aiworkspace`，用 `root_folder_id` 鎖在 `AI/工作區`。它跟影片備份的 `videobackup`（鎖在 `AI/備份`）
是兩個 remote、兩份設定，互不影響。

- `AI/工作區` 的資料夾 ID：`1lCZqBg6JLKGM8y42-kt8uAl9cq4FrzqO`（2026-12-11 建立；不是機密）。
  重建資料夾的話，在 drive.google.com 打開它，網址最後一段就是新的 ID。
- 用戶端 ID 與密鑰：沿用影片備份那組「電腦版應用程式」用戶端（專案 `mokaair-studio-sync`，
  見 `docs/videos/BACKUP.md` §主機設定 第 1 步）。不要用 YouTube 那組網頁用戶端。
- 密鑰和 token 不要貼進任何 AI 對話，也不要在 Claude app 的 Terminal 面板裡跑第 1 步（代理讀得到畫面），
  開一個獨立的 PowerShell 視窗。

## 1. 在站主電腦上授權（一次）

```powershell
rclone config create aiworkspace drive client_id=<用戶端 ID> client_secret=<用戶端密鑰> scope=drive root_folder_id=1lCZqBg6JLKGM8y42-kt8uAl9cq4FrzqO --config "$env:USERPROFILE\rclone-workspace.conf"
```

會開瀏覽器：用放 `AI` 資料夾的帳號登入，「尚未驗證」按「進階」→「前往」，勾雲端硬碟，看到 Success!。
問 Shared Drive 按 Enter。確認範圍是對的：

```powershell
rclone lsf aiworkspace: --config "$env:USERPROFILE\rclone-workspace.conf"
```

只該看到 `_START-HERE.md`、`_索引.md` 和任務資料夾。看到雲端硬碟最上層的資料夾，就是 ID 填錯了。

## 2. VPS

把檔案傳上去（`pscp -P 7788 "$env:USERPROFILE\rclone-workspace.conf" root@<主機>:/root/rclone-workspace.conf`），
再以 root 執行：

```bash
command -v rclone || curl -fsSL https://rclone.org/install.sh | bash
command -v node && node --version          # 要 Node 20 以上；ws 在 repo 裡用 node 跑
umask 077
mkdir -p /root/.config/rclone
# 已經有 /root/.config/rclone/rclone.conf 的話用 >> 接在後面，不要覆蓋
cat /root/rclone-workspace.conf >> /root/.config/rclone/rclone.conf
chmod 0600 /root/.config/rclone/rclone.conf
shred -u /root/rclone-workspace.conf
rclone lsf aiworkspace:
cd /root/travel_scanner && git pull --ff-only && npm run ws -- status && npm run ws -- list
```

`status` 的 `driveTarget` 要是 `aiworkspace:`、`env` 要是 `VPS`。主機上的 AI 帳號（`claude-a`、`codex-a`、`agy-a`…）
若不是用 root 跑，給它們設 `RCLONE_CONFIG=/root/.config/rclone/rclone.conf` 也讀不到（權限 0600）；
那就把同一段設定放進那個使用者自己的 `~/.config/rclone/rclone.conf`，權限一樣 0600。
這個檔不放進 `/etc/travel-scanner/rclone-videos/`：那裡會掛進 video-worker 容器。

傳完、確認過，刪掉電腦上的 `rclone-workspace.conf`。

## 3. Claude Code 雲端 session（與 Codex 雲端）

雲端環境的「環境變數」加下面六個（值從第 1 步的檔案抄；`TOKEN` 是 `token = ` 後面整行 JSON）：

```
RCLONE_CONFIG_AIWORKSPACE_TYPE=drive
RCLONE_CONFIG_AIWORKSPACE_SCOPE=drive
RCLONE_CONFIG_AIWORKSPACE_CLIENT_ID=<用戶端 ID>
RCLONE_CONFIG_AIWORKSPACE_CLIENT_SECRET=<用戶端密鑰>
RCLONE_CONFIG_AIWORKSPACE_ROOT_FOLDER_ID=1lCZqBg6JLKGM8y42-kt8uAl9cq4FrzqO
RCLONE_CONFIG_AIWORKSPACE_TOKEN=<token JSON>
```

設定腳本（setup script）加一行裝 rclone：

```bash
command -v rclone || curl -fsSL https://rclone.org/install.sh | sudo bash
```

開一個新 session 跑 `npm run ws -- status`（`env` 要是 `雲端`）和 `npm run ws -- list`。

## 出問題時

| 看到 | 原因 |
| --- | --- |
| `didn't find section in config file ("aiworkspace")` | 這台沒有設定，或雲端環境變數名稱打錯（要全大寫） |
| `lsf` 列出雲端硬碟最上層 | `root_folder_id` 填錯 |
| `invalid_grant` | token 失效：同意畫面還在「測試」（7 天失效），或站主撤銷了授權；重做第 1 步，再更新 VPS 與雲端的 token |
| `status` 的 `driveTarget` 是 G: 路徑 | 在站主電腦上，本來就該這樣 |
