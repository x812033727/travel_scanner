# Admin Google Drive page

`/zh-TW/admin/drive` shows what lives on Google Drive beyond one video, read only:

| Tab | What | From |
| --- | --- | --- |
| Backups | videos backed up, unfinished and overdue; Drive space; the newest nightly database dump under `AI/備份/主機/資料庫/nightly/` (late after 36 hours); how many finished scripts Drive holds; then the videos' own backup card (`app/video_backup`, moved here from the videos settings tab) | site tables + worker |
| Rules | every file under `AI/備份/AI劇/_規則/` (without `_history/`) with size, last change and a Drive link, and the newest 40 entries of `_規則/CHANGELOG.md` | worker |
| Index sheets | the spreadsheets in `AI/備份/_總表` with links | worker |

The dashboard's Drive card reads `GET /summary` (videos not backed up, space left, the nightly
dump, when Drive was last read).

The API never reads Drive. The host's video worker reads it with rclone after its backup and the
scripts listing (`tools/video/drive-admin/sync.mjs`, at most once an hour unless the owner presses
"read Drive again") and reports through `apps/web/app/api/video/drive/sync` with its video tool
token:

| Route (under `/api/v1/admin/drive`) | Who | What |
| --- | --- | --- |
| `GET ""` | `content.read` | the whole page |
| `GET /summary` | `content.read` | the dashboard card |
| `POST /sync` | `content.manage` | ask the worker to read Drive on its next round |
| `GET /sync/worker` | video tool token | whether the owner asked, and when Drive was last read |
| `POST /sync/worker` | video tool token | one round: the sections it read, the ones it could not, or the error |

One row holds the last reading (`drive_overview`, migration `0154_drive_overview`). A round that
could not read a section (`status: partial`) keeps that section's older reading and names the
problem on the page; a failed round keeps everything and shows the error. The change log is the
last 20 kB of the file, parsed by `admin_service.changelog_entries` (the line form
`npm run vdrive -- push-rule` writes; a line in another form is shown as it is).

Worker settings (optional): `VIDEO_DRIVE_OVERVIEW_MINUTES` (default 60) and the pool sync's
`VIDEO_POOL_DRIVE_ROOT` (default `AI劇`). By hand on the host:
`node tools/video/drive-admin/sync.mjs --dry-run`.

Not here yet: the per-task workspaces under `AI/工作區`. The worker's rclone remote is confined to
`AI/備份`, and reading the workspaces needs the `aiworkspace` remote the owner has to connect
(`tasks/open/2026-12-11-aiworkspace-remote-on-vps-and-cloud.md`).
