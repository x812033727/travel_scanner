---
id: 2026-12-24-host-verify-reads-a-pool-sync
title: host-verify reads a pool sync line before a policy exit as an error
status: open
priority: P2
area: ops
owner:
claimed_at:
created_at: 2026-12-24T15:20:06Z
completed_at:
branch:
depends_on: []
scope:
  - .agents/skills/deploy/scripts/host-verify.sh
  - .claude/skills/deploy/scripts/host-verify.sh
  - tools/deploy-host-verify.test.mjs
  - tools/video/automation/cli.mjs
---

# host-verify reads a pool sync line before a policy exit as an error

## Why

`.agents/skills/deploy/scripts/host-verify.sh` (`video_log_classify`) lets only an exact list of
"benign" lines sit between an owner-policy reason (the monthly draft cap, AI drama off) and the
worker's `auto exited with 3|4`; any other line there makes that exit count as an error. A round
that ends in an error still runs `backupAfterRound(ctx, { mirror: false })`
(`tools/video/automation/cli.mjs`), and since 2026-12-06 that calls `poolSyncAfterBackup`, which
prints `pool sync: Drive unchanged since the last sync` every round. That line is not in the
benign list (no `pool sync` anywhere in `host-verify.sh` or `tools/deploy-host-verify.test.mjs`),
so on a host whose rounds end in a policy exit the deploy check would count each of them as bad.
The branch mirror was kept out of that path for this very reason (see the comment above the call).

Found by reading, while adding the script sync (2026-12-24), which avoids the problem by printing
nothing in that path. Not reproduced: the classifier's tests do not run in the cloud container
(its awk is mawk 1.3.4, which panics on the timestamp regex: 16 of the file's 21 tests fail there
before and after any change).

## Definition of done

- [ ] A test in `tools/deploy-host-verify.test.mjs` with a `pool sync:` line between a policy
      reason and its exit shows what the classifier does today.
- [ ] Either the classifier accepts the pool sync's exact success lines there, or the pool sync
      prints nothing in the error path (as `scriptSyncAfterBackup(ctx, { quiet: true })` does);
      a `pool sync: failed: …` line stays an error either way.
- [ ] The two copies of `host-verify.sh` (`.agents/` and `.claude/`) stay byte-identical.

## How to verify

```bash
node --test tools/deploy-host-verify.test.mjs    # needs gawk or busybox awk, not mawk
node --test tools/video/automation/automation.test.mjs
```

## Notes

- Check the host first: `docker logs travel_scanner-video-worker-1 --tail 200` shows whether the
  rounds there end in `auto exited with 3|4` at all, and whether a `pool sync:` line precedes them.
