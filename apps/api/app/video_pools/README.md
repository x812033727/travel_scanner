# Admin topic pools

`GET /api/v1/admin/video-pools` and its `/{series}/themes`, `/{series}/themes/{id}` and
`/{series}/expansions` and `/{series}/episodes` children require `content.read`. The video admin
opens them through `/zh-TW/admin/videos?tab=pools`. Viewing changes nothing: themes are editorial
candidates (`EDITORIAL_THEMES_NOT_SCRIPTS`), not approved scripts or production requests.

## Where the data comes from: Google Drive (since 2026-12)

Since Route B (2026-11-25) the pools are grown in local sessions and uploaded to Google Drive, each
with its admin bundle in the series' `題庫-<系列>-latest` folder (`admin-bundle/pools.json` for
奇聞檔案局, `pools.json` for 原來如此事務所). The video worker reads them with rclone every round
(`tools/video/pool-admin/sync.mjs`, about every 10 minutes) and, when a file's md5 changed or the
owner pressed 「立即從雲端同步」, sends that series to the API:

| Route | Who | What |
| --- | --- | --- |
| `GET /admin/video-pools/drive-sync` | `content.read` | where the shown pools came from, last sync and check, last error |
| `POST /admin/video-pools/drive-sync` | `content.manage` | ask the worker to read Drive again on its next round |
| `GET /admin/video-pools/drive-sync/worker` | video tool token | the per-series fingerprints held, and whether a sync was asked for |
| `POST /admin/video-pools/drive-sync/worker/{series}` | video tool token | one series (gzip JSON in base64), validated and swapped into the bundle |
| `POST /admin/video-pools/drive-sync/worker` | video tool token | the end of the round: `updated`, `unchanged` or `failed` with the reason |

The worker reaches the tool routes through `apps/web/app/api/video/pools/sync`. The bundle is kept
gzip-compressed in the single `video_pool_sync` row (migration 0151) and parsed once per process per
version. One series per request keeps each upload far under the API's 5 MiB body limit.

Until the first report arrives, the API serves the image's `data/pools.json`, the bundle last
generated from the repo pools on 2026-11-24. The pools themselves left the repository on 2026-12-06:
Google Drive is the only copy, and `docs/videos/history-curiosity/pool` and
`docs/videos/so-thats-why/pool` are gitignored local working copies (curio: unpack the newest
`curio-pool-full-*.tar.gz`; so-thats-why: copy the folder). With both in place:

```sh
node tools/video/pool-admin/bundle.mjs build
node tools/video/pool-admin/bundle.mjs check
node --test tools/video/pool-admin/bundle.test.mjs
```

Either pool's `cli.mjs build` rewrites the bundle as well. The tests that compare the bundle with
the pools skip where the pools are not checked out (CI). Deployment ships
it through the API Dockerfile `COPY . .`. A missing or invalid bundle returns
`503 video_pools_unavailable` without a partial or stale answer.

`status` filters themes: `producible` (long and passed the material review and the 6.5
audience bar), `reserve` (long but held back), `short`, or `all`. `category`, `min_score`
and `q` (id, title or core question) narrow it further; `sort` is `rank` (audience rank,
unscored last) or `id`; `page_size` is at most 100.

`/{series}/episodes` lists the produced episodes (from `docs/videos/explainer-series/catalog.json`,
joined to the pool topics they came from) with their live upload state: it looks each episode's
slugs up in `video_projects` and prefers the site's `youtube_video_id` (ignoring dropped
projects), falling back to the catalog's recorded id. `status` is `published` (has a YouTube id,
the default), `unpublished` or `all`; `q` matches titles, episode codes, slugs and topic IDs.
Besides the Drive bundle, this is the only pool endpoint that reads the database. Regenerating the episode catalog
(`docs/videos/ai-drama-drive/catalog.py`) changes the bundle too: run `bundle.mjs build` after it.
