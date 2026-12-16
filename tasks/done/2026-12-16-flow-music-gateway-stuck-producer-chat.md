---
id: 2026-12-16-flow-music-gateway-stuck-producer-chat
title: Flow Music gateway: stuck Producer chat, quota notices and fast failure when a send is not accepted
status: done
priority: P1
area: tools
owner: claude-cloud-flow-music-stuck-chat
claimed_at: 2026-12-16T11:28:23Z
created_at: 2026-12-16T11:28:17Z
completed_at: 2026-12-16T12:18:16Z
branch: claude/elegant-cori-y58rwl
depends_on: []
scope:
  - tools/video/flow-music-mcp
  - .agents/skills/google-flow-music-mcp
  - .claude/skills/google-flow-music-mcp
---

# Flow Music gateway: stuck Producer chat, quota notices and fast failure when a send is not accepted

## Why

From 2026-12-15 23:35 UTC a cloud session generated a drama score library through the
production gateway (`drama-score-lyria-20261216`, three tracks per call, about 75 an hour),
all in one Producer conversation (`/session/56bce4ea-bfb2-4d58-8821-00e315ba39a8`), about 640
tracks. The last one finished at 08:31:34 UTC on 2026-12-16. Every track after that ended as
`generation_timeout` after the full 240 s, including three single-track probes (08:49, 11:02,
11:14). The diagnostics were the same each time: `submitMethod: producer_style_send`,
`newClips: []`, `notices: ["Google Flow Music"]`, and a `producerTail` that still ended at
08:31:39 — the later sends never showed up in the conversation. `music_status` and
`music_list_remote` were fine.

What the driver did wrong, whatever the site's reason turns out to be:

1. It could not tell "the site refused or ignored the send" from "the song is slow". Both
   waited 240 s and came back as `generation_timeout`.
2. It looked at the page once, four minutes after the click. Toasts on this page last a few
   seconds, so a credits or "Slow down!" notice was long gone and `notices` held only the
   page's own `role="status"` label.
3. It always went to `/session`, which lands on the latest conversation, so once one
   conversation stopped answering every later track went into the same one.

## Definition of done

- [x] A send that Flow Music does not act on fails in about two minutes at most, not 240 s
      per track, and is sent once more in a new Producer conversation first.
- [x] A credits / usage-limit notice or HTTP 402 comes back as `quota_exhausted`, and a 429 or
      "Slow down!" as `rate_limited`: fail-fast, with the visible text in
      `diagnostics.notices` and the reset time when the page or the API gives one.
- [x] A conversation is left for a new one after 120 sends.
- [ ] Through the gateway: one `music_generate` produces a new track, then a batch of three.
- [ ] The reason the 08:31 conversation stopped is read off the host's screenshots and
      reported to the session that is generating the library.

## Steps

- [x] Read the site's public front-end bundle for the facts the driver needs (no host access
      from the session that wrote this; see Notes).
- [x] `CdpClient.on()`; record `/__api` POSTs by path and status during a send.
- [x] Notice watcher (MutationObserver) installed before the click; conversation state by API.
- [x] `judgeSendOutcome`: rejected / accepted (strong or weak) / pending.
- [x] `generateTrack`: stop before sending on a standing notice, rotate at 120 sends or on a
      retired conversation, resend once in a new conversation, `submit_not_accepted`.
- [x] `quota_exhausted` in `classifyMusicError`; `FAIL_FAST_CODES` in the job queue.
- [x] Tests in `chrome-cdp-driver.test.mjs`; `npm run test:tools`.
- [x] README and the `google-flow-music-mcp` skill (both copies).
- [ ] Reinstall the gateway on the host after merge; verify one track, then three.
- [ ] Look at the three screenshots on the host and write the cause here.

## How to verify

```bash
node --test tools/video/flow-music-mcp/*.test.mjs
npm run test:tools
```

On the host after merge, the way PR #2272 was rolled out (the gateway is a copy made by
`install.sh`, and `/root/travel_scanner` only moves in the deploy window): fetch `origin/main`,
`git archive origin/main` into a temporary directory, and from there
`bash ops/flow-gateway/install.sh --runtime-env /root/travel_scanner/.env`. Then through the
gateway: one `music_generate` (expect `conversation.rotated: "track_limit"` or a `stuck` block
on the first run, and a new track), then a batch of three.

## Notes

- The four unticked boxes (gateway reinstall, one track then three through the gateway, reading
  the host screenshots, writing the cause down) happen after merge, on a machine that can reach
  the host. Their result goes in the PR conversation and the deploy notes, not a new ticket,
  the same way the 2026-12-16 bearer-auth ticket closed.
- **Not checked on the host.** The session that wrote this ran in a cloud container with no SSH
  client, no key and no paired `mkv_` token, so it could not open the three screenshots under
  `/home/flowbot/.mokaair-flow-music/diagnostics/` (`2026-12-16T08-53-44-544Z`,
  `T11-06-15-002Z`, `T11-18-55-361Z`, all `-generation-timeout.png`), look at the gateway's
  Chrome profile, redeploy, or generate through the gateway. Whether the conversation was too
  long, or the page showed a limit, is still unknown. The driver now handles both.
- What the code is built on comes from the site's public JavaScript bundle on 2026-12-16
  (`/_next/static/chunks/pages/_app-*.js`), not from the signed-in page:
  - a send is `POST /__api/mono/conversation` (`/mono/conversation/sends`, older `/conversation`);
  - any API answer of 402 makes the page say "You are out of credits" (toast or dialog), and a
    member with no credits sees "You're out of credits. Your credits will refresh soon.";
  - a 429 on the send shows the toast "Slow down! / Producer is busy helping others, try again
    in a bit" and puts the text back in the chat box; any other send error shows "Error
    sending message / Please try again";
  - the 2026-12-15 shell names its controls "New chat" and "New side chat" (`monoShell.sideChats`);
    the older sidebar has "New session" (`data-mono-new-session`, link to `/session`), and
    `/session?t=true` is where the site's own "Create song" links go;
  - there is also `GET /__api/conversations/<id>/running-job`, `POST …/stop` and
    `GET /__api/mono/conversations/<id>/inbox`. A message queued behind a run that never ended
    would look exactly like the reported symptom; nothing here uses them yet.
- The selectors for "New chat" are therefore unverified against the live page. If none of them
  is there, the error is `submit_not_accepted` with `diagnostics.rotation.opened.seen` listing
  the names of the controls that were on screen, which is what is needed to fix the selector.
- The driver was run end to end (real CDP, real Chromium) against a local mock of the chat
  page, outside the repository: healthy send, conversation that takes the send and does nothing,
  640-turn conversation, no "New chat" control, 402 and 429. All six behaved as designed; the
  toast was captured in `notices` in the 402 and 429 runs.
- Resending can double a track if the first send was only slow. The guard is that a healthy
  send shows a clip row early (the list shows it as pending), and a send that left the page
  gets 120 s, not 45 s, before it counts as ignored. Anything the first send still produces
  later is picked up as an extra take, not lost.
- `auth_expired`, `rate_limited`, `quota_exhausted`, `selector_drift`, `submit_not_accepted`
  never loop: one resend in a new conversation is the only retry in the driver.
