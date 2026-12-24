# Admin episode scripts from Google Drive

`/zh-TW/admin/videos?tab=scripts` lists the episode folders on Google Drive
(`AI/備份/AI劇/<series>/<category>/<code>/製作檔/<slug>/`, delivered by
`npm run vdrive -- push-episode`): which parts each one holds (final script, review, dubs,
thumbnails, clips, stills, import package), the state of the video of the same slug on the site,
a link to the Drive folder, and the text of `腳本定稿/*.md` and `review/*.md`.

The API never reads Drive. The host's video worker lists it with rclone after its backup
(`tools/video/script-admin/sync.mjs`, at most once an hour unless the owner presses "read Drive
again") and reports through `apps/web/app/api/video/scripts/sync` with its video tool token:

| Route (under `/api/v1/admin/video-scripts`) | Who | What |
| --- | --- | --- |
| `GET ""` `?series=&category=&q=&page=` | `content.read` | one page, newest change first, with the sync line and the series and category counts |
| `GET /document?path=&name=` | `content.read` | one text of an episode |
| `GET /drive-sync`, `POST /drive-sync` | `content.read`, `content.manage` | the sync line; ask the worker to list Drive on its next round |
| `GET /drive-sync/worker` | video tool token | every held folder's fingerprint, and whether the owner asked |
| `POST /drive-sync/worker/episode` | video tool token | one episode folder, replacing its row |
| `POST /drive-sync/worker` | video tool token | the round's end: listed series, folders gone from Drive, or the error |

Rows live in `video_script_episodes` (one a folder; texts gzip, read only when opened) and
`video_script_sync` (one row), migration `0153_video_script_sync`. A folder is sent again only
when the worker's fingerprint of its files (size and md5) changes, 40 folders a round.

Worker settings (all optional): `VIDEO_SCRIPT_DRIVE_SERIES` (comma-separated series folders;
default `原來如此事務所,奇聞檔案局,Shorts`), `VIDEO_SCRIPT_SYNC_MINUTES` (default 60), and the pool
sync's `VIDEO_POOL_DRIVE_ROOT` (default `AI劇`). By hand on the host:
`node tools/video/script-admin/sync.mjs --dry-run`.

The scripts packaged in the image (`app/video_dramas`, old AI dramas, frozen on 2026-11-25) stay
on the same tab, folded, until `2026-12-24-prune-what-the-retired-admin-videos` removes them.
