---
id: 2026-12-05-rules-and-lessons-drive-only
title: Rules and lessons Drive-only
status: done
priority: P1
area: tools
owner: claude-opus-5-5
claimed_at: 2026-12-05T16:55:34Z
created_at: 2026-12-05T16:43:07Z
completed_at: 2026-12-06T06:57:44Z
branch: claude/rules-lessons-drive-only
depends_on: []
scope:
  - docs/videos/explainer-series/FLOW-PRODUCTION-RULES.md
  - docs/videos/explainer-series/README.md
  - docs/videos/history-curiosity/CURIO-FLOW-CHECKLIST.md
  - docs/videos/history-curiosity/README.md
  - docs/videos/history-curiosity/look.md
  - docs/videos/lessons
  - docs/videos/so-thats-why/CURRENT.md
  - docs/videos/so-thats-why/look.md
  - docs/videos/so-thats-why/thumbnails.md
  - docs/videos/so-thats-why/series-sheets/README.md
  - docs/videos/so-thats-why/dialogue-pilot-20261103/README.md
  - docs/videos/rules-sync
  - tools/video-drive-boundary.test.mjs
  - tools/video/core/paths.mjs
  - tools/video/core/paths.test.mjs
  - ops/video/sync-docs.mjs
  - ops/video/sync-docs.test.mjs
  - ops/backup/offsite.py
  - ops/backup/README.md
  - docs/videos/shorts-drama/README.md
  - docs/videos/shorts-drama/series/_template.md
  - .github/BRANCH_PROTECTION.md
---

# Rules and lessons Drive-only

## Why

Since Route B (2026-11-25) Google Drive `AI/備份/AI劇/_規則/` is the only source of video rules,
lessons and the pronunciation lexicon, but the repo kept full copies. PR #2248 (2026-12-04) edited
only the repo copies, so Drive and repo drifted; `docs/videos/rules-sync/` still pushed repo -> Drive
hourly from a host root cron; `lexiconFile` read only `docs/videos/lexicon.json`.

## Definition of done

- [x] Every repo rule/lesson copy that duplicates Drive `_規則/` is a one-line pointer stub; no repo-only content was lost.
- [x] `tools/video-drive-boundary.test.mjs` fails a PR that writes rules back into those stubs or adds a lesson file.
- [x] `lexiconFile()` uses `VIDEO_LEXICON`, then `.cache/video-drive/rules/_規則/通用/lexicon.json`, then the repo seed; the worker merges the Drive lexicon via rclone at startup, falling back to the seed.
- [x] `docs/videos/rules-sync/` and its references are gone.
- [x] Owner disables the host root cron `/etc/cron.d/rules-sync` (see Notes). Not done by an agent.

## Steps

- [x] Compare each repo copy with Drive (`npm run vdrive -- pull-rules all`).
- [x] `push-rule` the repo-only content: PR #2248 additions merged into `解說系列共用/FLOW-PRODUCTION-RULES.md` and `奇聞檔案局/CURIO-FLOW-CHECKLIST.md` (verbatim appendix; newer body text wins), the 2026-12-04 lesson sections into `解說系列共用/explainer-lessons.md` and `奇聞檔案局/curio-lessons.md`; new `短劇與漫劇/tai-nainai-lessons.md` and `短劇與漫劇/zhong-tian-qu-qi-lessons.md`. Previous Drive versions are in `_規則/_history/20261205T1648*`.
- [x] Stub 18 files, extend the boundary test, lexicon resolution + tests, worker Drive lexicon + tests.
- [x] Remove rules-sync; fix references in `ops/backup/`, `.github/BRANCH_PROTECTION.md`, `docs/videos/shorts-drama/`.

## How to verify

```bash
npm run test:tools && npm run test:docs-videos && npm run check:tasks
node --test tools/video-drive-boundary.test.mjs tools/video/core/paths.test.mjs ops/video/sync-docs.test.mjs
```

## Notes

- 2026-12-06 done: #2253 merged (28e6d1e34) and deployed. The host had no rules-sync cron left: root crontab, /etc/cron.d and systemd timers hold none, and /var/log/rules-sync.log stops at 2026-12-04 08:24. Before merge every stubbed file was compared with its Drive `_規則/` target; the lines only in the repo were sync notes or older wordings of rules Drive holds newer (2026-12-04 title rules). Hotfix #2256 (49217df08) keeps the worker up when the Drive lexicon cannot be read.

- Other diffs between repo and Drive were checked by hand: Drive held newer rewrites (gemini 12-04/12-05 edits, e.g. `impact-right` thumbnails), or the repo line was only the rules-sync header. Drive `lexicon.json` is a superset of the repo seed (0 repo terms missing).
- Not stubbed because Drive has no copy: `so-thats-why/{README,operations,playlists}.md`, `history-curiosity/*-20261031.md`, `explainer-series/GITHUB-SLIMDOWN-AUDIT-20261125.md` (identical on Drive, but a report, left as is).
- Claimed with `--force`: the overlap was with stale October/November claims on other tasks.
- Lexicon writes (`mergeSharedLexicon`) follow `lexiconFile()`, so on a machine with a pulled cache new terms land in the cache; push them with `npm run vdrive -- push-rule <file> --target 通用/lexicon.json`.
- **Owner step (production host, not done by an agent):** disable the rules-sync cron:

  ```bash
  cat /etc/cron.d/rules-sync; tail -n 5 /var/log/rules-sync.log
  mv /etc/cron.d/rules-sync /root/rules-sync.cron.disabled-20261206
  pgrep -af rules-sync || echo "no rules-sync running"
  ```

- Follow-ups: stub `docs/videos/shorts-drama/*.md` and `docs/videos/drama/*.md` against `_規則/短劇與漫劇/`; add `種田娶妻打天下（真人版）` to `RULE_SCOPES` in `tools/video/vdrive.mjs` (another session owns that file); reword the lint message in `tools/video/core/lint.mjs` that names `docs/videos/lexicon.json`; drop the "legacy rules-sync" phrase from AGENTS/CLAUDE/GEMINI.md once the cron is off.

## Local checks (2026-12-06)

- `npm run check:tasks`: passes (2674 task files).
- The touched tests pass: `video-drive-boundary`, `core/paths`, `ops/video/sync-docs`. Result: 31 pass, 0 fail, 4 skipped; the 4 skips were already there.
- `npm run test:tools` and `npm run test:docs-videos` both exit 1 on this Windows machine. Every failing file also fails on an unmodified HEAD worktree, with the same pass/fail counts:
  - `workspace-sync`, `flow-mcp/gateway-and-bridge`, `automation/backup` (5)
  - `ai-drama-drive/todrive` (4), `zhong-tian-qu-qi/colab/manifests`
  - `elementary/profile`, `adult_english/pipeline`
  - `tts/check` "a second transcript…" also fails with the original `paths.mjs` restored.
  None of them come from this change.

## Review follow-up (2026-12-06)

- `lexiconFile(root)` is one working lexicon again: `docs/videos/lexicon.json`, which is the docs volume on the worker. Every reader uses it: lint, tts, `loadProject`'s shelf, `videoLexicon`. So does every writer: `mergeSharedLexicon` and story snapshots.
  - The pull cache and `VIDEO_LEXICON` are no longer read implicitly. They split readers from writers, and run-time terms written into `.cache` were lost on the next pull.
- Drive comes in explicitly, with one merge function, `mergeDriveLexicon` in `core/lexicon.mjs`:
  - Rules: Drive wins, working-only terms are kept, unknown keys are dropped, and `validateLexicon` must accept the Drive copy.
  - On the worker: `sync-docs.mjs` at startup.
  - On a checkout: `node tools/video/cli.mjs lexicon-pull`, after `npm run vdrive -- pull-rules common`. It lists the working-only terms that still need `npm run vdrive -- push-rule`.
- `sync-docs.mjs` imports `validateLexicon` and `mergeDriveLexicon` from `tools/video/core/lexicon.mjs`; the image copies `tools/video` next to `ops/video`. Its weaker `lexiconProblem` is gone.
