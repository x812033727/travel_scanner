import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {
  CdpClient,
  ChromeCdpMusicDriver,
  buildConversationStateExpression,
  buildCreditsSummaryExpression,
  buildListClipsExpression,
  buildNoticeWatchExpression,
  buildOpenNewConversationExpression,
  buildProducerGenerateMessage,
  buildSessionProbeExpression,
  buildSubmitPromptExpression,
  classifyFlowNotices,
  extractResetHint,
  judgeSendOutcome,
  liveProfileLockPid,
} from "./drivers/chrome-cdp-driver.mjs";
import { classifyMusicError, MusicDriverError } from "./drivers/driver-interface.mjs";
import { FAIL_FAST_CODES, JobQueue } from "./jobs/job-queue.mjs";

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
async function runInPage(expression, { cookie = "", fetchImpl, document = {}, localStorage = {}, pathname = "/library/my-songs", window = {}, location = null } = {}) {
  const doc = {
    cookie,
    querySelector: () => null,
    querySelectorAll: () => [],
    ...document,
  };
  const ctx = vm.createContext({
    document: doc,
    localStorage: { getItem: (k) => localStorage[k] ?? null, ...localStorage },
    location: location || { pathname, href: `https://www.flowmusic.app${pathname}` },
    window,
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
// Reading the Producer page: conversation state, notices, new conversation, credits.
// ---------------------------------------------------------------------------
const CONV_A = "56bce4ea-bfb2-4d58-8821-00e315ba39a8";
const CONV_B = "0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";

function visibleEl(extra = {}) {
  return { disabled: false, getBoundingClientRect: () => ({ width: 120, height: 32 }), getAttribute: () => null, hasAttribute: () => false, textContent: "", ...extra };
}

test("conversation state counts messages and user turns of the conversation in the URL", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization || null });
    if (url === `/__api/conversations/${CONV_A}`) {
      return jsonResponse(200, {
        messages: [
          { kind: "request", parts: [{ part_kind: "user-prompt", content: "one", timestamp: "2026-12-16T08:30:00Z" }] },
          { kind: "response", timestamp: "2026-12-16T08:30:20Z", parts: [{ part_kind: "tool-call", tool_name: "audio__create_song" }] },
          { kind: "request", parts: [{ part_kind: "tool-return", timestamp: "2026-12-16T08:31:30Z" }] },
          { kind: "request", parts: [{ part_kind: "user-prompt", content: "two", timestamp: "2026-12-16T08:31:34Z" }] },
          { kind: "response", timestamp: "2026-12-16T08:31:39Z", parts: [{ part_kind: "text", content: "Done." }] },
        ],
      });
    }
    return jsonResponse(404, {});
  };
  const chat = visibleEl({ value: "" });
  const res = await runInPage(buildConversationStateExpression(), {
    cookie: sessionCookie(),
    fetchImpl,
    pathname: `/session/${CONV_A}`,
    document: { querySelector: (sel) => (sel.includes("Chat message") ? chat : null) },
  });
  assert.equal(res.urlId, CONV_A);
  assert.deepEqual(res.conversation, {
    id: CONV_A,
    status: 200,
    endpoint: "conversations",
    messageCount: 5,
    userTurns: 2,
    lastAt: "2026-12-16T08:31:39Z",
    lastKind: "response",
  });
  assert.equal(res.composer.present, true);
  assert.ok(calls.every((c) => c.auth === `Bearer ${FAKE_TOKEN}`));
  assert.ok(!JSON.stringify(res).includes(FAKE_TOKEN));
});

test("conversation state falls back to the main chat without a URL id, and measures nothing when told none", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === "/__api/mono/main-chat") return jsonResponse(200, { id: CONV_A });
    if (url === `/__api/conversations/${CONV_A}`) return jsonResponse(500, {});
    if (url === `/__api/mono/conversations/${CONV_A}`) return jsonResponse(200, { messages: [] });
    return jsonResponse(404, {});
  };
  const auto = await runInPage(buildConversationStateExpression(), { cookie: sessionCookie(), fetchImpl, pathname: "/session" });
  assert.equal(auto.urlId, null);
  assert.equal(auto.mainChatId, CONV_A);
  assert.equal(auto.conversation.endpoint, "mono/conversations", "the second endpoint answers when the first does not");
  assert.equal(auto.conversation.messageCount, 0);

  calls.length = 0;
  const none = await runInPage(buildConversationStateExpression(null), { cookie: sessionCookie(), fetchImpl, pathname: "/session" });
  assert.equal(none.conversation, null);
  assert.deepEqual(calls, [], "a chat that was just opened is not looked up by id");
});

test("notice watch remembers a toast that came after it was installed, and only new limit lines", async () => {
  const window = {};
  let notices = [{ ...visibleEl(), innerText: "Google Flow Music" }];
  const body = { innerText: "Chat\nYou're out of credits. Your credits will refresh soon." };
  const document = { body, querySelectorAll: (sel) => (sel.includes('role="alert"') ? notices : []) };
  const installed = await runInPage(buildNoticeWatchExpression(), { window, document });
  assert.deepEqual(installed.initial, ["Google Flow Music"]);

  notices = [...notices, { ...visibleEl(), innerText: "Slow down!\nProducer is busy helping others, try again in a bit" }];
  body.innerText += "\nDaily limit reached. Try again in 2 hours.";
  const state = await runInPage(buildConversationStateExpression(null), { window, document, fetchImpl: async () => jsonResponse(404, {}) });
  assert.deepEqual(state.newNotices, ["Slow down! Producer is busy helping others, try again in a bit"]);
  assert.deepEqual(state.limitLines, ["Daily limit reached. Try again in 2 hours."], "the line that was already on the page is not new");
  assert.equal(state.notices.length, 2);
});

test("a new conversation is opened from the page's New chat control and confirmed by the URL", async () => {
  const location = { pathname: `/session/${CONV_A}`, href: `https://www.flowmusic.app/session/${CONV_A}` };
  const clicked = [];
  const control = (label, onClick = () => {}) =>
    visibleEl({ getAttribute: (n) => (n === "aria-label" ? label : null), click: () => { clicked.push(label); onClick(); } });
  const controls = [
    control("Settings menu"),
    control("New side chat"),
    control("New chat", () => {
      location.pathname = "/session";
      location.href = "https://www.flowmusic.app/session";
    }),
  ];
  const chat = visibleEl({ value: "" });
  const document = {
    querySelector: (sel) => (sel.includes("Chat message") ? chat : null),
    querySelectorAll: (sel) => (sel.startsWith("button, a") ? controls : []),
  };
  const res = await runInPage(buildOpenNewConversationExpression(CONV_A), { location, document });
  assert.equal(res.ok, true);
  assert.equal(res.method, "button:New chat");
  assert.deepEqual(clicked, ["New chat"], "New chat is preferred over New side chat, and nothing else is pressed");
  assert.equal(res.urlId, null);
});

test("opening a new conversation reports what was on screen when there is no control for it", async () => {
  const controls = [visibleEl({ getAttribute: (n) => (n === "aria-label" ? "Send message" : null), click: () => assert.fail("must not click Send") })];
  const res = await runInPage(buildOpenNewConversationExpression(CONV_A), {
    pathname: `/session/${CONV_A}`,
    document: { querySelectorAll: (sel) => (sel.startsWith("button, a") ? controls : []) },
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.seen, ["Send message"]);
});

test("credits summary keeps balance and reset fields and drops anything that looks like a credential", async () => {
  const fetchImpl = async () =>
    jsonResponse(200, { credits: { balance: 30650, refresh_at: "2026-12-17T00:00:00Z", access_token: "nope" }, customer_email: "a@b.c", plan: "member" });
  const res = await runInPage(buildCreditsSummaryExpression(), { cookie: sessionCookie(), fetchImpl });
  assert.deepEqual(res, { status: 200, fields: { "credits.balance": 30650, "credits.refresh_at": "2026-12-17T00:00:00Z", plan: "member" } });
});

// ---------------------------------------------------------------------------
// Judging a send.
// ---------------------------------------------------------------------------
test("reset hints keep the page's wording and compute a time only from a duration or a date", () => {
  const now = Date.parse("2026-12-16T11:00:00Z");
  assert.deepEqual(extractResetHint("Daily limit reached. Try again in 2 hours.", now), {
    resetHint: "Try again in 2 hours",
    resetAt: "2026-12-16T13:00:00.000Z",
  });
  assert.deepEqual(extractResetHint("You're out of credits. Your credits will refresh soon.", now), { resetHint: "refresh soon", resetAt: null });
  assert.equal(extractResetHint("Limit reached. Resets on 2026-12-17 00:00Z", now).resetAt, "2026-12-17T00:00:00.000Z");
  assert.deepEqual(extractResetHint("Google Flow Music", now), { resetHint: null, resetAt: null });
});

test("notices sort into quota and rate, and ordinary page text into neither", () => {
  assert.equal(classifyFlowNotices(["Google Flow Music", "Unlimited downloads."]).kind, null);
  assert.equal(classifyFlowNotices(["You are out of credits"]).kind, "quota");
  assert.equal(classifyFlowNotices(["Slow down! Producer is busy helping others, try again in a bit"]).kind, "rate");
  const both = classifyFlowNotices(["Slow down!", "You're out of credits. Your credits will refresh soon."]);
  assert.equal(both.kind, "quota", "an exhausted quota outranks a slow-down");
  assert.equal(both.resetHint, "refresh soon");
});

test("judgeSendOutcome: refusals by HTTP status or by a notice that appeared after the click", () => {
  const send = (status, extra = {}) => ({ path: "/__api/mono/conversation", status, retryAfter: null, ...extra });
  assert.deepEqual(judgeSendOutcome({ posts: [send(402)] }), {
    status: "rejected",
    code: "quota_exhausted",
    statusCode: 402,
    post: { path: "/__api/mono/conversation", status: 402, retryAfter: null },
  });
  const limited = judgeSendOutcome({ posts: [send(429, { retryAfter: "120" })] });
  assert.equal(limited.code, "rate_limited");
  assert.equal(limited.post.retryAfter, "120");
  assert.equal(judgeSendOutcome({ posts: [send(401)] }).code, "auth_expired");
  assert.equal(judgeSendOutcome({ posts: [{ path: "/__api/mono/telemetry/ttfs", status: 429 }] }).status, "pending", "a 429 on telemetry is not a refused send");
  assert.equal(judgeSendOutcome({ posts: [{ path: "/__api/conversation/create", status: 402 }] }).code, "quota_exhausted", "402 counts wherever it comes from");
  const noticed = judgeSendOutcome({ state: { newNotices: ["You are out of credits"] }, posts: [send(200)] });
  assert.equal(noticed.code, "quota_exhausted");
  assert.equal(judgeSendOutcome({ state: { limitLines: ["Slow down! Producer is busy helping others, try again in a bit"] } }).code, "rate_limited");
});

test("judgeSendOutcome: strong, weak and no sign of acceptance", () => {
  const baseline = { id: CONV_A, fresh: false, previousId: null, messageCount: 10, lastAt: "2026-12-16T08:31:39Z" };
  const same = { urlId: CONV_A, conversation: { id: CONV_A, messageCount: 10, lastAt: "2026-12-16T08:31:39Z" } };
  assert.deepEqual(judgeSendOutcome({ baseline, state: same }), { status: "pending" });
  assert.deepEqual(judgeSendOutcome({ baseline, state: same, posts: [{ path: "/__api/mono/conversation", status: 200 }] }), {
    status: "accepted",
    strong: false,
    via: "send_http",
  });
  const grown = { urlId: CONV_A, conversation: { id: CONV_A, messageCount: 11, lastAt: "2026-12-16T11:02:05Z" } };
  assert.deepEqual(judgeSendOutcome({ baseline, state: grown }), { status: "accepted", strong: true, via: "conversation" });
  assert.equal(judgeSendOutcome({ baseline, state: same, newClipCount: 1 }).via, "clip");
  const emptied = { ...same, composer: { present: true, textLength: 0, styleChip: false } };
  assert.deepEqual(judgeSendOutcome({ baseline, state: emptied }), { status: "accepted", strong: false, via: "composer_cleared" });
  const refilled = { ...same, composer: { present: true, textLength: 140, styleChip: true } };
  assert.equal(judgeSendOutcome({ baseline, state: refilled }).status, "pending", "text put back in the box means the send did not go out");
  // A baseline that could not be read proves nothing when the conversation later reads fine.
  assert.equal(judgeSendOutcome({ baseline: { id: CONV_A, messageCount: null, lastAt: null }, state: grown }).status, "pending");
  // A chat opened a moment ago has no id; getting one means the first message landed.
  const fresh = { id: null, fresh: true, previousId: CONV_A, messageCount: 0, lastAt: null };
  assert.equal(judgeSendOutcome({ baseline: fresh, state: { urlId: null } }).status, "pending");
  assert.equal(judgeSendOutcome({ baseline: fresh, state: { urlId: CONV_A } }).status, "pending", "still on the old conversation");
  assert.equal(judgeSendOutcome({ baseline: fresh, state: { urlId: CONV_B } }).via, "conversation_created");
});

test("classifyMusicError maps HTTP 402 to quota_exhausted, apart from rate_limited", () => {
  const quota = classifyMusicError({ statusCode: 402 });
  assert.equal(quota.code, "quota_exhausted");
  assert.equal(quota.retryable, false);
  assert.equal(quota.nextAction, "wait_for_quota_reset");
  assert.equal(classifyMusicError({ statusCode: 429 }).code, "rate_limited");
});

test("CdpClient delivers CDP events to listeners and still answers calls", async (t) => {
  const realWebSocket = globalThis.WebSocket;
  class FakeWebSocket {
    static OPEN = 1;
    constructor() {
      this.readyState = 1;
      this.handlers = {};
      FakeWebSocket.last = this;
      queueMicrotask(() => this.fire("open", {}));
    }
    addEventListener(type, fn) {
      (this.handlers[type] ||= []).push(fn);
    }
    fire(type, ev) {
      for (const fn of this.handlers[type] || []) fn(ev);
    }
    send(raw) {
      const msg = JSON.parse(raw);
      queueMicrotask(() => this.fire("message", { data: JSON.stringify({ id: msg.id, result: { echoed: msg.method } }) }));
    }
    close() {}
  }
  globalThis.WebSocket = FakeWebSocket;
  t.after(() => {
    globalThis.WebSocket = realWebSocket;
  });
  const cdp = new CdpClient("ws://127.0.0.1:1/devtools/page/x");
  await cdp.connect();
  const seen = [];
  const off = cdp.on("Network.responseReceived", (p) => seen.push(p.response.status));
  cdp.on("Network.responseReceived", () => {
    throw new Error("a broken listener must not break the socket");
  });
  FakeWebSocket.last.fire("message", { data: JSON.stringify({ method: "Network.responseReceived", params: { response: { status: 402 } } }) });
  assert.deepEqual(await cdp.send("Network.enable"), { echoed: "Network.enable" });
  off();
  FakeWebSocket.last.fire("message", { data: JSON.stringify({ method: "Network.responseReceived", params: { response: { status: 200 } } }) });
  assert.deepEqual(seen, [402]);
});

// ---------------------------------------------------------------------------
// generateTrack with a fake CDP session and a small fake Flow Music behind it.
// ---------------------------------------------------------------------------
const OLD_CLIP = { id: "old-1", title: "Untitled", status: "ready", duration: 120, sound_prompt: "old", created_at: "2026-12-11T00:00:00Z" };
const NEW_CLIP = { id: "new-1", title: "Untitled", status: "ready", duration: 92.4, sound_prompt: "bed" };

/**
 * `world` is the fake site: which conversation the tab is on, how many messages it holds, and
 * what happens when a message is sent. Tests change it from `onSubmit` / `onOpen`.
 */
class FakeSessionDriver extends ChromeCdpMusicDriver {
  constructor({ runtimeHome, world = {}, submit = { ok: true, method: "producer_style_send" }, diag = null, onSubmit = null, onOpen = null, options = {} }) {
    super({ runtimeHome, chromeBin: "fake-chrome", profile: "unit", settleMs: 0, ...options });
    this.world = {
      urlId: CONV_A,
      messages: 10,
      userTurns: 5,
      clips: [OLD_CLIP],
      listSource: "api",
      notices: ["Google Flow Music"],
      newNotices: [],
      canOpen: true,
      // What is left in the chat box: the page empties it when a send goes out.
      composerText: 0,
      credits: { status: 200, fields: { "credits.balance": 30650 } },
      ...world,
    };
    this.submit = submit;
    this.diag = diag;
    this.onSubmit = onSubmit;
    this.onOpen = onOpen;
    this.submitted = 0;
    this.opens = 0;
    this.startUrls = [];
    this.navigated = [];
    this.handlers = new Map();
  }

  /** Plays one `/__api` POST and its answer to the driver's network listeners. */
  post(path, status, headers = {}) {
    const requestId = `r${Math.random()}`;
    const fire = (method, params) => (this.handlers.get(method) || []).forEach((fn) => fn(params));
    fire("Network.requestWillBeSent", { requestId, request: { method: "POST", url: `https://www.flowmusic.app${path}` } });
    fire("Network.responseReceived", { requestId, response: { status, headers } });
  }

  async withPageSession(opts, fn) {
    this.startUrls.push(opts.navigateUrl);
    const self = this;
    const w = this.world;
    const cdp = {
      on(method, handler) {
        if (!self.handlers.has(method)) self.handlers.set(method, []);
        self.handlers.get(method).push(handler);
        return () => {};
      },
      async evaluate(expr) {
        if (expr.includes("sessionPresent")) return { authenticated: true, apiAuthed: true, userId: FAKE_USER, handle: "unit", plan: "MEMBER", url: "https://www.flowmusic.app/session/x" };
        if (expr.includes("__fmNormalizeClip")) return { ok: true, source: w.listSource, clips: w.clips };
        if (expr.includes("producer_style_send")) {
          self.submitted += 1;
          if (self.submit.ok) {
            w.composerText = 140;
            self.onSubmit?.(self, self.submitted);
          }
          return self.submit;
        }
        if (expr.includes("producerTail")) return self.diag;
        if (expr.includes("__fmOpenNewConversation")) {
          self.opens += 1;
          if (!w.canOpen) return { ok: false, tried: [], url: `https://www.flowmusic.app/session/${w.urlId}`, seen: ["Send message", "Settings menu"] };
          w.urlId = null;
          w.messages = 0;
          w.userTurns = 0;
          self.onOpen?.(self);
          return { ok: true, method: "button:New chat", tried: ["click:New chat"], url: "https://www.flowmusic.app/session", urlId: null };
        }
        if (expr.includes("__fmCreditsSummary")) return w.credits;
        if (expr.includes("__fmConversationState")) {
          const measure = !expr.includes('__fmConversationState = "none"') && w.urlId;
          return {
            url: `https://www.flowmusic.app/session${w.urlId ? `/${w.urlId}` : ""}`,
            urlId: w.urlId,
            mainChatId: null,
            conversation: measure ? { id: w.urlId, status: 200, endpoint: "conversations", messageCount: w.messages, userTurns: w.userTurns, lastAt: `t${String(w.messages).padStart(6, "0")}`, lastKind: "response" } : null,
            notices: w.notices,
            newNotices: w.newNotices,
            limitLines: [],
            composer: { present: true, textLength: w.composerText, styleChip: w.composerText > 0, sendVisible: true, sendEnabled: w.composerText > 0, stopVisible: false },
          };
        }
        if (expr.includes("__fmWatch")) return { installed: true, initial: w.notices };
        if (expr.includes("document.readyState")) return { href: "https://www.flowmusic.app/session", ready: "complete" };
        throw new Error("unexpected expression");
      },
      async send(method, params) {
        if (method === "Page.captureScreenshot") return { data: Buffer.from("png-bytes").toString("base64") };
        if (method === "Page.navigate") self.navigated.push(params.url);
        return {};
      },
    };
    return fn(cdp, { profile: "unit" });
  }
}

const FAST = { pollTimeoutMs: 4000, pollIntervalMs: 5, acceptTimeoutMs: 40, progressTimeoutMs: 90 };
const tmpHome = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `fm-${name}-`));
/** A healthy send: the request answers 200, the conversation grows, the clip turns up. */
const healthySend = (driver) => {
  driver.post("/__api/mono/conversation", 200);
  driver.world.composerText = 0;
  if (!driver.world.urlId) driver.world.urlId = CONV_B;
  driver.world.messages += 2;
  driver.world.clips = [NEW_CLIP, ...driver.world.clips];
};

test("generateTrack detects the new clip by API id, returns it and counts the track on the conversation", async () => {
  const runtimeHome = tmpHome("gen-ok");
  const driver = new FakeSessionDriver({ runtimeHome, onSubmit: healthySend });
  const res = await driver.generateTrack({ prompt: "bed", title: "t", ...FAST });
  assert.equal(res.ok, true);
  assert.equal(res.submitMethod, "producer_style_send");
  assert.deepEqual(res.clips.map((c) => c.id), ["new-1"]);
  assert.deepEqual(res.conversation, { id: CONV_A, rotated: null, resent: false });
  assert.equal(driver.submitted, 1);
  assert.equal(driver.opens, 0);
  assert.deepEqual(driver.startUrls, ["https://www.flowmusic.app/session"]);
  const meta = driver.readProfileMeta("unit");
  assert.equal(meta.userId, FAKE_USER, "probe user id is written to the profile meta");
  assert.equal(meta.conversation.id, CONV_A);
  assert.equal(meta.conversation.path, `/session/${CONV_A}`);
  assert.equal(meta.conversation.tracks, 6, "five turns already in the conversation, plus this one");

  // The next run goes straight back to that conversation.
  driver.world.clips = [NEW_CLIP, OLD_CLIP];
  driver.onSubmit = (d) => {
    d.post("/__api/mono/conversation", 200);
    d.world.composerText = 0;
    d.world.messages += 2;
    d.world.clips = [{ ...NEW_CLIP, id: "new-2" }, ...d.world.clips];
  };
  const again = await driver.generateTrack({ prompt: "bed", title: "t2", ...FAST });
  assert.deepEqual(again.clips.map((c) => c.id), ["new-2"]);
  assert.equal(driver.startUrls[1], `https://www.flowmusic.app/session/${CONV_A}`);
});

test("generateTrack refuses to submit when the clip API is unavailable", async () => {
  const driver = new FakeSessionDriver({ runtimeHome: tmpHome("gen-dom"), world: { listSource: "dom", clips: [] } });
  await assert.rejects(driver.generateTrack({ prompt: "bed", ...FAST }), (err) => err.code === "clip_list_unavailable");
  assert.equal(driver.submitted, 0, "no credits spent when completion could never be detected");
});

test("a send the conversation ignores is sent once more in a new conversation, and the old one is retired", async () => {
  const runtimeHome = tmpHome("gen-stuck");
  const driver = new FakeSessionDriver({
    runtimeHome,
    // In the stuck conversation the click produces nothing at all; in the new one it works.
    onSubmit: (d) => {
      if (d.world.urlId !== CONV_A) healthySend(d);
    },
  });
  const started = Date.now();
  const res = await driver.generateTrack({ prompt: "bed", title: "Clue Discovered", ...FAST });
  assert.equal(res.ok, true);
  assert.deepEqual(res.clips.map((c) => c.id), ["new-1"]);
  assert.equal(driver.submitted, 2, "exactly one resend");
  assert.equal(driver.opens, 1);
  assert.equal(res.conversation.id, CONV_B);
  assert.equal(res.conversation.rotated, "no_send_seen");
  assert.equal(res.conversation.resent, true);
  assert.equal(res.conversation.stuck.conversationId, CONV_A);
  assert.equal(res.conversation.stuck.reason, "no_send_seen");
  assert.ok(res.conversation.stuck.screenshot.endsWith("-submit-not-accepted.png"), "the stuck page is photographed before leaving it");
  assert.ok(Date.now() - started < 2000, "did not wait out the poll window");
  const meta = driver.readProfileMeta("unit");
  assert.deepEqual(meta.retiredConversations, [CONV_A]);
  assert.equal(meta.conversation.id, CONV_B);
  assert.equal(meta.conversation.tracks, 1);

  // Later runs go to the new conversation; if the site lands on the retired one anyway, the
  // driver opens another new conversation before sending instead of trying it again.
  driver.world.urlId = CONV_A;
  driver.world.messages = 10;
  driver.world.clips = [NEW_CLIP, OLD_CLIP];
  driver.onSubmit = (d) => {
    d.post("/__api/mono/conversation", 200);
    d.world.composerText = 0;
    d.world.urlId = "11111111-2222-4333-8444-555555555555";
    d.world.clips = [{ ...NEW_CLIP, id: "new-3" }, ...d.world.clips];
  };
  const next = await driver.generateTrack({ prompt: "bed", title: "Next", ...FAST });
  assert.equal(driver.startUrls.at(-1), `https://www.flowmusic.app/session/${CONV_B}`);
  assert.equal(next.conversation.rotated, "retired");
  assert.equal(next.conversation.resent, false);
  assert.equal(driver.submitted, 3, "nothing was sent to the retired conversation");
});

test("a send that left the page and then led to nothing is treated the same after the progress window", async () => {
  for (const leftThePage of [(d) => d.post("/__api/mono/conversation", 200), (d) => { d.world.composerText = 0; }]) {
    const driver = new FakeSessionDriver({
      runtimeHome: tmpHome("gen-noprogress"),
      onSubmit: (d) => {
        if (d.world.urlId === CONV_A) leftThePage(d);
        else healthySend(d);
      },
    });
    const started = Date.now();
    const res = await driver.generateTrack({ prompt: "bed", title: "t", ...FAST });
    assert.equal(res.conversation.id, CONV_B);
    assert.equal(res.conversation.rotated, "no_progress");
    assert.equal(res.conversation.stuck.reason, "no_progress");
    assert.equal(driver.submitted, 2);
    assert.ok(Date.now() - started >= 90, "waited the longer progress window, not the short accept window");
  }
});

test("submit_not_accepted fails fast when no new conversation can be opened, with what the page showed", async () => {
  const runtimeHome = tmpHome("gen-noopen");
  const driver = new FakeSessionDriver({
    runtimeHome,
    world: { canOpen: false },
    diag: { url: `https://www.flowmusic.app/session/${CONV_A}`, notices: ["Google Flow Music"], producerTail: [{ kind: "response", at: "2026-12-16T08:31:39Z", parts: ["text: Done."] }] },
  });
  const started = Date.now();
  let caught = null;
  try {
    await driver.generateTrack({ prompt: "bed", title: "Standoff", ...FAST });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "generateTrack should fail");
  assert.equal(caught.code, "submit_not_accepted");
  assert.equal(caught.retryable, false);
  assert.ok(Date.now() - started < 2000, "failed long before the 4 s poll window");
  assert.equal(driver.submitted, 1, "not sent again into the conversation that ignored it");
  const d = caught.diagnostics;
  assert.equal(d.reason, "no_send_seen");
  assert.equal(d.conversation.id, CONV_A);
  assert.equal(d.rotation.opened.ok, false);
  assert.ok(d.rotation.opened.tried.includes("route:/session?t=true"), "the route fallback was tried too");
  assert.deepEqual(d.rotation.opened.seen, ["Send message", "Settings menu"]);
  assert.deepEqual(d.notices, ["Google Flow Music"]);
  assert.equal(d.producerTail[0].at, "2026-12-16T08:31:39Z");
  assert.deepEqual(d.credits.fields, { "credits.balance": 30650 });
  assert.ok(d.screenshot.endsWith("-submit-not-accepted.png"));
  assert.deepEqual(driver.readProfileMeta("unit").retiredConversations, [CONV_A]);
});

test("submit_not_accepted after the resend in a new conversation is ignored as well", async () => {
  const driver = new FakeSessionDriver({ runtimeHome: tmpHome("gen-twice") });
  await assert.rejects(driver.generateTrack({ prompt: "bed", title: "t", ...FAST }), (err) => {
    assert.equal(err.code, "submit_not_accepted");
    assert.equal(err.diagnostics.rotation.resent, true);
    assert.match(err.message, /again in a new one/);
    return true;
  });
  assert.equal(driver.submitted, 2, "one resend, never a loop");
  assert.equal(driver.opens, 1);
});

test("a conversation that has taken its share of tracks is left for a new one before sending", async () => {
  const driver = new FakeSessionDriver({ runtimeHome: tmpHome("gen-rotate"), world: { userTurns: 640, messages: 2600 }, onSubmit: healthySend });
  const res = await driver.generateTrack({ prompt: "bed", title: "t", ...FAST });
  assert.deepEqual(res.conversation, { id: CONV_B, rotated: "track_limit", resent: false });
  assert.equal(driver.opens, 1);
  assert.equal(driver.submitted, 1);
  assert.equal(driver.readProfileMeta("unit").conversation.tracks, 1);
  assert.equal(driver.readProfileMeta("unit").retiredConversations, undefined, "a full conversation is not a broken one");
});

test("the driver's own count rotates the conversation, and a failed rotation keeps using the current one", async () => {
  const driver = new FakeSessionDriver({
    runtimeHome: tmpHome("gen-count"),
    world: { userTurns: 0, messages: 0 },
    options: { rotateAfterTracks: 2 },
    onSubmit: (d, n) => {
      d.post("/__api/mono/conversation", 200);
      d.world.composerText = 0;
      if (!d.world.urlId) d.world.urlId = CONV_B;
      d.world.messages += 2;
      d.world.clips = [{ ...NEW_CLIP, id: `new-${n}` }, ...d.world.clips];
    },
  });
  const first = await driver.generateTrack({ prompt: "bed", title: "1", ...FAST });
  const second = await driver.generateTrack({ prompt: "bed", title: "2", ...FAST });
  assert.equal(first.conversation.rotated, null);
  assert.equal(second.conversation.rotated, null);
  assert.equal(driver.readProfileMeta("unit").conversation.tracks, 2);
  const third = await driver.generateTrack({ prompt: "bed", title: "3", ...FAST });
  assert.deepEqual(third.conversation, { id: CONV_B, rotated: "track_limit", resent: false });

  // No "New chat" on the page: the track still goes out in the current conversation.
  driver.world.canOpen = false;
  driver.rotateAfterTracks = 1;
  const fourth = await driver.generateTrack({ prompt: "bed", title: "4", ...FAST });
  assert.equal(fourth.conversation.id, CONV_B);
  assert.equal(fourth.conversation.rotated, null);
  assert.ok(fourth.conversation.rotationFailed.includes("route:/session?t=true"));
  assert.equal(driver.readProfileMeta("unit").conversation.tracks, 2);
});

test("HTTP 402 on the send is quota_exhausted: fail-fast, no resend, notices and reset in the error", async () => {
  const driver = new FakeSessionDriver({
    runtimeHome: tmpHome("gen-quota"),
    world: { credits: { status: 200, fields: { "credits.balance": 0, "credits.refresh_at": "2099-01-01T00:00:00Z" } } },
    diag: { url: `https://www.flowmusic.app/session/${CONV_A}`, notices: ["You are out of credits"], producerTail: [] },
    onSubmit: (d) => {
      d.post("/__api/mono/conversation", 402);
      d.world.newNotices = ["You're out of credits. Your credits will refresh soon."];
    },
  });
  let caught = null;
  try {
    await driver.generateTrack({ prompt: "bed", title: "t", ...FAST });
  } catch (err) {
    caught = err;
  }
  assert.equal(caught.code, "quota_exhausted");
  assert.equal(caught.statusCode, 402);
  assert.equal(caught.retryable, false);
  assert.equal(caught.nextAction, "wait_for_quota_reset");
  assert.equal(caught.diagnostics.notice, "You're out of credits. Your credits will refresh soon.", "the page's wording rides along even when the HTTP status decided");
  assert.equal(caught.diagnostics.resetHint, "refresh soon");
  assert.equal(caught.diagnostics.resetAt, "2099-01-01T00:00:00.000Z", "the reset time comes from the billing API when the page gives none");
  assert.match(caught.message, /Resets at 2099-01-01T00:00:00.000Z/);
  assert.equal(driver.submitted, 1);
  assert.equal(driver.opens, 0, "a quota problem is not answered with a new conversation");
  const d = caught.diagnostics;
  assert.deepEqual(d.notices, ["You're out of credits. Your credits will refresh soon.", "You are out of credits"]);
  assert.deepEqual(d.apiPosts, [{ path: "/__api/mono/conversation", status: 402, retryAfter: null }]);
  assert.equal(d.credits.fields["credits.refresh_at"], "2099-01-01T00:00:00Z");
  assert.ok(d.screenshot.endsWith("-quota-exhausted.png"));
  assert.equal(driver.readProfileMeta("unit").retiredConversations, undefined);
});

test("a credits notice after the click is quota_exhausted with the page's text and reset wording", async () => {
  const driver = new FakeSessionDriver({
    runtimeHome: tmpHome("gen-quota-notice"),
    onSubmit: (d) => {
      d.world.newNotices = ["Daily limit reached. Try again in 2 hours."];
    },
  });
  await assert.rejects(driver.generateTrack({ prompt: "bed", title: "t", ...FAST }), (err) => {
    assert.equal(err.code, "quota_exhausted");
    assert.equal(err.diagnostics.notice, "Daily limit reached. Try again in 2 hours.");
    assert.equal(err.diagnostics.resetHint, "Try again in 2 hours");
    assert.ok(Math.abs(Date.parse(err.diagnostics.resetAt) - (Date.now() + 2 * 3_600_000)) < 60_000);
    assert.match(err.message, /Daily limit reached/);
    assert.deepEqual(err.diagnostics.notices, ["Daily limit reached. Try again in 2 hours."]);
    return true;
  });
  assert.equal(driver.submitted, 1);
});

test("a credits notice already on screen stops the run before anything is sent", async () => {
  const driver = new FakeSessionDriver({ runtimeHome: tmpHome("gen-quota-standing"), world: { notices: ["Google Flow Music", "You are out of credits"] } });
  await assert.rejects(driver.generateTrack({ prompt: "bed", title: "t", ...FAST }), (err) => {
    assert.equal(err.code, "quota_exhausted");
    assert.equal(err.diagnostics.submitted, false);
    assert.deepEqual(err.diagnostics.notices, ["Google Flow Music", "You are out of credits"]);
    assert.equal(err.diagnostics.resetAt, null);
    assert.match(err.message, /no reset time/);
    return true;
  });
  assert.equal(driver.submitted, 0);
});

test("HTTP 429 on the send is rate_limited with Retry-After as the reset time, not a timeout", async () => {
  const driver = new FakeSessionDriver({
    runtimeHome: tmpHome("gen-rate"),
    onSubmit: (d) => {
      d.post("/__api/mono/conversation", 429, { "Retry-After": "120" });
      d.world.newNotices = ["Slow down! Producer is busy helping others, try again in a bit"];
    },
  });
  await assert.rejects(driver.generateTrack({ prompt: "bed", title: "t", ...FAST }), (err) => {
    assert.equal(err.code, "rate_limited");
    assert.equal(err.statusCode, 429);
    assert.equal(err.diagnostics.resetHint, "try again in a bit", "the page's wording");
    assert.ok(Math.abs(Date.parse(err.diagnostics.resetAt) - (Date.now() + 120_000)) < 30_000);
    assert.deepEqual(err.diagnostics.notices, ["Slow down! Producer is busy helping others, try again in a bit"]);
    return true;
  });
  assert.equal(driver.submitted, 1);
  assert.equal(driver.opens, 0);
});

test("generation_timeout still carries page, submit, list and Producer diagnostics plus a screenshot", async () => {
  const runtimeHome = tmpHome("gen-timeout");
  const driver = new FakeSessionDriver({
    runtimeHome,
    // Producer took the message (the conversation grew) and then asked a question instead.
    onSubmit: (d) => {
      d.post("/__api/mono/conversation", 200);
      d.world.composerText = 0;
      d.world.messages += 2;
    },
    diag: {
      url: "https://www.flowmusic.app/session/abc",
      notices: ["Google Flow Music"],
      producerTail: [{ kind: "response", parts: ["text: Which mood do you want?"] }],
    },
  });
  let caught = null;
  try {
    await driver.generateTrack({ prompt: "bed", title: "Standoff", pollTimeoutMs: 150, pollIntervalMs: 5, acceptTimeoutMs: 40, progressTimeoutMs: 60 });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "generateTrack should time out");
  assert.equal(caught.code, "generation_timeout");
  assert.equal(driver.submitted, 1, "an accepted send is never sent again");
  const d = caught.diagnostics;
  assert.equal(d.url, "https://www.flowmusic.app/session/abc");
  assert.equal(d.submitMethod, "producer_style_send");
  assert.equal(d.listSource, "api");
  assert.equal(d.beforeCount, 1);
  assert.equal(d.afterCount, 1);
  assert.deepEqual(d.notices, ["Google Flow Music"]);
  assert.equal(d.producerTail[0].parts[0], "text: Which mood do you want?");
  assert.deepEqual(d.apiPosts, [{ path: "/__api/mono/conversation", status: 200, retryAfter: null }]);
  assert.ok(d.screenshot && d.screenshot.startsWith(path.join(runtimeHome, "diagnostics")));
  assert.equal(fs.readFileSync(d.screenshot, "utf8"), "png-bytes");
  assert.deepEqual(caught.toJSON().diagnostics, d, "job records keep the diagnostics");
});

test("submit selector_drift from the page keeps what was on screen", async () => {
  const driver = new FakeSessionDriver({
    runtimeHome: tmpHome("gen-drift"),
    submit: { ok: false, code: "selector_drift", error: "Style panel did not open", seen: { url: "u", inputs: ["TEXTAREA|Chat message"], buttons: [] } },
  });
  await assert.rejects(driver.generateTrack({ prompt: "bed", ...FAST }), (err) => {
    assert.equal(err.code, "selector_drift");
    assert.deepEqual(err.diagnostics.inputs, ["TEXTAREA|Chat message"]);
    assert.ok(err.diagnostics.screenshot);
    return true;
  });
});

test("the job queue stops a batch on quota_exhausted and on submit_not_accepted", async () => {
  assert.ok(["auth_expired", "rate_limited", "selector_drift", "quota_exhausted", "submit_not_accepted"].every((c) => FAIL_FAST_CODES.includes(c)));
  for (const code of ["quota_exhausted", "submit_not_accepted"]) {
    const runtimeHome = tmpHome(`queue-${code}`);
    const queue = new JobQueue({ runtimeHome, minPauseMs: 0, maxPauseMs: 0 });
    const tried = [];
    const job = queue.enqueue({
      kind: "music_generate",
      collection: "c1",
      items: [{ cue: "t1" }, { cue: "t2" }, { cue: "t3" }],
      worker: async (item) => {
        tried.push(item.cue);
        throw new MusicDriverError("stop", { code, diagnostics: { notices: ["You are out of credits"] } });
      },
    });
    const res = await queue.waitForJob(job.jobId, { timeoutMs: 3000 });
    assert.equal(res.job.status, "failed");
    assert.deepEqual(tried, ["t1"], `${code} must not move on to the next track`);
    assert.equal(res.job.skipped, 2);
    assert.deepEqual(res.job.errors[0].diagnostics.notices, ["You are out of credits"]);
    fs.rmSync(runtimeHome, { recursive: true, force: true });
  }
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
