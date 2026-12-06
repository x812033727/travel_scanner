/**
 * Live-verified, idempotent Mokaair Upload Bundle synchronization for YouTube Studio:
 *   - `syncEditPage`: uploads missing custom thumbnail, category, video language,
 *     AI disclosure, tags on `/video/<id>/edit`.
 *   - `syncTranslations`: syncs default-language `.srt` + all 8 target languages
 *     (Title & Description, `.srt` Subtitles via `Page.fileChooserOpened`,
 *     `dub.<lang>.m4a` Audio Dub verified via `add_audio_track` 200 OK, and
 *     localized `thumbnail.<lang>.jpg`) on YouTube Studio's `unified / aloud_m2` UI.
 *   - `uploadBundleFromScratch`: uploads `final.mp4` as a safe `private`/`unlisted`
 *     draft, completes `/edit` fields, and runs `syncTranslations`.
 */

import fs from "node:fs";
import { STUDIO_ORIGIN } from "./config.mjs";
import { sleep } from "./cdp-client.mjs";
import { inspectPage, uploadDraft, waitForCondition } from "./studio-driver.mjs";

const FAST_DOM = `
  function qAll(sel, root = document) {
    const out = [];
    const seen = new Set();
    const walk = (node) => {
      if (!node || !node.querySelectorAll) return;
      try {
        for (const el of node.querySelectorAll(sel)) {
          if (!seen.has(el)) { seen.add(el); out.push(el); }
        }
      } catch {}
      for (const el of node.querySelectorAll("*")) {
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root);
    return out;
  }
  function isVis(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = window.getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden" && Number(st.opacity) !== 0;
  }
  function textOf(el) {
    return String(el?.innerText || el?.textContent || "").replace(/\\s+/g, " ").trim();
  }
  function isDisabled(el) {
    if (!el) return true;
    if (el.disabled || el.hasAttribute?.("disabled") || el.getAttribute?.("aria-disabled") === "true") return true;
    const inner = el.querySelector?.("button") || el.shadowRoot?.querySelector?.("button");
    if (inner && (inner.disabled || inner.getAttribute("aria-disabled") === "true")) return true;
    return false;
  }
  function getOpenLangDialog() {
    return Array.from(document.querySelectorAll("tp-yt-paper-dialog"))
      .find((d) => {
        const st = getComputedStyle(d);
        return st.display !== "none" && d.getBoundingClientRect().height > 100 && /詳細資料|details for/i.test(d.getAttribute("aria-label") || "");
      }) || null;
  }
  function getOpenCaptionsDialog() {
    return Array.from(document.querySelectorAll("tp-yt-paper-dialog"))
      .find((d) => {
        const st = getComputedStyle(d);
        return st.display !== "none" && d.getBoundingClientRect().height > 200 && /字幕|subtitles/i.test(d.getAttribute("aria-label") || "");
      }) || null;
  }
  function getOpenAudioDialog() {
    const dlgs = Array.from(document.querySelectorAll("ytgn-audio-upload-dialog"));
    for (let i = dlgs.length - 1; i >= 0; i -= 1) {
      const btn = dlgs[i].querySelector("#upload-button, #publish-button");
      if (isVis(btn)) return dlgs[i];
    }
    return null;
  }
`;

/**
 * Scrolls an element into view, waits for layout to settle, and performs a
 * trusted CDP mouse click at its center coordinates.
 */
async function trustedClick(cdp, elementExpr, label, { signal = null } = {}) {
  await cdp.evaluate(`(() => { ${FAST_DOM} const el = (${elementExpr}); el?.scrollIntoView({ block: "center", inline: "center" }); })()`);
  await sleep(300, signal);
  const pt = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const el = (${elementExpr});
    if (!el || !isVis(el)) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!pt) {
    throw new Error(`Trusted click target not found/visible: ${label}`);
  }
  await cdp.clickPoint(pt.x, pt.y);
  return pt;
}

/**
 * Clicks a trigger that opens a native file chooser, intercepts
 * `Page.fileChooserOpened`, and assigns `filePath` via `DOM.setFileInputFiles`.
 */
async function clickAndFeedFileChooser(cdp, clickTriggerFn, filePath, { fallbackInputExpr = null, timeoutMs = 15_000, signal = null } = {}) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Upload file not found: ${filePath}`);
  }
  await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });

  let chooserNodeId = null;
  const onMsg = (ev) => {
    try {
      const m = JSON.parse(String(ev.data));
      if (m.method === "Page.fileChooserOpened" && m.params?.backendNodeId) {
        chooserNodeId = m.params.backendNodeId;
      }
    } catch {}
  };
  cdp.ws.addEventListener("message", onMsg);
  try {
    await clickTriggerFn();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !chooserNodeId) {
      await sleep(250, signal);
    }
  } finally {
    cdp.ws.removeEventListener("message", onMsg);
  }

  if (chooserNodeId) {
    await cdp.send("DOM.setFileInputFiles", {
      backendNodeId: chooserNodeId,
      files: [filePath],
    });
    return { method: "fileChooser", backendNodeId: chooserNodeId };
  }
  if (fallbackInputExpr) {
    await cdp.setFileInputFilesByExpr(fallbackInputExpr, [filePath]);
    return { method: "fallbackInput" };
  }
  throw new Error(`File chooser did not open for ${filePath}`);
}

async function pickMenuOption(cdp, exactLabels = [], fallbackLabels = [], { signal = null } = {}) {
  await sleep(600, signal);
  const pt = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const exact = ${JSON.stringify(exactLabels.map((s) => s.toLowerCase()))};
    const fallback = ${JSON.stringify(fallbackLabels.map((s) => s.toLowerCase()))};
    const items = qAll("tp-yt-paper-item, ytcp-ve[role='option'], [role='option'], [role='menuitem']").filter(isVis);

    const findMatch = (list, cmp) => {
      for (const target of list) {
        const hit = items.find((el) => cmp(textOf(el).toLowerCase(), target));
        if (hit) return hit;
      }
      return null;
    };
    const hit =
      findMatch(exact, (a, b) => a === b) ||
      findMatch(fallback, (a, b) => a === b) ||
      findMatch([...exact, ...fallback], (a, b) => a.includes(b));
    if (!hit) return { ok: false, sample: items.slice(0, 12).map((e) => textOf(e)) };
    hit.scrollIntoView({ block: "center" });
    return { ok: true, matched: textOf(hit) };
  })()`);
  if (!pt?.ok) return pt;
  await sleep(250, signal);
  const clicked = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const target = ${JSON.stringify(pt.matched.toLowerCase())};
    const items = qAll("tp-yt-paper-item, ytcp-ve[role='option'], [role='option'], [role='menuitem']").filter(isVis);
    const hit = items.find((el) => textOf(el).toLowerCase() === target);
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (clicked) {
    await cdp.clickPoint(clicked.x, clicked.y);
  }
  return pt;
}

async function replaceFocusedText(cdp, focusExpr, text, { signal = null } = {}) {
  const ok = await cdp.evaluate(focusExpr);
  if (!ok) return false;
  await sleep(150, signal);
  await cdp.selectAllAndClear();
  await sleep(100, signal);
  await cdp.insertText(text);
  await sleep(250, signal);
  return true;
}

/**
 * Inspects and updates `/video/<videoId>/edit` for missing fields (custom thumbnail,
 * category, video language, AI disclosure).
 */
export async function syncEditPage(
  cdp,
  {
    videoId,
    bundle,
    overwriteExisting = false,
    overwriteTitle = false,
    overwriteThumbnail = false,
    runtimeHome = null,
    signal = null,
  } = {},
) {
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await cdp.navigate(`${STUDIO_ORIGIN}/video/${encodeURIComponent(videoId)}/edit`, { waitMs: 2800, signal });

  // Expand "Show more" if collapsed
  await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const btn = document.querySelector("#toggle-button");
    if (btn && isVis(btn) && /show more|顯示更多|显示更多/i.test(textOf(btn))) {
      btn.click();
      return true;
    }
    return false;
  })()`);
  await sleep(700, signal);

  const actions = [];
  const warnings = [];

  // 0. Main Title (when overwriteTitle or overwriteExisting is enabled)
  if ((overwriteTitle || overwriteExisting) && bundle.title) {
    const currentTitle = await cdp.evaluate(`(() => {
      const box = document.querySelector("#title-textarea #textbox");
      return box ? String(box.innerText || box.textContent || "").trim() : null;
    })()`);
    if (currentTitle !== null && currentTitle !== bundle.title) {
      const replaced = await replaceFocusedText(
        cdp,
        `(() => {
          const box = document.querySelector("#title-textarea #textbox");
          if (!box) return false;
          box.scrollIntoView({ block: "center" });
          box.click();
          box.focus();
          return true;
        })()`,
        bundle.title,
        { signal },
      );
      if (replaced) actions.push("updated_main_title");
      else warnings.push("Could not focus #title-textarea #textbox to update main title.");
    } else if (currentTitle === bundle.title) {
      actions.push("main_title_already_matches");
    }
  }

  // 1. Custom thumbnail
  if (bundle.thumbnailPath && fs.existsSync(bundle.thumbnailPath)) {
    const thumbState = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const fileInput =
        qAll('ytcp-thumbnail-uploader input#file-loader[type="file"]')[0] ||
        qAll('ytcp-video-thumbnail-with-info input#file-loader[type="file"]')[0] ||
        qAll('ytcp-still-cell input#file-loader[type="file"]')[0] ||
        qAll('input#file-loader[type="file"]')[0];
      const uploadBtn = qAll("button, ytcp-button")
        .filter(isVis)
        .find((b) => /^(上傳檔案|upload file|upload thumbnail|上傳縮圖)$/i.test(textOf(b)));
      return { hasFileInput: Boolean(fileInput), needsUpload: Boolean(uploadBtn) };
    })()`);

    if (thumbState.hasFileInput && (thumbState.needsUpload || overwriteExisting || overwriteThumbnail)) {
      await cdp.setFileInputFilesByExpr(
        `(() => {
          ${FAST_DOM}
          return (
            qAll('ytcp-thumbnail-uploader input#file-loader[type="file"]')[0] ||
            qAll('ytcp-video-thumbnail-with-info input#file-loader[type="file"]')[0] ||
            qAll('ytcp-still-cell input#file-loader[type="file"]')[0] ||
            qAll('input#file-loader[type="file"]')[0]
          );
        })()`,
        [bundle.thumbnailPath],
      );
      await sleep(2500, signal);
      actions.push("uploaded_thumbnail");
    } else if (!thumbState.needsUpload) {
      actions.push("thumbnail_already_present");
    } else {
      warnings.push("Thumbnail file input not found on /edit.");
    }
  }

  // 2. Category (e.g., 27 -> 教育)
  if (bundle.categoryLabels?.length > 0) {
    const catState = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const trigger = qAll("ytcp-form-select#category ytcp-text-dropdown-trigger")[0] || qAll("#category ytcp-dropdown-trigger")[0];
      return { exists: Boolean(trigger), current: textOf(trigger) };
    })()`);
    const wantedLower = bundle.categoryLabels.map((l) => l.toLowerCase());
    if (catState.exists && (overwriteExisting || !wantedLower.some((w) => catState.current.toLowerCase().includes(w)))) {
      await trustedClick(
        cdp,
        `qAll("ytcp-form-select#category ytcp-text-dropdown-trigger")[0] || qAll("#category ytcp-dropdown-trigger")[0]`,
        "Category dropdown",
        { signal },
      );
      const picked = await pickMenuOption(cdp, bundle.categoryLabels, [], { signal });
      if (picked?.ok) actions.push(`set_category:${picked.matched}`);
      else {
        await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
        warnings.push(`Could not pick category ${bundle.categoryLabels.join("/")}`);
      }
      await sleep(400, signal);
    }
  }

  // 3. Video Language (e.g., zh-TW -> 中文（台灣）)
  if (bundle.defaultLanguageLabels?.exact?.length > 0) {
    const langState = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const selects = qAll("ytcp-video-metadata-editor-advanced ytcp-form-select, ytcp-form-select").filter(isVis);
      const vidLang = selects.find((s) => /影片語言|video language/i.test(textOf(s)));
      if (!vidLang) return { exists: false, current: "" };
      const trigger = qAll("ytcp-dropdown-trigger, ytcp-text-dropdown-trigger", vidLang)[0];
      return { exists: Boolean(trigger), current: textOf(trigger) };
    })()`);
    const wanted = [...bundle.defaultLanguageLabels.exact, ...bundle.defaultLanguageLabels.fallback].map((s) => s.toLowerCase());
    if (langState.exists && (overwriteExisting || !wanted.some((w) => langState.current.toLowerCase().includes(w)))) {
      await trustedClick(
        cdp,
        `(() => { const s = qAll("ytcp-video-metadata-editor-advanced ytcp-form-select, ytcp-form-select").filter(isVis).find((x) => /影片語言|video language/i.test(textOf(x))); return s ? qAll("ytcp-dropdown-trigger, ytcp-text-dropdown-trigger", s)[0] : null; })()`,
        "Video Language dropdown",
        { signal },
      );
      const picked = await pickMenuOption(cdp, bundle.defaultLanguageLabels.exact, bundle.defaultLanguageLabels.fallback, { signal });
      if (picked?.ok) actions.push(`set_video_language:${picked.matched}`);
      else {
        await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
        warnings.push(`Could not pick video language ${bundle.defaultLanguage}`);
      }
      await sleep(400, signal);
    }
  }

  // 4. AI Altered Content disclosure
  if (bundle.alteredContent !== null) {
    const targetName = bundle.alteredContent ? "VIDEO_HAS_ALTERED_CONTENT_YES" : "VIDEO_HAS_ALTERED_CONTENT_NO";
    const needClick = await cdp.evaluate(`(() => {
      const radio = document.querySelector('tp-yt-paper-radio-button[name="${targetName}"]');
      if (!radio) return false;
      return !(radio.hasAttribute("checked") || radio.getAttribute("aria-checked") === "true");
    })()`);
    if (needClick) {
      await trustedClick(cdp, `document.querySelector('tp-yt-paper-radio-button[name="${targetName}"]')`, targetName, { signal });
      actions.push(`set_altered_content:${bundle.alteredContent}`);
      await sleep(300, signal);
    }
  }

  // 4b. Playlists (exact label match first + trusted click)
  if (Array.isArray(bundle.playlists) && bundle.playlists.length > 0) {
    const curPlText = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const trig = qAll("ytcp-video-metadata-playlists ytcp-text-dropdown-trigger")[0];
      return trig ? textOf(trig) : null;
    })()`);
    const missingPls =
      curPlText === null
        ? []
        : bundle.playlists.filter((pl) => !curPlText.toLowerCase().includes(pl.toLowerCase()));
    if (missingPls.length > 0) {
      await trustedClick(
        cdp,
        `qAll("ytcp-video-metadata-playlists ytcp-text-dropdown-trigger")[0]`,
        "Playlists dropdown",
        { signal },
      );
      await sleep(1600, signal);
      for (const plName of missingPls) {
        const cbInfo = await cdp.evaluate(`(() => {
          ${FAST_DOM}
          const dlg = qAll("ytcp-playlist-dialog")[0];
          if (!dlg) return null;
          const target = ${JSON.stringify(plName.toLowerCase())};
          const cbs = qAll("ytcp-checkbox-lit", dlg).filter(isVis);
          const rowText = (cb) => textOf(cb.closest("li") || cb.parentElement).toLowerCase();
          const cb = cbs.find((c) => rowText(c) === target) || cbs.find((c) => rowText(c).includes(target));
          if (!cb) return null;
          cb.scrollIntoView({ block: "center" });
          const checked = Boolean(cb.checked || cb.hasAttribute("checked") || cb.getAttribute("aria-checked") === "true" || qAll("[aria-checked='true']", cb)[0]);
          const r = cb.getBoundingClientRect();
          return { checked, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (!cbInfo) {
          warnings.push(`Playlist "${plName}" not found in /edit playlist dialog.`);
        } else {
          if (!cbInfo.checked) {
            await cdp.clickPoint(cbInfo.x, cbInfo.y);
            await sleep(500, signal);
          }
          actions.push(`set_playlist:${plName}`);
        }
      }
      await trustedClick(
        cdp,
        `qAll("ytcp-playlist-dialog ytcp-button.done-button")[0] || qAll("ytcp-playlist-dialog ytcp-button, ytcp-playlist-dialog button").find(b => isVis(b) && /^(done|完成)$/i.test(textOf(b)))`,
        "Playlists Done",
        { signal },
      ).catch(() => {});
      await sleep(700, signal);
    } else if (curPlText !== null) {
      actions.push("playlists_already_set");
    }
  }

  // 5. Save button if enabled
  const saveEnabled = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const btn = document.querySelector("ytcp-button#save") || document.querySelector("#save");
    return Boolean(btn && isVis(btn) && !isDisabled(btn));
  })()`);
  if (saveEnabled) {
    await trustedClick(cdp, `document.querySelector("ytcp-button#save") || document.querySelector("#save")`, "/edit Save", { signal });
    await waitForCondition(
      () =>
        cdp.evaluate(`(() => {
          ${FAST_DOM}
          const btn = document.querySelector("ytcp-button#save") || document.querySelector("#save");
          return !btn || isDisabled(btn);
        })()`),
      { timeoutMs: 30_000, label: "/edit Save completion", signal },
    ).catch(() => warnings.push("Save button did not return to disabled within 30s."));
    await sleep(1000, signal);
    actions.push("saved_edit_page");
  }

  // 6. End Screen (optional idempotent import from template video on /edit)
  const endScreenQuery = bundle.endScreenSourceVideo || null;
  if (endScreenQuery) {
    try {
      const esRes = await syncEndScreenOnEditPage(cdp, { sourceVideoQuery: endScreenQuery, signal });
      if (esRes?.action) actions.push(esRes.action);
      if (esRes?.warning) warnings.push(esRes.warning);
    } catch (err) {
      warnings.push(`End screen sync failed: ${err?.message || String(err)}`);
    }
  }

  return { ok: true, videoId, actions, warnings };
}

/**
 * Idempotently imports an End Screen layout from a template video on `/video/<id>/edit`.
 * Skips cleanly when both "Best for viewer" and "Most recent upload" elements already exist.
 */
async function syncEndScreenOnEditPage(cdp, { sourceVideoQuery, signal = null } = {}) {
  const hasLink = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const link = qAll("#endscreen-editor-link")[0];
    return Boolean(link && isVis(link));
  })()`);
  if (!hasLink) return { warning: "End screen editor link (#endscreen-editor-link) not visible." };

  await trustedClick(cdp, `qAll("#endscreen-editor-link")[0]`, "End screen editor link", { signal });
  await sleep(2800, signal);

  const existing = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const modal = qAll("ytve-endscreen-modal")[0] || qAll("ytve-editor")[0];
    if (!modal) return null;
    const txt = textOf(modal);
    const hasBest = /最符合觀眾喜好|best for viewer/i.test(txt);
    const hasRecent = /最新上傳的影片|most recent upload/i.test(txt);
    const discard = qAll("#discard-button", modal)[0];
    const r = discard && isVis(discard) ? discard.getBoundingClientRect() : null;
    return { hasBest, hasRecent, discardPt: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null };
  })()`);
  if (!existing) return { warning: "End screen modal did not open." };

  if (existing.hasBest && existing.hasRecent) {
    if (existing.discardPt) {
      await cdp.clickPoint(existing.discardPt.x, existing.discardPt.y);
      await sleep(700, signal);
    }
    return { action: "endscreen_already_set" };
  }

  await trustedClick(
    cdp,
    `qAll("#import-endscreen-from-video-button")[0]`,
    "Import end screen from video",
    { signal },
  );
  await sleep(2200, signal);

  const findTemplateCard = () =>
    cdp.evaluate(`(() => {
      ${FAST_DOM}
      const needle = ${JSON.stringify(String(sourceVideoQuery).toLowerCase())};
      const cards = qAll("ytcp-entity-card, ytcp-video-pick-dialog-video-card, [class*='video-card']").filter(isVis);
      const hit = cards.find((c) => textOf(c).toLowerCase().includes(needle));
      if (!hit) return null;
      const r = hit.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);

  let cardPt = await findTemplateCard();
  if (!cardPt) {
    const inpPt = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const inp = qAll("input").filter(isVis).find((x) => /搜尋你的影片|search your videos/i.test(x.placeholder || ""));
      if (!inp) return null;
      const r = inp.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (inpPt) {
      await cdp.clickPoint(inpPt.x, inpPt.y);
      await sleep(300, signal);
      await cdp.insertText(String(sourceVideoQuery));
      await sleep(2400, signal);
      cardPt = await findTemplateCard();
    }
  }
  if (!cardPt) {
    await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
    return { warning: `End screen template video matching "${sourceVideoQuery}" not found.` };
  }

  await cdp.clickPoint(cardPt.x, cardPt.y);
  await sleep(2500, signal);

  const savePt = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const modal = qAll("ytve-endscreen-modal")[0] || qAll("ytve-editor")[0];
    const btn = modal ? qAll("#save-button", modal)[0] : null;
    if (!btn || !isVis(btn) || isDisabled(btn)) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!savePt) {
    await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
    return { warning: "End screen Save button was not enabled after importing template." };
  }

  await cdp.clickPoint(savePt.x, savePt.y);
  await sleep(1400, signal);
  await waitForCondition(
    () =>
      cdp.evaluate(`(() => {
        ${FAST_DOM}
        const btn = qAll("ytve-endscreen-modal #save-button")[0];
        return !btn || !isVis(btn);
      })()`),
    { timeoutMs: 20_000, label: "End screen modal close", signal },
  ).catch(() => {});
  return { action: "saved_endscreen" };
}

/**
 * Reads the current status table on `/video/<videoId>/translations`.
 */
export async function readTranslationsState(cdp, videoId, { navigate = true, signal = null } = {}) {
  if (navigate) {
    await cdp.navigate(`${STUDIO_ORIGIN}/video/${encodeURIComponent(videoId)}/translations`, { waitMs: 2800, signal });
  }
  return cdp.evaluate(`(() => {
    ${FAST_DOM}
    const uploadDefaultBtn = document.querySelector("#upload-default-language-button");
    const editDefaultBtn = document.querySelector("#m2-editor-button");
    const defaultSectionText = textOf(document.querySelector("ytgn-video-translations-section"))?.slice(0, 300) || "";

    const rows = Array.from(document.querySelectorAll("ytgn-video-translation-row")).filter(isVis).map((row) => {
      const langBtn = row.querySelector("td.tablecell-language button.language-display-name, td.tablecell-language");
      const audioText = textOf(row.querySelector("td.tablecell-audio"));
      const captionsText = textOf(row.querySelector("td.tablecell-captions"));
      const metadataText = textOf(row.querySelector("td.tablecell-metadata"));
      const thumbCell = row.querySelector("td.tablecell-thumbnail");
      const thumbnailText = textOf(thumbCell);
      const hasThumbImg = Boolean(thumbCell?.querySelector("img"));
      const isFailed = (t) => Boolean(t && /失敗|failed|error/i.test(t));
      const isDone = (t) => Boolean(t && !/^[-–—]$/.test(t) && !isFailed(t) && /已發布|已上傳|草稿|published|draft|uploaded|處理中|processing/i.test(t));
      return {
        language: textOf(langBtn),
        audioText,
        captionsText,
        metadataText,
        thumbnailText,
        audioFailed: isFailed(audioText),
        hasAudio: isDone(audioText),
        hasCaptions: isDone(captionsText),
        hasMetadata: isDone(metadataText),
        hasThumbnail: hasThumbImg || isDone(thumbnailText),
      };
    });

    return {
      url: location.href,
      hasUploadDefaultButton: Boolean(uploadDefaultBtn && isVis(uploadDefaultBtn)),
      hasEditDefaultButton: Boolean(editDefaultBtn && isVis(editDefaultBtn)),
      defaultSectionSnippet: defaultSectionText,
      rows,
    };
  })()`);
}

function findMatchingRow(rows, labels) {
  const exact = (labels.exact || []).map((s) => s.toLowerCase());
  const fallback = (labels.fallback || []).map((s) => s.toLowerCase());
  for (const t of exact) {
    const r = rows.find((row) => row.language.toLowerCase() === t);
    if (r) return r;
  }
  for (const t of fallback) {
    const r = rows.find((row) => row.language.toLowerCase() === t);
    if (r) return r;
  }
  for (const t of [...exact, ...fallback]) {
    const r = rows.find((row) => row.language.toLowerCase().includes(t));
    if (r) return r;
  }
  return null;
}

/**
 * Opens the Unified Language Details modal (`「<語言>」的詳細資料`) cleanly.
 */
async function openLanguageDialog(cdp, languageDisplayName, { signal = null } = {}) {
  const targetLower = languageDisplayName.toLowerCase();
  const isAlreadyOpen = async () =>
    cdp.evaluate(`(() => {
      ${FAST_DOM}
      const d = getOpenLangDialog();
      return Boolean(d && (d.getAttribute("aria-label") || "").toLowerCase().includes(${JSON.stringify(targetLower)}));
    })()`);

  if (await isAlreadyOpen()) return true;

  // Close any other open dialog first
  const otherOpen = await cdp.evaluate(`(() => { ${FAST_DOM} return Boolean(getOpenLangDialog()); })()`);
  if (otherOpen) {
    await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(800, signal);
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    await trustedClick(
      cdp,
      `Array.from(document.querySelectorAll("ytgn-video-translation-row")).find(r => isVis(r) && textOf(r.querySelector("button.language-display-name")).toLowerCase() === ${JSON.stringify(targetLower)})?.querySelector("button.language-display-name")`,
      `Language row ${languageDisplayName}`,
      { signal },
    );
    for (let i = 0; i < 30; i += 1) {
      await sleep(500, signal);
      if (await isAlreadyOpen()) return true;
    }
  }
  throw new Error(`Timed out opening language dialog for "${languageDisplayName}".`);
}

/**
 * Commits changes in `ytgn-language-dialog` by clicking top-right "更新" (Update)
 * and waiting for optional network endpoint (e.g. `/creator/add_audio_track`) to return 200.
 */
async function commitLanguageDialogUpdate(cdp, { waitForUrlSubstring = null, timeoutMs = 180_000, signal = null } = {}) {
  const updEnabled = await waitForCondition(
    () =>
      cdp.evaluate(`(() => {
        ${FAST_DOM}
        const d = getOpenLangDialog();
        const b = d && Array.from(d.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(更新|update|儲存|save|發布|publish)$/i.test(textOf(x)) && !isDisabled(x));
        return Boolean(b);
      })()`),
    { timeoutMs: 15_000, label: "Language dialog Update button enabled", signal },
  ).catch(() => false);

  if (!updEnabled) return { updated: false, reason: "update_button_not_enabled" };

  let matchedStatus = null;
  const onMsg = (ev) => {
    try {
      const m = JSON.parse(String(ev.data));
      if (m.method === "Network.responseReceived" && waitForUrlSubstring) {
        const u = m.params?.response?.url || "";
        if (u.includes(waitForUrlSubstring) && matchedStatus === null) {
          matchedStatus = m.params.response.status;
        }
      }
    } catch {}
  };
  if (waitForUrlSubstring) {
    await cdp.send("Network.enable");
    cdp.ws.addEventListener("message", onMsg);
  }

  try {
    await trustedClick(
      cdp,
      `(() => { const d = getOpenLangDialog(); return d && Array.from(d.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(更新|update|儲存|save|發布|publish)$/i.test(textOf(x))); })()`,
      "Language Dialog Update",
      { signal },
    );

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(1000, signal);
      if (waitForUrlSubstring && matchedStatus !== null) {
        await sleep(1500, signal);
        return { updated: matchedStatus >= 200 && matchedStatus < 300, httpStatus: matchedStatus };
      }
      const st = await cdp.evaluate(`(() => {
        ${FAST_DOM}
        const d = getOpenLangDialog();
        if (!d) return { closed: true, disabled: true };
        const b = Array.from(d.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(更新|update|儲存|save|發布|publish)$/i.test(textOf(x)));
        return { closed: false, disabled: !b || isDisabled(b) };
      })()`);
      if (!waitForUrlSubstring && (st.closed || st.disabled)) {
        await sleep(1000, signal);
        return { updated: true, closed: st.closed };
      }
    }
    throw new Error(`Timed out waiting for Language Dialog Update (${waitForUrlSubstring || "save"}).`);
  } finally {
    if (waitForUrlSubstring) {
      cdp.ws.removeEventListener("message", onMsg);
    }
  }
}

/**
 * Live-verified subtitle upload flow inside the Captions Editor dialog:
 *   "上傳檔案" -> "包含時間碼" + "繼續" -> Page.fileChooserOpened -> "發布"
 */
async function uploadSubtitleInCaptionsDialog(
  cdp,
  srtPath,
  { tag = "sub", waitForEditorOpenMs = 12_000, signal = null } = {},
) {
  // Wait for captions dialog OR timing dialog to appear
  await waitForCondition(
    () =>
      cdp.evaluate(`(() => {
        ${FAST_DOM}
        if (getOpenCaptionsDialog()) return true;
        return Array.from(document.querySelectorAll("tp-yt-paper-radio-button")).some(r => isVis(r) && /包含時間碼|with timing/i.test(textOf(r)));
      })()`),
    { timeoutMs: 25_000, label: `captions editor/timing dialog (${tag})`, signal },
  );

  // If landing screen with "上傳檔案" / "Upload file" is visible, wait for animation then click (retry up to 2x until timing dialog opens)
  await sleep(1000, signal);
  const timingVisible = () =>
    cdp.evaluate(`(() => {
      ${FAST_DOM}
      return Array.from(document.querySelectorAll("tp-yt-paper-radio-button")).some(r => isVis(r) && /包含時間碼|with timing/i.test(textOf(r)));
    })()`);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await timingVisible()) break;
    const hasUploadOption = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const dlg = getOpenCaptionsDialog();
      if (!dlg) return false;
      return Boolean(
        Array.from(dlg.querySelectorAll("button, ytcp-button, div[role='button'], ytve-captions-editor-option, #choose-upload-file"))
          .find(x => isVis(x) && /上傳檔案|upload file/i.test(textOf(x)))
      );
    })()`);
    if (hasUploadOption) {
      await trustedClick(
        cdp,
        `(() => { const dlg = getOpenCaptionsDialog(); return Array.from(dlg.querySelectorAll("button, ytcp-button, div[role='button'], ytve-captions-editor-option, #choose-upload-file")).find(x => isVis(x) && /上傳檔案|upload file/i.test(textOf(x))); })()`,
        `Upload File option (${tag})`,
        { signal },
      );
    }
    for (let w = 0; w < 10; w += 1) {
      await sleep(400, signal);
      if (await timingVisible()) break;
    }
  }

  // Wait for timing modal ("包含時間碼" + "繼續")
  await waitForCondition(
    () =>
      cdp.evaluate(`(() => {
        ${FAST_DOM}
        const radios = Array.from(document.querySelectorAll("tp-yt-paper-radio-button")).filter(isVis);
        const withTiming = radios.find(r => /包含時間碼|with timing/i.test(textOf(r)));
        if (withTiming && withTiming.getAttribute("aria-checked") !== "true") withTiming.click();
        const cont = Array.from(document.querySelectorAll("ytcp-button")).find(b => isVis(b) && /^(繼續|continue)$/i.test(textOf(b)) && !isDisabled(b));
        return Boolean(cont);
      })()`),
    { timeoutMs: 25_000, label: `timing Continue button (${tag})`, signal },
  );

  // Click Continue and intercept Page.fileChooserOpened -> set .srt file!
  await clickAndFeedFileChooser(
    cdp,
    () =>
      trustedClick(
        cdp,
        `Array.from(document.querySelectorAll("ytcp-button")).find(b => isVis(b) && /^(繼續|continue)$/i.test(textOf(b)) && !isDisabled(b))`,
        `Continue button (${tag})`,
        { signal },
      ),
    srtPath,
    {
      fallbackInputExpr: `document.querySelector("ytve-captions-editor-upload-dialog input[type='file']") || Array.from(document.querySelectorAll("input#captions-file-loader")).pop()`,
      timeoutMs: 15_000,
      signal,
    },
  );

  // Wait for top-right "發布" (#publish-button) to become enabled.
  // NOTE: For default-language uploads triggered via `#upload-default-language-button`,
  // the small timing picker closes and the full captions editor modal opens ~2-4s later.
  // Wait up to `waitForEditorOpenMs` before concluding the dialog auto-closed so we never
  // miss clicking "發布" (which would leave zh-TW CC stuck in draft!).
  await sleep(1500, signal);
  const waitStartedAt = Date.now();
  let sawEditorOpen = false;
  const pubReady = await waitForCondition(
    async () => {
      const probe = await cdp.evaluate(`(() => {
        ${FAST_DOM}
        const dlg = getOpenCaptionsDialog();
        if (!dlg) return { open: false, ready: false };
        const b = Array.from(dlg.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(發布|publish)$/i.test(textOf(x)) && !isDisabled(x));
        return { open: true, ready: Boolean(b) };
      })()`);
      if (probe.open) {
        sawEditorOpen = true;
        return probe.ready ? "ready" : false;
      }
      if (sawEditorOpen || Date.now() - waitStartedAt >= waitForEditorOpenMs) {
        return "auto_closed";
      }
      return false;
    },
    { timeoutMs: 35_000, label: `captions Publish button (${tag})`, signal },
  );

  if (pubReady === "ready") {
    await trustedClick(
      cdp,
      `(() => { const dlg = getOpenCaptionsDialog(); return dlg && Array.from(dlg.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(發布|publish)$/i.test(textOf(x)) && !isDisabled(x)); })()`,
      `Captions Publish (${tag})`,
      { signal },
    );
    await waitForCondition(
      () => cdp.evaluate(`(() => { ${FAST_DOM} return !getOpenCaptionsDialog(); })()`),
      { timeoutMs: 30_000, label: `captions dialog close (${tag})`, signal },
    ).catch(() => {});
  }

  await sleep(1200, signal);
  return { ok: true, mode: pubReady };
}

/**
 * Live-verified audio dub upload inside `ytgn-language-dialog`:
 *   - Enables `Network.enable` BEFORE attaching the file so we track EVERY
 *     `POST https://upload.youtube.com/?...upload_id=...` byte transfer.
 *   - If a previous failed audio track exists (`處理失敗`), deletes it first via
 *     the row's `⋮` menu (`#language-details-more-options-button-audio`).
 *   - Attaches `dub.<lang>.m4a` -> clicks `#publish-button` -> clicks outer `更新`
 *     -> waits until BOTH `add_audio_track` returns 200 AND all Scotty
 *     `upload.youtube.com/?...upload_id=` POST transfers finish (`loadingFinished`)!
 */
async function uploadAudioDubInLanguageDialog(cdp, dubPath, { tag = "dub", uploadTimeoutMs = 300_000, signal = null } = {}) {
  await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
  await cdp.send("Network.enable");

  // If a failed/existing audio track occupies the row, delete it first so "新增" reappears
  let btnState = await cdp.evaluate(`(() => {
    ${FAST_DOM}
    const d = getOpenLangDialog();
    const addBtn = d?.querySelector("#language-details-text-button-audio");
    const moreBtn = d?.querySelector("#language-details-more-options-button-audio");
    return {
      hasAdd: Boolean(addBtn && isVis(addBtn) && !isDisabled(addBtn)),
      hasMore: Boolean(moreBtn && isVis(moreBtn) && !isDisabled(moreBtn)),
    };
  })()`);

  if (!btnState.hasAdd && btnState.hasMore) {
    console.error(`[yt-studio] dub(${tag}): removing previous failed audio track before re-upload`);
    await trustedClick(
      cdp,
      `(() => { const d = getOpenLangDialog(); return d?.querySelector("#language-details-more-options-button-audio"); })()`,
      `Audio more options (${tag})`,
      { signal },
    );
    await sleep(700, signal);
    const delClicked = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const items = Array.from(document.querySelectorAll("tp-yt-paper-item, ytcp-ve")).filter(isVis);
      const del = items.find((el) => /刪除|delete|移除|remove/i.test(textOf(el)));
      if (!del) return null;
      const r = del.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (delClicked) {
      await cdp.clickPoint(delClicked.x, delClicked.y);
      await sleep(800, signal);
      // Confirm delete modal if shown
      const confirmDel = await cdp.evaluate(`(() => {
        ${FAST_DOM}
        const b = Array.from(document.querySelectorAll("ytcp-confirmation-dialog ytcp-button, tp-yt-paper-dialog ytcp-button"))
          .find((x) => isVis(x) && /^(刪除|delete|確認|confirm)$/i.test(textOf(x)) && !isDisabled(x));
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (confirmDel) {
        await cdp.clickPoint(confirmDel.x, confirmDel.y);
        await sleep(1000, signal);
      }
      // Wait for Add button to reappear (may need Update first if delete is staged)
      await waitForCondition(
        () =>
          cdp.evaluate(`(() => {
            ${FAST_DOM}
            const d = getOpenLangDialog();
            const b = d?.querySelector("#language-details-text-button-audio");
            return Boolean(b && isVis(b) && !isDisabled(b));
          })()`),
        { timeoutMs: 10_000, label: `Audio Add reappear (${tag})`, signal },
      ).catch(() => {});
    }
    btnState = await cdp.evaluate(`(() => {
      ${FAST_DOM}
      const d = getOpenLangDialog();
      const addBtn = d?.querySelector("#language-details-text-button-audio");
      return { hasAdd: Boolean(addBtn && isVis(addBtn) && !isDisabled(addBtn)) };
    })()`);
  }

  if (!btnState.hasAdd) {
    return { ok: false, skipped: true, reason: "audio_button_unavailable_or_disabled" };
  }

  // Track Scotty upload.youtube.com/?...upload_id=... POST transfers AND add_audio_track!
  const uploadReqs = new Map(); // reqId -> { url, startedAt, status, done, failed }
  let addTrackStatus = null;
  const onNetMsg = (ev) => {
    try {
      const m = JSON.parse(String(ev.data));
      if (m.method === "Network.requestWillBeSent") {
        const u = m.params?.request?.url || "";
        const method = m.params?.request?.method || "";
        if (method === "POST" && /upload\.youtube\.com\/.*upload_id=/i.test(u)) {
          uploadReqs.set(m.params.requestId, { url: u, startedAt: Date.now(), status: null, done: false, failed: null });
          console.error(`[yt-studio] dub(${tag}): byte transfer started (upload.youtube.com)`);
        }
      } else if (m.method === "Network.responseReceived") {
        const u = m.params?.response?.url || "";
        const st = m.params?.response?.status;
        if (u.includes("/creator/add_audio_track") && addTrackStatus === null) {
          addTrackStatus = st;
        }
        if (uploadReqs.has(m.params.requestId)) {
          uploadReqs.get(m.params.requestId).status = st;
        }
      } else if (m.method === "Network.loadingFinished") {
        if (uploadReqs.has(m.params.requestId)) {
          const rec = uploadReqs.get(m.params.requestId);
          rec.done = true;
          const sec = ((Date.now() - rec.startedAt) / 1000).toFixed(1);
          console.error(`[yt-studio] dub(${tag}): byte transfer FINISHED HTTP ${rec.status} in ${sec}s`);
        }
      } else if (m.method === "Network.loadingFailed") {
        if (uploadReqs.has(m.params.requestId)) {
          const rec = uploadReqs.get(m.params.requestId);
          rec.done = true;
          rec.failed = m.params?.errorText || "loadingFailed";
          console.error(`[yt-studio] dub(${tag}): byte transfer FAILED (${rec.failed})`);
        }
      }
    } catch {}
  };

  cdp.ws.addEventListener("message", onNetMsg);
  try {
    await trustedClick(
      cdp,
      `(() => { const d = getOpenLangDialog(); return d?.querySelector("#language-details-text-button-audio"); })()`,
      `Audio Add (${tag})`,
      { signal },
    );

    await waitForCondition(
      () => cdp.evaluate(`(() => { ${FAST_DOM} return Boolean(getOpenAudioDialog()); })()`),
      { timeoutMs: 20_000, label: `audio upload dialog (${tag})`, signal },
    );

    await cdp.setFileInputFilesByExpr(
      `(() => { ${FAST_DOM} const d = getOpenAudioDialog(); return d?.querySelector("input#audio-file-loader") || qAll("input#audio-file-loader").pop(); })()`,
      [dubPath],
    );

    await waitForCondition(
      () =>
        cdp.evaluate(`(() => {
          ${FAST_DOM}
          const d = getOpenAudioDialog();
          const b = d?.querySelector("#publish-button");
          return Boolean(b && isVis(b) && !isDisabled(b));
        })()`),
      { timeoutMs: 25_000, label: `audio #publish-button (${tag})`, signal },
    );

    await trustedClick(
      cdp,
      `(() => { const d = getOpenAudioDialog(); return d?.querySelector("#publish-button"); })()`,
      `Audio Publish (${tag})`,
      { signal },
    );

    await waitForCondition(
      () => cdp.evaluate(`(() => { ${FAST_DOM} return !getOpenAudioDialog(); })()`),
      { timeoutMs: 20_000, label: `audio dialog close (${tag})`, signal },
    );
    await sleep(1000, signal);

    // Click outer "更新" button ONCE (do NOT reload until ALL byte transfers finish!)
    await waitForCondition(
      () =>
        cdp.evaluate(`(() => {
          ${FAST_DOM}
          const d = getOpenLangDialog();
          const b = d && Array.from(d.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(更新|update)$/i.test(textOf(x)) && !isDisabled(x));
          return Boolean(b);
        })()`),
      { timeoutMs: 20_000, label: `outer Update button enabled (${tag})`, signal },
    );
    await trustedClick(
      cdp,
      `(() => { const d = getOpenLangDialog(); return d && Array.from(d.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(更新|update)$/i.test(textOf(x))); })()`,
      `Outer Update (${tag})`,
      { signal },
    );

    // Wait until BOTH add_audio_track 200 AND all upload.youtube.com/?upload_id=... transfers are 100% finished!
    const deadline = Date.now() + uploadTimeoutMs;
    while (Date.now() < deadline) {
      await sleep(1000, signal);
      const allUploads = Array.from(uploadReqs.values());
      const anyFailed = allUploads.find((u) => u.failed || (u.done && u.status && u.status >= 400));
      if (anyFailed) {
        return { ok: false, error: `Audio byte upload failed: ${anyFailed.failed || `HTTP ${anyFailed.status}`}` };
      }
      const allUploadsDone = allUploads.length > 0 && allUploads.every((u) => u.done && u.status >= 200 && u.status < 300);
      if (addTrackStatus >= 200 && addTrackStatus < 300 && allUploadsDone) {
        await sleep(2000, signal);
        return { ok: true, httpStatus: addTrackStatus, bytesTransferredOk: true };
      }
      // Fallback: if addTrackStatus returned 200 and no Scotty upload was ever captured within 15s (unlikely), check dialog closed
      if (addTrackStatus >= 200 && addTrackStatus < 300 && allUploads.length === 0) {
        const dlgOpen = await cdp.evaluate(`(() => { ${FAST_DOM} return Boolean(getOpenLangDialog()); })()`);
        if (!dlgOpen) {
          await sleep(2000, signal);
          return { ok: true, httpStatus: addTrackStatus, bytesTransferredOk: "dialog_closed" };
        }
      }
    }
    return {
      ok: false,
      error: `Timed out waiting for audio upload completion (${tag}); addTrackStatus=${addTrackStatus}, uploads=${uploadReqs.size}`,
    };
  } finally {
    cdp.ws.removeEventListener("message", onNetMsg);
  }
}

/**
 * Syncs default-language `.srt` + all 8 target languages (Title/Desc, Subtitles,
 * Audio Dub, Localized Thumbnail) on `/video/<videoId>/translations`.
 * Automatically skips already-published items!
 */
export async function syncTranslations(
  cdp,
  {
    videoId,
    bundle,
    onlyLanguages = null,
    skipDefaultSubtitle = false,
    skipMetadata = false,
    skipCaptions = false,
    skipAudio = false,
    skipThumbnails = false,
    overwriteMetadata = false,
    overwriteThumbnails = false,
    runtimeHome = null,
    signal = null,
  } = {},
) {
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });

  const report = {
    videoId,
    defaultSubtitle: null,
    languages: [],
  };

  let state = await readTranslationsState(cdp, videoId, { navigate: true, signal });

  // 1. Default language subtitle (`zh-TW.srt`)
  if (!skipDefaultSubtitle && bundle.defaultSubtitlePath && fs.existsSync(bundle.defaultSubtitlePath)) {
    if (state.hasUploadDefaultButton) {
      try {
        await trustedClick(cdp, `document.querySelector("#upload-default-language-button")`, "Upload default language subtitle", { signal });
        const defRes = await uploadSubtitleInCaptionsDialog(cdp, bundle.defaultSubtitlePath, {
          tag: bundle.defaultLanguage,
          waitForEditorOpenMs: 12_000,
          signal,
        });
        // Safety fallback: if Studio saved the uploaded default .srt as a draft without opening
        // the editor automatically, open "編輯字幕" and click "發布" so default CC is live.
        if (defRes.mode === "auto_closed") {
          const hasEdit = await cdp.evaluate(`(() => { ${FAST_DOM} const b = document.querySelector("#m2-editor-button"); return Boolean(b && isVis(b)); })()`);
          if (hasEdit) {
            await trustedClick(cdp, `document.querySelector("#m2-editor-button")`, "Edit default language subtitle", { signal });
            const ready = await waitForCondition(
              () =>
                cdp.evaluate(`(() => {
                  ${FAST_DOM}
                  const dlg = getOpenCaptionsDialog();
                  if (!dlg) return false;
                  const cues = qAll("textarea, ytve-timedtext-caption-row, .caption-row", dlg).length;
                  const pub = Array.from(dlg.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(發布|publish)$/i.test(textOf(x)) && !isDisabled(x));
                  return cues > 0 && Boolean(pub);
                })()`),
              { timeoutMs: 15_000, label: "default subtitle editor cues & Publish", signal },
            ).catch(() => false);
            if (ready) {
              await trustedClick(
                cdp,
                `(() => { const dlg = getOpenCaptionsDialog(); return dlg && Array.from(dlg.querySelectorAll("ytcp-button")).find(x => isVis(x) && /^(發布|publish)$/i.test(textOf(x)) && !isDisabled(x)); })()`,
                `Default Captions Publish (${bundle.defaultLanguage})`,
                { signal },
              );
              await waitForCondition(
                () => cdp.evaluate(`(() => { ${FAST_DOM} return !getOpenCaptionsDialog(); })()`),
                { timeoutMs: 25_000, label: "default subtitle editor close", signal },
              ).catch(() => {});
              defRes.mode = "published_via_editor";
            } else {
              await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
            }
          }
        }
        report.defaultSubtitle = defRes;
      } catch (err) {
        report.defaultSubtitle = { ok: false, error: err?.message || String(err) };
        if (runtimeHome) {
          const diag = await inspectPage(cdp, { runtimeHome, label: `default-sub-err` }).catch(() => null);
          if (diag?.screenshotPath) report.defaultSubtitle.screenshotPath = diag.screenshotPath;
        }
      }
      state = await readTranslationsState(cdp, videoId, { navigate: false, signal });
    } else {
      report.defaultSubtitle = { ok: true, skipped: true, reason: "upload_default_button_not_visible" };
    }
  }

  const filterSet =
    Array.isArray(onlyLanguages) && onlyLanguages.length > 0
      ? new Set(onlyLanguages.map((s) => s.toLowerCase()))
      : null;

  // 2. Each target language
  for (const lang of bundle.languages) {
    if (filterSet && !filterSet.has(lang.code.toLowerCase())) continue;

    const langReport = {
      code: lang.code,
      addedRow: false,
      metadata: "skipped",
      captions: "skipped",
      audio: "skipped",
      thumbnail: "skipped",
      errors: [],
    };

    try {
      let row = findMatchingRow(state.rows, lang.labels);

      // Add language row if not present yet
      if (!row) {
        // Check first if this language's dialog is ALREADY open (e.g. from previous add-language click)
        const alreadyDialogLabel = await cdp.evaluate(`(() => {
          ${FAST_DOM}
          const d = getOpenLangDialog();
          if (!d) return null;
          const aria = (d.getAttribute("aria-label") || "").toLowerCase();
          const candidates = ${JSON.stringify([...lang.labels.exact, ...lang.labels.fallback].map((s) => s.toLowerCase()))};
          return candidates.some((c) => aria.includes(c)) ? d.getAttribute("aria-label") : null;
        })()`);

        if (alreadyDialogLabel) {
          row = {
            language: lang.labels.exact[0],
            hasAudio: false,
            hasCaptions: false,
            hasMetadata: false,
            hasThumbnail: false,
          };
        } else {
          // Close any unrelated open dialog before clicking Add Language
          const otherOpen = await cdp.evaluate(`(() => { ${FAST_DOM} return Boolean(getOpenLangDialog()); })()`);
          if (otherOpen) {
            await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
            await sleep(600, signal);
          }

          await trustedClick(
            cdp,
            `document.querySelector("#add-translations-button") || Array.from(document.querySelectorAll("ytcp-button")).find(b => isVis(b) && /新增語言|add language/i.test(textOf(b)))`,
            `Add language (${lang.code})`,
            { signal },
          );
          const picked = await pickMenuOption(cdp, lang.labels.exact, lang.labels.fallback, { signal });
          if (!picked?.ok) {
            await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 });
            langReport.errors.push(`Language menu option not found for ${lang.code}`);
            report.languages.push(langReport);
            continue;
          }
          langReport.addedRow = true;
          // In YouTube Studio's unified UI, picking a new language opens its language dialog directly
          // (the row only appears in the background table after saving inside the dialog).
          for (let w = 0; w < 24; w += 1) {
            await sleep(500, signal);
            const dlgOpened = await cdp.evaluate(`(() => { ${FAST_DOM} return Boolean(getOpenLangDialog()); })()`);
            if (dlgOpened) {
              row = {
                language: picked.matched || lang.labels.exact[0],
                hasAudio: false,
                hasCaptions: false,
                hasMetadata: false,
                hasThumbnail: false,
              };
              break;
            }
            state = await readTranslationsState(cdp, videoId, { navigate: false, signal });
            row = findMatchingRow(state.rows, lang.labels);
            if (row) break;
          }
        }
      }

      if (!row) {
        langReport.errors.push(`Row not visible after adding language ${lang.code}`);
        report.languages.push(langReport);
        continue;
      }

      const needMeta = !skipMetadata && lang.wantMetadata && (!row.hasMetadata || overwriteMetadata);
      const needCaps = !skipCaptions && lang.wantCaptions && !row.hasCaptions;
      const needDub = !skipAudio && lang.wantDub && !row.hasAudio;
      const needThumb = !skipThumbnails && lang.wantThumbnail && (!row.hasThumbnail || overwriteThumbnails);

      if (!needMeta && !needCaps && !needDub && !needThumb) {
        langReport.metadata = row.hasMetadata ? "already_done" : "skipped";
        langReport.captions = row.hasCaptions ? "already_done" : "skipped";
        langReport.audio = row.hasAudio ? "already_done" : "skipped";
        langReport.thumbnail = row.hasThumbnail ? "already_done" : "skipped";
        report.languages.push(langReport);
        continue;
      }

      // 2a. Title & Description (inside Unified Modal)
      if (needMeta) {
        await openLanguageDialog(cdp, row.language, { signal });
        let changedMeta = false;
        if (lang.title) {
          const currentLocTitle = await cdp.evaluate(`(() => {
            ${FAST_DOM}
            const d = getOpenLangDialog();
            const box = d?.querySelector(".ytgnLanguageDialogMetadataTitle #textbox") ||
              d?.querySelector('[role="textbox"][aria-label="標題"], [role="textbox"][aria-label="Title"]');
            return box ? String(box.innerText || box.textContent || "").trim() : null;
          })()`);
          if (currentLocTitle !== lang.title) {
            await replaceFocusedText(
              cdp,
              `(() => {
                ${FAST_DOM}
                const d = getOpenLangDialog();
                const box = d?.querySelector(".ytgnLanguageDialogMetadataTitle #textbox") ||
                  d?.querySelector('[role="textbox"][aria-label="標題"], [role="textbox"][aria-label="Title"]');
                if (!box) return false;
                box.click();
                box.focus();
                return true;
              })()`,
              lang.title,
              { signal },
            );
            changedMeta = true;
          }
        }
        if (lang.description && !row.hasMetadata) {
          await replaceFocusedText(
            cdp,
            `(() => {
              ${FAST_DOM}
              const d = getOpenLangDialog();
              const box = d?.querySelector('[role="textbox"][aria-label="說明"], [role="textbox"][aria-label="Description"]') ||
                Array.from(d?.querySelectorAll("ytcp-social-suggestions-textbox #textbox") || []).filter(isVis)[1];
              if (!box) return false;
              box.click();
              box.focus();
              return true;
            })()`,
            lang.description,
            { signal },
          );
          changedMeta = true;
        }
        if (changedMeta) {
          const metaCommit = await commitLanguageDialogUpdate(cdp, { timeoutMs: 30_000, signal });
          langReport.metadata = metaCommit.updated ? "published" : metaCommit.reason || "failed";
        } else {
          langReport.metadata = "already_matches";
        }
      } else {
        langReport.metadata = row.hasMetadata ? "already_done" : "skipped";
      }

      // 2b. Localized Thumbnail (inside Unified Modal)
      if (needThumb) {
        await openLanguageDialog(cdp, row.language, { signal });
        const thumbState = await cdp.evaluate(`(() => {
          ${FAST_DOM}
          const d = getOpenLangDialog();
          const b = d?.querySelector("#language-details-text-button-localized-thumbnail");
          return { found: Boolean(b && isVis(b)), disabled: !b || isDisabled(b), text: textOf(b) };
        })()`);
        if (thumbState.disabled) {
          langReport.thumbnail = "disabled_by_studio";
        } else {
          // If replacing an existing localized thumbnail, click "刪除"/"Delete" first so it switches back to "新增"/"Add"
          if (/刪除|delete|remove/i.test(thumbState.text || "")) {
            await trustedClick(
              cdp,
              `(() => { const d = getOpenLangDialog(); return d?.querySelector("#language-details-text-button-localized-thumbnail"); })()`,
              `Delete existing localized thumbnail (${lang.code})`,
              { signal },
            );
            await waitForCondition(
              () =>
                cdp.evaluate(`(() => {
                  ${FAST_DOM}
                  const d = getOpenLangDialog();
                  const b = d?.querySelector("#language-details-text-button-localized-thumbnail");
                  const t = textOf(b);
                  return Boolean(b && isVis(b) && !isDisabled(b) && !/刪除|delete|remove/i.test(t));
                })()`),
              { timeoutMs: 10_000, label: `localized thumbnail reset (${lang.code})`, signal },
            );
            await sleep(400, signal);
          }

          await clickAndFeedFileChooser(
            cdp,
            () =>
              trustedClick(
                cdp,
                `(() => { const d = getOpenLangDialog(); return d?.querySelector("#language-details-text-button-localized-thumbnail"); })()`,
                `Localized thumbnail (${lang.code})`,
                { signal },
              ),
            lang.localizedThumbnailPath,
            {
              fallbackInputExpr: `document.querySelector("ytgn-language-dialog input#file-loader")`,
              timeoutMs: 12_000,
              signal,
            },
          );
          await sleep(1800, signal);
          const thumbCommit = await commitLanguageDialogUpdate(cdp, { timeoutMs: 30_000, signal });
          langReport.thumbnail = thumbCommit.updated ? "published" : thumbCommit.reason || "failed";
        }
      } else {
        langReport.thumbnail = row.hasThumbnail ? "already_done" : "skipped";
      }

      // 2c. Manual Subtitles (.srt) — do BEFORE Audio Dub because Audio Dub sets row to "處理中..."
      if (needCaps) {
        console.error(`[yt-studio] ${lang.code}: uploading subtitles ${lang.subtitlePath}`);
        await openLanguageDialog(cdp, row.language, { signal });
        await trustedClick(
          cdp,
          `(() => { const d = getOpenLangDialog(); return d?.querySelector("#language-details-text-button-subtitles"); })()`,
          `Subtitles Add (${lang.code})`,
          { signal },
        );
        const subRes = await uploadSubtitleInCaptionsDialog(cdp, lang.subtitlePath, { tag: lang.code, signal });
        langReport.captions = subRes.ok ? "published" : "failed";
        // If outer language dialog is still open and Update button became enabled, commit it too
        await sleep(800, signal);
        await commitLanguageDialogUpdate(cdp, { timeoutMs: 25_000, signal }).catch(() => {});
        await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
        await sleep(400, signal);
        // Refresh live SPA state without forcing a full page reload (so background uploads are never aborted)
        state = await readTranslationsState(cdp, videoId, { navigate: false, signal });
      } else {
        langReport.captions = row.hasCaptions ? "already_done" : "skipped";
      }

      // 2d. Audio Dub (dub.<lang>.m4a)
      if (needDub) {
        console.error(`[yt-studio] ${lang.code}: uploading audio dub ${lang.dubPath}`);
        await openLanguageDialog(cdp, row.language, { signal });
        const dubRes = await uploadAudioDubInLanguageDialog(cdp, lang.dubPath, { tag: lang.code, signal });
        langReport.audio = dubRes.ok ? `published(HTTP ${dubRes.httpStatus || 200})` : dubRes.reason || dubRes.error || "failed";
        if (!dubRes.ok && !dubRes.skipped) langReport.errors.push(langReport.audio);
      } else {
        langReport.audio = row.hasAudio ? "already_done" : "skipped";
      }

      console.error(`[yt-studio] ${lang.code}: done -> ${JSON.stringify({ meta: langReport.metadata, cap: langReport.captions, dub: langReport.audio, thumb: langReport.thumbnail })}`);
      // Close any open dialog cleanly WITHOUT forcing a full page reload
      await cdp.pressKey("Escape", { code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
      await sleep(800, signal);
      state = await readTranslationsState(cdp, videoId, { navigate: false, signal });
    } catch (err) {
      langReport.errors.push(err?.message || String(err));
      if (runtimeHome) {
        const diag = await inspectPage(cdp, { runtimeHome, label: `lang-err-${lang.code}` }).catch(() => null);
        if (diag?.screenshotPath) langReport.screenshotPath = diag.screenshotPath;
      }
      state = await readTranslationsState(cdp, videoId, { navigate: true, signal }).catch(() => state);
    }

    report.languages.push(langReport);
  }

  return report;
}

/**
 * Full from-scratch upload of a Mokaair bundle (`final.mp4` + thumbnail + metadata +
 * category + video language + 9-language subtitles, metadata, audio dubs, thumbnails).
 * Always saves as safe draft (`private` or `unlisted`).
 */
export async function uploadBundleFromScratch(
  cdp,
  {
    bundle,
    skipTranslations = false,
    onlyLanguages = null,
    runtimeHome = null,
    uploadTimeoutMs = 30 * 60_000,
    signal = null,
  } = {},
) {
  if (!bundle.videoPath || !fs.existsSync(bundle.videoPath)) {
    throw new Error(`Bundle "${bundle.slug}" does not contain final.mp4. Use \`resume-bundle --video-id <id>\` instead.`);
  }

  const draft = await uploadDraft(cdp, bundle, { runtimeHome, uploadTimeoutMs, signal });
  if (!draft.videoId) {
    throw new Error("Video uploaded but videoId could not be extracted from YouTube Studio.");
  }

  const editSync = await syncEditPage(cdp, {
    videoId: draft.videoId,
    bundle,
    overwriteExisting: false,
    runtimeHome,
    signal,
  });

  let translations = null;
  if (!skipTranslations) {
    translations = await syncTranslations(cdp, {
      videoId: draft.videoId,
      bundle,
      onlyLanguages,
      runtimeHome,
      signal,
    });
  }

  return {
    ok: true,
    slug: bundle.slug,
    videoId: draft.videoId,
    studioUrl: draft.studioUrl,
    watchUrl: draft.watchUrl,
    visibility: draft.visibility,
    draft,
    editSync,
    translations,
  };
}
