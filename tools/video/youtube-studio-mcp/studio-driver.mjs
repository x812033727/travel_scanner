/**
 * YouTube Studio DOM automation driver over raw Chrome DevTools Protocol (CDP).
 *
 * Design principles:
 *   - Supports both English and Traditional Chinese YouTube Studio UI labels.
 *   - Pierces Shadow DOM via deep query helpers (`ytcp-*`, `tp-yt-*`, `ytgn-*`).
 *   - Uses `DOM.setFileInputFiles` for video, thumbnail, and subtitle uploads.
 *   - Never publishes publicly in `uploadDraft`; publishing / scheduling is a
 *     separate guarded action (`applyVisibility`).
 */

import fs from "node:fs";
import path from "node:path";
import { STUDIO_ORIGIN, resolveDiagnosticsDir } from "./config.mjs";
import { sleep } from "./cdp-client.mjs";

/**
 * Injected helper functions string used inside `cdp.evaluate(...)`.
 */
const DEEP_DOM_PRELUDE = `
  function deepQueryAll(selector, root = document) {
    const results = [];
    const seen = new Set();
    const visit = (node) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (node.querySelectorAll) {
        try {
          for (const el of node.querySelectorAll(selector)) {
            if (!results.includes(el)) results.push(el);
          }
        } catch {}
        for (const child of node.querySelectorAll("*")) {
          if (child.shadowRoot) visit(child.shadowRoot);
        }
      }
    };
    visit(root);
    return results;
  }

  function deepQuery(selector, root = document) {
    const all = deepQueryAll(selector, root);
    return all.length > 0 ? all[0] : null;
  }

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    return true;
  }

  function textOf(el) {
    return String(el?.innerText || el?.textContent || "").replace(/\\s+/g, " ").trim();
  }

  function labelOf(el) {
    return [
      el?.getAttribute?.("aria-label") || "",
      el?.getAttribute?.("title") || "",
      el?.getAttribute?.("tooltip") || "",
      textOf(el),
    ].join(" ").replace(/\\s+/g, " ").trim();
  }

  function clickEl(el) {
    if (!el) return false;
    try { el.scrollIntoView({ block: "center", inline: "center" }); } catch {}
    el.click();
    return true;
  }
`;

export function parseScheduleDateParts(publishAt) {
  const raw = String(publishAt || "").trim();
  // Accept ISO like 2026-12-10T20:30:00+08:00 or 2026-12-10 20:30
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) {
    throw new Error(`Invalid publishAt "${publishAt}". Expected ISO format like "2026-12-10T20:30:00+08:00".`);
  }
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    isoDate: `${m[1]}-${m[2]}-${m[3]}`,
    time24: `${m[4]}:${m[5]}`,
  };
}

export async function waitForCondition(fn, { timeoutMs = 30_000, intervalMs = 400, label = "condition", signal = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await sleep(intervalMs, signal);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}.`);
}

export async function checkSession(cdp) {
  return cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const href = location.href;
    const onGoogleAuth = /accounts\\.google\\.com|signin|ServiceLogin/i.test(href);
    const channelMatch = href.match(/\\/channel\\/(UC[A-Za-z0-9_-]+)/);
    const ytcfgData = window.ytcfg?.data_ || {};
    const channelId = channelMatch?.[1] || ytcfgData.CHANNEL_ID || ytcfgData.DELEGATED_SESSION_ID || null;
    const hl = document.documentElement?.lang || ytcfgData.HL || null;

    const entityNameEl = deepQuery("#entity-name") || deepQuery("ytcp-navigation-drawer .entity-name");
    const channelName = textOf(entityNameEl) || null;
    const avatarBtn = deepQuery("#avatar-btn") || deepQuery("ytcp-topbar-menu-button-renderer button");
    const hasStudioShell = Boolean(deepQuery("ytcp-app") || deepQuery("ytcp-header") || channelId);

    return {
      authenticated: !onGoogleAuth && hasStudioShell && Boolean(channelId || avatarBtn),
      onGoogleAuth,
      url: href,
      channelId,
      channelName,
      uiLanguage: hl,
      title: document.title,
    };
  })()`);
}

export async function inspectPage(cdp, { runtimeHome, label = "inspect" } = {}) {
  const outDir = resolveDiagnosticsDir(runtimeHome);
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeLabel = String(label || "inspect").replace(/[^a-z0-9._-]+/gi, "_");
  const screenshotPath = path.join(outDir, `${stamp}_${safeLabel}.png`);
  const domPath = path.join(outDir, `${stamp}_${safeLabel}.json`);

  await cdp.captureScreenshot(screenshotPath);
  const dom = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const summarize = (els, limit = 60) =>
      els.filter(isVisible).slice(0, limit).map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        name: el.getAttribute("name") || null,
        role: el.getAttribute("role") || null,
        type: el.getAttribute("type") || null,
        ariaLabel: el.getAttribute("aria-label") || null,
        text: textOf(el).slice(0, 100),
      }));

    const fileInputs = deepQueryAll('input[type="file"]').map((el) => ({
      id: el.id || null,
      name: el.getAttribute("name") || null,
      accept: el.getAttribute("accept") || null,
      parentTag: el.parentElement?.tagName?.toLowerCase() || null,
    }));

    return {
      url: location.href,
      title: document.title,
      lang: document.documentElement?.lang || null,
      dialogs: deepQueryAll("ytcp-uploads-dialog, ytcp-dialog, tp-yt-paper-dialog")
        .filter(isVisible)
        .map((d) => ({ tag: d.tagName.toLowerCase(), id: d.id || null })),
      fileInputs,
      buttons: summarize(deepQueryAll("button, ytcp-button, tp-yt-paper-icon-button")),
      textboxes: summarize(deepQueryAll('input:not([type="hidden"]), textarea, [contenteditable="true"]')),
      radios: summarize(deepQueryAll("tp-yt-paper-radio-button, [role='radio']")),
      checkboxes: summarize(deepQueryAll("ytcp-checkbox-lit, tp-yt-paper-checkbox, [role='checkbox']")),
    };
  })()`);

  fs.writeFileSync(domPath, `${JSON.stringify(dom, null, 2)}\n`, "utf8");
  return { screenshotPath, domPath, dom };
}

/**
 * Lists all channels / brand accounts accessible from the current logged-in Studio session.
 */
export async function listChannels(cdp, { signal = null } = {}) {
  const session = await checkSession(cdp);
  if (!session.authenticated) {
    throw new Error(`Not signed in to YouTube Studio (url: ${session.url}). Run \`login\` first.`);
  }

  // Open avatar menu
  const openedAvatar = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const btn = deepQuery("#avatar-btn") || deepQuery("ytcp-topbar-menu-button-renderer button");
    if (!btn) return false;
    return clickEl(btn);
  })()`);
  if (!openedAvatar) {
    throw new Error("Could not find YouTube Studio avatar button (#avatar-btn).");
  }
  await sleep(900, signal);

  // Click "Switch account" / "切換帳戶"
  const clickedSwitch = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const items = deepQueryAll("tp-yt-paper-item, ytd-compact-link-renderer, ytcp-ve, a, div[role='menuitem']")
      .filter(isVisible);
    const target = items.find((el) => /switch account|切換帳戶|切换账号/i.test(labelOf(el)));
    if (!target) return false;
    return clickEl(target);
  })()`);
  if (!clickedSwitch) {
    // Close avatar menu
    await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
    return {
      current: { channelId: session.channelId, channelName: session.channelName },
      channels: [{ index: 0, name: session.channelName, active: true, channelId: session.channelId }],
      note: "Switch account menu item not found (single-channel account or selector changed).",
    };
  }
  await sleep(1200, signal);

  const channels = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    let items = deepQueryAll("ytd-account-item-renderer").filter(isVisible);
    if (items.length === 0) {
      items = deepQueryAll("ytd-multi-page-menu-renderer tp-yt-paper-icon-item").filter(isVisible);
    }
    const out = [];
    const seen = new Set();
    for (const item of items) {
      const text = textOf(item);
      if (!text) continue;
      // Filter out non-channel links like "Add account" / "Sign out"
      if (/^(add account|sign out|新增帳戶|登出|manage your google)/i.test(text)) continue;
      const lines = String(item.innerText || "")
        .split(/\\r?\\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const name = lines[0] || text;
      const handle = lines.find((l) => l.startsWith("@")) || null;
      const subscribers = lines.find((l) => /subscriber|訂閱/i.test(l)) || null;
      const key = name + "|" + (handle || "");
      if (seen.has(key)) continue;
      seen.add(key);
      const active = Boolean(
        item.hasAttribute("selected") ||
        item.getAttribute("aria-selected") === "true" ||
        deepQuery("iron-icon[icon*='check'], tp-yt-iron-icon[icon*='check'], .checkmark", item),
      );
      out.push({ index: out.length, name, handle, subscribers, active, rawLines: lines });
    }
    return out;
  })()`);

  // Close menu cleanly
  await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(300, signal);

  return {
    current: { channelId: session.channelId, channelName: session.channelName },
    channels,
  };
}

/**
 * Switches to a target channel/brand account by `channelId`, `handle`, or `name`.
 */
export async function switchChannel(cdp, { channel = null, channelId = null, signal = null } = {}) {
  const before = await checkSession(cdp);
  if (!before.authenticated) {
    throw new Error(`Not signed in to YouTube Studio (url: ${before.url}).`);
  }

  if (channelId && before.channelId === channelId) {
    return { switched: false, ...before };
  }
  if (
    channel &&
    before.channelName &&
    before.channelName.toLowerCase() === String(channel).trim().toLowerCase()
  ) {
    return { switched: false, ...before };
  }

  // Try UI switcher first (required for Brand Account cookie/session switch)
  if (channel) {
    await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const btn = deepQuery("#avatar-btn") || deepQuery("ytcp-topbar-menu-button-renderer button");
      return clickEl(btn);
    })()`);
    await sleep(900, signal);

    await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const items = deepQueryAll("tp-yt-paper-item, ytd-compact-link-renderer, ytcp-ve, div[role='menuitem']").filter(isVisible);
      const target = items.find((el) => /switch account|切換帳戶|切换账号/i.test(labelOf(el)));
      return clickEl(target);
    })()`);
    await sleep(1200, signal);

    const needle = String(channel).trim().toLowerCase();
    const clicked = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const needle = ${JSON.stringify(needle)};
      const items = deepQueryAll("ytd-account-item-renderer, tp-yt-paper-icon-item").filter(isVisible);
      const match = items.find((item) => {
        const raw = String(item.innerText || "").toLowerCase();
        return raw.includes(needle);
      });
      if (!match) return { ok: false, count: items.length };
      clickEl(match);
      return { ok: true, matchedText: textOf(match) };
    })()`);

    if (!clicked?.ok) {
      await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
      throw new Error(`Channel matching "${channel}" not found in Switch Account menu.`);
    }

    await sleep(3000, signal);
    await waitForCondition(
      async () => {
        const s = await checkSession(cdp).catch(() => null);
        return s?.authenticated && s?.channelId ? s : null;
      },
      { timeoutMs: 25_000, label: "channel switch reload", signal },
    );
    const after = await checkSession(cdp);
    return { switched: true, previousChannelId: before.channelId, ...after };
  }

  if (channelId) {
    await cdp.navigate(`${STUDIO_ORIGIN}/channel/${encodeURIComponent(channelId)}`, { waitMs: 2500, signal });
    const after = await checkSession(cdp);
    if (after.channelId !== channelId) {
      throw new Error(
        `Navigated to ${channelId} but Studio redirected to ${after.channelId}. Pass \`channel\` (channel name or @handle) to switch Brand Account via the account switcher.`,
      );
    }
    return { switched: true, previousChannelId: before.channelId, ...after };
  }

  return { switched: false, ...before };
}

/**
 * Focuses a contenteditable/input element matched by a JS expression and replaces its text.
 */
async function fillFocusedText(cdp, focusExpr, text, { signal = null } = {}) {
  const focused = await cdp.evaluate(focusExpr);
  if (!focused) return false;
  await sleep(150, signal);
  await cdp.selectAllAndClear();
  await sleep(100, signal);
  await cdp.insertText(text);
  await sleep(250, signal);
  return true;
}

/**
 * Uploads a video into YouTube Studio as a safe draft (`private` or `unlisted`),
 * sets metadata, thumbnail, playlists, made-for-kids, AI altered content disclosure,
 * and tags. Never sets `public` or `schedule`.
 */
export async function uploadDraft(
  cdp,
  metadata,
  { runtimeHome, uploadTimeoutMs = 15 * 60_000, signal = null } = {},
) {
  if (!metadata.videoPath || !fs.existsSync(metadata.videoPath)) {
    throw new Error(`Video file not found: ${metadata.videoPath}`);
  }
  if (metadata.thumbnailPath && !fs.existsSync(metadata.thumbnailPath)) {
    throw new Error(`Thumbnail file not found: ${metadata.thumbnailPath}`);
  }

  const warnings = [];
  let session = await checkSession(cdp);
  if (!session.authenticated) {
    throw new Error(`Not signed in to YouTube Studio (url: ${session.url}). Run \`login\` first.`);
  }

  if (metadata.channel || metadata.channelId) {
    await switchChannel(cdp, { channel: metadata.channel, channelId: metadata.channelId, signal });
    session = await checkSession(cdp);
  }

  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => {});

  // 1. Open Upload Dialog — use trusted CDP click on Create/Upload button
  let openedUpload = null;
  const openPts = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const uploadIcon = deepQuery("#upload-icon");
    if (uploadIcon && isVisible(uploadIcon)) {
      const r = uploadIcon.getBoundingClientRect();
      return { kind: "upload-icon", x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    const createBtn = deepQuery("#create-icon") ||
      deepQueryAll("ytcp-button, button").find((b) => isVisible(b) && /^(create|建立)$/i.test(textOf(b)));
    if (createBtn) {
      const r = createBtn.getBoundingClientRect();
      return { kind: "create-menu", x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return null;
  })()`);

  if (!openPts) {
    throw new Error("Could not find Create/Upload button in YouTube Studio header.");
  }
  await cdp.clickPoint(openPts.x, openPts.y);
  openedUpload = openPts.kind;

  if (openedUpload === "create-menu") {
    await sleep(800, signal);
    const menuPt = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const item =
        deepQuery("#text-item-0") ||
        deepQueryAll("tp-yt-paper-item, ytcp-ve").find((el) => isVisible(el) && /upload video|上傳影片|上传视频/i.test(labelOf(el)));
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!menuPt) {
      throw new Error("Could not click 'Upload videos' item in Create menu.");
    }
    await cdp.clickPoint(menuPt.x, menuPt.y);
  }

  // Wait for file input inside upload file picker
  await waitForCondition(
    () =>
      cdp.evaluate(`(() => {
        ${DEEP_DOM_PRELUDE}
        return Boolean(deepQuery('ytcp-uploads-file-picker input[type="file"]') || deepQuery('input[type="file"][name="Filedata"]'));
      })()`),
    { timeoutMs: 15_000, label: "upload file input", signal },
  );

  // 2. Attach video file via CDP DOM.setFileInputFiles
  await cdp.setFileInputFilesByExpr(
    `(() => {
      ${DEEP_DOM_PRELUDE}
      return deepQuery('ytcp-uploads-file-picker input[type="file"]') || deepQuery('input[type="file"][name="Filedata"]');
    })()`,
    [metadata.videoPath],
  );

  // 3. Wait for Details metadata editor to open
  await waitForCondition(
    () =>
      cdp.evaluate(`(() => {
        ${DEEP_DOM_PRELUDE}
        return Boolean(deepQuery("#title-textarea #textbox") || deepQuery("ytcp-video-title #textbox"));
      })()`),
    { timeoutMs: 45_000, label: "upload details form", signal },
  );
  await sleep(1200, signal);

  // Extract videoId & watch URL right away
  const videoInfo = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const link = deepQuery('a.ytcp-video-info[href*="youtu.be/"], a[href*="youtu.be/"], a[href*="/shorts/"]');
    const href = link?.getAttribute("href") || "";
    const m = href.match(/(?:youtu\\.be\\/|\\/shorts\\/|v=)([A-Za-z0-9_-]{11})/);
    return { watchUrl: href || null, videoId: m?.[1] || null };
  })()`);

  // 4. Fill Title
  const titleOk = await fillFocusedText(
    cdp,
    `(() => {
      ${DEEP_DOM_PRELUDE}
      const box = deepQuery("#title-textarea #textbox") || deepQuery("ytcp-video-title #textbox");
      if (!box) return false;
      box.scrollIntoView({ block: "center" });
      box.click();
      box.focus();
      return true;
    })()`,
    metadata.title,
    { signal },
  );
  if (!titleOk) warnings.push("Title textbox not found.");

  // 5. Fill Description
  if (metadata.description) {
    const descOk = await fillFocusedText(
      cdp,
      `(() => {
        ${DEEP_DOM_PRELUDE}
        const box = deepQuery("#description-textarea #textbox") || deepQuery("ytcp-video-description #textbox");
        if (!box) return false;
        box.scrollIntoView({ block: "center" });
        box.click();
        box.focus();
        return true;
      })()`,
      metadata.description,
      { signal },
    );
    if (!descOk) warnings.push("Description textbox not found.");
  }

  // 6. Upload Thumbnail
  if (metadata.thumbnailPath) {
    try {
      await cdp.setFileInputFilesByExpr(
        `(() => {
          ${DEEP_DOM_PRELUDE}
          return (
            deepQuery('ytcp-video-thumbnail-with-info input#file-loader[type="file"]') ||
            deepQuery('ytcp-still-cell input#file-loader[type="file"]') ||
            deepQuery('input#file-loader[type="file"]')
          );
        })()`,
        [metadata.thumbnailPath],
      );
      await sleep(1500, signal);
    } catch (err) {
      warnings.push(`Thumbnail upload skipped/failed: ${err.message}`);
    }
  }

  // 7. Playlists (exact label match first + trusted click)
  if (metadata.playlists.length > 0) {
    const plTrigPt = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const trigger = deepQuery("ytcp-video-metadata-playlists ytcp-text-dropdown-trigger") ||
        deepQuery("ytcp-video-metadata-playlists .dropdown-trigger");
      if (!trigger || !isVisible(trigger)) return null;
      trigger.scrollIntoView({ block: "center" });
      const r = trigger.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (plTrigPt) {
      await cdp.clickPoint(plTrigPt.x, plTrigPt.y);
      await sleep(1400, signal);
      for (const playlistName of metadata.playlists) {
        const cbInfo = await cdp.evaluate(`(() => {
          ${DEEP_DOM_PRELUDE}
          const dlg = deepQuery("ytcp-playlist-dialog");
          if (!dlg) return null;
          const target = ${JSON.stringify(playlistName.toLowerCase())};
          const cbs = deepQueryAll("ytcp-checkbox-lit", dlg).filter(isVisible);
          const rowText = (cb) => textOf(cb.closest("li") || cb.parentElement).toLowerCase();
          const cb = cbs.find((c) => rowText(c) === target) || cbs.find((c) => rowText(c).includes(target));
          if (!cb) return null;
          cb.scrollIntoView({ block: "center" });
          const checked = Boolean(cb.checked || cb.hasAttribute("checked") || cb.getAttribute("aria-checked") === "true" || deepQuery("[aria-checked='true']", cb));
          const r = cb.getBoundingClientRect();
          return { checked, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (!cbInfo) {
          warnings.push(`Playlist "${playlistName}" not found in dialog.`);
        } else if (!cbInfo.checked) {
          await cdp.clickPoint(cbInfo.x, cbInfo.y);
          await sleep(450, signal);
        }
      }
      const donePt = await cdp.evaluate(`(() => {
        ${DEEP_DOM_PRELUDE}
        const done = deepQuery("ytcp-playlist-dialog ytcp-button.done-button") ||
          deepQueryAll("ytcp-playlist-dialog ytcp-button, ytcp-playlist-dialog button")
            .find((b) => isVisible(b) && /^(done|完成)$/i.test(textOf(b)));
        if (!done || !isVisible(done)) return null;
        const r = done.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (donePt) await cdp.clickPoint(donePt.x, donePt.y);
      await sleep(600, signal);
    } else {
      warnings.push("Playlist dropdown trigger not found.");
    }
  }

  // 8. Audience (Made for kids)
  const mfkName = metadata.madeForKids ? "VIDEO_MADE_FOR_KIDS_MFK" : "VIDEO_MADE_FOR_KIDS_NOT_MFK";
  const mfkOk = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const radio = deepQuery('tp-yt-paper-radio-button[name="${mfkName}"]');
    return clickEl(radio);
  })()`);
  if (!mfkOk) warnings.push(`Made-for-kids radio "${mfkName}" not found.`);
  await sleep(400, signal);

  // 9. Expand "Show more" if needed for Altered Content / Tags / Language
  if (metadata.alteredContent !== null || metadata.tags.length > 0 || metadata.videoLanguage) {
    await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const btn = deepQuery("#toggle-button") ||
        deepQueryAll("ytcp-button, button").find((b) => isVisible(b) && /show more|顯示更多|显示更多/i.test(textOf(b)));
      return clickEl(btn);
    })()`);
    await sleep(900, signal);
  }

  // 10. Altered / Synthetic AI Content disclosure
  if (metadata.alteredContent !== null) {
    const wantYes = Boolean(metadata.alteredContent);
    const alteredOk = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const wantYes = ${JSON.stringify(wantYes)};
      const byName = deepQuery(
        wantYes
          ? 'tp-yt-paper-radio-button[name="VIDEO_HAS_ALTERED_CONTENT_YES"]'
          : 'tp-yt-paper-radio-button[name="VIDEO_HAS_ALTERED_CONTENT_NO"]'
      );
      if (byName) return clickEl(byName);

      // Fallback: find radio buttons inside altered-content section
      const section = deepQuery("ytcp-altered-content-select") ||
        deepQueryAll("section, div").find((el) => /altered content|經過改造或合成|合成內容/i.test(textOf(el)) && deepQueryAll("tp-yt-paper-radio-button", el).length >= 2);
      if (!section) return false;
      const radios = deepQueryAll("tp-yt-paper-radio-button", section).filter(isVisible);
      const match = radios.find((r) =>
        wantYes ? /^(yes|是)\\b/i.test(textOf(r)) : /^(no|否)\\b/i.test(textOf(r))
      );
      return clickEl(match || radios[wantYes ? 0 : 1]);
    })()`);
    if (!alteredOk) warnings.push("Altered/AI content radio option not found.");
    await sleep(400, signal);
  }

  // 11. Tags
  if (metadata.tags.length > 0) {
    const focusedTags = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const input =
        deepQuery("#tags-container input#text-input") ||
        deepQuery("ytcp-form-input-container#tags-container input") ||
        deepQuery("ytcp-free-text-chip-bar input");
      if (!input) return false;
      input.scrollIntoView({ block: "center" });
      input.click();
      input.focus();
      return true;
    })()`);
    if (focusedTags) {
      await sleep(200, signal);
      for (const tag of metadata.tags) {
        await cdp.insertText(tag);
        await sleep(80, signal);
        await cdp.pressKey("Enter", { code: "Enter", windowsVirtualKeyCode: 13 });
        await sleep(100, signal);
      }
    } else {
      warnings.push("Tags input field not found.");
    }
  }

  // 12. Advance wizard dynamically until Visibility radios appear
  // (handles Monetization ON/OFF + Ad suitability self-certification + Elements + Checks)
  for (let step = 0; step < 10; step += 1) {
    const onVisibility = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const r = deepQuery('tp-yt-paper-radio-button[name="PRIVATE"]');
      return Boolean(r && isVisible(r));
    })()`);
    if (onVisibility) break;

    // 12a. Monetization step (monetized YPP channels require choosing 啟用/停用)
    const monetizationTrigger = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const el = document.querySelector("ytcp-video-monetization .m10n-text");
      if (!el || !isVisible(el) || !/^選取|select$/i.test(textOf(el))) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (monetizationTrigger) {
      await cdp.clickPoint(monetizationTrigger.x, monetizationTrigger.y);
      await sleep(1000, signal);
      const wantOn = metadata.monetization !== "off";
      const radioPt = await cdp.evaluate(`(() => {
        ${DEEP_DOM_PRELUDE}
        const re = ${wantOn ? "/^(啟用|開啟|on)$/i" : "/^(停用|關閉|off)$/i"};
        const r = Array.from(document.querySelectorAll("tp-yt-paper-radio-button")).find((x) => isVisible(x) && re.test(textOf(x)));
        if (!r) return null;
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      })()`);
      if (radioPt) {
        await cdp.clickPoint(radioPt.x, radioPt.y);
        await sleep(500, signal);
        const donePt = await cdp.evaluate(`(() => {
          ${DEEP_DOM_PRELUDE}
          const b = Array.from(document.querySelectorAll("ytcp-video-monetization-edit-dialog ytcp-button, tp-yt-paper-dialog ytcp-button"))
            .find((x) => isVisible(x) && /^(完成|done|儲存|save)$/i.test(textOf(x)) && !x.hasAttribute("disabled"));
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (donePt) {
          await cdp.clickPoint(donePt.x, donePt.y);
          console.error(`[yt-studio] upload wizard: monetization=${wantOn ? "on" : "off"}`);
          await sleep(1200, signal);
        }
      }
    }

    // 12b. Ad suitability step ("不含上述內容" + "提交評估結果")
    const adState = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const dlg = document.querySelector("ytcp-uploads-dialog");
      if (!dlg) return null;
      const subBtn = Array.from(dlg.querySelectorAll("ytcp-button")).find((x) => isVisible(x) && /提交評估結果|提交評分|submit rating/i.test(textOf(x)));
      const cb = dlg.querySelector("ytcp-checkbox-lit.all-none-checkbox");
      if (!subBtn && !cb) return null;
      const subDisabled = !subBtn || subBtn.hasAttribute("disabled") || subBtn.getAttribute("aria-disabled") === "true";
      return { hasCb: Boolean(cb), hasSub: Boolean(subBtn), subDisabled };
    })()`);
    if (adState) {
      if (adState.hasCb && adState.subDisabled) {
        await cdp.evaluate(`(() => {
          const dlg = document.querySelector("ytcp-uploads-dialog");
          for (const el of dlg.querySelectorAll("*")) if (el.scrollHeight > el.clientHeight + 50) el.scrollTop = el.scrollHeight;
          dlg.querySelector("ytcp-checkbox-lit.all-none-checkbox")?.scrollIntoView({ block: "center" });
        })()`);
        await sleep(400, signal);
        const cbPt = await cdp.evaluate(`(() => {
          const cb = document.querySelector("ytcp-uploads-dialog ytcp-checkbox-lit.all-none-checkbox");
          if (!cb) return null;
          const r = cb.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (cbPt) {
          await cdp.clickPoint(cbPt.x, cbPt.y);
          await sleep(900, signal);
        }
      }
      const subPt = await cdp.evaluate(`(() => {
        ${DEEP_DOM_PRELUDE}
        const dlg = document.querySelector("ytcp-uploads-dialog");
        const b = Array.from(dlg.querySelectorAll("ytcp-button")).find((x) => isVisible(x) && /提交評估結果|提交評分|submit rating/i.test(textOf(x)) && !x.hasAttribute("disabled") && x.getAttribute("aria-disabled") !== "true");
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (subPt) {
        await cdp.clickPoint(subPt.x, subPt.y);
        console.error("[yt-studio] upload wizard: submitted ad suitability rating");
        await sleep(3000, signal);
      }
    }

    const nextPt = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const btn = deepQuery("#next-button");
      if (!btn || !isVisible(btn) || btn.hasAttribute("disabled") || btn.getAttribute("aria-disabled") === "true") return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!nextPt) {
      await sleep(1000, signal);
      continue;
    }
    await cdp.clickPoint(nextPt.x, nextPt.y);
    await sleep(1400, signal);
  }

  // Read Checks step / progress info
  const checksStatus = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const progress = deepQuery("ytcp-video-upload-progress .progress-label");
    return textOf(progress) || null;
  })()`);

  // 13. Select Draft Visibility (PRIVATE or UNLISTED only) via trusted click + verify aria-checked
  const visRadioName = metadata.draftVisibility === "private" ? "PRIVATE" : "UNLISTED";
  let visChecked = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const radioPt = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const radio = deepQuery('tp-yt-paper-radio-button[name="${visRadioName}"]');
      if (!radio || !isVisible(radio)) return null;
      radio.scrollIntoView({ block: "center" });
      const r = radio.getBoundingClientRect();
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        checked: radio.getAttribute("aria-checked") === "true" || radio.hasAttribute("checked"),
      };
    })()`);
    if (!radioPt) break;
    if (radioPt.checked) {
      visChecked = true;
      break;
    }
    await cdp.clickPoint(radioPt.x, radioPt.y);
    await sleep(600, signal);
    visChecked = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const radio = deepQuery('tp-yt-paper-radio-button[name="${visRadioName}"]');
      return Boolean(radio && (radio.getAttribute("aria-checked") === "true" || radio.hasAttribute("checked")));
    })()`);
    if (visChecked) break;
  }
  if (!visChecked) warnings.push(`Visibility radio "${visRadioName}" could not be verified checked.`);
  await sleep(400, signal);

  // 14. Wait for video file transfer to finish before clicking Save
  let finalProgress = checksStatus;
  let lastLoggedProgress = "";
  const uploadDeadline = Date.now() + uploadTimeoutMs;
  while (Date.now() < uploadDeadline) {
    const state = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const progressEl = deepQuery("ytcp-video-upload-progress .progress-label");
      const progressText = textOf(progressEl);
      const doneBtn = deepQuery("#done-button");
      const doneDisabled = Boolean(doneBtn?.hasAttribute("disabled") || doneBtn?.getAttribute("aria-disabled") === "true");
      const stillUploading = /uploading\\s*\\d+%|上傳中\\s*\\d+%|已上傳\\s*\\d+%|上傳進度\\s*\\d+%|正在上傳|正在上传|還剩|剩余|剩餘\\s*\\d+/i.test(progressText);
      const link = deepQuery('a.ytcp-video-info[href*="youtu.be/"], a[href*="youtu.be/"], a[href*="/shorts/"]');
      const href = link?.getAttribute("href") || "";
      const m = href.match(/(?:youtu\\.be\\/|\\/shorts\\/|v=)([A-Za-z0-9_-]{11})/);
      return { progressText, doneDisabled, stillUploading, watchUrl: href || null, videoId: m?.[1] || null };
    })()`);
    finalProgress = state.progressText || finalProgress;
    if (state.progressText && state.progressText !== lastLoggedProgress) {
      lastLoggedProgress = state.progressText;
      console.error(`[yt-studio] upload progress: ${state.progressText} (videoId=${state.videoId || videoInfo.videoId || "?"})`);
    }
    if (state.videoId && !videoInfo.videoId) {
      videoInfo.videoId = state.videoId;
      videoInfo.watchUrl = state.watchUrl;
    }
    if (!state.stillUploading && !state.doneDisabled) break;
    await sleep(3000, signal);
  }

  // 15. Click Save (#done-button) via trusted click and wait for upload dialog to close
  const donePt = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const btn = deepQuery("#done-button");
    if (!btn || !isVisible(btn)) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!donePt) {
    const diag = runtimeHome ? await inspectPage(cdp, { runtimeHome, label: "save-failed" }) : null;
    throw new Error(`Could not click Save (#done-button).${diag ? ` Screenshot: ${diag.screenshotPath}` : ""}`);
  }
  await cdp.clickPoint(donePt.x, donePt.y);

  // Wait up to 20s for upload dialog to finish saving and close (or show post-save share dialog)
  let uploadDialogClosed = false;
  for (let t = 0; t < 20; t += 1) {
    await sleep(1000, signal);
    const saveState = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const shareClose = deepQuery("ytcp-video-share-dialog #close-button") ||
        deepQuery("ytcp-video-share-dialog ytcp-icon-button");
      if (shareClose && isVisible(shareClose)) {
        const r = shareClose.getBoundingClientRect();
        return { shareClosePt: { x: r.left + r.width / 2, y: r.top + r.height / 2 } };
      }
      const confirmBtn = deepQueryAll("ytcp-confirmation-dialog ytcp-button, tp-yt-paper-dialog ytcp-button")
        .find((b) => isVisible(b) && /仍要儲存|仍要發布|save anyway|publish anyway/i.test(textOf(b)));
      const upDlg = document.querySelector("ytcp-uploads-dialog");
      const innerDlg = upDlg ? deepQuery("tp-yt-paper-dialog", upDlg) : null;
      return {
        upOpen: Boolean(innerDlg && isVisible(innerDlg)),
        confirmPt: confirmBtn
          ? (() => { const r = confirmBtn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()
          : null,
      };
    })()`);
    if (saveState.shareClosePt) {
      await cdp.clickPoint(saveState.shareClosePt.x, saveState.shareClosePt.y);
      await sleep(800, signal);
      uploadDialogClosed = true;
      break;
    }
    if (!saveState.upOpen) {
      uploadDialogClosed = true;
      break;
    }
    if (saveState.confirmPt) {
      await cdp.clickPoint(saveState.confirmPt.x, saveState.confirmPt.y);
      await sleep(1200, signal);
    }
  }
  if (!uploadDialogClosed) {
    warnings.push("Upload dialog did not close within 20s after clicking Save (#done-button).");
  }

  return {
    ok: true,
    channelId: session.channelId,
    channelName: session.channelName,
    videoId: videoInfo.videoId,
    watchUrl: videoInfo.watchUrl || (videoInfo.videoId ? `https://youtu.be/${videoInfo.videoId}` : null),
    studioUrl: videoInfo.videoId ? `${STUDIO_ORIGIN}/video/${videoInfo.videoId}/edit` : null,
    visibility: metadata.draftVisibility,
    uploadProgress: finalProgress,
    warnings,
  };
}

/**
 * Uploads one or more subtitle files (`.srt` / `.vtt`) to a video's Subtitles / Translations page.
 */
export async function uploadSubtitles(cdp, { videoId, subtitles = [], runtimeHome, signal = null } = {}) {
  if (!videoId) throw new Error("uploadSubtitles requires `videoId`.");
  if (!Array.isArray(subtitles) || subtitles.length === 0) return { ok: true, results: [] };

  await cdp.navigate(`${STUDIO_ORIGIN}/video/${encodeURIComponent(videoId)}/translations`, { waitMs: 2500, signal });
  const results = [];

  for (const sub of subtitles) {
    if (!fs.existsSync(sub.filePath)) {
      throw new Error(`Subtitle file not found: ${sub.filePath}`);
    }
    const langNeedle = sub.language.trim().toLowerCase();

    // Check if language row already exists
    let rowExists = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const needle = ${JSON.stringify(langNeedle)};
      const rows = deepQueryAll("ytgn-video-translation-row").filter(isVisible);
      return rows.some((r) => textOf(r).toLowerCase().includes(needle));
    })()`);

    if (!rowExists) {
      // Click "Add language" / "新增語言"
      const clickedAddLang = await cdp.evaluate(`(() => {
        ${DEEP_DOM_PRELUDE}
        const btn = deepQuery("#add-translations-button") ||
          deepQueryAll("ytcp-button, button").find((b) => isVisible(b) && /add language|新增語言|添加语言/i.test(textOf(b)));
        return clickEl(btn);
      })()`);
      if (!clickedAddLang) {
        results.push({ language: sub.language, ok: false, error: "Add language button not found." });
        continue;
      }
      await sleep(900, signal);

      const pickedLang = await cdp.evaluate(`(() => {
        ${DEEP_DOM_PRELUDE}
        const needle = ${JSON.stringify(langNeedle)};
        const items = deepQueryAll("tp-yt-paper-item, ytcp-ve").filter(isVisible);
        const match = items.find((el) => textOf(el).toLowerCase().includes(needle));
        return clickEl(match);
      })()`);
      if (!pickedLang) {
        await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
        results.push({ language: sub.language, ok: false, error: `Language "${sub.language}" not found in menu.` });
        continue;
      }
      await sleep(1200, signal);
    }

    // Click Add / Edit in Subtitles column for that language row
    const openedEditor = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const needle = ${JSON.stringify(langNeedle)};
      const rows = deepQueryAll("ytgn-video-translation-row").filter(isVisible);
      const row = rows.find((r) => textOf(r).toLowerCase().includes(needle));
      if (!row) return false;
      const btn = deepQuery("#captions-add, #captions-edit, a[href*='captions'], ytcp-button", row) ||
        deepQueryAll("ytcp-button, button, a", row).find((b) => isVisible(b) && /add|edit|新增|編輯|修改/i.test(labelOf(b)));
      return clickEl(btn);
    })()`);

    if (!openedEditor) {
      results.push({ language: sub.language, ok: false, error: `Subtitles Add/Edit button not found for "${sub.language}".` });
      continue;
    }
    await sleep(1500, signal);

    // Click "Upload file" / "上傳檔案"
    const clickedUploadFile = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const btn = deepQuery("#choose-upload-file") ||
        deepQueryAll("ytcp-button, button, tp-yt-paper-item, div[role='button']")
          .find((el) => isVisible(el) && /upload file|上傳檔案|上传文件/i.test(labelOf(el)));
      return clickEl(btn);
    })()`);
    if (!clickedUploadFile) {
      const diag = runtimeHome ? await inspectPage(cdp, { runtimeHome, label: `sub-${langNeedle}` }) : null;
      results.push({
        language: sub.language,
        ok: false,
        error: "Upload file button not found in captions editor.",
        screenshotPath: diag?.screenshotPath || null,
      });
      continue;
    }
    await sleep(900, signal);

    // Choose "With timing" / "包含時間碼" and click Continue
    await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const wantTiming = ${JSON.stringify(sub.withTiming !== false)};
      const radios = deepQueryAll("tp-yt-paper-radio-button, [role='radio']").filter(isVisible);
      const match = radios.find((r) =>
        wantTiming ? /with timing|包含時間碼|含时间轴/i.test(textOf(r)) : /without timing|不含時間碼|不含时间轴/i.test(textOf(r))
      );
      if (match) clickEl(match);
      return true;
    })()`);
    await sleep(300, signal);

    await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const btn = deepQuery("#confirm-button") ||
        deepQueryAll("ytcp-button, button").find((b) => isVisible(b) && /continue|繼續|继续/i.test(textOf(b)));
      return clickEl(btn);
    })()`);
    await sleep(800, signal);

    // Attach subtitle file via CDP
    await cdp.setFileInputFilesByExpr(
      `(() => {
        ${DEEP_DOM_PRELUDE}
        const inputs = deepQueryAll('input[type="file"]');
        return inputs[inputs.length - 1] || null;
      })()`,
      [sub.filePath],
    );
    await sleep(2000, signal);

    // Click Publish / 發布
    const published = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const btn = deepQuery("#publish-button") ||
        deepQueryAll("ytcp-button, button").find((b) => isVisible(b) && /^(publish|發布|发布|save|儲存)$/i.test(textOf(b)));
      return clickEl(btn);
    })()`);
    await sleep(1800, signal);

    results.push({ language: sub.language, filePath: sub.filePath, ok: Boolean(published) });
  }

  return { ok: results.every((r) => r.ok), videoId, results };
}

/**
 * Updates visibility or schedules a previously uploaded video on Studio.
 * Intended to be invoked ONLY after `consumePublishPlan(confirmToken)` succeeds.
 */
export async function applyVisibility(cdp, { videoId, visibility, publishAt = null, runtimeHome, signal = null } = {}) {
  await cdp.navigate(`${STUDIO_ORIGIN}/video/${encodeURIComponent(videoId)}/edit`, { waitMs: 2500, signal });

  // Open Visibility dialog on edit page
  const opened = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const trigger =
      deepQuery("ytcp-video-metadata-visibility ytcp-text-dropdown-trigger") ||
      deepQuery("#visibility-button") ||
      deepQuery("ytcp-video-visibility-select");
    return clickEl(trigger);
  })()`);
  if (!opened) {
    const diag = runtimeHome ? await inspectPage(cdp, { runtimeHome, label: "visibility-trigger" }) : null;
    throw new Error(`Could not open visibility panel.${diag ? ` Screenshot: ${diag.screenshotPath}` : ""}`);
  }
  await sleep(900, signal);

  if (visibility === "schedule") {
    const parts = parseScheduleDateParts(publishAt);
    const clickedSched = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const radio =
        deepQuery("#schedule-radio-button") ||
        deepQuery('tp-yt-paper-radio-button[name="SCHEDULE"]');
      return clickEl(radio);
    })()`);
    if (!clickedSched) throw new Error("Schedule radio button not found.");
    await sleep(700, signal);

    // Date input
    const dateOk = await fillFocusedText(
      cdp,
      `(() => {
        ${DEEP_DOM_PRELUDE}
        const trigger = deepQuery("#datepicker-trigger");
        if (trigger) clickEl(trigger);
        const input = deepQuery("ytcp-date-picker input") || deepQuery("#datepicker-trigger input");
        if (!input) return false;
        input.focus();
        return true;
      })()`,
      parts.isoDate,
      { signal },
    );
    if (dateOk) {
      await cdp.pressKey("Enter", { code: "Enter", windowsVirtualKeyCode: 13 });
      await sleep(500, signal);
    }

    // Time input
    const timeOk = await fillFocusedText(
      cdp,
      `(() => {
        ${DEEP_DOM_PRELUDE}
        const input = deepQuery("#time-of-day-trigger input") || deepQuery("ytcp-form-input-container#time-of-day-container input");
        if (!input) return false;
        input.click();
        input.focus();
        return true;
      })()`,
      parts.time24,
      { signal },
    );
    if (timeOk) {
      await cdp.pressKey("Enter", { code: "Enter", windowsVirtualKeyCode: 13 });
      await sleep(500, signal);
    }
  } else {
    const map = { private: "PRIVATE", unlisted: "UNLISTED", public: "PUBLIC" };
    const radioName = map[visibility];
    const ok = await cdp.evaluate(`(() => {
      ${DEEP_DOM_PRELUDE}
      const radio = deepQuery('tp-yt-paper-radio-button[name="${radioName}"]');
      return clickEl(radio);
    })()`);
    if (!ok) throw new Error(`Visibility radio "${radioName}" not found.`);
    await sleep(400, signal);
  }

  // Click Done inside visibility popup
  await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const done = deepQuery("#save-button") ||
      deepQueryAll("ytcp-button, button").find((b) => isVisible(b) && /^(done|完成)$/i.test(textOf(b)));
    return clickEl(done);
  })()`);
  await sleep(600, signal);

  // Click main Save on video edit page
  const saved = await cdp.evaluate(`(() => {
    ${DEEP_DOM_PRELUDE}
    const btn = deepQuery("ytcp-button#save") || deepQuery("#save");
    return clickEl(btn);
  })()`);
  await sleep(2000, signal);

  return {
    ok: Boolean(saved),
    videoId,
    visibility,
    publishAt: publishAt || null,
    studioUrl: `${STUDIO_ORIGIN}/video/${videoId}/edit`,
  };
}
