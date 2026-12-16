import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  ChromeCdpMusicDriver,
  buildListClipsExpression,
  buildProducerGenerateMessage,
  buildSessionProbeExpression,
  buildSubmitPromptExpression,
  liveProfileLockPid,
} from "./drivers/chrome-cdp-driver.mjs";

// A fake Supabase session cookie, split over two chunks the way the site stores it.
const FAKE_TOKEN = "tok-fake-123";
const FAKE_USER = "9bca5f8d-0000-4000-8000-000000000001";
function sessionCookie() {
  const json = JSON.stringify({ access_token: FAKE_TOKEN, expires_at: 9999999999, user: { id: FAKE_USER, email: null } });
  const b64 = Buffer.from(json, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const value = `base64-${b64}`;
  const half = Math.floor(value.length / 2);
  return `theme=dark; sb-sb-auth-token.0=${value.slice(0, half)}; sb-sb-auth-token.1=${value.slice(half)}; _ga=1`;
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Runs an in-page expression in a sandbox with the given fake browser globals. */
async function runInPage(expression, { cookie = "", fetchImpl, document = {}, localStorage = {}, pathname = "/library/my-songs" } = {}) {
  const doc = {
    cookie,
    querySelector: () => null,
    querySelectorAll: () => [],
    ...document,
  };
  const ctx = vm.createContext({
    document: doc,
    localStorage: { getItem: (k) => localStorage[k] ?? null, ...localStorage },
    location: { pathname, href: `https://www.flowmusic.app${pathname}` },
    fetch: fetchImpl,
    atob: (s) => Buffer.from(s, "base64").toString("latin1"),
    btoa: (s) => Buffer.from(s, "latin1").toString("base64"),
    TextDecoder,
    setTimeout,
    Event: class { constructor(type) { this.type = type; } },
    InputEvent: class { constructor(type) { this.type = type; } },
    PointerEvent: class { constructor(type) { this.type = type; } },
    console,
  });
  const result = await vm.runInContext(expression, ctx);
  return JSON.parse(JSON.stringify(result));
}

function clipRow(i, extra = {}) {
  return {
    id: `clip-${i}`,
    author_id: FAKE_USER,
    op_type: "audio__create_song",
    duration: { status: "completed", value: String(30 + i + 0.5) },
    title: "Untitled",
    created_at: `2026-12-11T02:${String(i % 60).padStart(2, "0")}:00Z`,
    short_description: `Desc ${i}`,
    operation: { op_type: "audio__create_song", conversation_id: "conv-1", sound_prompt: `Prompt ${i}` },
    privacy: "private",
    has_vocals: false,
    ...extra,
  };
}

test("clip list uses clips/auth-user with the page's bearer token, pages by limit, and normalises rows", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization || null });
    if (url.startsWith("/__api/clips/auth-user")) {
      const offset = Number(new URL(url, "https://x").searchParams.get("offset"));
      const rows = offset === 0 ? Array.from({ length: 50 }, (_, i) => clipRow(i)) : Array.from({ length: 5 }, (_, i) => clipRow(50 + i));
      return jsonResponse(200, { clips: rows });
    }
    return jsonResponse(404, { detail: "Not Found" });
  };

  const res = await runInPage(buildListClipsExpression(null, 60), { cookie: sessionCookie(), fetchImpl });

  assert.equal(res.ok, true);
  assert.equal(res.source, "api");
  assert.equal(res.endpoint, "clips/auth-user");
  assert.equal(res.userId, FAKE_USER);
  assert.equal(res.clips.length, 55);
  assert.deepEqual(
    calls.map((c) => new URL(c.url, "https://x").searchParams.get("offset")),
    ["0", "50"],
  );
  assert.ok(calls.every((c) => c.auth === `Bearer ${FAKE_TOKEN}`), "every API call carries the bearer header");
  const first = res.clips[0];
  assert.equal(first.id, "clip-0");
  assert.equal(first.status, "ready");
  assert.equal(first.duration, 30.5);
  assert.equal(first.sound_prompt, "Prompt 0");
  assert.equal(first.description, "Desc 0");
  assert.equal(first.conversation_id, "conv-1");
  assert.equal(first.is_public, false);
  // The token itself never comes back to Node.
  assert.ok(!JSON.stringify(res).includes(FAKE_TOKEN));
});

test("clip list reports a pending clip as pending, not ready", async () => {
  const fetchImpl = async () => jsonResponse(200, { clips: [clipRow(1, { duration: { status: "pending", value: null } })] });
  const res = await runInPage(buildListClipsExpression(null, 10), { cookie: sessionCookie(), fetchImpl });
  assert.equal(res.clips[0].status, "pending");
  assert.equal(res.clips[0].duration, null);
});

test("clip list returns the 401 instead of hiding it behind the DOM fallback", async () => {
  const fetchImpl = async () => jsonResponse(401, { detail: "Unauthorized" });
  const res = await runInPage(buildListClipsExpression(null, 10), { cookie: "", fetchImpl });
  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
});

test("clip list falls back to /song/ links and says source: dom when no API answers", async () => {
  const anchor = {
    getAttribute: () => "/song/0123456789abcdef0123",
    closest: () => ({ innerText: "Old song\n2:41" }),
    textContent: "Old song",
    parentElement: null,
  };
  const fetchImpl = async () => jsonResponse(404, { detail: "Not Found" });
  const res = await runInPage(buildListClipsExpression(null, 10), {
    cookie: sessionCookie(),
    fetchImpl,
    document: { querySelectorAll: (sel) => (sel.includes("/song/") ? [anchor] : []) },
  });
  assert.equal(res.ok, true);
  assert.equal(res.source, "dom");
  assert.equal(res.clips[0].duration, 161);
});

test("session probe finds the user id from the session and calls the API with the bearer token", async () => {
  const auths = [];
  const fetchImpl = async (url, init = {}) => {
    auths.push(init.headers?.Authorization || null);
    if (url.startsWith("/__api/billing/subscription")) return jsonResponse(200, { data: { tier: "MEMBER" }, has_g1_entitlement: true });
    return jsonResponse(200, { clips: [clipRow(1)] });
  };
  const res = await runInPage(buildSessionProbeExpression(), { cookie: sessionCookie(), fetchImpl });
  assert.equal(res.authenticated, true);
  assert.equal(res.apiAuthed, true);
  assert.equal(res.userId, FAKE_USER);
  assert.ok(auths.every((a) => a === `Bearer ${FAKE_TOKEN}`));
});

test("session probe calls an expired token signed out even when the sidebar shows a handle", async () => {
  const settings = { textContent: "twocypress84MEMBER", getAttribute: () => "Settings menu" };
  const fetchImpl = async () => jsonResponse(401, { detail: "Unauthorized" });
  const res = await runInPage(buildSessionProbeExpression(), {
    cookie: sessionCookie(),
    fetchImpl,
    document: {
      querySelector: (sel) => (sel.includes("Settings menu") ? settings : null),
      querySelectorAll: (sel) => (sel === "button" ? [settings] : []),
    },
  });
  assert.equal(res.authenticated, false);
  assert.equal(res.apiStatus, 401);
});

// ---------------------------------------------------------------------------
// A small fake DOM for the redesigned Producer chat page.
// ---------------------------------------------------------------------------
class FakeEl {
  constructor(doc, tag, { attrs = {}, text = "", disabled = false, onClick = null, onValue = null } = {}) {
    this.doc = doc;
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.textContent = text;
    this.disabled = disabled;
    this.onClick = onClick;
    this.onValue = onValue;
    this._value = "";
    this.maxLength = -1;
  }
  get value() {
    return this._value;
  }
  set value(v) {
    this._value = v;
    this.onValue?.(v);
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  getBoundingClientRect() {
    return { width: 200, height: 40 };
  }
  focus() {}
  dispatchEvent() {}
  click() {
    this.doc.clicked.push(this.attrs["aria-label"] || this.textContent);
    this.onClick?.();
  }
}

function matchesSimple(el, sel) {
  const m = sel.trim().match(/^([a-z]+)?(?:\[([a-z-]+)(\*?=)"?([^"\]]*)"?(?: i)?\])?$/i);
  if (!m) return false;
  const [, tag, attr, op, val] = m;
  if (tag && el.tagName !== tag.toUpperCase()) return false;
  if (!attr) return true;
  const actual = el.getAttribute(attr);
  if (actual === null) return false;
  return op === "*=" ? actual.toLowerCase().includes(val.toLowerCase()) : actual.toLowerCase() === val.toLowerCase();
}

function fakeProducerDocument({ withPlusMenu = true, extraButtons = [] } = {}) {
  const doc = { cookie: "", clicked: [], els: [] };
  const add = (tag, opts) => {
    const el = new FakeEl(doc, tag, opts);
    doc.els.push(el);
    return el;
  };
  const send = add("button", { attrs: { "aria-label": "Send message" }, disabled: true });
  const chat = add("textarea", {
    attrs: { "aria-label": "Chat message", placeholder: "Message Producer" },
    onValue: (v) => {
      send.disabled = !v;
    },
  });
  for (const label of extraButtons) add("button", { text: label });
  if (withPlusMenu) {
    add("button", {
      attrs: { "aria-label": "Add audio or image" },
      onClick: () => {
        for (const name of ["Record", "Lyrics", "Style", "Remix", "Audio", "Image"]) {
          add("div", {
            attrs: { role: "menuitem" },
            text: name,
            onClick:
              name === "Style"
                ? () => {
                    add("textarea", {
                      attrs: { placeholder: "Describe the instruments, recording room, groove, and overall production..." },
                      onValue: (v) => {
                        if (v && !doc.els.some((e) => e.getAttribute("aria-label") === "Open style")) {
                          add("button", { attrs: { "aria-label": "Open style" }, text: v.slice(0, 30) });
                          add("button", { attrs: { "aria-label": "Done" } });
                        }
                      },
                    });
                  }
                : null,
          });
        }
      },
    });
  }
  doc.querySelectorAll = (sel) => doc.els.filter((el) => sel.split(",").some((part) => matchesSimple(el, part)));
  doc.querySelector = (sel) => doc.querySelectorAll(sel)[0] || null;
  doc.chat = chat;
  doc.send = send;
  return doc;
}

test("submit drives the redesigned Producer chat: + -> Style -> Done -> Send message", async () => {
  const doc = fakeProducerDocument();
  const res = await runInPage(
    buildSubmitPromptExpression({ prompt: "Tense guzheng standoff bed, 70 bpm", title: "Standoff", instrumental: true }),
    { document: doc, pathname: "/session/abc", fetchImpl: async () => jsonResponse(404, {}) },
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.method, "producer_style_send");
  assert.equal(res.promptSent, "Tense guzheng standoff bed, 70 bpm Instrumental only, no vocals.");
  const styleInput = doc.els.find((e) => /Describe the instruments/.test(e.getAttribute("placeholder") || ""));
  assert.equal(styleInput.value, res.promptSent);
  assert.equal(doc.chat.value, buildProducerGenerateMessage({ title: "Standoff", instrumental: true }));
  assert.deepEqual(doc.clicked, ["Add audio or image", "Style", "Done", "Send message"]);
});

test("submit fails as selector_drift without pressing any button when the Style menu is missing", async () => {
  const doc = fakeProducerDocument({ withPlusMenu: false, extraButtons: ["Keep going on Untitled", "Something new"] });
  const res = await runInPage(buildSubmitPromptExpression({ prompt: "calm bed", instrumental: true }), {
    document: doc,
    pathname: "/session/abc",
    fetchImpl: async () => jsonResponse(404, {}),
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "selector_drift");
  assert.deepEqual(doc.clicked, []);
  assert.ok(res.seen.inputs.some((s) => s.includes("Chat message")));
});

// ---------------------------------------------------------------------------
// generateTrack with a fake CDP session.
// ---------------------------------------------------------------------------
class FakeSessionDriver extends ChromeCdpMusicDriver {
  constructor({ runtimeHome, lists, submit = { ok: true, method: "producer_style_send" }, diag = null }) {
    super({ runtimeHome, chromeBin: "fake-chrome", profile: "unit" });
    this.lists = lists;
    this.submit = submit;
    this.diag = diag;
    this.submitted = 0;
  }

  async withPageSession(_opts, fn) {
    const self = this;
    const cdp = {
      async evaluate(expr) {
        if (expr.includes("sessionPresent")) return { authenticated: true, apiAuthed: true, userId: FAKE_USER, handle: "unit", plan: "MEMBER", url: "https://www.flowmusic.app/session/x" };
        if (expr.includes("__fmNormalizeClip")) return self.lists.length > 1 ? self.lists.shift() : self.lists[0];
        if (expr.includes("producer_style_send")) {
          self.submitted += 1;
          return self.submit;
        }
        if (expr.includes("producerTail")) return self.diag;
        throw new Error("unexpected expression");
      },
      async send(method) {
        if (method === "Page.captureScreenshot") return { data: Buffer.from("png-bytes").toString("base64") };
        return {};
      },
    };
    return fn(cdp, { profile: "unit" });
  }
}

const OLD_CLIP = { id: "old-1", title: "Untitled", status: "ready", duration: 120, sound_prompt: "old", created_at: "2026-12-11T00:00:00Z" };

test("generateTrack detects the new clip by API id and returns it", async (t) => {
  // A pending clip triggers a HEAD probe of the public bucket; keep the test off the network.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 404 });
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const runtimeHome = fs.mkdtempSync(path.join(os.tmpdir(), "fm-gen-ok-"));
  const driver = new FakeSessionDriver({
    runtimeHome,
    lists: [
      { ok: true, source: "api", clips: [OLD_CLIP] },
      { ok: true, source: "api", clips: [{ id: "new-1", status: "pending", duration: null }, OLD_CLIP] },
      { ok: true, source: "api", clips: [{ id: "new-1", title: "Untitled", status: "ready", duration: 92.4, sound_prompt: "bed" }, OLD_CLIP] },
    ],
  });
  const res = await driver.generateTrack({ prompt: "bed", title: "t", pollTimeoutMs: 2000, pollIntervalMs: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.submitMethod, "producer_style_send");
  assert.deepEqual(res.clips.map((c) => c.id), ["new-1"]);
  const meta = driver.readProfileMeta("unit");
  assert.equal(meta.userId, FAKE_USER, "probe user id is written to the profile meta");
});

test("generateTrack refuses to submit when the clip API is unavailable", async () => {
  const runtimeHome = fs.mkdtempSync(path.join(os.tmpdir(), "fm-gen-dom-"));
  const driver = new FakeSessionDriver({ runtimeHome, lists: [{ ok: true, source: "dom", clips: [] }] });
  await assert.rejects(
    driver.generateTrack({ prompt: "bed", pollTimeoutMs: 50, pollIntervalMs: 5 }),
    (err) => err.code === "clip_list_unavailable",
  );
  assert.equal(driver.submitted, 0, "no credits spent when completion could never be detected");
});

test("generation_timeout carries page, submit, list and Producer diagnostics plus a screenshot", async () => {
  const runtimeHome = fs.mkdtempSync(path.join(os.tmpdir(), "fm-gen-timeout-"));
  const driver = new FakeSessionDriver({
    runtimeHome,
    lists: [{ ok: true, source: "api", clips: [OLD_CLIP] }],
    diag: {
      url: "https://www.flowmusic.app/session/abc",
      notices: ["Producer is busy helping others, try again in a bit"],
      producerTail: [{ kind: "response", parts: ["text: Which mood do you want?"] }],
    },
  });
  let caught = null;
  try {
    await driver.generateTrack({ prompt: "bed", title: "Standoff", pollTimeoutMs: 40, pollIntervalMs: 5 });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "generateTrack should time out");
  assert.equal(caught.code, "generation_timeout");
  const d = caught.diagnostics;
  assert.equal(d.url, "https://www.flowmusic.app/session/abc");
  assert.equal(d.submitMethod, "producer_style_send");
  assert.equal(d.listSource, "api");
  assert.equal(d.beforeCount, 1);
  assert.equal(d.afterCount, 1);
  assert.deepEqual(d.notices, ["Producer is busy helping others, try again in a bit"]);
  assert.equal(d.producerTail[0].parts[0], "text: Which mood do you want?");
  assert.ok(d.screenshot && d.screenshot.startsWith(path.join(runtimeHome, "diagnostics")));
  assert.equal(fs.readFileSync(d.screenshot, "utf8"), "png-bytes");
  assert.deepEqual(caught.toJSON().diagnostics, d, "job records keep the diagnostics");
});

test("submit selector_drift from the page keeps what was on screen", async () => {
  const runtimeHome = fs.mkdtempSync(path.join(os.tmpdir(), "fm-gen-drift-"));
  const driver = new FakeSessionDriver({
    runtimeHome,
    lists: [{ ok: true, source: "api", clips: [OLD_CLIP] }],
    submit: { ok: false, code: "selector_drift", error: "Style panel did not open", seen: { url: "u", inputs: ["TEXTAREA|Chat message"], buttons: [] } },
  });
  await assert.rejects(driver.generateTrack({ prompt: "bed", pollTimeoutMs: 50, pollIntervalMs: 5 }), (err) => {
    assert.equal(err.code, "selector_drift");
    assert.deepEqual(err.diagnostics.inputs, ["TEXTAREA|Chat message"]);
    assert.ok(err.diagnostics.screenshot);
    return true;
  });
});

test("liveProfileLockPid sees a live Chrome holding the profile and ignores stale locks", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fm-lock-"));
  try {
    fs.symlinkSync("unit-host-4242", path.join(dir, "SingletonLock"));
  } catch {
    t.skip("symlinks are not available here (Windows without developer mode)");
    return;
  }
  assert.equal(liveProfileLockPid(dir, { hostname: "unit-host", isAlive: (pid) => pid === 4242 }), 4242);
  assert.equal(liveProfileLockPid(dir, { hostname: "unit-host", isAlive: () => false }), null);
  assert.equal(liveProfileLockPid(dir, { hostname: "other-host", isAlive: () => true }), null);
  assert.equal(liveProfileLockPid(fs.mkdtempSync(path.join(os.tmpdir(), "fm-nolock-"))), null);
});
