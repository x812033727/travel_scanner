/**
 * Zero-dependency Node.js 22 Chrome DevTools Protocol (CDP) driver for
 * Google Flow Music (`https://www.flowmusic.app`, Lyria 3.5).
 *
 * Security & reliability guarantees:
 *   - Uses a dedicated isolated `--user-data-dir` per profile under
 *     `%LOCALAPPDATA%\mokaair-flow-music\chrome-profiles\profile_<name>`.
 *     Never touches the owner's daily Chrome profile or passwords.
 *   - Executes Flow Music `/__api/...` calls via same-origin `fetch()` inside
 *     the signed-in page tab so auth cookies/tokens never leave Chrome.
 *   - Downloads audio bytes directly inside the page and streams chunks back
 *     over CDP, avoiding Chrome's "Allow multiple downloads" popup block and
 *     background-tab throttling.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_DOWNLOAD_FORMAT,
  DEFAULT_MUSIC_MODEL,
  FLOW_MUSIC_ORIGIN,
  SUPPORTED_DOWNLOAD_FORMATS,
  resolveChromeBinary,
  resolveChromeProfileDir,
  resolveChromeProfilesRoot,
  resolveRuntimeHome,
  sanitizeProfileName,
} from "../config.mjs";
import { atomicWriteJson, readJsonSafe, sha256File } from "../guards/music-guards.mjs";
import { MusicDriver, MusicDriverError, classifyMusicError } from "./driver-interface.mjs";

function sleep(ms, signal = null) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new MusicDriverError("Operation cancelled by caller.", { code: "cancelled" }));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new MusicDriverError("Operation cancelled by caller.", { code: "cancelled" }));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => resolve(addr.port));
    });
  });
}

/**
 * Minimal CDP JSON-RPC client over Node.js 22 native WebSocket.
 */
export class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect(timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting to CDP endpoint ${this.wsUrl}`));
      }, timeoutMs);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", (ev) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket error: ${ev?.message || "connection failed"}`));
      });
      ws.addEventListener("message", (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) {
              rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            } else {
              res(msg.result);
            }
          }
        } catch {
          // ignore non-JSON frame
        }
      });
      ws.addEventListener("close", () => {
        for (const [, { reject: rej }] of this.pending) {
          rej(new Error("CDP connection closed before response arrived."));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 120_000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP WebSocket is not open."));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { timeoutMs = 120_000 } = {}) {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs,
    );
    if (res?.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "JavaScript evaluation failed in Flow Music page";
      throw new Error(msg);
    }
    return res?.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

/**
 * In-page helpers shared by every browser-side script below.
 *
 * Since the 2026-12-15 redesign, Flow Music's `/__api/*` endpoints answer 401 to cookie-only
 * requests: the web app sends `Authorization: Bearer <Supabase access token>` that it keeps in
 * its own `sb-<ref>-auth-token[.N]` cookies (`base64-` + JSON). These helpers read that session
 * inside the page and build the same header, so the token never crosses CDP and is never
 * returned to Node.
 */
export const FLOW_AUTH_HELPERS_JS = `
    const __fmReadSession = () => {
      try {
        const parts = document.cookie
          .split(";")
          .map((s) => s.trim())
          .filter((s) => /^sb-[^=]*-auth-token(\\.\\d+)?=/.test(s))
          .map((s) => {
            const i = s.indexOf("=");
            const m = s.slice(0, i).match(/\\.(\\d+)$/);
            return { n: m ? Number(m[1]) : -1, v: decodeURIComponent(s.slice(i + 1)) };
          })
          .sort((a, b) => a.n - b.n);
        let raw = parts.map((p) => p.v).join("");
        if (!raw) {
          const key = Object.keys(localStorage).find((k) => /^sb-.*-auth-token$/.test(k));
          raw = key ? localStorage.getItem(key) || "" : "";
        }
        if (!raw) return null;
        if (raw.startsWith("base64-")) {
          const b = raw.slice(7).replace(/-/g, "+").replace(/_/g, "/");
          const bin = atob(b + "===".slice((b.length + 3) % 4));
          raw = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
        }
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? { access_token: parsed[0], user: null } : parsed;
      } catch {
        return null;
      }
    };
    const __fmAuthHeaders = () => {
      const s = __fmReadSession();
      return s && s.access_token ? { Authorization: "Bearer " + s.access_token } : {};
    };
    const __fmUserId = () => {
      const s = __fmReadSession();
      if (s && s.user && s.user.id) return s.user.id;
      try {
        const v = localStorage.getItem("producerProfileUserIdV1");
        return v ? JSON.parse(v) : null;
      } catch {
        return null;
      }
    };
    const __fmFetch = (url, init = {}) =>
      fetch(url, { credentials: "include", ...init, headers: { ...__fmAuthHeaders(), ...(init.headers || {}) } });
`;

/**
 * In-page normaliser for one clip row. `clips/auth-user` rows carry no `status`; `duration`
 * is `{ status, value }` and the prompt lives in `operation.sound_prompt`.
 */
const NORMALIZE_CLIP_JS = `
    const __fmNormalizeClip = (c) => {
      const dur = c && c.duration && typeof c.duration === "object" ? c.duration : null;
      const rawSeconds = dur ? dur.value : (c.duration ?? c.seconds ?? c.duration_seconds ?? null);
      const seconds = rawSeconds === null || rawSeconds === undefined || rawSeconds === "" ? null : Number(rawSeconds);
      const durStatus = dur ? String(dur.status || "").toLowerCase() : "";
      let status = c.status || c.state || null;
      if (!status) {
        if (c.deleted_at) status = "deleted";
        else if (durStatus === "completed" || (!durStatus && seconds > 0)) status = "ready";
        else if (durStatus) status = durStatus;
        else status = "pending";
      }
      const op = c.operation && typeof c.operation === "object" ? c.operation : {};
      return {
        id: c.id || c.clip_id || c.uuid || null,
        title: c.title || c.name || "",
        status,
        duration: Number.isFinite(seconds) ? seconds : null,
        sound_prompt: op.sound_prompt || c.sound_prompt || c.prompt || c.metadata?.sound_prompt || c.metadata?.prompt || c.user_style_prompt || "",
        description: c.short_description || c.medium_description || null,
        created_at: c.created_at || c.createdAt || null,
        conversation_id: c.conversation_id || c.conversationId || op.conversation_id || null,
        op_type: c.op_type || op.op_type || null,
        has_vocals: c.has_vocals ?? null,
        is_public: c.is_public ?? (c.privacy ? c.privacy === "public" : null),
        author_id: c.author_id || c.user_id || null,
      };
    };
    const __fmPickList = (data) =>
      Array.isArray(data)
        ? data
        : Array.isArray(data?.clips)
          ? data.clips
          : Array.isArray(data?.items)
            ? data.items
            : Array.isArray(data?.data)
              ? data.data
              : [];
`;

/**
 * Browser-side script probing Flow Music session & user identity without
 * exporting raw cookies or tokens.
 */
export function buildSessionProbeExpression() {
  return `(async () => {
    ${FLOW_AUTH_HELPERS_JS}
    const tried = [];
    const session = __fmReadSession();
    let userId = __fmUserId();
    let account = session?.user?.email || null;
    let apiAuthed = false;
    let apiPlan = null;
    let lastStatus = null;

    try {
      const subRes = await __fmFetch("/__api/billing/subscription");
      lastStatus = subRes.status;
      tried.push({ url: "/__api/billing/subscription", status: subRes.status });
      if (subRes.ok) {
        apiAuthed = true;
        const subJson = await subRes.json().catch(() => null);
        const d = subJson?.data || subJson || {};
        apiPlan = d.tier || d.plan || d.product || d.status || null;
        userId = userId || d.user_id || d.userId || null;
      }
    } catch (e) {
      tried.push({ url: "/__api/billing/subscription", error: String(e?.message || e) });
    }
    try {
      const clipsRes = await __fmFetch("/__api/clips/auth-user?limit=1&offset=0&filter=generations&include_disliked=false");
      lastStatus = clipsRes.status;
      tried.push({ url: "/__api/clips/auth-user", status: clipsRes.status });
      if (clipsRes.ok) {
        apiAuthed = true;
        const clipsJson = await clipsRes.json().catch(() => null);
        const list = Array.isArray(clipsJson) ? clipsJson : (clipsJson?.clips || clipsJson?.items || clipsJson?.data || []);
        const first = list[0];
        if (first) userId = userId || first.author_id || first.user_id || first.userId || null;
      }
    } catch (e) {
      tried.push({ url: "/__api/clips/auth-user", error: String(e?.message || e) });
    }

    // Profile handle from the sidebar (Settings menu shows "<handle>MEMBER") or a profile link.
    let domHandle = null;
    try {
      const link = document.querySelector('a[href^="/u/"], a[href^="/profile/"], a[href^="/user/"]');
      const m = link?.getAttribute("href")?.match(/^\\/(?:u|profile|user)\\/([^/?#]+)/);
      if (m) domHandle = m[1];
      if (!domHandle) {
        const profileAnchor = Array.from(document.querySelectorAll("a[href]")).find(
          (a) => (a.textContent || "").trim().toLowerCase() === "profile"
        );
        const href = profileAnchor?.getAttribute("href") || "";
        const m2 = href.match(/^\\/([A-Za-z0-9._-]+)$/);
        if (m2 && !["session", "projects", "turntable", "library", "login", "signup", "explore"].includes(m2[1].toLowerCase())) {
          domHandle = m2[1];
        }
      }
      if (!domHandle) {
        const settings = document.querySelector('button[aria-label="Settings menu" i]');
        const t = (settings?.textContent || "").trim().replace(/(MEMBER|FREE|PRO|PLUS)$/i, "").trim();
        if (t) domHandle = t;
      }
    } catch {}

    let domPlan = null;
    try {
      const memberBtn = Array.from(document.querySelectorAll("button")).find((b) =>
        /member$/i.test((b.textContent || "").trim())
      );
      if (memberBtn) domPlan = "MEMBER";
    } catch {}

    const signInBtn = Array.from(document.querySelectorAll("button, a")).find((el) =>
      /^(sign in|log in|登入)$/i.test((el.textContent || "").trim())
    );

    const handle = session?.user?.user_metadata?.username || domHandle || null;
    const plan = domPlan || apiPlan || null;
    // A stored session whose token the API rejects is an expired login, not a signed-in one.
    const authenticated = apiAuthed || (!session && Boolean(handle) && !signInBtn);

    return {
      authenticated,
      url: location.href,
      userId: userId || null,
      account,
      handle,
      plan,
      sessionPresent: Boolean(session?.access_token),
      apiAuthed,
      apiStatus: lastStatus,
      tried,
    };
  })()`;
}

/**
 * Browser-side script listing the signed-in account's clips.
 *
 * Order: `/__api/clips/auth-user` (what the Library page calls, paged by `limit`/`offset`),
 * then the older `clips/user/<uid>`, `clips/me`, `clips` endpoints, then `/song/<id>` links in
 * the DOM. The result says which one answered in `source` ("api" or "dom") and `endpoint`.
 */
export function buildListClipsExpression(userId, limit = 100) {
  const safeLimit = Math.max(1, Number(limit) || 100);
  return `(async () => {
    ${FLOW_AUTH_HELPERS_JS}
    ${NORMALIZE_CLIP_JS}
    const uid = ${JSON.stringify(String(userId || ""))};
    const limit = ${safeLimit};
    const attempts = [];
    let lastStatus = null;

    // 1. clips/auth-user, paged.
    try {
      const pageSize = Math.min(limit, 50);
      const rows = [];
      let offset = 0;
      let answered = false;
      for (let guard = 0; guard < 100 && rows.length < limit; guard += 1) {
        const url = "/__api/clips/auth-user?limit=" + pageSize + "&offset=" + offset + "&filter=generations&include_disliked=false";
        const res = await __fmFetch(url);
        lastStatus = res.status;
        attempts.push({ endpoint: "clips/auth-user", offset, status: res.status });
        if (!res.ok) break;
        answered = true;
        const page = __fmPickList(await res.json().catch(() => null));
        rows.push(...page);
        if (page.length < pageSize) break;
        offset += page.length;
      }
      if (answered) {
        const clips = rows.slice(0, limit).map(__fmNormalizeClip);
        return {
          ok: true,
          status: 200,
          source: "api",
          endpoint: "clips/auth-user",
          userId: clips.find((c) => c.author_id)?.author_id || uid || __fmUserId() || null,
          attempts,
          clips,
        };
      }
    } catch (e) {
      attempts.push({ endpoint: "clips/auth-user", error: String(e?.message || e) });
    }

    // 2. Older endpoints, kept for accounts or deployments that still serve them.
    const legacy = uid
      ? ["/__api/clips/user/" + encodeURIComponent(uid) + "?public_only=false"]
      : ["/__api/clips/me?public_only=false", "/__api/clips?public_only=false"];
    for (const url of legacy) {
      try {
        const res = await __fmFetch(url);
        lastStatus = res.status;
        attempts.push({ endpoint: url.split("?")[0].replace("/__api/", ""), status: res.status });
        if (res.ok) {
          const rawList = __fmPickList(await res.json().catch(() => null));
          if (rawList.length > 0) {
            const clips = rawList.slice(0, limit).map(__fmNormalizeClip);
            return { ok: true, status: res.status, source: "api", endpoint: url.split("?")[0], userId: uid || clips.find((c) => c.author_id)?.author_id || null, attempts, clips };
          }
        }
      } catch {}
    }

    // 3. DOM extraction fallback for Flow Music SPA (/library/my-songs and /session/*)
    const anchors = Array.from(document.querySelectorAll('a[href^="/song/"]'));
    const seen = new Set();
    const domClips = [];
    for (const a of anchors) {
      const m = (a.getAttribute("href") || "").match(/^\\/song\\/([0-9a-f-]{16,})/i);
      if (!m) continue;
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const card = a.closest('[class*="song" i], [class*="card" i], li, article, div') || a.parentElement;
      const cardText = (card?.innerText || a.textContent || "").trim();
      const durMatch = cardText.match(/\\b(\\d{1,2}):(\\d{2})\\b/);
      const duration = durMatch ? Number(durMatch[1]) * 60 + Number(durMatch[2]) : null;
      const generating = /(generating|creating|queued|processing)/i.test(cardText);
      const title = (a.textContent || "").trim() || cardText.split("\\n")[0]?.trim() || id;
      domClips.push({
        id,
        title,
        status: generating ? "generating" : (duration ? "ready" : "pending"),
        duration,
        sound_prompt: "",
        description: null,
        created_at: null,
        conversation_id: location.pathname.startsWith("/session/") ? location.pathname.split("/")[2] : null,
        op_type: null,
        has_vocals: null,
        is_public: null,
        author_id: null,
      });
      if (domClips.length >= limit) break;
    }
    if (lastStatus === 401 || lastStatus === 403 || lastStatus === 429) {
      return { ok: false, status: lastStatus, attempts, error: "HTTP " + lastStatus + " listing clips" };
    }
    if (domClips.length > 0 || location.pathname.includes("/library/my-songs") || location.pathname.includes("/session")) {
      return { ok: true, status: 200, source: "dom", endpoint: null, userId: uid || null, attempts, clips: domClips };
    }
    return { ok: false, status: lastStatus, attempts, error: "Unable to list Flow Music clips (HTTP " + lastStatus + ")" };
  })()`;
}

/**
 * Browser-side script downloading an audio clip via Flow Music's verified
 * `/__api/download/audio/<clipId>?format=<format>` endpoint and returning
 * Base64 bytes over CDP (no browser download prompt, no credential leak).
 */
export function buildDownloadClipExpression(clipId, format = DEFAULT_DOWNLOAD_FORMAT) {
  const cleanFmt = SUPPORTED_DOWNLOAD_FORMATS.includes(String(format).toLowerCase())
    ? String(format).toLowerCase()
    : DEFAULT_DOWNLOAD_FORMAT;
  return `(async () => {
    ${FLOW_AUTH_HELPERS_JS}
    const url = "/__api/download/audio/" + encodeURIComponent(${JSON.stringify(String(clipId))}) + "?format=" + ${JSON.stringify(cleanFmt)};
    const res = await __fmFetch(url);
    if (!res.ok) {
      return { ok: false, status: res.status, error: "HTTP " + res.status + " downloading clip" };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < buf.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, buf.subarray(i, i + chunkSize));
    }
    return {
      ok: true,
      status: res.status,
      contentType: res.headers.get("content-type") || "",
      byteLength: buf.length,
      base64: btoa(binary),
    };
  })()`;
}

/** The chat message that asks Producer to render the attached style as one song. */
export function buildProducerGenerateMessage({ title = null, instrumental = true, lyrics = "" } = {}) {
  const parts = [
    `Generate one ${instrumental ? "instrumental " : ""}song now from the attached style${title ? `, titled "${title}"` : ""}.`,
  ];
  if (instrumental) parts.push("No vocals.");
  else if (lyrics) parts.push(`Use these lyrics:\n${lyrics}`);
  parts.push("Do not ask follow-up questions; create it right away.");
  return parts.join(" ");
}

/**
 * Browser-side script submitting a track in Flow Music's composer UI.
 *
 * Two layouts are supported:
 *   - `compose_panel_generate`: the pre-2026-12-15 compose panel ("Sound description" + Generate).
 *   - `producer_style_send`: the redesigned single Producer chat. Opens composer `+` → Style,
 *     fills the style description, attaches it, writes a short instruction in the chat box and
 *     presses "Send message".
 * Anything else fails fast with `selector_drift` and a list of what was on screen; the old
 * "click the last button that looks like send" fallback is gone, because on the new page it
 * pressed buttons that create nothing.
 */
export function buildSubmitPromptExpression({ prompt, lyrics = "", title = null, instrumental = true }) {
  const styleText = `${prompt}${instrumental && !/no vocals|instrumental/i.test(prompt) ? " Instrumental only, no vocals." : ""}`;
  const message = buildProducerGenerateMessage({ title, instrumental, lyrics });

  return `(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const setFieldValue = (el, val) => {
      if (!el) return;
      el.focus();
      if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
        const proto = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
        if (proto?.set) proto.set.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        el.textContent = val;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: val }));
      }
    };
    const isVisible = (el) => {
      if (!el || el.disabled) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const isLarge = (el) => {
      if (!isVisible(el)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 40 && rect.height > 16;
    };
    const byLabel = (re) => Array.from(document.querySelectorAll("button")).find((b) => isVisible(b) && re.test(b.getAttribute("aria-label") || ""));
    const seenControls = () => ({
      url: location.href,
      inputs: Array.from(document.querySelectorAll("textarea, input[type=text], [contenteditable=true]"))
        .filter(isVisible)
        .map((el) => [el.tagName, el.getAttribute("aria-label"), el.getAttribute("placeholder")].filter(Boolean).join("|"))
        .slice(0, 12),
      buttons: Array.from(document.querySelectorAll("button"))
        .filter((b) => b.getBoundingClientRect().width > 0)
        .map((b) => ((b.getAttribute("aria-label") || "") + "|" + (b.textContent || "").trim().slice(0, 30) + (b.disabled ? "|disabled" : "")))
        .filter((s) => !/^\\|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \\d/.test(s) && !/Untitled/.test(s))
        .slice(0, 60),
    });

    const wantInstrumental = ${JSON.stringify(Boolean(instrumental))};
    const rawLyrics = ${JSON.stringify(String(lyrics || ""))};
    const rawSound = ${JSON.stringify(String(prompt || ""))};
    const rawTitle = ${JSON.stringify(title ? String(title) : "")};
    const styleText = ${JSON.stringify(styleText)};
    const message = ${JSON.stringify(message)};

    // --- Layout 1: legacy compose panel (aria-label="Sound description" + Generate button) ---
    let soundInput = document.querySelector('textarea[aria-label="Sound description" i], textarea[placeholder*="Describe the sound" i]');
    let lyricsInput = document.querySelector('textarea[aria-label="Lyrics" i], textarea[placeholder*="Add lyrics" i]');
    if (soundInput && !isLarge(soundInput)) {
      const toggleComposeBtn = document.querySelector('button[aria-label="Toggle compose panel" i]');
      if (toggleComposeBtn) {
        toggleComposeBtn.click();
        await wait(500);
      }
      soundInput = document.querySelector('textarea[aria-label="Sound description" i], textarea[placeholder*="Describe the sound" i]');
      lyricsInput = document.querySelector('textarea[aria-label="Lyrics" i], textarea[placeholder*="Add lyrics" i]');
    }
    const legacyGenerate = () =>
      Array.from(document.querySelectorAll("button")).filter(isLarge).find((btn) => /^generate$/i.test((btn.textContent || "").trim()));
    if (soundInput && isLarge(soundInput) && (lyricsInput || rawLyrics) && legacyGenerate()) {
      const instSwitch = document.querySelector('button[aria-label="Toggle instrumental mode" i]');
      if (instSwitch) {
        const isChecked = instSwitch.getAttribute("aria-checked") === "true" || Boolean(instSwitch.checked);
        if (isChecked !== wantInstrumental) {
          instSwitch.click();
          await wait(250);
        }
      }
      if (!wantInstrumental && rawLyrics) {
        const activeLyricsInput = document.querySelector('textarea[aria-label="Lyrics" i], textarea[placeholder*="Add lyrics" i]') || lyricsInput;
        if (activeLyricsInput && isLarge(activeLyricsInput)) {
          setFieldValue(activeLyricsInput, rawLyrics);
          await wait(200);
        }
      }
      setFieldValue(soundInput, rawSound);
      await wait(200);
      if (rawTitle) {
        const expandDetailsBtn = document.querySelector('button[aria-label="Expand Details section" i]');
        if (expandDetailsBtn) {
          expandDetailsBtn.click();
          await wait(300);
        }
        const titleInput = Array.from(document.querySelectorAll('input[placeholder*="Add title" i], input[placeholder*="title" i], input[aria-label*="title" i]')).find(isLarge) || null;
        if (titleInput) {
          setFieldValue(titleInput, rawTitle);
          await wait(200);
        }
      }
      await wait(400);
      const composeBtn = legacyGenerate();
      if (composeBtn) {
        composeBtn.click();
        return { ok: true, method: "compose_panel_generate", promptSent: rawSound, lyricsSent: Boolean(rawLyrics && !wantInstrumental), titleSent: rawTitle || null };
      }
    }

    // --- Layout 2: redesigned Producer chat (composer "+" -> Style -> Done -> Send message) ---
    const chatInput = document.querySelector('textarea[aria-label="Chat message" i]');
    const findStyleInput = () =>
      Array.from(document.querySelectorAll("textarea")).find(
        (t) => isVisible(t) && /describe the instruments|recording room|overall production/i.test(t.getAttribute("placeholder") || "")
      ) || null;
    if (chatInput && isVisible(chatInput)) {
      let styleInput = findStyleInput();
      if (!styleInput) {
        const existingChip = byLabel(/^open style$/i);
        if (existingChip) {
          existingChip.click();
          await wait(600);
          styleInput = findStyleInput();
        }
      }
      if (!styleInput) {
        const plus = byLabel(/^add audio or image$/i);
        if (plus) {
          plus.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
          plus.click();
          await wait(700);
          const item = Array.from(document.querySelectorAll('[role="menuitem"], [role="menu"] button, [role="option"]')).find(
            (el) => isVisible(el) && /^style$/i.test((el.textContent || "").trim())
          );
          if (item) {
            item.click();
            await wait(900);
            styleInput = findStyleInput();
          }
        }
      }
      if (!styleInput) {
        return { ok: false, code: "selector_drift", error: "Flow Music Producer chat found, but the Style panel (composer + -> Style) did not open.", seen: seenControls() };
      }
      const maxLen = Number(styleInput.maxLength) > 0 ? Number(styleInput.maxLength) : 0;
      const styleValue = maxLen && styleText.length > maxLen ? styleText.slice(0, maxLen) : styleText;
      setFieldValue(styleInput, styleValue);
      await wait(400);
      if ((styleInput.value || "") !== styleValue) {
        return { ok: false, code: "selector_drift", error: "Flow Music Style description did not accept the prompt.", seen: seenControls() };
      }
      const done = byLabel(/^done$/i);
      if (done) {
        done.click();
        await wait(500);
      }
      if (!byLabel(/^open style$/i)) {
        return { ok: false, code: "selector_drift", error: "Style was filled but no style chip is attached to the Producer composer.", seen: seenControls() };
      }
      const chat = document.querySelector('textarea[aria-label="Chat message" i]') || chatInput;
      setFieldValue(chat, message);
      let send = null;
      for (let i = 0; i < 20 && !send; i += 1) {
        await wait(150);
        send = Array.from(document.querySelectorAll('button[aria-label="Send message" i]')).find((b) => isVisible(b) && !b.disabled) || null;
      }
      if (!send) {
        return { ok: false, code: "selector_drift", error: "Flow Music 'Send message' button never became enabled.", seen: seenControls() };
      }
      send.click();
      return { ok: true, method: "producer_style_send", promptSent: styleValue, messageSent: message, titleSent: rawTitle || null, truncated: styleValue.length < styleText.length };
    }

    return { ok: false, code: "selector_drift", error: "Flow Music composer input not found on page (neither the compose panel nor the Producer chat).", seen: seenControls() };
  })()`;
}

/**
 * Browser-side script collecting what a person would look at when a generation never shows up:
 * visible alerts/toasts/dialogs and the tail of the Producer chat (via the API). Text only.
 */
export function buildGenerationDiagnosticsExpression() {
  return `(async () => {
    ${FLOW_AUTH_HELPERS_JS}
    const clip = (s, n = 240) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, n);
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const notices = [];
    for (const el of document.querySelectorAll('[role="alert"], [role="status"], [role="alertdialog"], [role="dialog"], [data-sonner-toast], [class*="toast" i]')) {
      if (!visible(el)) continue;
      const t = clip(el.innerText);
      if (t && !notices.includes(t)) notices.push(t);
      if (notices.length >= 8) break;
    }
    let producerTail = null;
    try {
      const main = await __fmFetch("/__api/mono/main-chat").then((r) => (r.ok ? r.json() : null));
      if (main?.id) {
        const conv = await __fmFetch("/__api/conversations/" + encodeURIComponent(main.id)).then((r) => (r.ok ? r.json() : null));
        const msgs = Array.isArray(conv?.messages) ? conv.messages.slice(-4) : [];
        producerTail = msgs.map((m) => ({
          kind: m.kind || null,
          at: m.timestamp || null,
          parts: (m.parts || []).map((p) => clip((p.part_kind || "") + (p.tool_name ? ":" + p.tool_name : "") + ": " + (typeof p.content === "string" ? p.content : JSON.stringify(p.content ?? p.args ?? "")), 300)),
        }));
      }
    } catch {}
    return { url: location.href, notices, producerTail };
  })()`;
}

/**
 * Chrome marks a profile in use with `SingletonLock`, a symlink to `<hostname>-<pid>` on Linux
 * and macOS. A live pid on this host means another Chrome (usually a running `music_generate`)
 * owns the profile, and a second launch would hand off to it and never open a CDP port.
 * Returns that pid, or null when the lock is absent, stale, or not a symlink (Windows).
 */
export function liveProfileLockPid(userDataDir, { hostname = os.hostname(), isAlive = pidIsAlive } = {}) {
  let target = null;
  try {
    target = fs.readlinkSync(path.join(userDataDir, "SingletonLock"));
  } catch {
    return null;
  }
  const m = String(target).match(/^(.*)-(\d+)$/);
  if (!m || m[1] !== hostname) return null;
  const pid = Number(m[2]);
  return pid > 0 && isAlive(pid) ? pid : null;
}

function pidIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export class ChromeCdpMusicDriver extends MusicDriver {
  constructor({
    chromeBin = null,
    profile = null,
    runtimeHome = null,
    env = process.env,
    platform = process.platform,
    headless = false,
  } = {}) {
    super({ name: "chrome-cdp" });
    this.env = env;
    this.platform = platform;
    this.runtimeHome = runtimeHome || resolveRuntimeHome({ env, platform });
    this.profile = profile || env.MOKAAIR_FLOW_MUSIC_PROFILE || "default";
    this.chromeBin = chromeBin || resolveChromeBinary({ env, platform });
    this.headless = Boolean(headless);
  }

  profileMetaPath(profile = null) {
    return path.join(resolveChromeProfileDir(this.runtimeHome, profile || this.profile), ".mokaair_profile.json");
  }

  readProfileMeta(profile = null) {
    return readJsonSafe(this.profileMetaPath(profile), {});
  }

  writeProfileMeta(profile, patch) {
    const prev = this.readProfileMeta(profile);
    atomicWriteJson(this.profileMetaPath(profile), {
      ...prev,
      ...patch,
      profile: sanitizeProfileName(profile || this.profile),
      updatedAt: new Date().toISOString(),
    });
  }

  getLoginCommand({ profile = null } = {}) {
    const bin = this.chromeBin || resolveChromeBinary({ env: this.env, platform: this.platform });
    if (!bin) {
      throw classifyMusicError({ code: "chrome_not_found" });
    }
    const targetProfile = sanitizeProfileName(profile || this.profile);
    const userDataDir = resolveChromeProfileDir(this.runtimeHome, targetProfile);
    fs.mkdirSync(userDataDir, { recursive: true });
    const args = [
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      FLOW_MUSIC_ORIGIN,
    ];
    return { binary: bin, args, profile: targetProfile, userDataDir };
  }

  /**
   * Launches an isolated Chrome session on an ephemeral loopback CDP port,
   * runs `fn(cdp)`, and shuts the session down cleanly.
   */
  async withPageSession({ profile = null, headless = this.headless, navigateUrl = FLOW_MUSIC_ORIGIN, signal = null }, fn) {
    const bin = this.chromeBin || resolveChromeBinary({ env: this.env, platform: this.platform });
    if (!bin) {
      throw classifyMusicError({ code: "chrome_not_found" });
    }
    const targetProfile = sanitizeProfileName(profile || this.profile);
    const userDataDir = resolveChromeProfileDir(this.runtimeHome, targetProfile);
    fs.mkdirSync(userDataDir, { recursive: true });

    const busyPid = liveProfileLockPid(userDataDir);
    if (busyPid) {
      throw new MusicDriverError(
        `Flow Music profile "${targetProfile}" is in use by Chrome pid ${busyPid} (usually a running music_generate job). Wait for that job, or cancel it, then try again.`,
        { code: "profile_busy", retryable: true, nextAction: "wait_for_running_job" },
      );
    }

    const port = await allocateFreePort();
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--window-size=1280,900",
      ...(headless ? ["--headless=new"] : []),
      navigateUrl,
    ];

    const proc = spawn(bin, args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: headless,
    });

    let stderr = "";
    proc.stderr?.on("data", (d) => {
      stderr += d.toString("utf8");
    });

    const killProc = () => {
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
    };

    const onAbort = () => killProc();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    try {
      // Wait for Chrome CDP endpoint
      const deadline = Date.now() + 25_000;
      let target = null;
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          throw new MusicDriverError("Cancelled while waiting for Chrome CDP.", { code: "cancelled" });
        }
        try {
          const listRes = await fetch(`http://127.0.0.1:${port}/json/list`);
          if (listRes.ok) {
            const targets = await listRes.json();
            target =
              targets.find((t) => t.type === "page" && String(t.url || "").includes("flowmusic.app")) ||
              targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
            if (target?.webSocketDebuggerUrl) break;
          }
        } catch {
          // Chrome still starting
        }
        await sleep(300, signal);
      }

      if (!target?.webSocketDebuggerUrl) {
        throw new MusicDriverError(
          `Chrome CDP did not become ready on port ${port}. Ensure no other Chrome window is currently using profile "${targetProfile}". ${stderr.slice(0, 200)}`,
          { code: "cdp_startup_failed", retryable: false, nextAction: "close_profile_chrome" },
        );
      }

      const cdp = new CdpClient(target.webSocketDebuggerUrl);
      await cdp.connect();
      try {
        await cdp.send("Page.enable");
        await cdp.send("Runtime.enable");
        if (!String(target.url || "").startsWith(navigateUrl)) {
          await cdp.send("Page.navigate", { url: navigateUrl });
          await sleep(400, signal);
        }
        // Wait until the tab leaves about:blank and finishes loading
        for (let i = 0; i < 60; i += 1) {
          const state = await cdp.evaluate("({ href: location.href, ready: document.readyState })");
          if (state?.href && String(state.href).startsWith("http") && state.ready === "complete") {
            break;
          }
          if (i === 8 && (!state?.href || String(state.href).startsWith("about:blank"))) {
            await cdp.send("Page.navigate", { url: navigateUrl });
          }
          await sleep(250, signal);
        }
        await sleep(1500, signal);
        return await fn(cdp, { profile: targetProfile });
      } finally {
        cdp.close();
      }
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort);
      const exited =
        proc.exitCode !== null || proc.killed
          ? Promise.resolve()
          : new Promise((resolve) => {
              const timer = setTimeout(resolve, 3000);
              proc.once("close", () => {
                clearTimeout(timer);
                resolve();
              });
            });
      killProc();
      await exited;
    }
  }

  async listProfiles() {
    const root = resolveChromeProfilesRoot(this.runtimeHome);
    if (!fs.existsSync(root)) return [];
    const entries = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith("profile_"));

    return entries.map((entry) => {
      const name = entry.name.slice("profile_".length);
      const dir = path.join(root, entry.name);
      const meta = readJsonSafe(path.join(dir, ".mokaair_profile.json"), {});
      const cookiesPath = path.join(dir, "Default", "Network", "Cookies");
      const altCookiesPath = path.join(dir, "Default", "Cookies");
      const cookiesPresent = fs.existsSync(cookiesPath) || fs.existsSync(altCookiesPath);
      return {
        profile: name,
        isDefault: name === sanitizeProfileName(this.profile),
        profileDir: dir,
        cookiesPresent,
        userId: meta.userId || null,
        account: meta.account || null,
        handle: meta.handle || null,
        plan: meta.plan || null,
        lastVerifiedAt: meta.lastVerifiedAt || null,
      };
    });
  }

  async checkAuth({ profile = null, signal = null } = {}) {
    const targetProfile = sanitizeProfileName(profile || this.profile);
    return this.withPageSession(
      { profile: targetProfile, headless: true, navigateUrl: `${FLOW_MUSIC_ORIGIN}/session`, signal },
      async (cdp) => {
        const probe = await cdp.evaluate(buildSessionProbeExpression(), { timeoutMs: 30_000 });
        if (probe?.authenticated) this.#rememberProbe(targetProfile, probe);
        return {
          authenticated: Boolean(probe?.authenticated),
          profile: targetProfile,
          userId: probe?.userId || null,
          account: probe?.account || null,
          handle: probe?.handle || null,
          plan: probe?.plan || null,
          apiAuthed: Boolean(probe?.apiAuthed),
          apiStatus: probe?.apiStatus ?? null,
          url: probe?.url || FLOW_MUSIC_ORIGIN,
        };
      },
    );
  }

  /** Writes what a probe learned to the profile meta, never replacing a known value with null. */
  #rememberProbe(profile, probe) {
    const patch = { lastVerifiedAt: new Date().toISOString() };
    for (const key of ["userId", "account", "handle", "plan"]) {
      if (probe?.[key]) patch[key] = probe[key];
    }
    this.writeProfileMeta(profile, patch);
  }

  async listRemoteClips({ profile = null, userId = null, limit = 100, signal = null } = {}) {
    const targetProfile = sanitizeProfileName(profile || this.profile);
    return this.withPageSession({ profile: targetProfile, headless: true, navigateUrl: `${FLOW_MUSIC_ORIGIN}/library/my-songs`, signal }, async (cdp) => {
      const meta = this.readProfileMeta(targetProfile);
      const hint = userId || meta.userId || null;
      await sleep(1500, signal);
      const res = await cdp.evaluate(buildListClipsExpression(hint, limit), { timeoutMs: 90_000 });
      if (!res?.ok) {
        throw classifyMusicError({ statusCode: res?.status, message: res?.error, diagnostics: { attempts: res?.attempts || [] } });
      }
      const resolvedUserId = res.userId || hint || null;
      if (resolvedUserId && resolvedUserId !== meta.userId) {
        this.writeProfileMeta(targetProfile, { userId: resolvedUserId });
      }
      return {
        profile: targetProfile,
        userId: resolvedUserId,
        source: res.source || null,
        endpoint: res.endpoint || null,
        clips: res.clips || [],
      };
    });
  }

  async downloadClip({ clipId, format = DEFAULT_DOWNLOAD_FORMAT, outFile, profile = null, signal = null }) {
    const targetProfile = sanitizeProfileName(profile || this.profile);
    const cleanFormat = SUPPORTED_DOWNLOAD_FORMATS.includes(String(format).toLowerCase())
      ? String(format).toLowerCase()
      : DEFAULT_DOWNLOAD_FORMAT;

    // Fast direct download for Flow Music public M4A clips (avoids Chrome launch overhead)
    if (cleanFormat === "m4a") {
      try {
        const pubUrl = `https://storage.googleapis.com/producer-app-public/clips/${encodeURIComponent(String(clipId))}.m4a`;
        const pubRes = await fetch(pubUrl, { signal });
        if (pubRes.ok) {
          const buf = Buffer.from(await pubRes.arrayBuffer());
          if (buf.length > 1024) {
            fs.mkdirSync(path.dirname(outFile), { recursive: true });
            const tmp = `${outFile}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, buf);
            fs.renameSync(tmp, outFile);
            return {
              clipId,
              format: "m4a",
              outFile,
              byteLength: buf.length,
              sha256: sha256File(outFile),
            };
          }
        }
      } catch {
        // fall through to CDP same-origin download
      }
    }

    return this.withPageSession({ profile: targetProfile, headless: true, signal }, async (cdp) => {
      const res = await cdp.evaluate(buildDownloadClipExpression(clipId, cleanFormat), {
        timeoutMs: cleanFormat === "wav" ? 4 * 60 * 1000 : 90_000,
      });
      if (!res?.ok || !res?.base64) {
        throw classifyMusicError({ statusCode: res?.status, message: res?.error });
      }
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      const tmp = `${outFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, Buffer.from(res.base64, "base64"));
      fs.renameSync(tmp, outFile);
      return {
        clipId,
        format: cleanFormat,
        outFile,
        byteLength: res.byteLength,
        sha256: sha256File(outFile),
      };
    });
  }

  /** Saves a PNG of the generation page under `<runtimeHome>/diagnostics/`; returns its path or null. */
  async #saveScreenshot(cdp, label) {
    try {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" }, 20_000);
      if (!shot?.data) return null;
      const dir = path.join(this.runtimeHome, "diagnostics");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${label}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      return file;
    } catch {
      return null;
    }
  }

  async generateTrack({
    prompt,
    lyrics = "",
    title = null,
    instrumental = true,
    model = DEFAULT_MUSIC_MODEL,
    profile = null,
    pollTimeoutMs = 4 * 60 * 1000,
    pollIntervalMs = 5000,
    signal = null,
  }) {
    const targetProfile = sanitizeProfileName(profile || this.profile);
    // Keep window visible for generation to prevent Chrome background-tab freezing
    return this.withPageSession({ profile: targetProfile, headless: false, navigateUrl: `${FLOW_MUSIC_ORIGIN}/session`, signal }, async (cdp) => {
      const probe = await cdp.evaluate(buildSessionProbeExpression(), { timeoutMs: 30_000 });
      if (!probe?.authenticated) {
        throw classifyMusicError({ code: "auth_expired", statusCode: probe?.apiStatus || 401 });
      }
      this.#rememberProbe(targetProfile, probe);

      // Completion is detected by new clip ids from the API. If the API list is unavailable
      // (only `/song/` links in the DOM), a generation could never be seen finishing, so stop
      // before spending credits.
      const beforeList = await cdp.evaluate(buildListClipsExpression(probe.userId, 50), { timeoutMs: 60_000 });
      if (!beforeList?.ok) {
        throw classifyMusicError({ statusCode: beforeList?.status, message: beforeList?.error, diagnostics: { attempts: beforeList?.attempts || [] } });
      }
      if (beforeList.source !== "api") {
        throw new MusicDriverError(
          "Flow Music clip API is unavailable (list fell back to page links), so a new track could not be detected. Not submitting.",
          {
            code: "clip_list_unavailable",
            retryable: false,
            nextAction: "inspect_error",
            diagnostics: { url: probe.url, listSource: beforeList.source, attempts: beforeList.attempts || [] },
          },
        );
      }
      const beforeIds = new Set((beforeList.clips || []).map((c) => c.id).filter(Boolean));

      const submittedAt = Date.now();
      const submitRes = await cdp.evaluate(buildSubmitPromptExpression({ prompt, lyrics, title, instrumental }), {
        timeoutMs: 45_000,
      });
      if (!submitRes?.ok) {
        const screenshot = await this.#saveScreenshot(cdp, "submit-failed");
        throw classifyMusicError({
          code: submitRes?.code || "selector_drift",
          message: submitRes?.error,
          diagnostics: { ...(submitRes?.seen || {}), screenshot },
        });
      }

      let lastList = beforeList;
      let seenNew = [];
      const deadline = submittedAt + pollTimeoutMs;
      while (Date.now() < deadline) {
        await sleep(pollIntervalMs, signal);
        const nowList = await cdp.evaluate(buildListClipsExpression(probe.userId, 20), { timeoutMs: 60_000 });
        if (!nowList?.ok) {
          throw classifyMusicError({ statusCode: nowList?.status, message: nowList?.error });
        }
        lastList = nowList;
        const newClips = (nowList.clips || []).filter((c) => c.id && !beforeIds.has(c.id));
        seenNew = newClips.map((c) => ({ id: c.id, status: c.status, duration: c.duration }));
        const failed = newClips.find((c) => /^(failed|error|errored|rejected|cancelled|canceled)$/i.test(String(c.status || "")));
        const readyClips = [];
        for (const c of newClips) {
          const st = String(c.status || "").toLowerCase();
          let isReady = Number(c.duration) > 0 && (st === "ready" || st === "complete" || st === "completed" || st === "succeeded");
          if (!isReady && c.id && !failed) {
            try {
              const headRes = await fetch(`https://storage.googleapis.com/producer-app-public/clips/${encodeURIComponent(String(c.id))}.m4a`, { method: "HEAD", signal });
              const len = Number(headRes.headers.get("content-length") || 0);
              if (headRes.ok && len > 50000) {
                isReady = true;
                c.status = "ready";
              }
            } catch {}
          }
          if (isReady) readyClips.push(c);
        }
        if (readyClips.length > 0) {
          return {
            ok: true,
            model,
            profile: targetProfile,
            userId: probe.userId,
            submitMethod: submitRes.method,
            clips: readyClips,
          };
        }
        if (failed) {
          throw new MusicDriverError(`Flow Music reported clip ${failed.id} as "${failed.status}".`, {
            code: "generation_failed",
            retryable: false,
            nextAction: "inspect_error",
            diagnostics: { submitMethod: submitRes.method, newClips: seenNew },
          });
        }
      }

      let pageInfo = null;
      try {
        pageInfo = await cdp.evaluate(buildGenerationDiagnosticsExpression(), { timeoutMs: 30_000 });
      } catch (err) {
        pageInfo = { error: String(err?.message || err) };
      }
      const screenshot = await this.#saveScreenshot(cdp, "generation-timeout");
      throw new MusicDriverError(
        `Timed out waiting ${Math.round(pollTimeoutMs / 1000)}s for Flow Music track "${title || "untitled"}" to finish. Run music_list_remote to check if it completed in the background.`,
        {
          code: "generation_timeout",
          retryable: false,
          nextAction: "list_remote",
          diagnostics: {
            url: pageInfo?.url || null,
            submitMethod: submitRes.method,
            listSource: lastList?.source || null,
            beforeCount: beforeIds.size,
            afterCount: (lastList?.clips || []).length,
            newClips: seenNew,
            notices: pageInfo?.notices || [],
            producerTail: pageInfo?.producerTail || null,
            screenshot,
          },
        },
      );
    });
  }
}
