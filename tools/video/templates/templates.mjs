// Slide templates: scene data in, HTML out, as pure functions so they are tested without a browser.
//
// A scene's `lines[].reveal` counts apply to the last N elements of its template: a bullets slide
// with three items and three reveals starts empty and gains one item per reveal; with no reveals
// every item is there from the start. Elements that appear in a state get the `enter` class, and
// the renderer freezes that entrance animation frame by frame (tools/video/render/browser.mjs).
import { LOCALE_FONTS, SLIDE_FAMILY } from "../render/fonts.mjs";
import { EXPLAINER_PRESETS } from "../core/drama.mjs";
import { ICON_CSS, ICON_NAMES, icon, isIconName } from "./icons.mjs";
import { stateReveals, TERMINAL_CSS, TERMINAL_SPEC, terminalBody } from "./terminal/terminal.mjs";

export { stateReveals } from "./terminal/terminal.mjs";

export const ORIGIN = "https://video.local";
export const SIZE = { width: 1920, height: 1080 };
export const THUMB_SIZE = { width: 1280, height: 720 };
export const BRAND = "MOKAAIR";
export const SITE_LABEL = "mokaair.com";

const isText = (value) => typeof value === "string" && value.trim().length > 0;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isTextList = (value, min, max) => Array.isArray(value) && value.length >= min && value.length <= max && value.every(isText);
const isPercent = (value) => typeof value === "number" && value >= 0 && value <= 100;
const visibleLength = (value) => [...value.replace(/\*\*/g, "")].length;

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

/**
 * Escaped text where **this** becomes the accent colour, the one emphasis a slide may use, and a
 * newline is a line break the writer chose.
 */
export function richText(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, "<em>$1</em>").replace(/\n/g, "<br>");
}

/** Where a slide may load an image from: files in the repository, by repository path. */
export const assetUrl = (repoPath) => `${ORIGIN}/repo/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
export const ASSET_ROOTS = ["apps/web/public/", "docs/videos/"];
const isAssetPath = (value, extensions) =>
  isText(value) && ASSET_ROOTS.some((root) => value.startsWith(root)) && !value.includes("..") && extensions.test(value);
/**
 * The other place a screenshot slide may load its picture from: a stock photo `stock fetch`
 * (tools/video/media/stock.mjs) put in the work directory as stock/<sha256>.<ext>, named by its
 * bytes, with its credit in video.json's assets[] (docs/videos/ILLUSTRATED.md §圖庫照片). The
 * renderer's fake origin serves the work directory under /work/, as it does the keyframes.
 */
export const STOCK_PATH = /^stock\/[0-9a-f]{64}\.(?:png|jpg|webp)$/;
export const isStockPath = (value) => typeof value === "string" && STOCK_PATH.test(value);
export const workUrl = (file) => `${ORIGIN}/work/${file.split("/").map(encodeURIComponent).join("/")}`;
// A credit drawn on the slide is a short line in the picture's corner; the description carries it in full.
export const CREDIT_MAX_CHARS = 60;
// Where a card's fact is from, or which run printed it (script-writing.md §含金量): one line
// under a bullets, compare, steps or table card, drawn like the stats card's source. The cards
// that already carry one keep their own field (quote and stats: source; terminal: ran_on and
// tool_version; code, diagram, screenshot and screencast: caption).
export const SOURCE_MAX_CHARS = 48;
export const SOURCED_TEMPLATES = ["bullets", "compare", "steps", "table"];
// A photo card's caption is one line of card text under the print, and its tilt a small one: a
// print pasted by hand, not a picture falling off the slide (docs/videos/history-curiosity/look.md §照片).
export const PHOTO_CAPTION_MAX_CHARS = 40;
export const PHOTO_TILT_MAX = 3;
const PHOTO_TILTS = [1.5, 2, 2.5];
/**
 * The degrees a photo card's print is turned: `tilt` when the scene gives one, else by the scene's
 * id, so the same scene always leans the same way and a video's photographs lean both ways.
 */
export function photoTilt(id, tilt) {
  if (typeof tilt === "number" && Number.isFinite(tilt) && Math.abs(tilt) <= PHOTO_TILT_MAX) return tilt;
  let hash = 2166136261;
  for (const char of String(id ?? "")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return (hash % 2 ? 1 : -1) * PHOTO_TILTS[Math.floor(hash / 2) % PHOTO_TILTS.length];
}
const imageProblem = (data) =>
  !(isAssetPath(data.image, /\.(png|jpe?g|webp)$/i) || isStockPath(data.image)) &&
  `image must be a repository path under ${ASSET_ROOTS.join(" or ")}, or a stock photo fetched into the work directory (stock/<sha256>.png|jpg|webp)`;
const creditProblem = (data) =>
  data.credit !== undefined && !(isText(data.credit) && !data.credit.includes("\n") && visibleLength(data.credit) <= CREDIT_MAX_CHARS) &&
  `credit must be one line of text (at most ${CREDIT_MAX_CHARS} characters)`;
const sourceProblem = (data) =>
  data.source !== undefined && !(isText(data.source) && !data.source.includes("\n") && visibleLength(data.source) <= SOURCE_MAX_CHARS) &&
  `source must be one line of text (at most ${SOURCE_MAX_CHARS} characters)`;
const sourceLine = (data) => (data.source ? `<div class="caption-line">${richText(data.source)}</div>` : "");
// A card's icon (icons.mjs): one of the names, or nothing.
const iconProblem = (value, where = "icon") => value !== undefined && !isIconName(value) && `${where} must be one of ${ICON_NAMES.join(", ")}`;
// A bullets item is a string, or { text, icon } when it carries an icon in place of its number.
const isItem = (item) => isText(item) || (isObject(item) && isText(item.text));
const itemText = (item) => (isText(item) ? item : item.text);

// Per template: which data it needs, and how many elements lines may reveal.
export const TEMPLATE_SPECS = {
  title: {
    check: (data) => [!isText(data.title) && "title is required", data.subtitle !== undefined && !isText(data.subtitle) && "subtitle must be text", data.tag !== undefined && !isText(data.tag) && "tag must be text"],
    capacity: () => 0,
  },
  chapter: {
    check: (data) => [!isText(data.title) && "title is required", data.number !== undefined && !/^\d{1,2}$/.test(String(data.number)) && "number must be one or two digits"],
    capacity: () => 0,
  },
  bullets: {
    check: (data) => {
      const items = Array.isArray(data.items) && data.items.length >= 1 && data.items.length <= 6 && data.items.every(isItem);
      return [
        data.title !== undefined && !isText(data.title) && "title must be text",
        !items && "items must be 1 to 6 strings (or { text, icon } to draw an icon in place of the number)",
        items && data.items.map((item) => (isObject(item) ? iconProblem(item.icon, "an item's icon") : false)).find(Boolean),
        sourceProblem(data),
      ];
    },
    capacity: (data) => data.items.length,
  },
  compare: {
    check: (data) => {
      const side = (value) => value && isText(value.heading) && isTextList(value.points, 1, 5);
      return [
        data.title !== undefined && !isText(data.title) && "title must be text",
        !side(data.left) && "left needs heading and 1 to 5 points",
        !side(data.right) && "right needs heading and 1 to 5 points",
        side(data.left) && iconProblem(data.left.icon, "left.icon"),
        side(data.right) && iconProblem(data.right.icon, "right.icon"),
        data.verdict !== undefined && !isText(data.verdict) && "verdict must be text",
        sourceProblem(data),
      ];
    },
    capacity: () => 2,
  },
  steps: {
    check: (data) => {
      const steps = Array.isArray(data.steps) && data.steps.length >= 2 && data.steps.length <= 5 && data.steps.every((step) => step && isText(step.title) && (step.detail === undefined || isText(step.detail)));
      return [
        data.title !== undefined && !isText(data.title) && "title must be text",
        !steps && "steps must be 2 to 5 of { title, detail?, icon? }",
        steps && data.steps.map((step) => iconProblem(step.icon, "a step's icon")).find(Boolean),
        sourceProblem(data),
      ];
    },
    capacity: (data) => data.steps.length,
  },
  table: {
    check: (data) => {
      const columns = isTextList(data.columns, 2, 5);
      const rows = Array.isArray(data.rows) && data.rows.length >= 1 && data.rows.length <= 8 && data.rows.every((row) => Array.isArray(row) && columns && row.length === data.columns.length && row.every((cell) => typeof cell === "string"));
      return [
        data.title !== undefined && !isText(data.title) && "title must be text",
        !columns && "columns must be 2 to 5 strings",
        !rows && "rows must be 1 to 8 arrays as long as columns",
        data.highlight !== undefined && !(Number.isInteger(data.highlight) && rows && data.highlight >= 0 && data.highlight < data.rows.length) && "highlight must be a row index",
        sourceProblem(data),
      ];
    },
    capacity: (data) => data.rows.length,
  },
  code: {
    check: (data) => {
      const lines = typeof data.code === "string" ? data.code.replace(/\n$/, "").split("\n") : [];
      return [
        !isText(data.code) && "code is required",
        lines.length > 16 && `code has ${lines.length} lines; at most 16 fit`,
        lines.some((line) => line.length > 64) && "a code line is longer than 64 characters",
        data.highlight !== undefined && !(Array.isArray(data.highlight) && data.highlight.every((n) => Number.isInteger(n) && n >= 1 && n <= lines.length)) && "highlight must list line numbers",
        data.caption !== undefined && !isText(data.caption) && "caption must be text",
      ];
    },
    capacity: () => 0,
  },
  big: {
    check: (data) => [
      !isText(data.text) && "text is required",
      data.kicker !== undefined && !isText(data.kicker) && "kicker must be text",
      data.sub !== undefined && !isText(data.sub) && "sub must be text",
      // The reference channel's 「01 煮菜」 card: a number of up to three digits (「200」 for a line
      // limit) in red beside the word; three at 420px are about 760px of the 1700px row.
      data.numeral !== undefined && !/^\d{1,3}$/.test(String(data.numeral)) && "numeral must be one to three digits",
      iconProblem(data.icon),
    ],
    capacity: () => 0,
  },
  diagram: {
    check: (data) => [!isAssetPath(data.svg, /\.svg$/) && `svg must be a repository path under ${ASSET_ROOTS.join(" or ")}`, data.caption !== undefined && !isText(data.caption) && "caption must be text"],
    capacity: () => 0,
  },
  screenshot: {
    check: (data) => [
      imageProblem(data),
      data.highlight !== undefined && !(data.highlight && ["x", "y", "w", "h"].every((key) => isPercent(data.highlight[key]))) && "highlight must be { x, y, w, h } in percent",
      data.caption !== undefined && !isText(data.caption) && "caption must be text",
      // Optional, and the description credits the picture whether or not the slide does (the
      // owner burns no text in by default): one short line in the picture's corner.
      creditProblem(data),
    ],
    capacity: (data) => (data.highlight ? 1 : 0),
  },
  // A real photograph shown as a print pasted on the ground: an archive picture, a stock photo,
  // never a capture of a page (that is `screenshot`). The same two places a screenshot's picture
  // may come from; render holds it to an assets[] entry, where its source and licence are.
  photo: {
    check: (data) => [
      imageProblem(data),
      data.caption !== undefined && !(isText(data.caption) && !data.caption.includes("\n") && visibleLength(data.caption) <= PHOTO_CAPTION_MAX_CHARS) &&
        `caption must be one line of text (at most ${PHOTO_CAPTION_MAX_CHARS} characters)`,
      creditProblem(data),
      data.tilt !== undefined && !(typeof data.tilt === "number" && Number.isFinite(data.tilt) && Math.abs(data.tilt) <= PHOTO_TILT_MAX) &&
        `tilt must be a number of degrees from -${PHOTO_TILT_MAX} to ${PHOTO_TILT_MAX}`,
    ],
    capacity: () => 0,
  },
  // The next four came from a reference video (2026-09-26): concrete little artefacts instead of
  // one slide of text left up for half a minute.
  chat: {
    check: (data) => {
      const messages = data.messages;
      const valid = Array.isArray(messages) && messages.length >= 1 && messages.length <= 3 &&
        messages.every((message) => message && ["left", "right"].includes(message.side) && isText(message.text) && (message.name === undefined || isText(message.name)));
      // Hidden bubbles retain their height. Two named, two-line bubbles or three unnamed ones
      // fit below a one-line heading at 1080p; a fourth named bubble does not.
      return [
        data.title !== undefined && !isText(data.title) && "title must be text",
        isText(data.title) && (visibleLength(data.title) > 20 || data.title.includes("\n")) && "chat title must fit on one line (at most 20 characters)",
        !valid && "messages must be 1 to 3 of { side: left|right, name?, text }",
        valid && messages.length > 2 && messages.some((message) => message.name !== undefined) && "named chat messages are limited to 2",
        valid && messages.some((message) => visibleLength(message.text) > 44 || message.text.includes("\n")) && "chat message text must fit in two lines (at most 44 characters)",
        valid && messages.some((message) => message.name !== undefined && (visibleLength(message.name) > 10 || message.name.includes("\n"))) && "chat message names must fit on one line (at most 10 characters)",
      ];
    },
    capacity: (data) => data.messages.length,
  },
  quote: {
    check: (data) => [
      !isText(data.quote) && "quote is required",
      !isText(data.source) && "source is required: where the words come from",
      data.kicker !== undefined && !isText(data.kicker) && "kicker must be text",
      data.translation !== undefined && !isText(data.translation) && "translation must be text",
    ],
    capacity: (data) => (data.translation ? 1 : 0),
  },
  stats: {
    check: (data) => [
      data.title !== undefined && !isText(data.title) && "title must be text",
      !(Array.isArray(data.stats) && data.stats.length >= 1 && data.stats.length <= 4 &&
        data.stats.every((stat) => stat && isText(stat.value) && isText(stat.label) && (stat.note === undefined || isText(stat.note)))) &&
        "stats must be 1 to 4 of { value, label, note? }",
      data.source !== undefined && !isText(data.source) && "source must be text",
    ],
    capacity: (data) => data.stats.length,
  },
  // A command and what it printed, from a real run with its date and version (terminal/terminal.mjs).
  terminal: TERMINAL_SPEC,
  cta: {
    check: (data) => [!isText(data.title) && "title is required", data.kicker !== undefined && !isText(data.kicker) && "kicker must be text", data.sub !== undefined && !isText(data.sub) && "sub must be text"],
    capacity: () => 0,
  },
  outro: {
    check: (data) => [!isText(data.title) && "title is required", data.cta !== undefined && !isText(data.cta) && "cta must be text", data.lines !== undefined && !isTextList(data.lines, 1, 4) && "lines must be 1 to 4 strings"],
    capacity: () => 0,
  },
};

/**
 * An SVG file's markup made fit to inline: prolog and doctype dropped, the root's fixed size
 * removed so the slide sizes it. Article diagrams already pass check_svg; this is for anything else.
 */
export function inlineSvg(markup) {
  return String(markup)
    .replace(/^﻿/, "")
    .replace(/<\?xml[\s\S]*?\?>/, "")
    .replace(/<!DOCTYPE[\s\S]*?>/i, "")
    .replace(/<svg\b([^>]*)>/, (_, attributes) => `<svg${attributes.replace(/\s(width|height)="[^"]*"/g, "")}>`)
    .trim();
}

export function svgProblems(markup) {
  const text = String(markup);
  const problems = [];
  if (!/<svg\b/.test(text)) problems.push("the file is not an SVG");
  if (/<script\b|<foreignObject\b|\son[a-z]+\s*=|javascript:/i.test(text)) problems.push("the SVG contains script, an event handler or foreignObject");
  if (/(?:href|src)\s*=\s*["']https?:|url\(\s*["']?https?:|@import/i.test(text)) problems.push("the SVG loads something from the network");
  return problems;
}

/**
 * The key band (docs/videos/PAPER.md §關鍵句): one short line under the card that says what the
 * narration is saying right now, as the reference channel's slides do. `data.keys` gives one a
 * state (the scene's opening state and one per reveal after the first line, stateCount) and
 * `data.key` the one line of a single-state scene; each is at most KEY_MAX_CHARS visible
 * characters, so it reads at a glance on a phone. A scene without either draws no band.
 */
export const KEY_MAX_CHARS = 24;

/**
 * The version of how the renderer fits text in its box (render/browser.mjs fitText). It rides in
 * the theme hash, so every frame is drawn again when it changes, and in the frames manifest and
 * the cut's checks, so a paper video not yet on YouTube is rendered and assembled again
 * (core/state.mjs). 2: a box squeezed shorter than its lines shrinks its type instead of cutting
 * off the last line (2026-10-31).
 */
export const FIT_VERSION = 2;

/** Whether frames or a cut made with an older fitText must be made again: paper, not on YouTube. */
export const fitStale = (doc, record) => Boolean(doc?.theme) && !doc?.youtube?.video_id && (record?.fit_version ?? 1) !== FIT_VERSION;

/** How many slide states a scene renders: one, plus one per reveal after its first line (timeline.mjs). */
export const stateCount = (scene) => stateReveals(scene.lines).length;

/** The key band's line for a state, or undefined. */
export function sceneKey(scene, stateIndex) {
  const data = scene.data ?? {};
  if (Array.isArray(data.keys)) return data.keys[stateIndex];
  return stateIndex === 0 && isText(data.key) ? data.key : undefined;
}

/** Everything wrong with a scene's key band lines; applies to every template, screencast included. */
export function keyProblems(scene) {
  const data = scene.data ?? {};
  if (data.key === undefined && data.keys === undefined) return [];
  const count = stateCount(scene);
  const bad = (text) => !(isText(text) && !text.includes("\n") && visibleLength(text) <= KEY_MAX_CHARS);
  if (data.key !== undefined && data.keys !== undefined) return ["key and keys cannot both be set: keys lists one line a state, key is the one line of a single-state scene"];
  if (data.key !== undefined) {
    return [
      bad(data.key) && `key must be one line of at most ${KEY_MAX_CHARS} characters`,
      count !== 1 && `key is for a scene with one state; this one has ${count} (one plus one per reveal after the first line), so write keys with ${count} lines`,
    ].filter(Boolean);
  }
  if (!Array.isArray(data.keys) || !data.keys.length || data.keys.some(bad)) return [`keys must list one line a state, each at most ${KEY_MAX_CHARS} characters`];
  if (data.keys.length !== count) return [`keys has ${data.keys.length} lines but the scene has ${count} states (one plus one per reveal after the first line)`];
  return [];
}

/** Everything wrong with a scene's data for its template, reveals included. */
export function sceneProblems(scene) {
  const spec = TEMPLATE_SPECS[scene.template];
  if (!spec) return [`unknown template ${scene.template}`];
  const problems = spec.check(scene.data ?? {}).filter(Boolean);
  if (scene.data?.cc_safe !== undefined && typeof scene.data.cc_safe !== "boolean") problems.push("cc_safe must be a boolean");
  problems.push(...keyProblems(scene));
  if (problems.length) return problems;
  const reveals = scene.lines.reduce((sum, line) => sum + (line.reveal ?? 0), 0);
  const capacity = spec.capacity(scene.data);
  if (reveals > capacity) problems.push(`reveals ${reveals} elements but the ${scene.template} slide has ${capacity}`);
  return problems;
}

/** Which of `count` elements are shown, and which of those enter now, at a given reveal state. */
export function visibility(count, totalReveals, reveal, previousReveal, first) {
  const shown = count - totalReveals + reveal;
  const before = first ? 0 : count - totalReveals + previousReveal;
  // order staggers elements entering together; one that enters alone starts at once.
  return (index) => ({ shown: index < shown, entering: index < shown && index >= before, order: Math.max(0, index - before) });
}

function attrs({ shown, entering, order }, className = "", style = "") {
  const classes = [className, entering ? "enter" : ""].filter(Boolean).join(" ");
  return `${classes ? ` class="${classes}"` : ""}${shown ? "" : " data-hidden"} style="--i:${order}${style ? `;${style}` : ""}"`;
}

function enterClass(first, extra = "", index = 0) {
  return `class="${[extra, first ? "enter" : ""].filter(Boolean).join(" ")}" style="--i:${index}"`;
}

const heading = (data, first) => (data.title ? `<h2 ${enterClass(first, "heading fit")}>${richText(data.title)}</h2>` : "");
const pad = (number) => String(number).padStart(2, "0");
const knowsChapters = (state) => (state.chapterCount ?? 0) >= 2 && (state.chapterNumber ?? 0) >= 1;

// A stock photo's credit, in the picture's corner over the highlight's scrim: a dark pill with
// one short line, cut with an ellipsis rather than wrapped should the lint cap ever be passed.
const creditCss = (template) =>
  `.t-${template} .credit{position:absolute;right:16px;bottom:14px;max-width:80%;padding:6px 16px;border-radius:999px;` +
  "background:rgba(8,24,25,.62);color:rgba(255,255,255,.88);font-size:22px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}";
const CREDIT_CSS = creditCss("screenshot");

// The photo card: the print is as tall as the room between the chapter label and YouTube's
// controls allows and as wide as its photograph makes it (a portrait or a square fits by height
// like any other), centred, so a Short cut from the middle of the slide keeps it. The white
// border, the shadow and the tilt are the print's; the entrance animates the mount around it,
// because an entrance ends on `transform: none` and would straighten a print it animated.
const PHOTO_CSS =
  ".t-photo{top:140px;align-items:center}" +
  ".t-photo .frame{flex:1;min-height:0;width:100%;padding:26px 0;display:flex;align-items:center;justify-content:center}" +
  ".t-photo .mount{height:100%}" +
  ".t-photo .print{position:relative;height:100%;border:24px solid #fdfbf5;border-radius:4px;background:#fdfbf5;transform:rotate(var(--tilt,0deg));" +
  "box-shadow:0 2px 6px rgba(0,0,0,.28),0 26px 60px rgba(0,0,0,.42)}" +
  ".t-photo .print img{display:block;height:100%;width:auto;max-width:1560px;object-fit:cover}" +
  ".t-photo .caption-line{margin-top:10px;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--paper)}";
// A portrait's print is narrower than its credit: the capsule keeps its lower right corner and
// runs out over the print's left edge like a label stuck across it, instead of being cut short.
const PHOTO_CREDIT_CSS = ".t-photo .print .credit{max-width:1400px}";

// A marked slide reserves 80px beyond the theme's 132px bottom gap. On a 1080px
// frame its content ends at y=868, above the lower 15% (which starts at y=918).
const CC_SAFE_CSS = ":root{--safe-bottom:212px}";

// The big card's numeral layout: the number in the accent colour at 420px, the word beside it.
const NUMERAL_CSS =
  ".t-big .numeral-row{display:flex;align-items:center;justify-content:center;gap:48px;max-width:1700px}" +
  ".t-big .numeral{font-size:420px;font-weight:900;line-height:.9;color:var(--orange);letter-spacing:-.04em;font-variant-numeric:tabular-nums}" +
  ".t-big .numeral-row .word{font-size:150px;line-height:1.1;text-align:left;max-height:360px}";

// The key band: a white strip with a red edge across the bottom of the card, y 826 to 910, above
// YouTube's lower 15% (y 918). The content box ends 20px above it (--safe-bottom), so a card
// with a band has 636px of room instead of 778: a full table or five steps may no longer fit,
// and render reports it like any other layout problem (the writer shortens the card).
export const KEY_BAND_CSS =
  ":root{--safe-bottom:274px}" +
  ".key-band{position:absolute;left:var(--safe-x);right:var(--safe-x);top:826px;height:84px;display:flex;align-items:center;padding:0 36px;" +
  "border-left:10px solid var(--orange);border-radius:0 12px 12px 0;background:#fff;color:#1f2a44;box-shadow:0 10px 30px rgba(0,0,0,.18)}" +
  ".key-band .fit{max-width:100%;font-size:44px;font-weight:700;line-height:1.2;white-space:nowrap}";

/** The band's markup for a state that has a key line, else nothing. */
export const keyBand = (state) => (isText(state?.key) ? `<div class="key-band enter" style="--i:0"><span class="fit">${richText(state.key)}</span></div>` : "");

/**
 * The paper theme (docs/videos/PAPER.md): the reference channel's flat slide, cream ground, ink
 * text, one red accent. A video opts in with `theme: "paper"` at its top level; render carries
 * this in each slide's page, after the template's own CSS, so a video without it is byte for
 * byte what it was. The variables turn the dark theme around; the rules after them are the few
 * places theme.css assumes a dark ground (tints of the paper colour, dark shadows, the chat's
 * answer bubble). Code and terminal windows stay ink-dark: a terminal reads as one that way.
 */
export const THEMES = ["paper"];
export const PAPER_CSS =
  ":root{--ground:#f6efe3;--ground-2:#fbf6ec;--panel:#fffaf1;--panel-edge:rgba(31,42,68,.16);--paper:#1f2a44;--muted:#55607a;--faint:#8a90a3;" +
  "--teal:#1f6f6b;--teal-deep:#1f6f6b;--orange:#d8452f;--red:#c0392b;--code-ground:#1f2a44}" +
  "body{background:var(--ground)}" +
  "body::before{background-image:radial-gradient(rgba(31,42,68,.09) 1.5px,transparent 1.6px)}" +
  ".chrome-progress span{background:rgba(31,42,68,.14)}.chrome-progress .done{background:rgba(31,111,107,.5)}" +
  ".card,.t-steps .step,.t-stats .stat,.t-cta .cta-card{box-shadow:0 12px 32px rgba(31,42,68,.08)}" +
  ".t-table tr.hot td{background:rgba(216,69,47,.1)}" +
  ".t-code .panel{color:#f6efe3;border-color:transparent}.t-code .ln::before{color:#8a90a3}.t-code .ln.hot{background:rgba(79,193,181,.2);box-shadow:inset 6px 0 0 #4fc1b5}" +
  ".t-terminal .term{border-color:transparent}.t-terminal .bar{border-color:rgba(246,239,227,.14)}.t-terminal .bar i{background:rgba(246,239,227,.22)}" +
  ".t-terminal .ps{color:#4fc1b5}.t-terminal .cmd{color:#f6efe3}.t-terminal .caret{background:#f0a04b}" +
  ".t-chat .right .bubble{color:#f6efe3}" +
  ".t-diagram .paper,.t-screenshot .shot,.t-screencast .sc-screen{box-shadow:0 20px 50px rgba(31,42,68,.18)}" +
  ".t-photo .print{box-shadow:0 2px 6px rgba(31,42,68,.18),0 26px 60px rgba(31,42,68,.22)}" +
  ".t-cta .cta-card{box-shadow:0 0 0 12px rgba(216,69,47,.1),0 20px 50px rgba(31,42,68,.14)}";
const THEME_CSS = { paper: PAPER_CSS };
/** The page CSS of a video's theme: nothing for the dark theme every video had before. */
export const themeCss = (theme) => THEME_CSS[theme] ?? "";

// Whether a card draws an icon (icons.mjs), so ICON_CSS rides along only then.
const usesIcons = (template, data) => {
  if (template === "big") return isIconName(data.icon);
  if (template === "bullets") return (Array.isArray(data.items) ? data.items : []).some((item) => isObject(item) && isIconName(item.icon));
  if (template === "steps") return (Array.isArray(data.steps) ? data.steps : []).some((step) => isIconName(step?.icon));
  if (template === "compare") return isIconName(data.left?.icon) || isIconName(data.right?.icon);
  return false;
};

// CSS a template carries in its own page instead of the theme, so that adding the template moved
// no other video's frame keys. A function takes the scene's data: a screenshot slide carries the
// credit CSS only when it draws a credit, so every other screenshot page is byte for byte what it was.
const TEMPLATE_CSS = { terminal: TERMINAL_CSS, screenshot: (data) => (data.credit ? CREDIT_CSS : ""), photo: (data) => PHOTO_CSS + (data.credit ? creditCss("photo") + PHOTO_CREDIT_CSS : "") };
const templateCss = (scene) => {
  const own = TEMPLATE_CSS[scene.template];
  const data = scene.data ?? {};
  const css = typeof own === "function" ? own(data) : own ?? "";
  return css + (usesIcons(scene.template, data) ? ICON_CSS : "") + (scene.template === "big" && data.numeral !== undefined ? NUMERAL_CSS : "") + (data.cc_safe === true ? CC_SAFE_CSS : "");
};

const RENDERERS = {
  title(data, state) {
    const parts = [];
    if (data.tag) parts.push(`<div ${enterClass(state.first, "tag", 0)}>${richText(data.tag)}</div>`);
    parts.push(`<h1 ${enterClass(state.first, "fit", 1)}>${richText(data.title)}</h1>`);
    parts.push(`<div ${enterClass(state.first, "rule", 2)}></div>`);
    if (data.subtitle) parts.push(`<div ${enterClass(state.first, "subtitle fit", 3)}>${richText(data.subtitle)}</div>`);
    return parts.join("");
  },
  chapter(data, state) {
    const number = data.number ?? state.chapterNumber;
    const of = number && knowsChapters(state) ? `<span class="of">/ ${pad(state.chapterCount)}</span>` : "";
    return [
      number ? `<div ${enterClass(state.first, "number", 0)}>${escapeHtml(pad(number))}${of}</div>` : "",
      `<h2 ${enterClass(state.first, "fit", 1)}>${richText(data.title)}</h2>`,
      data.subtitle ? `<div ${enterClass(state.first, "subtitle fit", 2)}>${richText(data.subtitle)}</div>` : "",
    ].join("");
  },
  bullets(data, state) {
    const show = state.visible(data.items.length);
    // An item with an icon shows it where its number would be.
    const mark = (item, index) => (isObject(item) && isIconName(item.icon) ? `<span class="n ic">${icon(item.icon)}</span>` : `<span class="n">${index + 1}</span>`);
    const items = data.items.map((item, index) => `<li${attrs(show(index))}>${mark(item, index)}<span class="fit">${richText(itemText(item))}</span></li>`);
    return `${heading(data, state.first)}<ol>${items.join("")}</ol>${data.note ? `<div class="note">${richText(data.note)}</div>` : ""}${sourceLine(data)}`;
  },
  compare(data, state) {
    const show = state.visible(2);
    const card = (side, index, name) =>
      `<div${attrs(show(index), `card ${name}`)}><h3>${isIconName(side.icon) ? icon(side.icon) : ""}${richText(side.heading)}</h3><ul>${side.points.map((point) => `<li>${richText(point)}</li>`).join("")}</ul></div>`;
    return `${heading(data, state.first)}<div class="cards">${card(data.left, 0, "left")}${card(data.right, 1, "right")}</div>${data.verdict ? `<div class="verdict">${richText(data.verdict)}</div>` : ""}${sourceLine(data)}`;
  },
  steps(data, state) {
    const show = state.visible(data.steps.length);
    const parts = data.steps.map((step, index) => {
      const art = isIconName(step.icon) ? `<div class="ic">${icon(step.icon)}</div>` : "";
      const card = `<div${attrs(show(index), "step")}><div class="num">STEP ${index + 1}</div>${art}<h3>${richText(step.title)}</h3>${step.detail ? `<p>${richText(step.detail)}</p>` : ""}</div>`;
      const arrow = index ? `<div${attrs(show(index), "arrow")}>→</div>` : "";
      return arrow + card;
    });
    return `${heading(data, state.first)}<div class="flow">${parts.join("")}</div>${sourceLine(data)}`;
  },
  table(data, state) {
    const show = state.visible(data.rows.length);
    const head = `<tr>${data.columns.map((column) => `<th>${richText(column)}</th>`).join("")}</tr>`;
    const rows = data.rows.map((row, index) => `<tr${attrs(show(index), index === data.highlight ? "hot" : "")}>${row.map((cell) => `<td>${richText(cell)}</td>`).join("")}</tr>`);
    return `${heading(data, state.first)}<table><thead>${head}</thead><tbody>${rows.join("")}</tbody></table>${sourceLine(data)}`;
  },
  code(data, state) {
    const hot = new Set(data.highlight ?? []);
    const lines = data.code.replace(/\n$/, "").split("\n").map((line, index) => `<span class="ln${hot.has(index + 1) ? " hot" : ""}" data-n="${index + 1}">${escapeHtml(line) || " "}</span>`);
    const label = data.language ? `<div class="label">${escapeHtml(data.language)}</div>` : "";
    return `${heading(data, state.first)}<div ${enterClass(state.first, "panel", 1)}>${label}<pre>${lines.join("")}</pre></div>${data.caption ? `<div class="caption">${richText(data.caption)}</div>` : ""}`;
  },
  big(data, state) {
    const word = `<div ${enterClass(state.first, "word fit", 1)}>${richText(data.text)}</div>`;
    return [
      data.kicker ? `<div ${enterClass(state.first, "kicker", 0)}>${richText(data.kicker)}</div>` : "",
      isIconName(data.icon) ? `<div ${enterClass(state.first, "ic", 0)}>${icon(data.icon)}</div>` : "",
      // 「01 煮菜」: the numeral beside the word, both entering together.
      data.numeral !== undefined ? `<div ${enterClass(state.first, "numeral-row", 1)}><div class="numeral">${escapeHtml(pad(data.numeral))}</div>${word}</div>` : word,
      data.sub ? `<div ${enterClass(state.first, "sub fit", 2)}>${richText(data.sub)}</div>` : "",
    ].join("");
  },
  diagram(data, state) {
    // Inline, so the SVG's text is set in the bundled font like the rest of the slide; an <img>
    // would use whatever fonts the machine has, and CI has none for Chinese.
    const art = state.svg ? inlineSvg(state.svg) : `<img src="${assetUrl(data.svg)}" alt="">`;
    return `${heading(data, state.first)}<div class="frame"><div ${enterClass(state.first, "paper", 1)}>${art}</div></div>${data.caption ? `<div class="caption-line">${richText(data.caption)}</div>` : ""}`;
  },
  screenshot(data, state) {
    const box = data.highlight
      ? `<div${attrs(state.visible(1)(0), "box mark", `left:${data.highlight.x}%;top:${data.highlight.y}%;width:${data.highlight.w}%;height:${data.highlight.h}%`)}></div>`
      : "";
    // A stock photo is served from the work directory; a repository picture from the repository.
    const src = isStockPath(data.image) ? workUrl(data.image) : assetUrl(data.image);
    const credit = data.credit ? `<div class="credit">${richText(data.credit)}</div>` : "";
    return `${heading(data, state.first)}<div class="frame"><div ${enterClass(state.first, "shot", 1)}><img src="${src}" alt="">${box}${credit}</div></div>${data.caption ? `<div class="caption-line">${richText(data.caption)}</div>` : ""}`;
  },
  photo(data, state) {
    const src = isStockPath(data.image) ? workUrl(data.image) : assetUrl(data.image);
    const credit = data.credit ? `<div class="credit">${richText(data.credit)}</div>` : "";
    const print = `<div class="print" style="--tilt:${photoTilt(state.sceneId, data.tilt)}deg"><img src="${src}" alt="">${credit}</div>`;
    return `<div class="frame"><div ${enterClass(state.first, "mount", 0)}>${print}</div></div>${data.caption ? `<div class="caption-line">${richText(data.caption)}</div>` : ""}`;
  },
  chat(data, state) {
    const show = state.visible(data.messages.length);
    const messages = data.messages.map(
      (message, index) => `<div${attrs(show(index), `msg ${message.side}`)}>${message.name ? `<div class="who">${richText(message.name)}</div>` : ""}<div class="bubble fit">${richText(message.text)}</div></div>`,
    );
    return `${heading(data, state.first)}<div class="thread">${messages.join("")}</div>`;
  },
  quote(data, state) {
    // A reveal brings in the translation after the original words have been heard.
    const translation = data.translation ? `<div${attrs(state.visible(1)(0), "translation fit")}>${richText(data.translation)}</div>` : "";
    return [
      data.kicker ? `<div ${enterClass(state.first, "kicker", 0)}>${richText(data.kicker)}</div>` : "",
      `<blockquote ${enterClass(state.first, "fit", 1)}>${richText(data.quote)}</blockquote>`,
      translation,
      `<div ${enterClass(state.first, "source", 2)}>${richText(data.source)}</div>`,
    ].join("");
  },
  stats(data, state) {
    const show = state.visible(data.stats.length);
    const cards = data.stats.map(
      (stat, index) => `<div${attrs(show(index), "stat")}><div class="value fit">${richText(stat.value)}</div><div class="label">${richText(stat.label)}</div>${stat.note ? `<div class="note">${richText(stat.note)}</div>` : ""}</div>`,
    );
    return `${heading(data, state.first)}<div class="grid" style="--n:${data.stats.length}">${cards.join("")}</div>${data.source ? `<div class="caption-line">${richText(data.source)}</div>` : ""}`;
  },
  terminal(data, state) {
    return terminalBody(data, state, heading(data, state.first));
  },
  cta(data, state) {
    return `<div ${enterClass(state.first, "cta-card", 0)}>${data.kicker ? `<div class="kicker">${richText(data.kicker)}</div>` : ""}<h2 class="fit">${richText(data.title)}</h2>${data.sub ? `<div class="sub fit">${richText(data.sub)}</div>` : ""}<div class="site">${SITE_LABEL}</div></div>`;
  },
  outro(data, state) {
    return [
      `<h2 ${enterClass(state.first, "fit", 0)}>${richText(data.title)}</h2>`,
      data.cta ? `<div ${enterClass(state.first, "cta fit", 1)}>${richText(data.cta)}</div>` : "",
      data.lines ? `<ul ${enterClass(state.first, "", 2)}>${data.lines.map((line) => `<li>${richText(line)}</li>`).join("")}</ul>` : "",
      `<div ${enterClass(state.first, "site", 3)}>${SITE_LABEL}</div>`,
    ].join("");
  },
};

// Exported for the screencast template (tools/video/screencast/scene.mjs), which draws its own body.
// `locale` is a caption locale's thumbnail set in a font of its own (fonts.mjs LOCALE_FONTS): that
// font is loaded and put first, before the slide font. Every other page is byte for byte what it
// was, so no frame key of an existing video moves.
export function page(body, size, extraCss = "", { locale = null } = {}) {
  const own = LOCALE_FONTS[locale] ?? null;
  return [
    "<!doctype html>",
    `<html lang="${own ? own.lang : "zh-Hant"}"><head><meta charset="utf-8">`,
    own ? `<link rel="stylesheet" href="${ORIGIN}/fonts/${own.font}/index.css">` : "",
    `<link rel="stylesheet" href="${ORIGIN}/fonts/noto-sans-tc/index.css">`,
    `<link rel="stylesheet" href="${ORIGIN}/fonts/jetbrains-mono/index.css">`,
    `<link rel="stylesheet" href="${ORIGIN}/theme.css">`,
    `<style>:root{--width:${size.width}px;--height:${size.height}px${own ? `;--font:"${own.family}","${SLIDE_FAMILY}",sans-serif` : ""}}${extraCss}</style>`,
    `</head><body>${body}</body></html>`,
  ].join("");
}

/**
 * Where the viewer is: a bar across the top with one segment per chapter, the ones seen and the
 * current one marked, and "02 / 06 chapter" in the corner. The owner asked for both after a
 * reference video on 2026-09-26. The title card opens the video and carries neither.
 */
export function chrome(scene, state) {
  const bar = knowsChapters(state) && scene.template !== "title"
    ? `<div class="chrome-progress">${Array.from({ length: state.chapterCount }, (_, index) => {
      const place = index + 1 < state.chapterNumber ? ' class="done"' : index + 1 === state.chapterNumber ? ' class="now"' : "";
      return `<span${place}></span>`;
    }).join("")}</div>`
    : "";
  const index = knowsChapters(state) ? `<span class="index">${pad(state.chapterNumber)} / ${pad(state.chapterCount)}</span>` : "";
  const label = state.chapter ? `<div class="chrome-chapter">${index}${escapeHtml(state.chapter)}</div>` : "";
  return `${bar}${label}${cornerMark(state.mark)}`;
}

// A scene whose corner is left empty: assemble lays the channel mark over its segment instead.
export const MARK_OVERLAID = "overlaid";

/**
 * The top right corner. A video that carries the channel mark (docs/videos/WATERMARK.md) shows
 * its picture there, `state.mark` being `{ src, box }`: the same PNG, at the same pixels, that
 * assemble lays over the shots, so the mark does not move when a slide follows a picture. The
 * place is written on the element and the picture travels as a data URI, since a page may load
 * nothing from tools/; theme.css is not touched, so a video without the mark draws the brand
 * word exactly as it always did.
 */
function cornerMark(mark) {
  if (mark === MARK_OVERLAID) return "";
  if (!mark) return `<div class="chrome-brand">${BRAND}</div>`;
  const { x, y, width, height } = mark.box;
  return `<img class="chrome-mark" alt="" src="${mark.src}" style="position:absolute;left:${x}px;top:${y}px;width:${width}px;height:${height}px">`;
}

/**
 * One slide state as a complete HTML page.
 * state: { reveal, previousReveal, first, totalReveals, chapter (label to show), chapterNumber, chapterCount,
 * key (the key band's line for this state, keyBand), theme (the video's theme, themeCss) }
 */
export function slideHtml(scene, state) {
  const renderer = RENDERERS[scene.template];
  if (!renderer) throw new Error(`unknown template ${scene.template}`);
  const context = {
    ...state,
    sceneId: scene.id,
    visible: (count) => visibility(count, state.totalReveals, state.reveal, state.previousReveal, state.first),
  };
  return page(`${chrome(scene, state)}${keyBand(state)}<main class="content t-${scene.template}">${renderer(scene.data, context)}</main>`, SIZE, pageCss(scene, state));
}

/** A slide page's own CSS: the template's, the key band's when the state has a line, the theme's last so it overrides. */
export const pageCss = (scene, state, own = templateCss(scene)) => own + (isText(state?.key) ? KEY_BAND_CSS : "") + themeCss(state?.theme);

/**
 * A series' own thumbnail (docs/videos/so-thats-why/thumbnails.md): its palette, its name in place
 * of the channel's, a red stamp, the tag coloured by the episode's pillar, and a shorter headline.
 * The render plan picks it from the video (the flat-explainer look is So That's Why).
 */
export const THUMB_SERIES = {
  sothatswhy: { brand: "原來如此事務所", stamp: ["原來", "如此"], headlineMax: 10, headlineLines: 2 },
};
/** So That's Why's headline as THUMB_SERIES_CSS sets it (2026-11-11); qa/thumbnail.mjs measures with the same numbers. */
export const SERIES_THUMB_HEADLINE = { fontSize: 150, lineHeight: 1.08, maxHeight: 330, bottom: 160 };
export const THUMB_PILLARS = ["business", "science", "travel", "tech"];
/**
 * The Heimao full-bleed explainer layouts (owner, 2026-11-18, after studying 黑猫研究院
 * @qiqiqushi0 thumbnails): the bright high-saturation 16:9 picture fills the entire frame with no
 * side panel, no bottom dark scrim, no series stamp and no label pill; one canary-yellow headline
 * line (#ffe600) with a thick rounded 22 px black outline sits in the clean top 30% sky, over one
 * pure-white sub line (#ffffff) with a 15 px black outline. `"heimao"` centres the two lines
 * across the top; `"heimao-left"` left-aligns them at the top left when a tall hero object rises
 * into the upper-right sky. Chosen explicitly via `data.layout` on new and remade `curio-*` and
 * `sothatswhy-*` episodes so historical delivered episodes without `data.layout` keep their frame keys.
 */
export const THUMB_HEIMAO_LAYOUT = "heimao";
export const THUMB_HEIMAO_LEFT_LAYOUT = "heimao-left";
export const THUMB_HEIMAO_LAYOUTS = [THUMB_HEIMAO_LAYOUT, THUMB_HEIMAO_LEFT_LAYOUT];
export const HEIMAO_THUMB_HEADLINE = { fontSize: 120, leftFontSize: 110, lineHeight: 1.22, left: 40, right: 40 };
/**
 * The Impact split-vignette explainer layouts (owner, 2026-12-04): clean photorealistic/cinematic
 * hero subject filling the left half (no repeated host pose), seamless dark vignette on the right
 * half, giant canary-yellow headline (#ffe600) with thick black outline above a bold crimson pill
 * (#f02436 -> #c81020) carrying the white hook line. `"impact-right"` puts text on the right (the
 * default); `"impact-left"` mirrors it when the hero subject sits on the right. Works identically
 * across all nine thumbnail languages via local Noto Sans 900 Black fonts.
 */
export const THUMB_IMPACT_RIGHT_LAYOUT = "impact-right";
export const THUMB_IMPACT_LEFT_LAYOUT = "impact-left";
export const THUMB_IMPACT_LAYOUTS = [THUMB_IMPACT_RIGHT_LAYOUT, THUMB_IMPACT_LEFT_LAYOUT];
export const IMPACT_THUMB_HEADLINE = { fontSize: 132, lineHeight: 1.08, maxHeight: 300, left: 616, right: 36 };
/** A series' thumbnail keeps the full-width text column and may mirror it (the stamp follows), or opt into the full-bleed heimao or impact layouts. */
export const THUMB_SERIES_LAYOUTS = ["left", "right", ...THUMB_HEIMAO_LAYOUTS, ...THUMB_IMPACT_LAYOUTS];
/**
 * Where a series thumbnail's picture sits (owner 2026-11-08: 「縮圖的人可以盡量不要被字擋住嗎?」).
 * A keyframe drawn for the video centres its character, so the full-frame picture puts her under
 * the text column; `data.subject: "right"` narrows the picture to the right 38% of the frame, the
 * character then in the right half beside the text, the left on the ink ground under the scrim
 * ("left" mirrors it for a right-hand column). Left out, the picture fills the frame as before.
 */
export const THUMB_SERIES_SUBJECTS = ["right", "left"];
/**
 * The channel's thumbnail (docs/videos/README.md §版型, the owner's 2026-10-08 decision): the text
 * column is the left 40%, the subject the right 60%, in one of three layouts the slug rotates
 * through unless `data.layout` names one: a) the subject on a card inset in its area, b) the
 * subject filling the frame under a scrim on the text side, c) a hard split with the text column
 * on a solid tone. Without a picture the subject area is a flat tone, one of THUMB_TONES by the
 * slug, in place of the ring and dot the theme used to draw for all eleven of the first batch.
 */
export const THUMB_LAYOUTS = ["a", "b", "c"];
/**
 * The bold layout the two story series wear by default (2026-10-25, the owner trying the look of
 * the story channels with hundreds of thousands of views): the picture fills the frame, the
 * headline is yellow with a black outline, the second line white with the same outline, no label
 * pill. A story- slug takes it unless data.layout names another (a curio- slug took it until
 * 2026-11-10 and now takes the split layout below); it is not in the rotation, so no other
 * series' thumbnail moves.
 */
export const THUMB_BOLD_LAYOUT = "d";
export const isBoldThumbSlug = (slug) => /^(?:curio|story)-/.test(slug ?? "");
/**
 * The split layout (the owner, 2026-11-08, for the curio redo: "the subject should not be covered
 * by the words", after So That's Why's thumbnails): a solid panel on the left holds the bold
 * layout's yellow headline and white sub line, the picture fills the right panel and nothing is
 * laid over it. `data.focus` (0 to 100, THUMB_FOCUS_DEFAULT) is where the picture sits across its
 * panel, so a subject left of centre can be brought in. Since 2026-11-10 (the owner: "應該用新版
 * 縮圖", after two curio redos were drawn in the old look because nobody wrote the layout) every
 * curio- slug takes it unless `data.layout` names another; a video that must keep an older look
 * names it ("d"). Other slugs take it only by naming it. Its CSS is inline (THUMB_SPLIT_CSS).
 */
export const THUMB_SPLIT_LAYOUT = "e";
export const isSplitThumbSlug = (slug) => /^curio-/.test(slug ?? "");
/**
 * The drama layout (the owner, 2026-11-11, after seeing a sample: "你做的縮圖比較好"): the
 * keyframe fills the frame, a face first (drama-craft.md: 15 of the 16 most viewed reference
 * thumbnails are a face filling the frame, 14 carry a 4–8 character title in the bottom third);
 * the headline is one big yellow line with a black outline in the bottom third, shrunk rather
 * than wrapped so it never climbs onto the face; the episode's
 * `tag` (the drama's name) is a strip at the top left in the drama's own colour, so the episodes
 * of one drama look alike and two dramas apart. A drama (isDramaThumbDoc) takes it unless
 * data.layout names another; the colour is the drama's (DRAMA_THUMB_ACCENTS by slug, else one
 * of DRAMA_THUMB_PALETTE by the slug's hash), or data.accent. Its CSS is inline (THUMB_DRAMA_CSS).
 */
export const THUMB_DRAMA_LAYOUT = "f";
/** Each drama's strip colour, by the slug its episodes start with (owner 2026-11-11: 種田 orange, 祖媽 red). */
export const DRAMA_THUMB_ACCENTS = { "zhong-tian-qu-qi": "#e8731c", "tai-nainai": "#d62e4c" };
/** A drama not in DRAMA_THUMB_ACCENTS takes one of these by the hash of its slug's drama part. */
export const DRAMA_THUMB_PALETTE = ["#2f7de1", "#7b4fd6", "#1f9d6b", "#c9302c"];
const isAccent = (value) => typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
/**
 * Whether a video is an AI drama for its thumbnail: a drama-format video that is not an explainer
 * (curio, brand stories and So That's Why wear their own looks) and not a curio- or story- slug.
 */
export function isDramaThumbDoc(doc) {
  if (doc?.format !== "drama") return false;
  if (/^(?:curio|story)-/.test(doc.slug ?? "")) return false;
  return !EXPLAINER_PRESETS.includes(doc.look?.preset);
}
/** The strip colour of a drama's thumbnail: data.accent, else the drama's, else one of the palette by the slug. */
export function dramaAccent(slug, accent = null) {
  if (isAccent(accent)) return accent.toLowerCase();
  const name = String(slug ?? "");
  for (const [prefix, colour] of Object.entries(DRAMA_THUMB_ACCENTS)) if (name === prefix || name.startsWith(`${prefix}-`)) return colour;
  // The drama is the slug less its episode (「-e003」, 「-e018-r2」), so its episodes share a colour.
  const drama = name.replace(/-e\d+.*$/, "");
  let hash = 2166136261;
  for (const char of drama) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return DRAMA_THUMB_PALETTE[hash % DRAMA_THUMB_PALETTE.length];
}
/** The drama layout's headline as THUMB_DRAMA_CSS sets it; qa/thumbnail.mjs measures with the same numbers. */
// One line (2026-11-11, the owner: "AI劇的字跟圖解決一下"): two lines at 190 px stood 400 px tall
// and covered the chin and the face; one line that shrinks instead stays in the bottom third.
export const DRAMA_THUMB_HEADLINE = { fontSize: 170, lineHeight: 1.1, left: 56, right: 72, maxLines: 1 };
export const THUMB_FOCUS_DEFAULT = 50;
const isFocus = (value) => Number.isInteger(value) && value >= 0 && value <= 100;
// In the split panel a line the writer broke with "\n" stays one line when its script has no word
// spaces to break at (Chinese, kana, Hangul headlines; a Thai sub line): the browser would cut such
// a line mid-word (「もう死んで／た？」, 「โนบุนา／งะ」), so fitText shrinks it instead.
const KEEP_LINE_SCRIPTS = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const THAI_SCRIPT = /[\u0e00-\u0e7f]/;
/**
 * The AI look (the owner, 2026-11-01, after the AI 101 channel's 「AI新聞快報」): every AI video,
 * the daily brief, AI 科技資訊, AI 名詞十分鐘 and the hands-on tutorials, wears one thumbnail. The
 * picture fills the frame; the series' name (a brief's date, or the episode's `tag`, after it) is
 * one line at the top left, written here from AI_THUMB_SERIES and never by a model; one headline
 * line at the bottom names the subject in white and the hook (**...**) in the series' colour,
 * over one sub line. `data.layout: "ai"` chooses it, and the worker writes that into every AI
 * video it drafts (automation/flow.mjs settle), so no thumbnail already on YouTube is redrawn.
 */
export const THUMB_AI_LAYOUT = "ai";
/**
 * Each AI series' colour and name in the nine thumbnail languages, the names after the
 * playlists' own (docs/videos/PLAYLISTS.md). The owner chose a colour a line (2026-11-01): the
 * news, daily or not, orange; the terms yellow; the tutorials green.
 */
export const AI_THUMB_SERIES = {
  brief: {
    accent: "#ff8a1f",
    // The daily brief became the podcast Tech Signal｜科技訊號 (owner, 2026-11-02): its name stays
    // in English in every language, the show's one name abroad, with the Chinese name at home.
    label: { "zh-TW": "Tech Signal 科技訊號", en: "Tech Signal", ja: "Tech Signal", ko: "Tech Signal", es: "Tech Signal", pt: "Tech Signal", id: "Tech Signal", vi: "Tech Signal", th: "Tech Signal" },
  },
  news: {
    accent: "#ff8a1f",
    label: { "zh-TW": "AI 科技資訊", en: "AI & Tech News", ja: "AI・テックニュース", ko: "AI·테크 뉴스", es: "Noticias de IA y tecnología", pt: "Notícias de IA e tecnologia", id: "Berita AI & Teknologi", vi: "Tin AI & công nghệ", th: "ข่าว AI และเทคโนโลยี" },
  },
  terms: {
    accent: "#ffc53d",
    label: { "zh-TW": "AI 名詞十分鐘", en: "AI Terms in 10 Minutes", ja: "10分でわかるAI用語", ko: "10분 AI 용어", es: "Términos de IA en 10 minutos", pt: "Termos de IA em 10 minutos", id: "Istilah AI dalam 10 Menit", vi: "Thuật ngữ AI trong 10 phút", th: "ศัพท์ AI ใน 10 นาที" },
  },
  tutorial: {
    accent: "#3ddc97",
    label: { "zh-TW": "實作教學", en: "Hands-on Tutorial", ja: "実践チュートリアル", ko: "실습 튜토리얼", es: "Tutorial práctico", pt: "Tutorial prático", id: "Tutorial Praktik", vi: "Hướng dẫn thực hành", th: "สอนลงมือทำ" },
  },
};
const AI_CATEGORY_SERIES = { "ai-news": "news", "ai-terms": "terms", tutorial: "tutorial" };
/** Which AI series a video is (a key of AI_THUMB_SERIES), or null: a `daily-ai-` slug is the brief, else its category says. */
export function aiThumbSeries(doc) {
  if (/^daily-ai-/.test(doc?.slug ?? "")) return "brief";
  return Object.hasOwn(AI_CATEGORY_SERIES, doc?.category ?? "") ? AI_CATEGORY_SERIES[doc.category] : null;
}
// The locales that write a date month first; the others write 28/10.
const MONTH_FIRST = new Set(["zh-TW", "en", "ja", "ko"]);
/** A daily brief's date as its thumbnail writes it in `locale` (「10/28」, 「28/10」), from the slug; null for any other slug. */
export function briefDate(slug, locale = "zh-TW") {
  const match = /^daily-ai-(\d{4})(\d{2})(\d{2})$/.exec(slug ?? "");
  if (!match) return null;
  const [month, day] = [Number(match[2]), Number(match[3])];
  return MONTH_FIRST.has(locale ?? "zh-TW") ? `${month}/${day}` : `${day}/${month}`;
}
/**
 * The AI look's measures, which qa/thumbnail.mjs models the headline with: one line from 44 px
 * in to 40 px from the right edge, set at 132 px and shrunk by the renderer's fitText (to 60%
 * at most) until it fits on that one line. The line is 1.3 em tall because `.fit` clips what
 * spills: at 1.05 the foot of a g or a y was cut (es 「Google:」).
 */
export const AI_THUMB_HEADLINE = { fontSize: 132, lineHeight: 1.3, left: 44, right: 40 };
// Inline, as the series' CSS is, so that adding the look moved no other thumbnail's key.
const THUMB_AI_CSS =
  ".ai-pic{position:absolute;inset:0;overflow:hidden;background:radial-gradient(130% 120% at 75% 10%,#2c4a5a 0%,#162630 55%,#0c1418 100%)}" +
  ".ai-pic img{width:100%;height:100%;object-fit:cover;object-position:center;display:block}" +
  ".ai-pic.from-capture img{object-position:left top}" +
  ".ai-shade{position:absolute;inset:0;background:linear-gradient(180deg,rgba(12,10,8,0) 34%,rgba(12,10,8,.55) 55%,rgba(12,10,8,.9) 78%,rgba(12,10,8,.95) 100%)}" +
  ".ai-label{position:absolute;left:44px;top:34px;max-width:1192px;padding:10px 20px;border-radius:12px;background:rgba(12,10,8,.62);color:#fff;font-size:38px;font-weight:800;line-height:1.25;white-space:nowrap;overflow:hidden}" +
  ".ai-label b{color:var(--ai-accent);font-weight:900}.ai-label i{font-style:normal;opacity:.6;margin:0 10px}" +
  `.ai-h{position:absolute;left:${AI_THUMB_HEADLINE.left}px;right:${AI_THUMB_HEADLINE.right}px;bottom:106px;margin:0;font-size:${AI_THUMB_HEADLINE.fontSize}px;font-weight:900;line-height:${AI_THUMB_HEADLINE.lineHeight};color:#fff;white-space:nowrap;letter-spacing:-0.01em;text-shadow:0 6px 18px rgba(0,0,0,.5)}` +
  ".ai-h em{color:var(--ai-accent);white-space:nowrap}.ai-h.alone{bottom:40px}" +
  ".ai-sub{position:absolute;left:46px;right:40px;bottom:46px;font-size:46px;font-weight:700;line-height:1.25;color:#fff;white-space:nowrap;text-shadow:0 3px 10px rgba(0,0,0,.8)}" +
  ".ai-h:lang(th){line-height:1.45}.ai-label:lang(th){line-height:1.5}";
export const THUMB_TONES = ["teal", "plum", "navy", "forest"];
/** The subject's sources, in the order render prefers them (render/plan.mjs drawThumbnail). */
export const THUMB_SUBJECTS = ["capture", "shot"];
/**
 * The channel's headline: at most six characters of the kind a phone shows at a glance (a CJK
 * glyph counts one, a Latin word or a number counts one, and at most two of those), on one or two
 * lines. The limit is the visuals reference's (.agents/skills/youtube-video/references/visuals.md
 * §縮圖); the 40% column holds three CJK glyphs a line at the theme's size, so six is two lines.
 * The qa stage holds a thumbnail to it (tools/video/qa/thumbnail.mjs); render draws any length.
 */
export const THUMB_HEADLINE_MAX = 6;
export const THUMB_HEADLINE_WORDS_MAX = 2;
const CJK_GLYPH = /[぀-ヿ㐀-鿿豈-﫿가-힯]/u;
/**
 * A Latin word or a number in a headline, for the count here and the line model of the qa stage
 * (tools/video/qa/thumbnail.mjs headlineTokens): letters and digits with the marks a word or a
 * number carries inside (v2.0, 16x, 1,000, don't, 50%), after an optional currency sign, so
 * 「NT$270」, 「$50」 and 「1,000」 each count one. A comma at its end is the sentence's, not the
 * word's: the count drops it, the line model keeps it with the word as the browser does.
 */
export const HEADLINE_WORD = /(?:NT\$|US\$|[$€¥£￥])?[A-Za-z0-9][A-Za-z0-9.,'%+-]*/g;
/** The headline's count: { cjk, words: [the Latin words and numbers], count: cjk + words }. */
export function headlineCount(headline) {
  const plain = String(headline).replace(/\*\*/g, "");
  const words = (plain.match(HEADLINE_WORD) ?? []).map((word) => word.replace(/,+$/, ""));
  const cjk = [...plain].filter((char) => CJK_GLYPH.test(char)).length;
  return { cjk, words, count: cjk + words.length };
}
/**
 * A brand story's company in large type (owner, 2026-10-18): `data.brand` takes the place of the
 * small tag at the top of the column, so the thumbnail says which company the story is about at a
 * glance. Plain text in the channel's font, never a logo. At most THUMB_BRAND_MAX characters on
 * one line, and no wider than the column holds at BRAND_SIZE_MIN (brandEm): the size is what
 * fits the column's width (BRAND_COLUMN_WIDTH), up to BRAND_SIZE_MAX, so 「米其林」 is larger than
 * the headline and 「杜比 DOLBY」 still reads on a phone, while twelve CJK glyphs are refused
 * rather than left for the renderer to fail. The page marks it `.fit` as well, so the renderer
 * shrinks one this estimate set a little too wide.
 *
 * The API's import check repeats this rule (apps/api/app/video_automation/stories.py
 * brand_problem); both tests hold the two to the samples in fixtures/brand-samples.json.
 */
export const THUMB_BRAND_MAX = 12;
export const BRAND_SIZE_MAX = 168;
export const BRAND_SIZE_MIN = 38;
export const BRAND_COLUMN_WIDTH = THUMB_SIZE.width * 0.4 - 56 - 24;
// Glyph widths in em of the heavy weight: a CJK glyph (the ranges of CJK_GLYPH, and the
// full-width forms) fills the em, a capital takes about six tenths (measured: 「SEIKO」 at 120 px
// is 363 px wide), a small letter or a digit six, a space three; any other mark 0.45. A wider
// name (W, M) is the renderer's fit to shrink.
const BRAND_FULL = /[぀-ヿ㐀-鿿豈-﫿가-힯＀-｠]/u;
const brandGlyphWidth = (char) => (BRAND_FULL.test(char) ? 1 : /[A-Z]/.test(char) ? 0.62 : /[a-z0-9]/.test(char) ? 0.6 : char === " " ? 0.3 : 0.45);
/** A brand name's estimated width in em: the sum of brandGlyphWidth over its trimmed characters. */
export const brandEm = (brand) => [...String(brand).trim()].reduce((sum, char) => sum + brandGlyphWidth(char), 0);
// The size the column's width allows, in whole steps of 2 px, before the floor and the ceiling.
const brandFitSize = (brand) => Math.floor(BRAND_COLUMN_WIDTH / (brandEm(brand) || 1) / 2) * 2;
/** The font size, in pixels of the 1280 px frame, a brand name is set at in the channel's column. */
export function brandFontSize(brand) {
  return Math.max(BRAND_SIZE_MIN, Math.min(BRAND_SIZE_MAX, brandFitSize(brand)));
}
/** Why a thumbnail's brand name cannot be drawn, or null. null or undefined is no brand at all. */
export function brandProblem(brand) {
  if (brand === null || brand === undefined) return null;
  if (!isText(brand)) return "must be text";
  if (/[\n\r\t*]/.test(brand)) return "must be one line of plain text (no line break, no tab, no ** emphasis)";
  if ([...brand.trim()].length > THUMB_BRAND_MAX) return `has ${[...brand.trim()].length} characters; at most ${THUMB_BRAND_MAX} fit the column on one line`;
  if (brandFitSize(brand) < BRAND_SIZE_MIN) return `is too wide for the column even at ${BRAND_SIZE_MIN} px (about ${brandEm(brand).toFixed(1)} em, a CJK glyph one, a Latin letter about 0.6); shorten it`;
  return null;
}
const headlineShape = (headline) => {
  const lines = headline.replace(/\*\*/g, "").split("\n");
  return { lines: lines.length, chars: Math.max(...lines.map((line) => [...line.replace(/\s/g, "")].length)) };
};
/**
 * The layout and tone a slug rotates to, the same hash as the slides look (core/drama.mjs
 * slidesPresetFor) so a video always gets the same one; `offset` moves the B and C variants of
 * YouTube's test one step on, so the three differ in more than their words. Two videos in a row
 * share a tone one time in four: `data.tone` names another when the owner sees it happen.
 */
export function thumbnailRotation(slug, offset = 0) {
  let hash = 2166136261;
  for (const char of String(slug ?? "")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return { layout: THUMB_LAYOUTS[(hash + offset) % THUMB_LAYOUTS.length], tone: THUMB_TONES[(Math.floor(hash / THUMB_LAYOUTS.length) + offset) % THUMB_TONES.length] };
}
/**
 * `data.capture` names a screencast scene whose still is the subject, as "<scene id>" (its first
 * capture) or "<scene id>#<n>" (its n-th, from 1). Returns { scene, index } (index from 0) or null.
 */
export function captureRef(value) {
  const match = typeof value === "string" ? /^([a-z0-9]+(?:-[a-z0-9]+)*)(?:#([1-9]\d*))?$/.exec(value) : null;
  return match ? { scene: match[1], index: match[2] ? Number(match[2]) - 1 : 0 } : null;
}

/**
 * YouTube's "Test & compare" takes up to three thumbnails (docs/videos/so-thats-why/thumbnails.md,
 * A/B): `thumbnail` itself is A, and `thumbnail.variants` holds B and C, each `{ data }` laid over
 * A's data (so B may change only the headline). Returns [{ id: "b", thumbnail }, ...].
 */
export const THUMB_VARIANT_IDS = ["b", "c"];
export function thumbnailVariants(thumbnail) {
  const variants = Array.isArray(thumbnail?.variants) ? thumbnail.variants : [];
  return variants.slice(0, THUMB_VARIANT_IDS.length).map((variant, index) => ({
    id: THUMB_VARIANT_IDS[index],
    thumbnail: { template: thumbnail.template, data: { ...thumbnail.data, ...(variant?.data ?? {}) } },
  }));
}

export function thumbnailProblems(thumbnail, { series = null } = {}) {
  if (!thumbnail) return [];
  const problems = ownThumbnailProblems(thumbnail, series);
  if (thumbnail.variants === undefined) return problems;
  const variants = thumbnail.variants;
  if (!Array.isArray(variants) || !variants.length || variants.length > THUMB_VARIANT_IDS.length || !variants.every((variant) => isObject(variant) && isObject(variant.data))) {
    return [...problems, `thumbnail.variants must be 1 to ${THUMB_VARIANT_IDS.length} of { data: {...} } (A is the thumbnail itself; YouTube tests up to three)`];
  }
  for (const { id, thumbnail: variant } of thumbnailVariants(thumbnail)) {
    for (const message of ownThumbnailProblems(variant, series)) problems.push(`variant ${id}: ${message}`);
  }
  return problems;
}

function ownThumbnailProblems(thumbnail, series) {
  const data = thumbnail.data ?? {};
  const problems = [!isText(data.headline) && "thumbnail.data.headline is required", data.tag !== undefined && !isText(data.tag) && "thumbnail.data.tag must be text", data.sub !== undefined && !isText(data.sub) && "thumbnail.data.sub must be text"];
  const own = THUMB_SERIES[series];
  const heimao = THUMB_HEIMAO_LAYOUTS.includes(data.layout);
  const impact = THUMB_IMPACT_LAYOUTS.includes(data.layout);
  const layouts = own ? THUMB_SERIES_LAYOUTS : [...THUMB_LAYOUTS, THUMB_BOLD_LAYOUT, THUMB_SPLIT_LAYOUT, THUMB_DRAMA_LAYOUT, THUMB_AI_LAYOUT, ...THUMB_HEIMAO_LAYOUTS, ...THUMB_IMPACT_LAYOUTS];
  if (data.layout !== undefined && !layouts.includes(data.layout)) problems.push(`thumbnail.data.layout must be one of ${layouts.join(", ")}`);
  if (data.subject !== undefined && (!own || heimao || impact || !THUMB_SERIES_SUBJECTS.includes(data.subject))) {
    problems.push(heimao ? "thumbnail.data.subject cannot narrow a full-bleed heimao thumbnail; remove subject" : impact ? "thumbnail.data.subject cannot narrow a full-bleed impact thumbnail; remove subject" : own ? `thumbnail.data.subject must be one of ${THUMB_SERIES_SUBJECTS.join(", ")}` : "thumbnail.data.subject is a series thumbnail's option");
  }
  if (data.layout === THUMB_AI_LAYOUT && isText(data.headline) && data.headline.includes("\n")) problems.push("thumbnail.data.headline takes one line in the AI look: the subject, then the **hook**; remove the line break");
  if (heimao && isText(data.headline) && data.headline.includes("\n")) problems.push("thumbnail.data.headline takes one top line in the heimao look (put the second line in data.sub); remove the line break");
  if (impact && isText(data.headline) && headlineShape(data.headline).lines > 2) problems.push("thumbnail.data.headline takes at most 2 lines in the impact look; shorten it");
  if (data.focus !== undefined && !isFocus(data.focus)) problems.push("thumbnail.data.focus must be a whole number from 0 (the picture's left edge) to 100 (its right edge)");
  if (data.accent !== undefined && (own || !isAccent(data.accent))) problems.push(own ? "thumbnail.data.accent is a drama thumbnail's option" : "thumbnail.data.accent must be a colour written #rrggbb");
  if (data.tone !== undefined && !THUMB_TONES.includes(data.tone)) problems.push(`thumbnail.data.tone must be one of ${THUMB_TONES.join(", ")}`);
  if (data.pillar !== undefined && !THUMB_PILLARS.includes(data.pillar)) problems.push(`thumbnail.data.pillar must be one of ${THUMB_PILLARS.join(", ")}`);
  if (data.capture !== undefined && !captureRef(data.capture)) problems.push('thumbnail.data.capture must name a screencast scene, "<scene id>" or "<scene id>#<n>" for its n-th capture');
  if (data.shot !== undefined && !isText(data.shot)) problems.push("thumbnail.data.shot must be a shot's id");
  if (brandProblem(data.brand)) problems.push(`thumbnail.data.brand ${brandProblem(data.brand)}`);
  // The channel's headline length (THUMB_HEADLINE_MAX) is the qa stage's business
  // (tools/video/qa/thumbnail.mjs), where it fails the thumbnail item: the fixtures and the
  // first batch's scripts carry longer headlines, and render still draws those.
  if (own && !heimao && !impact && isText(data.headline)) {
    const shape = headlineShape(data.headline);
    if (shape.lines > own.headlineLines) problems.push(`thumbnail.data.headline has ${shape.lines} lines; this series takes at most ${own.headlineLines}`);
    if (shape.chars > own.headlineMax) problems.push(`thumbnail.data.headline has a line of ${shape.chars} characters; this series takes at most ${own.headlineMax} a line, readable at phone size`);
  }
  return problems.filter(Boolean);
}

// A series' thumbnail sits on a keyframe: the picture fills the frame under a scrim that keeps
// the headline readable. The CSS lives here rather than in the theme so that adding it changed
// no slides video's frame keys.
const THUMB_SUBJECT_CSS =
  "body{background:#1f2a44}.thumb-bg.subject-right{left:auto;width:38%}.thumb-bg.subject-left{right:auto;width:38%}";
const THUMB_BACKGROUND_CSS =
  ".thumb-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}" +
  ".thumb-scrim{position:absolute;inset:0;background:linear-gradient(90deg,rgba(14,38,39,.94) 0%,rgba(14,38,39,.72) 48%,rgba(14,38,39,.12) 100%)}";

// So That's Why (docs/videos/so-thats-why/look.md): cream, ink navy, stamp red, mustard. Inline
// for the same reason as the keyframe CSS: no other video's thumbnail key moves.
// Since 2026-11-11 on a bright ground (the owner chose a sample over the ink-navy scrim; the
// 2026-11-01 refresh, refresh-20261101/SPEC.md, had asked for 亮底、高對比): a cream scrim on the
// text side of the keyframe, or a sky-to-sunset ground without one; the headline ink navy with a
// white outline, the emphasised word mustard outlined in navy; the sub line white on an ink-navy
// plate; the stamp kept, the series' mark.
const THUMB_SERIES_CSS = {
  sothatswhy:
    "body{background:linear-gradient(160deg,#8fd3ff 0%,#bfe6ff 38%,#ffe2a8 70%,#ff9a62 100%)}" +
    ".thumb-scrim{background:linear-gradient(90deg,rgba(255,250,240,.9) 0%,rgba(255,250,240,.72) 46%,rgba(255,250,240,0) 72%)}" +
    `.thumb h1{color:#1f2a44;font-size:${SERIES_THUMB_HEADLINE.fontSize}px;line-height:${SERIES_THUMB_HEADLINE.lineHeight};-webkit-text-stroke:14px #fff;paint-order:stroke fill}` +
    // The emphasis is outlined thinner than the headline (9 px, not 14): a 14 px navy outline filled
    // the counters of a dense character (P06 「圓」, P21 「暈」) and it read as a solid block on a phone.
    ".thumb em{color:#e8b64c;-webkit-text-stroke:9px #1f2a44;paint-order:stroke fill}" +
    ".thumb .sub{align-self:flex-start;color:#fff;background:#1f2a44;font-size:56px;font-weight:900;padding:12px 28px;border-radius:14px;max-height:none}" +
    ".thumb .brand{color:#1f2a44;letter-spacing:.12em}" +
    // The stamp sits beside the series' name at the bottom left (2026-11-11): at the top right of
    // the column it covered a first line of five characters or an English headline, and the
    // picture when `subject` narrows it to the right. The column keeps clear of the two.
    `.thumb.series{padding-bottom:${SERIES_THUMB_HEADLINE.bottom}px;gap:20px}.thumb.series h1{max-height:${SERIES_THUMB_HEADLINE.maxHeight}px}` +
    ".thumb.series .sub{white-space:nowrap}" +
    ".thumb-stamp{background:rgba(255,255,255,.35)}" +
    ".thumb .tag{background:#e8b64c;color:#1f2a44}" +
    ".thumb .tag.pillar-science{background:#f6efe3;color:#1f2a44}" +
    ".thumb .tag.pillar-travel{background:#1f2a44;color:#e8b64c;box-shadow:inset 0 0 0 3px #e8b64c}" +
    ".thumb .tag.pillar-tech{background:#1f2a44;color:#f6efe3;box-shadow:inset 0 0 0 3px #f6efe3}" +
    ".thumb-stamp{position:absolute;left:340px;bottom:26px;width:112px;height:112px;transform:rotate(-8deg);border:7px solid #d8452f;border-radius:8px;" +
    "color:#d8452f;opacity:.92;display:grid;grid-template-rows:1fr 1fr;place-items:center;font-size:38px;font-weight:900;line-height:1;letter-spacing:.04em}" +
    ".thumb.layout-right~.thumb-stamp{left:auto;right:340px}",
};
// The text column on the right and the scrim mirrored, for a picture whose subject is on the left.
const THUMB_RIGHT_CSS =
  ".thumb.layout-right{padding-right:72px;padding-left:340px;align-items:flex-end;text-align:right}" +
  ".thumb.layout-right .tag{align-self:flex-end}.thumb.layout-right .brand{left:auto;right:72px}" +
  ".thumb-scrim.layout-right{transform:scaleX(-1)}";

// The brand name's look. Inline, as the keyframe CSS is, so that adding it moved no other video's
// thumbnail key: only a thumbnail with a brand carries it. Orange on the column's dark ground or
// tone, the heaviest weight, one line, a short rule under it that sets it apart from the headline.
// The split layout (THUMB_SPLIT_LAYOUT): the picture is the right 47%, the panel the rest, on the
// series' deep navy. The headline and sub line wear the bold layout's outline, a little smaller,
// and fitText shrinks a long translated headline inside the panel instead of over the picture.
const THUMB_SPLIT_CSS =
  ".thumb-subject.layout-e{width:47%;border-left:6px solid #000}" +
  ".thumb-subject.layout-e img{object-position:var(--focus,50%) center}" +
  ".thumb.column.layout-e{right:47%;padding:48px 36px 104px 52px;gap:16px;justify-content:center;background:#16233b}" +
  ".thumb.column.layout-e .tag{display:none}" +
  ".thumb.column.layout-e h1{color:#ffd60a;font-size:144px;max-height:420px;letter-spacing:.02em;-webkit-text-stroke:6px #000;paint-order:stroke fill;text-shadow:0 5px 0 #000}" +
  ".thumb.column.layout-e .sub{color:#fff;font-size:58px;font-weight:900;max-height:150px;-webkit-text-stroke:4px #000;paint-order:stroke fill;text-shadow:0 3px 0 #000}" +
  ".thumb.column.layout-e .brand{left:52px;bottom:44px;color:var(--paper);opacity:.85}" +
  ".thumb.column.layout-e .keep-lines{white-space:nowrap}";

// The drama layout (THUMB_DRAMA_LAYOUT): the keyframe over the whole frame, held to its upper
// part where the face is; a shade on the bottom third under the headline; the drama's strip at the
// top left in --drama; the channel's mark small at the top right, clear of YouTube's duration
// badge at the bottom right.
const THUMB_DRAMA_CSS =
  ".thumb-subject.layout-f{width:100%}" +
  ".thumb-subject.layout-f img{object-position:center 18%}" +
  '.thumb-subject.layout-f::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,0) 55%,rgba(0,0,0,.55) 78%,rgba(0,0,0,.82) 100%)}' +
  `.thumb.column.layout-f{right:0;padding:48px ${DRAMA_THUMB_HEADLINE.right}px 70px ${DRAMA_THUMB_HEADLINE.left}px;justify-content:flex-end;gap:10px}` +
  ".thumb.column.layout-f .tag{position:absolute;left:0;top:44px;border-radius:0;padding:12px 30px 12px 48px;background:var(--drama);color:#fff;font-size:44px;font-weight:900;letter-spacing:.04em;box-shadow:0 6px 18px rgba(0,0,0,.35)}" +
  `.thumb.column.layout-f h1{color:#ffd400;font-size:${DRAMA_THUMB_HEADLINE.fontSize}px;line-height:${DRAMA_THUMB_HEADLINE.lineHeight};max-height:${Math.round(DRAMA_THUMB_HEADLINE.fontSize * DRAMA_THUMB_HEADLINE.lineHeight * DRAMA_THUMB_HEADLINE.maxLines)}px;letter-spacing:.02em;white-space:nowrap;-webkit-text-stroke:16px #000;paint-order:stroke fill;text-shadow:0 10px 24px rgba(0,0,0,.5)}` +
  ".thumb.column.layout-f .sub{color:#fff;font-size:64px;font-weight:900;max-height:90px;-webkit-text-stroke:10px #000;paint-order:stroke fill}" +
  // The mark on a dark plate: white letters alone vanished on a bright picture (a sky).
  ".thumb.column.layout-f .brand{left:auto;right:40px;top:48px;bottom:auto;font-size:26px;letter-spacing:.12em;color:#fff;background:rgba(0,0,0,.45);padding:6px 14px;border-radius:8px}";

// The Heimao full-bleed explainer look (THUMB_HEIMAO_LAYOUTS): bright full-bleed 16:9 scene, zero
// bottom dark scrim, zero badge/stamp/pill, canary-yellow top headline with 22 px rounded black
// stroke and white sub line with 15 px rounded black stroke. `overflow:visible` keeps Chromium from
// clipping the outer black stroke while allowing fitText to shrink long translated lines cleanly.
const THUMB_HEIMAO_CSS =
  ".heimao-pic{position:absolute;inset:0;overflow:hidden;background:linear-gradient(180deg,#6ec6ff 0%,#bfe9ff 42%,#fff3d6 100%)}" +
  ".heimao-pic img{width:100%;height:100%;object-fit:cover;object-position:center;display:block}" +
  ".heimao-pic.from-capture img{object-position:left top}" +
  ".heimao-top-glaze{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.14) 0%,rgba(0,0,0,0) 36%);pointer-events:none}" +
  `.heimao-text{position:absolute;left:${HEIMAO_THUMB_HEADLINE.left}px;right:${HEIMAO_THUMB_HEADLINE.right}px;top:24px;display:flex;flex-direction:column;align-items:stretch;text-align:center;gap:2px;overflow:visible}` +
  ".heimao-text.heimao-left{top:26px;left:42px;text-align:left}" +
  `.heimao-h{margin:0;color:#ffe600;font-size:${HEIMAO_THUMB_HEADLINE.fontSize}px;font-weight:900;line-height:${HEIMAO_THUMB_HEADLINE.lineHeight};white-space:nowrap;overflow:visible;letter-spacing:.01em;-webkit-text-stroke:22px #000;paint-order:stroke fill;stroke-linejoin:round;text-shadow:0 6px 0 #000,-4px 5px 0 #000,4px 5px 0 #000,0 10px 22px rgba(0,0,0,.42)}` +
  `.heimao-text.heimao-left .heimao-h{font-size:${HEIMAO_THUMB_HEADLINE.leftFontSize}px}` +
  ".heimao-h em{color:#ffe600;font-style:normal;white-space:nowrap}" +
  ".heimao-sub{margin:0;color:#fff;font-size:60px;font-weight:900;line-height:1.22;white-space:nowrap;overflow:visible;letter-spacing:.01em;-webkit-text-stroke:15px #000;paint-order:stroke fill;stroke-linejoin:round;text-shadow:0 4px 0 #000,-3px 4px 0 #000,3px 4px 0 #000,0 8px 18px rgba(0,0,0,.42)}" +
  ".heimao-text.heimao-left .heimao-sub{font-size:56px}" +
  ".heimao-sub em{color:#ffe600;font-style:normal;white-space:nowrap}" +
  ".heimao-h:lang(th),.heimao-sub:lang(th){line-height:1.45}";

// The Impact split-vignette explainer look (THUMB_IMPACT_LAYOUTS): clean hero visual on the left
// half, seamless dark vignette on the right half, giant canary-yellow headline (#ffe600) with thick
// black outline above a bold crimson-red pill carrying the white hook line. Kept clear of YouTube's
// bottom-right duration badge (y: 620-720) with `bottom: 108px`.
const THUMB_IMPACT_CSS =
  ".impact-pic{position:absolute;inset:0;overflow:hidden;background:#120b07}" +
  ".impact-pic img{width:100%;height:100%;object-fit:cover;object-position:center;display:block}" +
  ".impact-pic.from-capture img{object-position:left top}" +
  ".impact-scrim{position:absolute;inset:0;background:linear-gradient(90deg,rgba(12,8,5,0) 34%,rgba(12,8,5,.48) 46%,rgba(12,8,5,.88) 54%,rgba(12,8,5,.96) 100%);pointer-events:none}" +
  ".impact-scrim.impact-left{transform:scaleX(-1)}" +
  `.impact-text{position:absolute;left:${IMPACT_THUMB_HEADLINE.left}px;right:${IMPACT_THUMB_HEADLINE.right}px;top:40px;bottom:108px;display:flex;flex-direction:column;justify-content:center;align-items:stretch;gap:26px;text-align:center;overflow:visible}` +
  `.impact-text.impact-left{left:${IMPACT_THUMB_HEADLINE.right}px;right:${IMPACT_THUMB_HEADLINE.left}px}` +
  `.impact-h{margin:0;color:#ffe600;font-size:${IMPACT_THUMB_HEADLINE.fontSize}px;font-weight:900;line-height:${IMPACT_THUMB_HEADLINE.lineHeight};max-height:${IMPACT_THUMB_HEADLINE.maxHeight}px;overflow:visible;letter-spacing:.01em;-webkit-text-stroke:18px #000;paint-order:stroke fill;stroke-linejoin:round;text-shadow:0 7px 0 #000,-4px 6px 0 #000,4px 6px 0 #000,0 12px 26px rgba(0,0,0,.55)}` +
  ".impact-h em{color:#ffe600;font-style:normal;white-space:nowrap}" +
  ".impact-pill{background:linear-gradient(180deg,#f02436 0%,#c81020 100%);border-radius:30px;padding:18px 28px 20px;box-shadow:0 12px 28px rgba(0,0,0,.55),inset 0 2px 0 rgba(255,255,255,.22);border:3px solid rgba(255,255,255,.16);display:flex;align-items:center;justify-content:center;overflow:visible}" +
  ".impact-sub{margin:0;width:100%;color:#fff;font-size:96px;font-weight:900;line-height:1.12;max-height:216px;overflow:visible;letter-spacing:.01em;-webkit-text-stroke:14px #000;paint-order:stroke fill;stroke-linejoin:round;text-shadow:0 5px 0 #000,-3px 4px 0 #000,3px 4px 0 #000}" +
  ".impact-sub em{color:#ffe600;font-style:normal;white-space:nowrap}" +
  ".impact-text .keep-lines{white-space:nowrap}" +
  ".impact-h:lang(th),.impact-sub:lang(th){line-height:1.42}";

const THUMB_MARQUE_CSS =
  ".thumb .marque{align-self:stretch;font-weight:900;line-height:1.05;color:var(--orange);white-space:nowrap;overflow:hidden;letter-spacing:.01em;" +
  "padding-bottom:14px;border-bottom:8px solid var(--orange);max-height:200px}";

/**
 * The thumbnail as a page. `background` is the URL of the subject's picture (a screencast still
 * or a shot's keyframe, served from the work directory) and `subject` which of THUMB_SUBJECTS it
 * is: a page still is cropped to its top left corner, where the product's name and interface
 * are; a keyframe to its right side, where the writer left the subject. Without a picture the
 * subject area is a flat tone. `series` names a series' own look (THUMB_SERIES), which keeps
 * the full-width column, the scrim and the mirrored layout of docs/videos/so-thats-why/thumbnails.md
 * unless `data.layout` opts into `heimao` or `heimao-left`.
 * `slug` and `offset` pick the channel's layout and tone (thumbnailRotation) when `data.layout`
 * and `data.tone` do not. `locale` is the caption locale a translated thumbnail is for: Korean,
 * Simplified Chinese and Japanese are set in their own font (page).
 */
export function thumbnailHtml(thumbnail, { background = null, subject = null, series = null, locale = null, slug = null, offset = 0, aiSeries = null, drama = false } = {}) {
  const data = thumbnail.data;
  if (THUMB_HEIMAO_LAYOUTS.includes(data.layout)) return page(heimaoThumbnailBody(data, { background, subject }), THUMB_SIZE, THUMB_HEIMAO_CSS, { locale });
  if (THUMB_IMPACT_LAYOUTS.includes(data.layout)) return page(impactThumbnailBody(data, { background, subject }), THUMB_SIZE, THUMB_IMPACT_CSS, { locale });
  const own = THUMB_SERIES[series] ?? null;
  if (own) return page(seriesThumbnailBody(data, own, background), THUMB_SIZE, [background ? THUMB_BACKGROUND_CSS : "", background && THUMB_SERIES_SUBJECTS.includes(data.subject) ? THUMB_SUBJECT_CSS : "", data.layout === "right" ? THUMB_RIGHT_CSS : "", THUMB_SERIES_CSS[series]].join(""), { locale });
  if (data.layout === THUMB_AI_LAYOUT) return page(aiThumbnailBody(data, { background, subject, locale, slug, aiSeries }), THUMB_SIZE, THUMB_AI_CSS, { locale });
  const rotation = thumbnailRotation(slug, offset);
  const named = [...THUMB_LAYOUTS, THUMB_BOLD_LAYOUT, THUMB_SPLIT_LAYOUT, THUMB_DRAMA_LAYOUT].includes(data.layout);
  const layout = named ? data.layout : drama ? THUMB_DRAMA_LAYOUT : isSplitThumbSlug(slug) ? THUMB_SPLIT_LAYOUT : isBoldThumbSlug(slug) ? THUMB_BOLD_LAYOUT : rotation.layout;
  const tone = THUMB_TONES.includes(data.tone) ? data.tone : rotation.tone;
  const classes = `layout-${layout} tone-${tone}`;
  const split = layout === THUMB_SPLIT_LAYOUT;
  const dramaLook = layout === THUMB_DRAMA_LAYOUT;
  const focus = isFocus(data.focus) ? data.focus : THUMB_FOCUS_DEFAULT;
  const kind = THUMB_SUBJECTS.includes(subject) ? subject : THUMB_SUBJECTS[1];
  // A brand story's company (THUMB_BRAND_MAX) in place of the tag; one that cannot be drawn is render's to report (thumbnailProblems).
  const marque = isText(data.brand) && !brandProblem(data.brand) ? data.brand : null;
  const body = [
    `<div class="thumb-subject ${classes}${background ? ` from-${kind}` : ""}"${split ? ` style="--focus:${focus}%"` : ""}>${background ? `<img src="${escapeHtml(background)}" alt="">` : ""}</div>`,
    `<div class="thumb column ${classes}"${dramaLook ? ` style="--drama:${dramaAccent(slug, data.accent)}"` : ""}>`,
    marque ? `<div class="marque fit" style="font-size:${brandFontSize(marque)}px">${escapeHtml(marque.trim())}</div>` : data.tag ? `<div class="tag">${richText(data.tag)}</div>` : "",
    `<h1 class="fit${split && KEEP_LINE_SCRIPTS.test(data.headline ?? "") ? " keep-lines" : ""}">${richText(data.headline)}</h1>`,
    data.sub ? `<div class="sub fit${split && THAI_SCRIPT.test(data.sub) ? " keep-lines" : ""}">${richText(data.sub)}</div>` : "",
    `<div class="brand">${BRAND}</div>`,
    "</div>",
  ].join("");
  return page(body, THUMB_SIZE, [marque ? THUMB_MARQUE_CSS : "", split ? THUMB_SPLIT_CSS : "", dramaLook ? THUMB_DRAMA_CSS : ""].join(""), { locale });
}

function heimaoThumbnailBody(data, { background, subject }) {
  const kind = subject === "capture" ? "capture" : "picture";
  const left = data.layout === THUMB_HEIMAO_LEFT_LAYOUT ? " heimao-left" : "";
  return [
    `<div class="heimao-pic from-${kind}">${background ? `<img src="${escapeHtml(background)}" alt="">` : ""}</div>`,
    '<div class="heimao-top-glaze"></div>',
    `<div class="heimao-text${left}">`,
    `<h1 class="heimao-h fit">${richText(String(data.headline).replace(/\s*\n\s*/g, " "))}</h1>`,
    data.sub ? `<div class="heimao-sub fit">${richText(String(data.sub).replace(/\s*\n\s*/g, " "))}</div>` : "",
    "</div>",
  ].join("");
}

function impactThumbnailBody(data, { background, subject }) {
  const kind = subject === "capture" ? "capture" : "picture";
  const left = data.layout === THUMB_IMPACT_LEFT_LAYOUT ? " impact-left" : "";
  const keep = (text) => (KEEP_LINE_SCRIPTS.test(text ?? "") || THAI_SCRIPT.test(text ?? "") ? " keep-lines" : "");
  return [
    `<div class="impact-pic from-${kind}">${background ? `<img src="${escapeHtml(background)}" alt="">` : ""}</div>`,
    `<div class="impact-scrim${left}"></div>`,
    `<div class="impact-text${left}">`,
    `<h1 class="impact-h fit${keep(data.headline)}">${richText(data.headline)}</h1>`,
    data.sub ? `<div class="impact-pill"><div class="impact-sub fit${keep(data.sub)}">${richText(data.sub)}</div></div>` : "",
    "</div>",
  ].join("");
}

/**
 * The AI look's page (THUMB_AI_LAYOUT): the picture over the whole frame (a page capture from its
 * top left, where the product's name is; any other picture from its centre), or the dark ground
 * when there is none; the label; the headline on one line; the sub line. A series the video is
 * not one of (a layout "ai" written by hand on another video) gets no label, only its tag.
 */
function aiThumbnailBody(data, { background, subject, locale, slug, aiSeries }) {
  const own = AI_THUMB_SERIES[aiSeries] ?? null;
  const name = own ? own.label[locale ?? "zh-TW"] ?? own.label["zh-TW"] : null;
  const second = aiSeries === "brief" ? briefDate(slug, locale ?? "zh-TW") : isText(data.tag) ? data.tag.replace(/\*\*/g, "") : null;
  const label = [name ? `<b>${escapeHtml(name)}</b>` : "", name && second ? "<i>｜</i>" : "", second ? escapeHtml(second) : ""].join("");
  const kind = subject === "capture" ? "capture" : "picture";
  return [
    `<div class="ai-pic from-${kind}">${background ? `<img src="${escapeHtml(background)}" alt="">` : ""}</div>`,
    '<div class="ai-shade"></div>',
    `<div class="ai-text" style="--ai-accent:${own?.accent ?? "#ff8a1f"}">`,
    label ? `<div class="ai-label">${label}</div>` : "",
    `<h1 class="ai-h fit${data.sub ? "" : " alone"}">${richText(String(data.headline).replace(/\s*\n\s*/g, " "))}</h1>`,
    data.sub ? `<div class="ai-sub fit">${richText(String(data.sub).replace(/\s*\n\s*/g, " "))}</div>` : "",
    "</div>",
  ].join("");
}

// A series' page as it always was, less the ring a series thumbnail without its keyframe used to show.
function seriesThumbnailBody(data, own, background) {
  const layout = data.layout === "right" ? " layout-right" : "";
  const pillar = THUMB_PILLARS.includes(data.pillar) ? ` pillar-${data.pillar}` : "";
  return [
    background ? `<img class="thumb-bg${THUMB_SERIES_SUBJECTS.includes(data.subject) ? ` subject-${data.subject}` : ""}" src="${escapeHtml(background)}" alt=""><div class="thumb-scrim${layout}"></div>` : "",
    `<div class="thumb series${layout}">`,
    data.tag ? `<div class="tag${pillar}">${richText(data.tag)}</div>` : "",
    `<h1 class="fit">${richText(data.headline)}</h1>`,
    data.sub ? `<div class="sub fit">${richText(data.sub)}</div>` : "",
    `<div class="brand">${escapeHtml(own.brand)}</div>`,
    "</div>",
    `<div class="thumb-stamp" aria-hidden="true">${own.stamp.map((row) => `<span>${escapeHtml(row)}</span>`).join("")}</div>`,
  ].join("");
}

/** The characters a slide will draw, for the font coverage check. */
export function visibleText(html) {
  return html
    .replace(/<head>[\s\S]*?<\/head>/, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name]);
}
