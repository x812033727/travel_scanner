---
id: 2026-12-16-flow-music-gateway-bearer-auth-clip
title: Flow Music gateway: bearer-auth clip list, new Style+Producer generate flow, timeout diagnostics
status: done
priority: P1
area: tools
owner: claude-opus-5-5
claimed_at: 2026-12-16T00:01:59Z
created_at: 2026-12-16T00:01:22Z
completed_at: 2026-12-16T00:26:27Z
branch: claude/flow-music-gateway-timeout-d9263e
depends_on: []
scope:
  - tools/video/flow-music-mcp
---

# Flow Music gateway: bearer-auth clip list, new Style+Producer generate flow, timeout diagnostics

## Why

On 2026-12-15 a cloud session called the production gateway
(`https://mokaair.com/api/video/mcp/flow-music`). `music_status` said the profile was signed
in, but every profile had `userId: null`; `music_list_remote` returned one stale "Untitled /
pending" row from the DOM fallback; and `music_generate` timed out on every track (240 s) and
downloaded nothing.

Checked on the host on 2026-12-16 with the gateway's own Chrome profile (`twocypress84`):

1. **Every `/__api/*` call now needs `Authorization: Bearer <Supabase access token>`.** The page
   reads it from its own `sb-sb-auth-token.N` cookies (`base64-` + JSON with `access_token`,
   `user.id`). The driver only sent cookies, so `clips/auth-user`, `billing/subscription` and
   the rest returned 401; `authenticated: true` came from the DOM (handle + MEMBER button),
   `userId` stayed null, and the list fell back to `a[href^="/song/"]` links.
2. **No generation started.** The account's newest clip is 2026-12-11 02:42 UTC; nothing was
   created 2026-12-15 23:07–23:16 UTC, and the Producer chat has no user message after
   23:04. Credits were not the problem (30,650 left).
3. **Flow Music shipped a new UI on 2026-12-15 23:04 UTC** ("Flow Music just got a new look …
   you and I work together in this one, ongoing chat"). `/session` is now one Producer chat;
   the old compose panel (`Sound description` + `Generate`) is no longer on screen. The driver
   fell through to its generic fallback, typed into the first textarea and clicked "the last
   button that looks like send", which created nothing.
4. The new way to generate: chat composer `+` (`Add audio or image`) → menu `Style` → textarea
   "Describe the instruments, recording room, groove…" (Lyria 4, BPM, Duration, seed) → `Done`
   attaches the style to the composer → `Send message`. Producer then runs
   `audio__create_song` (one request makes an A/B pair of clips).
5. Clip rows from `clips/auth-user`: no `status` key; `duration` is `{status, value}`; the
   prompt is `operation.sound_prompt`; `short_description` is the visible subtitle; titles of
   older clips are literally "Untitled".

## Definition of done

- [ ] `music_list_remote` through the gateway returns the account's real clips (title,
      seconds, prompt) with `source: "api"`, and `music_profiles` shows a `userId`.
- [ ] `music_generate` of one bed completes, downloads and measures, and writes
      `drama-score-lyria-20261215/manifest.json`.
- [x] A `generation_timeout` error carries diagnostics (page URL, submit method, list source,
      counts, visible notices, Producer reply, screenshot path).

## Steps

- [x] Driver: in-page bearer token helper; probe returns `userId`; list prefers
      `clips/auth-user` (paged), then the old endpoints, then the DOM; `source` on the result.
- [x] Driver: submit through the new Style + Producer flow, keep the legacy compose panel,
      drop the "click the last send-looking button" fallback (it fails as `selector_drift`).
- [x] Driver: poll new clip ids from the API; timeout diagnostics + screenshot.
- [x] Driver: clear `profile_busy` error when another Chrome holds the profile.
- [x] Tests next to `orchestrator-and-mcp.test.mjs`; `npm run test:tools`.
- [ ] Reinstall gateway on host, verify list + one generation.

## How to verify

```bash
npm run test:tools
# on the host after merge
bash ops/flow-gateway/install.sh --runtime-env /root/travel_scanner/.env
```

Then, through the gateway: `music_profiles` (userId set), `music_list_remote` (real titles,
seconds, prompts, `source: "api"`), one `music_generate` bed into
`drama-score-lyria-20261215`.

## Notes

- Never print the bearer token or cookies; the helper keeps the token inside the page.
- The Producer is an agent: if it answers with a question instead of generating, the run must
  time out with its reply in the diagnostics. No retry loop.
- Checked on the host before merge (2026-12-16) with this branch's driver copied to /tmp:
  all three profiles probe `apiAuthed: true` with a `userId`; the list returns 60 clips from
  `clips/auth-user` with seconds and prompts; the Style -> Done -> Send flow reached a
  live "Send message" under `xvfb-run` (dry run, send not clicked, style chip removed after).
- The two unticked boxes (gateway reinstall, one real generation) happen after merge; the
  result goes in the PR conversation and the deploy notes, not a new ticket.
