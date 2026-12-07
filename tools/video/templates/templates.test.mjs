import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { estimateTimeline } from "../core/timeline.mjs";
import { ICON_NAMES, icon } from "./icons.mjs";
import { assetUrl, BRAND, BRAND_SIZE_MAX, BRAND_SIZE_MIN, brandFontSize, brandProblem, captureRef, CREDIT_MAX_CHARS, escapeHtml, FIT_VERSION, fitStale, headlineCount, inlineSvg, isStockPath, KEY_BAND_CSS, KEY_MAX_CHARS, keyProblems, MARK_OVERLAID, PAPER_CSS, PHOTO_CAPTION_MAX_CHARS, PHOTO_TILT_MAX, photoTilt, richText, sceneKey, sceneProblems, slideHtml, SOURCE_MAX_CHARS, SOURCED_TEMPLATES, stateCount, svgProblems, TEMPLATE_SPECS, THEMES, themeCss, THUMB_BOLD_LAYOUT, THUMB_FOCUS_DEFAULT, THUMB_HEADLINE_MAX, THUMB_SPLIT_LAYOUT, THUMB_LAYOUTS, THUMB_TONES, THUMB_VARIANT_IDS, thumbnailHtml, thumbnailProblems, thumbnailRotation, thumbnailVariants, visibility, visibleText, workUrl } from "./templates.mjs";

const showcase = JSON.parse(readFileSync(new URL("./fixtures/showcase/video.json", import.meta.url), "utf8"));
const scene = (id) => structuredClone(showcase.scenes.find((each) => each.id === id));
const state = (overrides = {}) => ({ reveal: 0, previousReveal: 0, first: true, totalReveals: 0, chapter: "章節", chapterNumber: 1, ...overrides });

test("every showcase scene is valid for its template", () => {
  for (const each of showcase.scenes) assert.deepEqual(sceneProblems(each), [], each.id);
  assert.deepEqual(thumbnailProblems(showcase.thumbnail), []);
  assert.deepEqual(Object.keys(TEMPLATE_SPECS).sort(), [...new Set(showcase.scenes.map((each) => each.template))].sort(), "the showcase uses every template");
});

test("template data problems name the field", () => {
  const bullets = scene("three-questions");
  bullets.data.items = [];
  assert.deepEqual(sceneProblems(bullets), ["items must be 1 to 6 strings (or { text, icon } to draw an icon in place of the number)"]);
  const table = scene("numbers");
  table.data.rows[1] = ["只有兩格", "x"];
  assert.deepEqual(sceneProblems(table), ["rows must be 1 to 8 arrays as long as columns", "highlight must be a row index"]);
  const code = scene("api-call");
  code.data.code = Array.from({ length: 20 }, () => "x").join("\n");
  assert.match(sceneProblems(code)[0], /20 lines; at most 16 fit/);
  const diagram = scene("cost-diagram");
  diagram.data.svg = "../../secret.svg";
  assert.match(sceneProblems(diagram)[0], /repository path under apps\/web\/public\//);
});

test("a scene cannot reveal more than its template has", () => {
  const compare = scene("flagship-vs-small");
  compare.lines[0].reveal = 2;
  assert.deepEqual(sceneProblems(compare), ["reveals 3 elements but the compare slide has 2"]);
});

test("reveals apply to the last elements: three reveals over three items start from none", () => {
  const at = (reveal, previous, first) => [0, 1, 2].map(visibility(3, 3, reveal, previous, first));
  assert.deepEqual(at(1, 0, true).map((each) => each.shown), [true, false, false]);
  assert.deepEqual(at(2, 1, false).map((each) => [each.shown, each.entering]), [[true, false], [true, true], [false, false]]);
  // One reveal over three items: the first two are there from the start.
  assert.deepEqual([0, 1, 2].map(visibility(3, 1, 0, 0, true)).map((each) => each.shown), [true, true, false]);
  // An element that enters alone has no stagger delay.
  assert.equal(visibility(3, 3, 3, 2, false)(2).order, 0);
});

test("hidden elements keep their space, so the layout does not jump when they appear", () => {
  const bullets = scene("three-questions");
  const html = slideHtml(bullets, state({ reveal: 1, totalReveals: 3 }));
  assert.equal((html.match(/data-hidden/g) ?? []).length, 2);
  assert.match(html, /<li class="enter"/);
});

test("only elements that appear in a state animate in it", () => {
  const bullets = scene("three-questions");
  const html = slideHtml(bullets, state({ reveal: 2, previousReveal: 1, first: false, totalReveals: 3 }));
  assert.equal((html.match(/class="enter"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /heading fit enter/);
});

test("text is escaped and **emphasis** is the only markup", () => {
  assert.equal(escapeHtml(`<b>"&'`), "&lt;b&gt;&quot;&amp;&#39;");
  assert.equal(richText("排行榜 **不一定** <x>"), "排行榜 <em>不一定</em> &lt;x&gt;");
  const title = scene("opening");
  title.data.title = "<script>alert(1)</script>";
  assert.doesNotMatch(slideHtml(title, state()), /<script>/);
});

test("pages load only the theme, the bundled fonts and repository assets from the fake origin", () => {
  const html = slideHtml(scene("cost-diagram"), state());
  const urls = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(urls, [
    "https://video.local/fonts/noto-sans-tc/index.css",
    "https://video.local/fonts/jetbrains-mono/index.css",
    "https://video.local/theme.css",
    assetUrl("apps/web/public/guides/ai-workflow-cost-quality-latency/diagram-1.svg"),
  ]);
});

test("the chapter label is drawn when given and the brand always is", () => {
  const html = slideHtml(scene("numbers"), state({ chapter: "比一比" }));
  assert.match(html, /<div class="chrome-chapter">比一比<\/div><div class="chrome-brand">MOKAAIR<\/div>/);
  assert.doesNotMatch(slideHtml(scene("numbers"), state({ chapter: null })), /chrome-chapter/);
});

test("a video that carries the channel mark shows its picture where the brand word was, and nothing else of the page changes", () => {
  const mark = { src: "data:image/png;base64,AAAA", box: { x: 1622, y: 54, width: 208, height: 74 } };
  const brand = '<div class="chrome-brand">MOKAAIR</div>';
  const plain = slideHtml(scene("numbers"), state({ chapter: "比一比" }));
  const marked = slideHtml(scene("numbers"), state({ chapter: "比一比", mark }));
  assert.match(marked, /<div class="chrome-chapter">比一比<\/div><img class="chrome-mark" alt="" src="data:image\/png;base64,AAAA" style="position:absolute;left:1622px;top:54px;width:208px;height:74px">/);
  assert.doesNotMatch(marked, /chrome-brand/);
  assert.equal(marked.replace(/<img class="chrome-mark"[^>]*>/, brand), plain, "only the corner differs: the head and the theme are untouched");
  // A card assemble will move leaves the corner to the overlay, which stays still.
  const overlaid = slideHtml(scene("numbers"), state({ chapter: "比一比", mark: MARK_OVERLAID }));
  assert.equal(overlaid, plain.replace(brand, ""));
  assert.equal(visibleText(marked), visibleText(overlaid), "the picture adds no text for the glyph check to cover");
});

test("with the chapter count known, the corner says 02 / 06 and a bar marks the chapters seen and current", () => {
  const html = slideHtml(scene("numbers"), state({ chapter: "比一比", chapterNumber: 2, chapterCount: 4 }));
  assert.match(html, /<div class="chrome-progress"><span class="done"><\/span><span class="now"><\/span><span><\/span><span><\/span><\/div>/);
  assert.match(html, /<div class="chrome-chapter"><span class="index">02 \/ 04<\/span>比一比<\/div>/);
  assert.doesNotMatch(slideHtml(scene("opening"), state({ chapter: null, chapterCount: 4 })), /chrome-progress/, "the title card opens clean");
  assert.match(slideHtml(scene("part-one"), state({ chapter: null, chapterNumber: 2, chapterCount: 4 })), /<div class="number enter" style="--i:0">02<span class="of">\/ 04<\/span><\/div>/);
  assert.doesNotMatch(slideHtml(scene("numbers"), state({ chapterCount: 1 })), /chrome-progress|class="index"/, "one chapter needs no map");
});

test("the new templates check their data and reveal one element at a time", () => {
  const chat = scene("ask-once");
  const first = slideHtml(chat, state({ reveal: 1, totalReveals: 2 }));
  assert.equal((first.match(/class="msg (left|right)[^"]*"/g) ?? []).length, 2);
  assert.equal((first.match(/data-hidden/g) ?? []).length, 1, "the answer waits for its line");
  chat.data.messages[0].side = "middle";
  assert.match(sceneProblems(chat)[0], /side: left\|right/);
  const quote = scene("own-words");
  delete quote.data.source;
  assert.deepEqual(sceneProblems(quote), ["source is required: where the words come from"]);
  const stats = scene("speed-cost");
  stats.lines[0].reveal = 3;
  assert.deepEqual(sceneProblems(stats), ["reveals 4 elements but the stats slide has 2"]);
  assert.match(slideHtml(scene("speed-cost"), state({ reveal: 2, totalReveals: 2 })), /style="--n:2"/);
  assert.match(slideHtml(scene("article-card"), state()), /<div class="site">mokaair\.com<\/div><\/div>/);
});

test("the terminal slide brings its own CSS; every other slide's head is what it was, so their frame keys hold", () => {
  for (const each of showcase.scenes) {
    const head = /<style>([^<]*)<\/style>/.exec(slideHtml(each, state()))[1];
    if (each.template === "terminal") assert.match(head, /^:root\{--width:1920px;--height:1080px\}\.t-terminal /);
    else if (each.template === "photo") assert.match(head, /^:root\{--width:1920px;--height:1080px\}\.t-photo\{/, "the photo card brings its own too");
    else assert.equal(head, ":root{--width:1920px;--height:1080px}", each.id);
  }
  const terminal = scene("check-version");
  assert.match(slideHtml(terminal, state({ totalReveals: 1 })), /<span class="ps">\$<\/span> <span class="cmd"><span class="k" style="animation-delay:0ms">c<\/span>/);
  delete terminal.data.tool_version;
  assert.match(sceneProblems(terminal)[0], /^tool_version is required/);
});

test("chat lint keeps every accepted bubble within the 1080p layout budget", () => {
  const chat = scene("ask-once");
  assert.deepEqual(sceneProblems(chat), [], "the two long named bubbles are renderable");
  chat.data.messages = Array.from({ length: 4 }, (_, index) => ({ side: index % 2 ? "left" : "right", name: "你", text: "短句" }));
  assert.match(sceneProblems(chat).join("; "), /messages must be 1 to 3/);
  chat.data.messages.pop();
  assert.deepEqual(sceneProblems(chat), ["named chat messages are limited to 2"]);
  chat.data.messages.forEach((message) => delete message.name);
  assert.deepEqual(sceneProblems(chat), [], "three unnamed bubbles fit");
  chat.data.messages[0].text = "字".repeat(45);
  assert.match(sceneProblems(chat).join("; "), /at most 44 characters/);
  chat.data.messages[0].text = "短句\n下一行";
  assert.match(sceneProblems(chat).join("; "), /at most 44 characters/);
  chat.data.messages[0].text = "短句";
  chat.data.title = "標題".repeat(11);
  assert.match(sceneProblems(chat).join("; "), /chat title must fit on one line/);
});

test("a screenshot slide takes a stock photo from the work directory, with an optional credit that brings its own CSS", () => {
  const sha = "a".repeat(64);
  const shot = scene("screen");
  const plain = slideHtml(shot, state());
  shot.data.image = `stock/${sha}.jpg`;
  assert.deepEqual(sceneProblems(shot), []);
  const html = slideHtml(shot, state());
  assert.match(html, new RegExp(`<img src="https://video\\.local/work/stock/${sha}\\.jpg" alt="">`), "served from the work directory, as the keyframes are");
  assert.doesNotMatch(html, /\/repo\//);
  const head = (markup) => markup.slice(0, markup.indexOf("<body>"));
  assert.equal(head(html), head(plain), "without a credit the head is every screenshot's head, so no frame key moves");
  assert.doesNotMatch(html, /class="credit"/);
  shot.data.credit = "Photo by Lukas Rodriguez on Pexels";
  assert.deepEqual(sceneProblems(shot), []);
  const credited = slideHtml(shot, state());
  assert.match(credited, /<\/div><div class="credit">Photo by Lukas Rodriguez on Pexels<\/div><\/div><\/div><div class="caption-line">/, "in the picture's corner, after the highlight box");
  assert.match(credited, /<style>:root\{--width:1920px;--height:1080px\}\.t-screenshot \.credit\{position:absolute;right:16px;bottom:14px;/, "the credit's CSS rides in the page, not the theme");
  assert.match(visibleText(credited), /Photo by Lukas Rodriguez on Pexels/, "the credit's glyphs go through the font check");
  // Where the picture may come from, and nowhere else: the tool writes stock/<sha256>.<png|jpg|webp>.
  for (const image of [`stock/${sha}.gif`, `stock/${sha.slice(0, 63)}.jpg`, `stock/../${sha}.jpg`, `STOCK/${sha}.jpg`, `stock/${sha}.JPG`, `stock/${sha}.jpeg`, `work/stock/${sha}.jpg`, "stock/"]) {
    shot.data.image = image;
    assert.match(sceneProblems(shot)[0] ?? "", /^image must be a repository path under apps\/web\/public\/ or docs\/videos\/, or a stock photo fetched into the work directory/, image);
  }
  shot.data.image = `stock/${sha}.webp`;
  for (const credit of ["", "two\nlines", "字".repeat(CREDIT_MAX_CHARS + 1), 7]) {
    shot.data.credit = credit;
    assert.deepEqual(sceneProblems(shot), [`credit must be one line of text (at most ${CREDIT_MAX_CHARS} characters)`], JSON.stringify(credit));
  }
  shot.data.credit = "字".repeat(CREDIT_MAX_CHARS);
  assert.deepEqual(sceneProblems(shot), []);
  assert.ok(isStockPath(`stock/${sha}.png`) && !isStockPath(`stock/${sha}.svg`) && !isStockPath(null));
  assert.equal(workUrl("stock/a b.png"), "https://video.local/work/stock/a%20b.png");
});

test("CC-safe cards reserve more room below their footer without changing unmarked pages or template CSS", () => {
  const safeRule = ":root{--safe-bottom:212px}";
  for (const id of ["numbers", "screen", "old-print"]) {
    const card = scene(id);
    if (id === "numbers") card.data.source = "測試來源";
    if (id === "screen") card.data.credit = "Photo credit";
    const plain = slideHtml(card, state());
    assert.doesNotMatch(plain, /--safe-bottom:212px/, `${id}: the unmarked page keeps the theme`);
    card.data.cc_safe = false;
    assert.equal(slideHtml(card, state()), plain, `${id}: false does not change existing frames`);
    card.data.cc_safe = true;
    assert.deepEqual(sceneProblems(card), [], id);
    const marked = slideHtml(card, state());
    assert.ok(marked.includes(safeRule), `${id}: the page reserves an extra 80px`);
    assert.equal(marked.replace(safeRule, ""), plain, `${id}: source text, credits and template CSS stay intact`);
    assert.equal(visibleText(marked), visibleText(plain), `${id}: only the layout changes`);
  }
  const bad = scene("numbers");
  bad.data.cc_safe = "true";
  assert.deepEqual(sceneProblems(bad), ["cc_safe must be a boolean"]);
});

test("an inlined SVG loses its prolog and fixed size; scripts and network loads are refused", () => {
  const svg = '<?xml version="1.0"?><!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900"><text>圖</text></svg>';
  assert.equal(inlineSvg(svg), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><text>圖</text></svg>');
  assert.deepEqual(svgProblems(svg), []);
  assert.equal(svgProblems('<svg><script>x()</script></svg>').length, 1);
  assert.equal(svgProblems('<svg><rect onload="x()"/></svg>').length, 1);
  assert.equal(svgProblems('<svg><image href="https://example.com/a.png"/></svg>').length, 1);
  assert.deepEqual(svgProblems("not svg"), ["the file is not an SVG"]);
  const html = slideHtml(scene("cost-diagram"), state({ svg }));
  assert.match(html, /<div class="paper enter" style="--i:1"><svg xmlns/);
});

test("the thumbnail is its own 1280x720 page: the words in the left column, the subject's area on the right", () => {
  const html = thumbnailHtml(showcase.thumbnail);
  assert.match(html, /--width:1280px;--height:720px/);
  assert.match(html, /<h1 class="fit"><em>不一定<\/em>最好用<\/h1>/);
  // The showcase names layout a; without a picture the subject's area is a flat tone.
  assert.match(html, /<body><div class="thumb-subject layout-a tone-[a-z]+"><\/div><div class="thumb column layout-a tone-[a-z]+"><div class="tag">AI 模型怎麼挑<\/div><h1/);
  assert.match(html, /<div class="sub fit">三個問題幫你決定<\/div><div class="brand">MOKAAIR<\/div><\/div><\/body>/);
  assert.doesNotMatch(html, /thumb-art|thumb-bg|thumb-scrim|<style>:root\{[^}]*\}\./, "no ring, no series CSS: the theme draws the channel's layouts");
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: {} }), ["thumbnail.data.headline is required"]);
  // A picture: a keyframe is cropped to its right side, a page still to its top left corner.
  const onKeyframe = thumbnailHtml(showcase.thumbnail, { background: "https://video.local/work/keyframes/a.png" });
  assert.match(onKeyframe, /<body><div class="thumb-subject layout-a tone-[a-z]+ from-shot"><img src="https:\/\/video\.local\/work\/keyframes\/a\.png" alt=""><\/div><div class="thumb column/);
  const onStill = thumbnailHtml(showcase.thumbnail, { background: "https://video.local/work/screencast/k/01.png", subject: "capture" });
  assert.match(onStill, /<div class="thumb-subject layout-a tone-[a-z]+ from-capture"><img src="https:\/\/video\.local\/work\/screencast\/k\/01\.png" alt="">/);
  assert.doesNotMatch(visibleText(onStill), /from-capture|object-fit/);
  assert.equal(thumbnailHtml(showcase.thumbnail, { background: "https://video.local/work/keyframes/a.png", subject: "nosuch" }), onKeyframe, "an unknown subject kind is drawn like a keyframe");
});

test("a brand story's company takes the tag's place in large type; without one the tag stays", () => {
  const data = { headline: "比車貴的錶", tag: "品牌故事", shot: "hook-01" };
  const before = thumbnailHtml({ template: "thumb", data }, { slug: "story-adapt-seiko-quartz-astron" });
  assert.match(before, /<div class="thumb column [^"]+"><div class="tag">品牌故事<\/div><h1 class="fit">比車貴的錶<\/h1>/);
  assert.doesNotMatch(before, /marque/, "no brand, no brand CSS: the page is the one drawn before");
  const after = thumbnailHtml({ template: "thumb", data: { ...data, brand: "SEIKO" } }, { slug: "story-adapt-seiko-quartz-astron" });
  assert.match(after, /<div class="thumb column [^"]+"><div class="marque fit" style="font-size:(\d+)px">SEIKO<\/div><h1 class="fit">比車貴的錶<\/h1>/);
  assert.doesNotMatch(visibleText(after), /品牌故事/, "the brand replaces the tag");
  assert.match(after, /\.thumb \.marque\{[^}]*white-space:nowrap/);
  const size = Number(/style="font-size:(\d+)px">SEIKO/.exec(after)[1]);
  assert.ok(size >= 136, `SEIKO is set at least as large as the headline (136 px), not ${size}`);
  assert.equal(brandFontSize("米其林"), 144, "three CJK glyphs fill the column's 432 px");
  assert.equal(brandFontSize("A4 紙"), BRAND_SIZE_MAX);
  assert.equal(brandFontSize("一二三四五六七八九十甲"), BRAND_SIZE_MIN, "eleven CJK glyphs are the widest the column holds at the floor");
  assert.equal(brandProblem("一二三四五六七八九十甲乙"), `is too wide for the column even at ${BRAND_SIZE_MIN} px (about 12.0 em, a CJK glyph one, a Latin letter about 0.6); shorten it`, "twelve CJK glyphs are refused, not left for the renderer to fail at 60%");
  for (const brand of ["一二三四五六七八九十甲", "ABCDEFGHIJKL", "任天堂 Nintendo", "SEIKO", "米其林", "A4 紙", "杜比 DOLBY", "哆啦A夢"]) assert.equal(brandProblem(brand), null, brand);
  assert.equal(brandProblem(null), null, "null is no brand, as an absent one is");
  assert.equal(brandProblem(undefined), null);
  for (const brand of ["杜比\nDOLBY", "杜比\rDOLBY", "杜比\tDOLBY"]) assert.match(brandProblem(brand), /^must be one line of plain text/);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { ...data, brand: null } }), []);
  assert.match(thumbnailHtml({ template: "thumb", data: { ...data, brand: null } }), /<div class="tag">品牌故事<\/div>/);
  assert.match(thumbnailHtml({ template: "thumb", data: { ...data, brand: "<b>&" } }), /<div class="marque fit" style="font-size:\d+px">&lt;b&gt;&amp;<\/div>/, "a brand is plain text");
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { ...data, brand: "SEIKO" } }), []);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { ...data, brand: "一二三四五六七八九十十一十二" } }), ["thumbnail.data.brand has 14 characters; at most 12 fit the column on one line"]);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { ...data, brand: "**SEIKO**" } }), ["thumbnail.data.brand must be one line of plain text (no line break, no tab, no ** emphasis)"]);
  assert.match(thumbnailHtml({ template: "thumb", data: { ...data, brand: "一二三四五六七八九十十一十二" } }), /<div class="tag">品牌故事<\/div>/, "a brand that cannot be drawn leaves the tag; render reports it");
});

test("the brand samples the API's import check is held to are what the template decides", () => {
  // apps/api/tests/test_video_story.py reads the same file for stories.py brand_problem and
  // brand_font_size, so the import refuses exactly the names the thumbnail cannot draw.
  const { rows } = JSON.parse(readFileSync(new URL("./fixtures/brand-samples.json", import.meta.url), "utf8"));
  assert.ok(rows.length > 10);
  for (const { brand, ok, size } of rows) {
    assert.equal(brandProblem(brand) === null, ok, JSON.stringify(brand));
    if (ok) assert.equal(brandFontSize(brand), size, brand);
  }
  for (const brand of ["一二三四五六七八九十甲乙", "杜比\rDOLBY", "杜比\tDOLBY"]) assert.ok(rows.some((row) => row.brand === brand && !row.ok), `${JSON.stringify(brand)} is a refused sample`);
  for (const brand of ["一二三四五六七八九十甲", "ABCDEFGHIJKL", "任天堂 Nintendo", "SEIKO", "米其林", "A4 紙", "杜比 DOLBY", "哆啦A夢"]) assert.ok(rows.some((row) => row.brand === brand && row.ok), `${brand} is an accepted sample`);
});

test("the channel's layout and tone rotate by slug, a variant one step on, and data.layout or data.tone name one", () => {
  const thumb = { template: "thumb", data: { headline: "驗證碼\n別給", tag: "詐騙" } };
  const rotation = thumbnailRotation("facebook-code-scam");
  assert.ok(THUMB_LAYOUTS.includes(rotation.layout) && THUMB_TONES.includes(rotation.tone));
  assert.deepEqual(thumbnailRotation("facebook-code-scam"), rotation, "the same slug, the same thumbnail");
  assert.match(thumbnailHtml(thumb, { slug: "facebook-code-scam" }), new RegExp(`<div class="thumb column layout-${rotation.layout} tone-${rotation.tone}">`));
  const seen = new Set(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"].map((slug) => thumbnailRotation(slug).layout));
  assert.deepEqual([...seen].sort(), THUMB_LAYOUTS, "twelve slugs reach all three layouts");
  const next = thumbnailRotation("facebook-code-scam", 1);
  assert.notEqual(next.layout, rotation.layout, "the B variant takes the next layout");
  assert.notEqual(next.tone, rotation.tone, "and the next tone");
  assert.notEqual(thumbnailRotation("facebook-code-scam", 2).layout, next.layout);
  assert.match(thumbnailHtml({ ...thumb, data: { ...thumb.data, layout: "c", tone: "plum" } }, { slug: "facebook-code-scam" }), /<div class="thumb-subject layout-c tone-plum"><\/div><div class="thumb column layout-c tone-plum">/);
  assert.match(thumbnailHtml(thumb), /layout-[abc] tone-(teal|plum|navy|forest)/, "no slug: still a layout and a tone");
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "x", layout: "left", tone: "red" } }), ["thumbnail.data.layout must be one of a, b, c, d, e, f, ai, heimao, heimao-left, impact-right, impact-left", "thumbnail.data.tone must be one of teal, plum, navy, forest"]);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "x", layout: "b", tone: "navy", capture: "find-guides#2", shot: "hall" } }), []);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "x", capture: "Find Guides", shot: 3 } }), ['thumbnail.data.capture must name a screencast scene, "<scene id>" or "<scene id>#<n>" for its n-th capture', "thumbnail.data.shot must be a shot's id"]);
  assert.deepEqual(captureRef("find-guides"), { scene: "find-guides", index: 0 });
  assert.deepEqual(captureRef("find-guides#3"), { scene: "find-guides", index: 2 });
  assert.equal(captureRef("find-guides#0"), null);
  assert.equal(captureRef(null), null);
  assert.deepEqual(headlineCount("驗證碼\n別給"), { cjk: 5, words: [], count: 5 });
  assert.deepEqual(headlineCount("**128 GB**\n裝得下嗎"), { cjk: 4, words: ["128", "GB"], count: 6 });
  assert.deepEqual(headlineCount("Can it cost\n**16x more?**"), { cjk: 0, words: ["Can", "it", "cost", "16x", "more"], count: 5 });
  // A price or a number with a thousands separator is one number, as the rule says.
  assert.deepEqual(headlineCount("NT$270 一年"), { cjk: 2, words: ["NT$270"], count: 3 });
  assert.deepEqual(headlineCount("**1,000** 元差在哪"), { cjk: 4, words: ["1,000"], count: 5 });
  assert.deepEqual(headlineCount("$1,000 vs 500").words, ["$1,000", "vs", "500"]);
  assert.deepEqual(headlineCount("US$20 或 €18").words, ["US$20", "€18"]);
  assert.deepEqual(headlineCount("Yes, 可以").words, ["Yes"], "a comma at the end is the sentence's");
  assert.equal(THUMB_HEADLINE_MAX, 6);
});

test("a Korean, Simplified Chinese or Japanese thumbnail is set in its own font first; every other page keeps its head byte for byte", () => {
  const head = '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><link rel="stylesheet" href="https://video.local/fonts/noto-sans-tc/index.css"><link rel="stylesheet" href="https://video.local/fonts/jetbrains-mono/index.css"><link rel="stylesheet" href="https://video.local/theme.css"><style>:root{--width:1280px;--height:720px}';
  const plain = thumbnailHtml(showcase.thumbnail);
  assert.ok(plain.startsWith(head), "the video's own thumbnail: the frame keys of existing videos do not move");
  assert.equal(thumbnailHtml(showcase.thumbnail, { locale: "en" }), plain, "a locale without its own font draws the same page");
  assert.equal(thumbnailHtml(showcase.thumbnail, { locale: "zh-TW" }), plain);
  const ja = thumbnailHtml(showcase.thumbnail, { locale: "ja" });
  assert.ok(ja.startsWith('<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="stylesheet" href="https://video.local/fonts/noto-sans-jp/index.css"><link rel="stylesheet" href="https://video.local/fonts/noto-sans-tc/index.css">'));
  assert.match(ja, /<style>:root\{--width:1280px;--height:720px;--font:"Noto Sans JP Variable","Noto Sans TC Variable",sans-serif\}/);
  const ko = thumbnailHtml(showcase.thumbnail, { locale: "ko" });
  assert.ok(ko.startsWith('<!doctype html><html lang="ko"><head><meta charset="utf-8"><link rel="stylesheet" href="https://video.local/fonts/noto-sans-kr/index.css"><link rel="stylesheet" href="https://video.local/fonts/noto-sans-tc/index.css">'));
  assert.match(ko, /<style>:root\{--width:1280px;--height:720px;--font:"Noto Sans KR Variable","Noto Sans TC Variable",sans-serif\}/);
  const body = (html) => html.slice(html.indexOf("<body>"));
  assert.equal(body(ko), body(plain), "the same body, only the font differs");
  assert.equal(body(ja), body(plain));
  assert.doesNotMatch(slideHtml(scene("opening"), state()), /noto-sans-(kr|sc|jp)|--font:/, "slides never load the other fonts");
});

test("visibleText is what the font check sees: text without markup or the head", () => {
  const text = visibleText(slideHtml(scene("keyword"), state({ chapter: "章" })));
  assert.match(text, /MMLU-Pro/);
  assert.doesNotMatch(text, /index\.css|<|style/);
});

test("So That's Why wears its own thumbnail: palette, name, stamp, pillar tag, a mirrored layout and a short headline", () => {
  const thumb = { template: "thumb", data: { headline: "冰為什麼\n會**浮**？", tag: "科學", pillar: "science", shot: "a" } };
  const plain = thumbnailHtml(thumb, { background: "https://video.local/work/keyframes/a.png" });
  assert.match(plain, new RegExp(`<div class="brand">${BRAND}</div>`), "no series: the channel's thumbnail");
  assert.doesNotMatch(plain, /thumb-stamp|pillar-|layout-right|#1f2a44|thumb-bg|thumb-scrim/);
  const own = thumbnailHtml(thumb, { background: "https://video.local/work/keyframes/a.png", series: "sothatswhy" });
  // The series keeps its page: the keyframe fills the frame under a scrim, the column runs full width.
  assert.match(own, /<body><img class="thumb-bg" src="https:\/\/video\.local\/work\/keyframes\/a\.png" alt=""><div class="thumb-scrim"><\/div><div class="thumb series">/);
  assert.match(own, /<style>:root\{[^<]*\.thumb-bg\{position:absolute;inset:0;width:100%;height:100%;object-fit:cover\}/);
  assert.doesNotMatch(visibleText(own), /object-fit/);
  assert.doesNotMatch(thumbnailHtml(thumb, { series: "sothatswhy" }), /thumb-art|thumb-bg|thumb-subject/, "no keyframe: no ring either, the ink ground alone");
  assert.match(own, /<div class="brand">原來如此事務所<\/div>/);
  assert.match(own, /<div class="thumb-stamp" aria-hidden="true"><span>原來<\/span><span>如此<\/span><\/div>/);
  assert.match(own, /<div class="tag pillar-science">科學<\/div>/);
  assert.match(own, /\.thumb-scrim\{background:linear-gradient\(90deg,rgba\(255,250,240,\.9\)/, "the bright look (2026-11-11): a cream scrim, not the ink-navy one");
  assert.match(own, /\.thumb h1\{color:#1f2a44;font-size:150px/, "an ink-navy headline outlined in white");
  const right = thumbnailHtml({ ...thumb, data: { ...thumb.data, layout: "right" } }, { background: "https://video.local/work/keyframes/a.png", series: "sothatswhy" });
  assert.match(right, /<div class="thumb-scrim layout-right"><\/div><div class="thumb series layout-right">/);
  // `subject: "right"` narrows the picture to the right of the frame, so a centred character leaves the text column (owner 2026-11-08).
  const shifted = thumbnailHtml({ ...thumb, data: { ...thumb.data, subject: "right" } }, { background: "https://video.local/work/keyframes/a.png", series: "sothatswhy" });
  assert.match(shifted, /<img class="thumb-bg subject-right" src=/);
  assert.match(shifted, /\.thumb-bg\.subject-right\{left:auto;width:38%\}/);
  assert.doesNotMatch(own, /subject-right|width:38%/, "left out, the picture fills the frame as before");
  assert.deepEqual(thumbnailProblems({ ...thumb, data: { ...thumb.data, subject: "right" } }, { series: "sothatswhy" }), []);
  assert.deepEqual(thumbnailProblems({ ...thumb, data: { ...thumb.data, subject: "middle" } }, { series: "sothatswhy" }), ["thumbnail.data.subject must be one of right, left"]);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "x", subject: "right" } }), ["thumbnail.data.subject is a series thumbnail's option"]);
  assert.match(thumbnailHtml({ ...thumb, data: { ...thumb.data, pillar: "sports" } }, { series: "sothatswhy" }), /<div class="tag">科學<\/div>/, "an unknown pillar keeps the default tag");

  assert.deepEqual(thumbnailProblems(thumb, { series: "sothatswhy" }), []);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "一二三四五六七八九十十一" } }), [], "the channel's thumbnails keep their length");
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "一二三四五六七八九十十一" } }, { series: "sothatswhy" }), ["thumbnail.data.headline has a line of 12 characters; this series takes at most 10 a line, readable at phone size"]);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "一\n二\n三" } }, { series: "sothatswhy" }), ["thumbnail.data.headline has 3 lines; this series takes at most 2"]);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "x", layout: "top", pillar: "sports" } }, { series: "sothatswhy" }), ["thumbnail.data.layout must be one of left, right, heimao, heimao-left, impact-right, impact-left", "thumbnail.data.pillar must be one of business, science, travel, tech"]);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { headline: "x", layout: "right" } }), ["thumbnail.data.layout must be one of a, b, c, d, e, f, ai, heimao, heimao-left, impact-right, impact-left"], "the channel's layouts are its own");
});

test("a thumbnail's B and C variants for YouTube's test are laid over A and linted like it", () => {
  const thumb = { template: "thumb", data: { headline: "冰為什麼\n會**浮**？", tag: "科學", pillar: "science", shot: "a" }, variants: [{ data: { headline: "**差 9%**" } }, { data: { headline: "冰 vs 石", sub: "誰會沉下去？", shot: "b" } }] };
  const variants = thumbnailVariants(thumb);
  assert.deepEqual(variants.map((variant) => variant.id), THUMB_VARIANT_IDS);
  assert.deepEqual(variants[0].thumbnail, { template: "thumb", data: { headline: "**差 9%**", tag: "科學", pillar: "science", shot: "a" } }, "B only changes the headline");
  assert.equal(variants[1].thumbnail.data.shot, "b");
  assert.deepEqual(thumbnailVariants({ template: "thumb", data: { headline: "x" } }), [], "no variants: A alone");
  assert.deepEqual(thumbnailProblems(thumb, { series: "sothatswhy" }), []);
  const long = { ...thumb, variants: [{ data: { headline: "一二三四五六七八九十十一" } }] };
  assert.deepEqual(thumbnailProblems(long, { series: "sothatswhy" }), ["variant b: thumbnail.data.headline has a line of 12 characters; this series takes at most 10 a line, readable at phone size"]);
  assert.deepEqual(thumbnailProblems({ ...thumb, variants: [{ data: { layout: "top" } }] }, { series: "sothatswhy" }), ["variant b: thumbnail.data.layout must be one of left, right, heimao, heimao-left, impact-right, impact-left"]);
  assert.deepEqual(thumbnailProblems({ ...thumb, variants: [{ data: { layout: "top" } }] }), ["variant b: thumbnail.data.layout must be one of a, b, c, d, e, f, ai, heimao, heimao-left, impact-right, impact-left"]);
  const shape = "thumbnail.variants must be 1 to 2 of { data: {...} } (A is the thumbnail itself; YouTube tests up to three)";
  for (const variants of [[], [{}], "b", [{ data: {} }, { data: {} }, { data: {} }]]) assert.deepEqual(thumbnailProblems({ ...thumb, variants }), [shape], JSON.stringify(variants));
});

test("a bullets, compare, steps or table card may name its source in one line under the card, and draws nothing when it has none", () => {
  assert.deepEqual(SOURCED_TEMPLATES, ["bullets", "compare", "steps", "table"]);
  for (const id of ["three-questions", "flagship-vs-small", "cascade", "numbers"]) {
    const plain = scene(id);
    assert.ok(SOURCED_TEMPLATES.includes(plain.template), id);
    assert.doesNotMatch(slideHtml(plain, state()), /caption-line/, `${id}: no source, no line`);
    const sourced = scene(id);
    sourced.data.source = "實跑 2026-10-09｜Claude Code **2.1.295**";
    assert.deepEqual(sceneProblems(sourced), [], id);
    const html = slideHtml(sourced, state());
    assert.ok(html.includes(`<div class="caption-line">${richText(sourced.data.source)}</div>`), id);
    assert.ok(html.indexOf("caption-line") > html.search(/<ol|class="cards"|class="flow"|<table/), `${id}: under the card`);
    sourced.data.source = "第一行\n第二行";
    assert.deepEqual(sceneProblems(sourced), [`source must be one line of text (at most ${SOURCE_MAX_CHARS} characters)`], id);
    sourced.data.source = "字".repeat(SOURCE_MAX_CHARS + 1);
    assert.equal(sceneProblems(sourced).length, 1, `${id}: too long`);
    sourced.data.source = "";
    assert.equal(sceneProblems(sourced).length, 1, `${id}: empty`);
  }
  const compare = scene("flagship-vs-small");
  compare.data.verdict = 7;
  assert.deepEqual(sceneProblems(compare), ["verdict must be text"]);
});

test("a photo card is a print: the photograph, its tilt, a credit capsule on it and a caption under it", () => {
  const photo = scene("old-print");
  assert.deepEqual(sceneProblems(photo), []);
  const html = slideHtml(photo, state());
  const tilt = photoTilt("old-print");
  assert.match(
    html,
    new RegExp(
      `<main class="content t-photo"><div class="frame"><div class="mount enter" style="--i:0"><div class="print" style="--tilt:${tilt}deg">` +
        '<img src="https://video\\.local/repo/docs/videos/curio-h01/photos/amazon-1861\\.jpg" alt=""><div class="credit">圖：Wikimedia Commons，公有領域</div></div></div></div>' +
        '<div class="caption-line">1861 年進馬賽港的畫像，船名還是 Amazon</div></main>',
    ),
    "the entrance animates the mount, so it cannot straighten the print; the caption is card text outside the photograph",
  );
  assert.match(html, /\.t-photo \.print\{[^}]*border:24px solid #fdfbf5[^}]*transform:rotate\(var\(--tilt,0deg\)\)[^}]*box-shadow:/, "white border, tilt and shadow ride in the page");
  assert.match(html, /\.t-photo \.credit\{position:absolute;right:16px;bottom:14px;/, "the screenshot's capsule, scoped to the photo card");
  assert.match(visibleText(html), /圖：Wikimedia Commons，公有領域/);
  assert.doesNotMatch(slideHtml(photo, state({ first: false })), /mount enter/, "it enters once");

  // Bare: no caption, no credit, and then no capsule CSS either.
  delete photo.data.caption;
  delete photo.data.credit;
  const bare = slideHtml(photo, state());
  assert.doesNotMatch(bare, /class="credit"|\.credit\{|caption-line">/);
  assert.match(bare, /<img src="[^"]+" alt=""><\/div><\/div><\/div><\/main>/);

  // A stock photo is served from the work directory, as on a screenshot slide.
  const sha = "b".repeat(64);
  photo.data.image = `stock/${sha}.webp`;
  assert.deepEqual(sceneProblems(photo), []);
  assert.match(slideHtml(photo, state()), new RegExp(`<img src="https://video\\.local/work/stock/${sha}\\.webp" alt="">`));
});

test("a photo card's limits: where the picture is from, one caption line, a short credit, a small tilt, no reveals", () => {
  const sha = "c".repeat(64);
  const photo = scene("old-print");
  for (const image of [undefined, "https://example.com/a.jpg", "../a.jpg", "docs/videos/../../a.jpg", "docs/videos/a.svg", "tools/video/a.png", `stock/${sha}.gif`, `work/stock/${sha}.jpg`]) {
    photo.data.image = image;
    assert.match(sceneProblems(photo)[0] ?? "", /^image must be a repository path under apps\/web\/public\/ or docs\/videos\/, or a stock photo fetched into the work directory/, String(image));
  }
  photo.data.image = "docs/videos/curio-h01/photos/amazon-1861.jpg";
  assert.equal(PHOTO_CAPTION_MAX_CHARS, 40);
  photo.data.caption = `${"字".repeat(PHOTO_CAPTION_MAX_CHARS - 2)}**重點**`;
  assert.deepEqual(sceneProblems(photo), [], "the emphasis marks are not counted");
  for (const caption of ["", "兩行\n說明", "字".repeat(PHOTO_CAPTION_MAX_CHARS + 1), 7]) {
    photo.data.caption = caption;
    assert.deepEqual(sceneProblems(photo), [`caption must be one line of text (at most ${PHOTO_CAPTION_MAX_CHARS} characters)`], JSON.stringify(caption));
  }
  delete photo.data.caption;
  for (const credit of ["", "two\nlines", "字".repeat(CREDIT_MAX_CHARS + 1), 7]) {
    photo.data.credit = credit;
    assert.deepEqual(sceneProblems(photo), [`credit must be one line of text (at most ${CREDIT_MAX_CHARS} characters)`], JSON.stringify(credit));
  }
  photo.data.credit = "字".repeat(CREDIT_MAX_CHARS);
  for (const tilt of [-PHOTO_TILT_MAX, 0, 1.25, PHOTO_TILT_MAX]) {
    photo.data.tilt = tilt;
    assert.deepEqual(sceneProblems(photo), [], String(tilt));
    assert.match(slideHtml(photo, state()), new RegExp(`style="--tilt:${String(tilt).replace(".", "\\.")}deg"`));
  }
  for (const tilt of [-3.01, 3.5, "2", null, Number.NaN, Infinity]) {
    photo.data.tilt = tilt;
    assert.deepEqual(sceneProblems(photo), ["tilt must be a number of degrees from -3 to 3"], String(tilt));
  }
  delete photo.data.tilt;
  photo.lines[0].reveal = 1;
  assert.deepEqual(sceneProblems(photo), ["reveals 1 elements but the photo slide has 0"]);
});

test("a photo card's tilt comes from its scene id: stable, small, never level, leaning both ways across a video", () => {
  const ids = Array.from({ length: 40 }, (_, index) => `photo-${index + 1}`);
  const tilts = ids.map((id) => photoTilt(id));
  assert.deepEqual(ids.map((id) => photoTilt(id)), tilts, "the same id, the same tilt");
  for (const tilt of tilts) assert.ok([1.5, 2, 2.5].includes(Math.abs(tilt)), String(tilt));
  assert.ok(tilts.some((tilt) => tilt < 0) && tilts.some((tilt) => tilt > 0), "both ways");
  assert.ok(Math.abs(tilts.filter((tilt) => tilt > 0).length - 20) <= 8, "about half each way");
  assert.equal(photoTilt("old-print", 0), 0, "a tilt the scene gives wins, level included");
  assert.equal(photoTilt("old-print", -3), -3);
  assert.equal(photoTilt("old-print", 9), photoTilt("old-print"), "a tilt out of range is not drawn");
  // The id reaches the template through the slide's state, and only the photo card reads it.
  const photo = scene("old-print");
  const other = { ...photo, id: ids.find((id) => photoTilt(id) !== photoTilt("old-print")) };
  assert.notEqual(slideHtml(other, state()), slideHtml(photo, state()));
  const bullets = scene("three-questions");
  assert.equal(slideHtml({ ...bullets, id: "another-id" }, state({ totalReveals: 3 })), slideHtml(bullets, state({ totalReveals: 3 })));
});

test("sharing the credit capsule with the photo card left the screenshot's CSS byte for byte what it was", () => {
  const shot = scene("screen");
  shot.data.credit = "Photo by Lukas Rodriguez on Pexels";
  assert.match(
    slideHtml(shot, state({ totalReveals: 1 })),
    /<style>:root\{--width:1920px;--height:1080px\}\.t-screenshot \.credit\{position:absolute;right:16px;bottom:14px;max-width:80%;padding:6px 16px;border-radius:999px;background:rgba\(8,24,25,\.62\);color:rgba\(255,255,255,\.88\);font-size:22px;line-height:1\.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}<\/style>/,
    "the screenshot's credit CSS, byte for byte",
  );
});

// The paper look (docs/videos/PAPER.md, 2026-10-21): the key band, icons, the numeral card and
// the theme, each in the page only when a card asks for it.
const paper = JSON.parse(readFileSync(new URL("./fixtures/paper/video.json", import.meta.url), "utf8"));
const tutorial = JSON.parse(readFileSync(new URL("./terminal/fixtures/claude-code/video.json", import.meta.url), "utf8"));
const head = (html) => /<style>([^<]*)<\/style>/.exec(html)[1];
const PLAIN_HEAD = ":root{--width:1920px;--height:1080px}";

test("stateCount mirrors the timeline: one state a scene, plus one per reveal after the first line", () => {
  for (const doc of [showcase, paper, tutorial]) {
    const timeline = estimateTimeline(doc);
    doc.scenes.forEach((each, index) => assert.equal(stateCount(each), timeline.scenes[index].states.length, `${doc.slug} ${each.id}`));
  }
  assert.equal(stateCount({ lines: [{ reveal: 2 }, { reveal: 1 }, {}] }), 2);
  assert.equal(stateCount({ lines: [{}] }), 1);
});

test("the key band takes one line a state of at most 24 characters, or key for a single state, and is drawn only when set", () => {
  assert.equal(KEY_MAX_CHARS, 24);
  const bullets = scene("three-questions");
  bullets.data.keys = ["第一題", "第二題"];
  assert.deepEqual(sceneProblems(bullets), ["keys has 2 lines but the scene has 3 states (one plus one per reveal after the first line)"]);
  bullets.data.keys = ["第一題", "第二題", "第三題"];
  assert.deepEqual(sceneProblems(bullets), []);
  assert.equal(sceneKey(bullets, 1), "第二題");
  assert.equal(sceneKey(bullets, 3), undefined);
  bullets.data.key = "一句";
  assert.match(sceneProblems(bullets)[0], /^key and keys cannot both be set/);
  delete bullets.data.keys;
  assert.match(sceneProblems(bullets)[0], /^key is for a scene with one state; this one has 3/);
  delete bullets.data.key;
  bullets.data.keys = ["第一題", "第二題", `太長的一句：${"字".repeat(20)}`];
  assert.match(sceneProblems(bullets)[0], /^keys must list one line a state, each at most 24 characters/);
  const big = scene("keyword");
  assert.deepEqual(keyProblems(big), [], "no band, no problem");
  big.data.key = "字".repeat(25);
  assert.deepEqual(sceneProblems(big), ["key must be one line of at most 24 characters"]);
  big.data.key = "**排行榜**不是你每天的工作";
  assert.deepEqual(sceneProblems(big), [], "emphasis marks do not count");
  assert.equal(sceneKey(big, 0), big.data.key);
  assert.equal(sceneKey(big, 1), undefined);
  const plain = slideHtml(big, state());
  const banded = slideHtml(big, state({ key: big.data.key }));
  assert.match(banded, /<\/div><div class="key-band enter" style="--i:0"><span class="fit"><em>排行榜<\/em>不是你每天的工作<\/span><\/div><main class="content t-big">/);
  assert.equal(head(banded), PLAIN_HEAD + KEY_BAND_CSS, "the band's CSS rides with the band");
  assert.match(KEY_BAND_CSS, /^:root\{--safe-bottom:274px\}\.key-band\{position:absolute;left:var\(--safe-x\);right:var\(--safe-x\);top:826px;height:84px;/);
  assert.equal(head(plain), PLAIN_HEAD);
  assert.doesNotMatch(plain, /key-band/);
  assert.equal(banded.replace(/<div class="key-band enter"[^]*?<\/div><main/, "<main").replace(KEY_BAND_CSS, ""), plain, "nothing else of the page changes");
});

test("the paper theme is in the page only for a state that carries it; thumbnails and every showcase page are what they were", () => {
  assert.deepEqual(THEMES, ["paper"]);
  assert.equal(themeCss(undefined), "");
  assert.equal(themeCss("neon"), "");
  assert.equal(themeCss("paper"), PAPER_CSS);
  assert.match(PAPER_CSS, /^:root\{--ground:#f6efe3;--ground-2:#fbf6ec;--panel:#fffaf1;[^}]*--paper:#1f2a44;[^}]*--orange:#d8452f;/);
  for (const each of showcase.scenes) {
    const plain = slideHtml(each, state());
    const themed = slideHtml(each, state({ theme: "paper" }));
    assert.ok(!plain.includes("--ground:#f6efe3"), each.id);
    assert.ok(head(themed).endsWith(PAPER_CSS), `${each.id}: the theme comes last, so it overrides the template's own CSS`);
    assert.equal(themed.replace(PAPER_CSS, ""), plain, `${each.id}: the theme changes the head alone`);
  }
  assert.ok(!thumbnailHtml(showcase.thumbnail).includes(PAPER_CSS), "the thumbnail keeps the channel's dark look");
});

test("icons: sixteen line drawings in the text colour, drawn in place of a number, in a step, beside a heading or over a word, with their CSS only then", () => {
  assert.deepEqual(ICON_NAMES, ["folder", "file", "document", "checklist", "terminal", "clock", "person", "warning", "book", "gear", "search", "chat", "globe", "lock", "lightning", "arrow"]);
  for (const name of ICON_NAMES) {
    const markup = icon(name);
    assert.match(markup, /^<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">.+<\/svg>$/, name);
    assert.equal(visibleText(markup).trim(), "", `${name} carries no text for the font check`);
  }
  assert.throws(() => icon("rocket"), /unknown icon rocket/);
  const bullets = scene("three-questions");
  bullets.data.items[0] = { text: bullets.data.items[0], icon: "folder" };
  assert.deepEqual(sceneProblems(bullets), [], "a mix of strings and { text, icon } items; the capacity is the same");
  const html = slideHtml(bullets, state({ reveal: 3, totalReveals: 3 }));
  assert.match(html, /<li class="enter" style="--i:0"><span class="n ic"><svg class="icon"/);
  assert.match(html, /<span class="n">2<\/span>/, "an item without an icon keeps its number");
  assert.ok(head(html).startsWith(`${PLAIN_HEAD}.icon{display:inline-block;width:1em;height:1em;vertical-align:-.12em;flex:none}`));
  bullets.data.items[0].icon = "rocket";
  assert.deepEqual(sceneProblems(bullets), [`an item's icon must be one of ${ICON_NAMES.join(", ")}`]);
  const steps = scene("cascade");
  steps.data.steps[1].icon = "gear";
  assert.deepEqual(sceneProblems(steps), []);
  assert.match(slideHtml(steps, state()), /<div class="num">STEP 2<\/div><div class="ic"><svg class="icon"/);
  steps.data.steps[1].icon = "";
  assert.match(sceneProblems(steps)[0], /^a step's icon must be one of/);
  const compare = scene("flagship-vs-small");
  compare.data.left.icon = "book";
  assert.deepEqual(sceneProblems(compare), []);
  assert.match(slideHtml(compare, state()), /<h3><svg class="icon"[^>]*>.*?<\/svg>旗艦模型<\/h3>/);
  assert.match(slideHtml(compare, state()), /<h3>小模型<\/h3>/);
  compare.data.right.icon = "no";
  assert.match(sceneProblems(compare)[0], /^right\.icon must be one of/);
  const big = scene("keyword");
  big.data.icon = "lightning";
  assert.deepEqual(sceneProblems(big), []);
  assert.match(slideHtml(big, state()), /<div class="ic enter" style="--i:0"><svg class="icon"/);
  assert.ok(head(slideHtml(big, state())).includes(".t-big .ic{"));
  big.data.icon = "Lightning";
  assert.deepEqual(sceneProblems(big), [`icon must be one of ${ICON_NAMES.join(", ")}`]);
  for (const each of showcase.scenes) assert.ok(!slideHtml(each, state()).includes(".icon{"), `${each.id} draws no icon and carries no icon CSS`);
});

test("the big card's numeral draws 01 in the accent colour beside the word, with its CSS only then", () => {
  const big = scene("keyword");
  const plain = slideHtml(big, state());
  big.data.numeral = "1";
  assert.deepEqual(sceneProblems(big), []);
  const html = slideHtml(big, state());
  assert.match(html, /<div class="numeral-row enter" style="--i:1"><div class="numeral">01<\/div><div class="word fit enter" style="--i:1">MMLU-Pro<\/div><\/div>/);
  assert.ok(head(html).includes(".t-big .numeral{font-size:420px;font-weight:900;line-height:.9;color:var(--orange);"));
  assert.ok(!plain.includes("numeral"));
  big.data.numeral = 12;
  assert.match(slideHtml(big, state()), /<div class="numeral">12<\/div>/, "a number is fine too");
  big.data.numeral = "200";
  assert.deepEqual(sceneProblems(big), [], "three digits: a line limit, a count");
  assert.match(slideHtml(big, state()), /<div class="numeral">200<\/div>/);
  big.data.numeral = "1234";
  assert.deepEqual(sceneProblems(big), ["numeral must be one to three digits"]);
  big.data.numeral = "x1";
  assert.deepEqual(sceneProblems(big), ["numeral must be one to three digits"]);
});

test("the paper fixture uses every new field and is valid for its templates", () => {
  assert.equal(paper.theme, "paper");
  for (const each of paper.scenes) {
    assert.deepEqual(sceneProblems(each), [], each.id);
    assert.ok(each.data.key !== undefined || each.data.keys !== undefined, `${each.id} carries a key line`);
  }
  const by = (template) => paper.scenes.filter((each) => each.template === template);
  assert.equal(by("big")[0].data.numeral, "1");
  assert.ok(by("bullets")[0].data.items.every((item) => item.icon));
  assert.ok(by("steps")[0].data.steps.every((step) => step.icon));
  assert.ok(by("compare")[0].data.left.icon && by("compare")[0].data.right.icon);
  assert.ok(by("terminal").length >= 2 && by("terminal").every((each) => each.data.typing === "human"));
  assert.deepEqual(thumbnailProblems(paper.thumbnail), []);
});

// The two story series wear the bold look of the high-view story channels (2026-10-25): layout d
// by default on a curio- or story- slug, a choice elsewhere, and never in the rotation.
test("a story- slug takes the bold thumbnail layout by default, a curio- slug that names it keeps it; other slugs keep the rotation and may ask for it", () => {
  const data = { headline: "船在走\n**人沒了**", tag: "歷史懸案", sub: "十個人全部消失", shot: "x" };
  assert.equal(THUMB_BOLD_LAYOUT, "d");
  assert.ok(!THUMB_LAYOUTS.includes(THUMB_BOLD_LAYOUT), "not in the rotation: no other series' thumbnail moves");
  const curio = thumbnailHtml({ template: "thumb", data: { ...data, layout: "d" } }, { background: "https://video.local/k.png", slug: "curio-h01-v2" });
  assert.match(curio, /<div class="thumb-subject layout-d tone-[a-z]+ from-shot">/);
  assert.match(curio, /<div class="thumb column layout-d tone-[a-z]+"><div class="tag">/, "the pill stays in the markup; the theme hides it");
  const story = thumbnailHtml({ template: "thumb", data: { ...data, brand: "Crocs" } }, { slug: "story-everyday-crocs-c01" });
  assert.match(story, /layout-d/);
  assert.match(story, /class="marque fit"/);
  const other = thumbnailHtml({ template: "thumb", data }, { slug: "ai-term-token" });
  assert.doesNotMatch(other, /layout-d/);
  assert.match(thumbnailHtml({ template: "thumb", data: { ...data, layout: "d" } }, { slug: "ai-term-token" }), /layout-d/);
  assert.match(thumbnailHtml({ template: "thumb", data: { ...data, layout: "a" } }, { slug: "curio-h01-v2" }), /layout-a/, "a named layout wins");
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { ...data, layout: "d" } }), []);
  assert.ok(thumbnailProblems({ template: "thumb", data: { ...data, layout: "z" } }).some((problem) => /layout must be one of a, b, c, d, e, f, ai/.test(problem)));
});

// The split layout (2026-11-08): the words on a panel of their own, the picture beside them, and
// only where a video names it, so no thumbnail already drawn moves.
test("the split thumbnail layout keeps the words off the picture, is the curio default and otherwise chosen by name", () => {
  const data = { headline: "鋼琴廠\n**造機車**", tag: "品牌檔案", sub: "分出去的營收 5 倍多", shot: "x" };
  assert.equal(THUMB_SPLIT_LAYOUT, "e");
  assert.ok(!THUMB_LAYOUTS.includes(THUMB_SPLIT_LAYOUT), "not in the rotation");
  const split = thumbnailHtml({ template: "thumb", data: { ...data, layout: "e", focus: 30 } }, { background: "https://video.local/k.png", slug: "curio-b01" });
  assert.match(split, /<div class="thumb-subject layout-e tone-[a-z]+ from-shot" style="--focus:30%">/);
  assert.match(split, /<div class="thumb column layout-e tone-[a-z]+">/);
  assert.match(split, /\.thumb\.column\.layout-e\{right:47%/, "the panel ends where the picture starts");
  assert.match(split, /\.thumb-subject\.layout-e\{width:47%/);
  assert.match(split, /<h1 class="fit[ "]/, "a long translated headline shrinks inside the panel");
  const centred = thumbnailHtml({ template: "thumb", data: { ...data, layout: "e" } }, { background: "https://video.local/k.png", slug: "curio-b01" });
  assert.match(centred, new RegExp(`style="--focus:${THUMB_FOCUS_DEFAULT}%"`));
  // Since 2026-11-10 a curio slug without a layout takes e (focus at the default); a story slug
  // keeps d, and only layout e carries the focus.
  const curioDefault = thumbnailHtml({ template: "thumb", data }, { background: "https://video.local/k.png", slug: "curio-b01" });
  assert.match(curioDefault, /<div class="thumb-subject layout-e tone-[a-z]+ from-shot" style="--focus:50%">/);
  const bold = thumbnailHtml({ template: "thumb", data }, { background: "https://video.local/k.png", slug: "story-everyday-crocs-c01" });
  assert.match(bold, /layout-d/);
  assert.doesNotMatch(bold, /layout-e|--focus/);
  assert.doesNotMatch(thumbnailHtml({ template: "thumb", data }, { slug: "ai-term-token" }), /layout-e/, "other slugs only by name");
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { ...data, layout: "e", focus: 0 } }), []);
  assert.deepEqual(thumbnailProblems({ template: "thumb", data: { ...data, layout: "e", focus: 100 } }), []);
  // A line in a script without word spaces keeps the break the writer made, and shrinks instead.
  const ja = thumbnailHtml({ template: "thumb", data: { ...data, layout: "e", headline: "もう死んでた？\n**11年**" } }, { slug: "curio-b01", locale: "ja" });
  assert.match(ja, /<h1 class="fit keep-lines">/);
  assert.match(split, /<h1 class="fit keep-lines">/, "a Chinese headline too");
  const en = thumbnailHtml({ template: "thumb", data: { ...data, layout: "e", headline: "Already dead?\n**11 years**", sub: "Novel: right arm" } }, { slug: "curio-b01", locale: "en" });
  assert.match(en, /<h1 class="fit">/, "a Latin headline still wraps between words");
  assert.match(en, /<div class="sub fit">/);
  const th = thumbnailHtml({ template: "thumb", data: { ...data, layout: "e", headline: "ฆ่ามัน?\n**อ้างชื่อ**", sub: "ต้นฉบับบอกเองว่าไม่ใช่โนบุนางะ" } }, { slug: "curio-b01", locale: "th" });
  assert.match(th, /<div class="sub fit keep-lines">/);
  assert.match(th, /\.thumb\.column\.layout-e \.keep-lines\{white-space:nowrap\}/);
  assert.doesNotMatch(bold, /keep-lines/, "only the split layout keeps lines");
  for (const focus of [-1, 101, 12.5, "30"]) {
    assert.ok(thumbnailProblems({ template: "thumb", data: { ...data, layout: "e", focus } }).some((problem) => /focus must be a whole number from 0/.test(problem)), String(focus));
  }
});

test("a paper video not yet on YouTube is drawn and cut again when the text fitting changes; others are left alone", () => {
  const paper = { theme: "paper", youtube: { video_id: null } };
  assert.equal(fitStale(paper, { visual_hash: "x" }), true, "frames from before the fit version carry none");
  assert.equal(fitStale(paper, { fit_version: FIT_VERSION - 1 }), true);
  assert.equal(fitStale(paper, { fit_version: FIT_VERSION }), false);
  assert.equal(fitStale({ ...paper, youtube: { video_id: "abc123def45" } }, {}), false, "a video on YouTube is not drawn again");
  assert.equal(fitStale({ youtube: { video_id: null } }, {}), false, "the dark theme keeps its frames");
});

test("the AI look: the picture over the frame, the series' name and colour from the table, a brief's date, one headline line", async () => {
  const { AI_THUMB_SERIES, aiThumbSeries, briefDate, thumbnailHtml: draw, thumbnailProblems: problems } = await import("./templates.mjs");
  assert.equal(aiThumbSeries({ slug: "daily-ai-20261028", category: "ai-news" }), "brief");
  assert.equal(aiThumbSeries({ slug: "gemini-argon", category: "ai-news" }), "news");
  assert.equal(aiThumbSeries({ slug: "ai-term-embedding", category: "ai-terms" }), "terms");
  assert.equal(aiThumbSeries({ slug: "claude-code-hooks-hands-on", category: "tutorial" }), "tutorial");
  assert.equal(aiThumbSeries({ slug: "curio-h01", category: "explainer" }), null);
  assert.equal(briefDate("daily-ai-20261101"), "11/1");
  assert.equal(briefDate("daily-ai-20261028", "es"), "28/10");
  assert.equal(briefDate("gemini-argon"), null);
  for (const own of Object.values(AI_THUMB_SERIES)) {
    assert.deepEqual(Object.keys(own.label).sort(), ["en", "es", "id", "ja", "ko", "pt", "th", "vi", "zh-TW"], "every thumbnail language");
  }

  const thumb = { template: "thumb", data: { layout: "ai", headline: "Google 最強**先不給你**", sub: "最強的 Carbon，先給一部分網路防禦人員", tag: "不會出現" } };
  const brief = draw(thumb, { background: "https://video.local/repo/docs/videos/daily-ai-20261028/brief.jpg", subject: "asset", slug: "daily-ai-20261028", aiSeries: "brief" });
  assert.match(brief, /<div class="ai-label"><b>Tech Signal 科技訊號<\/b><i>｜<\/i>10\/28<\/div>/, "the name and the date, never the model's tag");
  assert.match(brief, /--ai-accent:#ff8a1f/);
  assert.match(brief, /<h1 class="ai-h fit">Google 最強<em>先不給你<\/em><\/h1>/);
  assert.match(brief, /<div class="ai-sub fit">最強的 Carbon/);
  assert.match(brief, /<div class="ai-pic from-picture"><img src="https:\/\/video\.local\/repo\/docs\/videos\/daily-ai-20261028\/brief\.jpg"/);
  assert.doesNotMatch(brief, /不會出現|MOKAAIR/);

  const es = draw(thumb, { slug: "daily-ai-20261028", aiSeries: "brief", locale: "es" });
  assert.match(es, /<b>Tech Signal<\/b><i>｜<\/i>28\/10/);
  assert.match(es, /<div class="ai-pic from-picture"><\/div>/, "no picture: the dark ground");

  const tutorial = draw({ template: "thumb", data: { layout: "ai", headline: "Hooks **收工前跑測試**", tag: "Claude Code" } }, { background: "https://video.local/work/captures/a.png", subject: "capture", slug: "claude-code-hooks-hands-on", aiSeries: "tutorial" });
  assert.match(tutorial, /<b>實作教學<\/b><i>｜<\/i>Claude Code/, "the episode's tag after the series' name");
  assert.match(tutorial, /--ai-accent:#3ddc97/);
  assert.match(tutorial, /from-capture/, "a page capture is shown from its top left");
  assert.match(tutorial, /class="ai-h fit alone"/, "no sub line: the headline sits lower");
  assert.match(draw({ template: "thumb", data: { layout: "ai", headline: "x" } }, { slug: "ai-term-embedding", aiSeries: "terms" }), /--ai-accent:#ffc53d/);

  assert.deepEqual(problems({ template: "thumb", data: { layout: "ai", headline: "Gemini 4 **你找不到**" } }), []);
  assert.deepEqual(problems({ template: "thumb", data: { layout: "ai", headline: "Gemini 4\n**你找不到**" } }), ["thumbnail.data.headline takes one line in the AI look: the subject, then the **hook**; remove the line break"]);
  // Another layout draws exactly as before.
  assert.doesNotMatch(draw({ template: "thumb", data: { headline: "x", layout: "a" } }, { slug: "daily-ai-20261028", aiSeries: "brief" }), /ai-label/);
});

test("the Heimao full-bleed explainer layouts ('heimao' and 'heimao-left') work on both Curio and So That's Why without stamp, pill or bottom scrim", async () => {
  const { THUMB_HEIMAO_LAYOUT, THUMB_HEIMAO_LEFT_LAYOUT, thumbnailHtml: draw, thumbnailProblems: problems } = await import("./templates.mjs");
  assert.equal(THUMB_HEIMAO_LAYOUT, "heimao");
  assert.equal(THUMB_HEIMAO_LEFT_LAYOUT, "heimao-left");

  const stw = draw(
    { template: "thumb", data: { layout: "heimao", headline: "方框吹出圓泡泡？", sub: "透明的水卻有彩虹顏色", tag: "科學", pillar: "science", shot: "bubble" } },
    { background: "https://video.local/work/keyframes/bubble.png", series: "sothatswhy", slug: "sothatswhy-p06-bubble-film" },
  );
  assert.match(stw, /<div class="heimao-pic from-picture"><img src="https:\/\/video\.local\/work\/keyframes\/bubble\.png" alt=""><\/div>/);
  assert.match(stw, /<div class="heimao-text"><h1 class="heimao-h fit">方框吹出圓泡泡？<\/h1><div class="heimao-sub fit">透明的水卻有彩虹顏色<\/div><\/div>/);
  assert.match(stw, /-webkit-text-stroke:22px #000/);
  assert.match(stw, /-webkit-text-stroke:15px #000/);
  assert.doesNotMatch(stw, /!important/, "no !important on font-size so fitText shrinks long foreign headlines");
  assert.doesNotMatch(stw, /原來如此事務所|MOKAAIR|thumb-stamp|thumb-scrim|科學/);

  const curioLeft = draw(
    { template: "thumb", data: { layout: "heimao-left", headline: "哈里森為何**被刁難？**", sub: "誤差只有門檻三分之一", shot: "h4" } },
    { background: "https://video.local/work/keyframes/h4.png", slug: "curio-s23-v2" },
  );
  assert.match(curioLeft, /<div class="heimao-text heimao-left"><h1 class="heimao-h fit">哈里森為何<em>被刁難？<\/em><\/h1>/);
  assert.match(curioLeft, /\.heimao-h em\{color:#ffe600;font-style:normal;white-space:nowrap\}/);

  assert.deepEqual(problems({ template: "thumb", data: { layout: "heimao", headline: "鉛筆跟鑽石都是碳？", sub: "為何一個一畫就斷、一個切玻璃" } }, { series: "sothatswhy" }), []);
  assert.deepEqual(problems({ template: "thumb", data: { layout: "heimao-left", headline: "杜比憑什麼躺著賺？", sub: "93%營收都是授權費" } }), []);
  assert.deepEqual(problems({ template: "thumb", data: { layout: "heimao", headline: "兩行\n標題" } }, { series: "sothatswhy" }), ["thumbnail.data.headline takes one top line in the heimao look (put the second line in data.sub); remove the line break"]);
  assert.deepEqual(problems({ template: "thumb", data: { layout: "heimao", headline: "方框吹出圓泡泡？", subject: "right" } }, { series: "sothatswhy" }), ["thumbnail.data.subject cannot narrow a full-bleed heimao thumbnail; remove subject"]);
});

test("the Impact split-vignette explainer layouts ('impact-right' and 'impact-left') work on both Curio and So That's Why across scripts", async () => {
  const { THUMB_IMPACT_RIGHT_LAYOUT, THUMB_IMPACT_LEFT_LAYOUT, thumbnailHtml: draw, thumbnailProblems: problems } = await import("./templates.mjs");
  assert.equal(THUMB_IMPACT_RIGHT_LAYOUT, "impact-right");
  assert.equal(THUMB_IMPACT_LEFT_LAYOUT, "impact-left");

  const curioRight = draw(
    { template: "thumb", data: { layout: "impact-right", headline: "免費送吐司", sub: "竟賺18%！", shot: "toast" } },
    { background: "https://video.local/work/keyframes/toast.png", slug: "curio-w31-komeda" },
  );
  assert.match(curioRight, /<div class="impact-pic from-picture"><img src="https:\/\/video\.local\/work\/keyframes\/toast\.png" alt=""><\/div>/);
  assert.match(curioRight, /<div class="impact-scrim"><\/div><div class="impact-text"><h1 class="impact-h fit keep-lines">免費送吐司<\/h1><div class="impact-pill"><div class="impact-sub fit keep-lines">竟賺18%！<\/div><\/div><\/div>/);
  assert.match(curioRight, /-webkit-text-stroke:18px #000/);
  assert.match(curioRight, /background:linear-gradient\(180deg,#f02436 0%,#c81020 100%\)/);
  assert.doesNotMatch(curioRight, /原來如此事務所|MOKAAIR|thumb-stamp|thumb-scrim/);

  const enRight = draw(
    { template: "thumb", data: { layout: "impact-right", headline: "FREE TOAST", sub: "18% PROFIT?!" } },
    { background: "https://video.local/work/keyframes/toast.png", locale: "en", series: "sothatswhy" },
  );
  assert.match(enRight, /<h1 class="impact-h fit">FREE TOAST<\/h1><div class="impact-pill"><div class="impact-sub fit">18% PROFIT\?!<\/div><\/div>/, "Latin text wraps naturally without keep-lines");

  const stwLeft = draw(
    { template: "thumb", data: { layout: "impact-left", headline: "賣破2億把", sub: "為何慘賠？" } },
    { background: "https://video.local/work/keyframes/moka.png", series: "sothatswhy" },
  );
  assert.match(stwLeft, /<div class="impact-scrim impact-left"><\/div><div class="impact-text impact-left">/);

  assert.deepEqual(problems({ template: "thumb", data: { layout: "impact-right", headline: "免費送吐司", sub: "竟賺18%！" } }, { series: "sothatswhy" }), []);
  assert.deepEqual(problems({ template: "thumb", data: { layout: "impact-right", headline: "FREE TOAST\nEVERY CUP", sub: "18% PROFIT?!" } }), []);
  assert.deepEqual(problems({ template: "thumb", data: { layout: "impact-right", headline: "一\n二\n三" } }), ["thumbnail.data.headline takes at most 2 lines in the impact look; shorten it"]);
  assert.deepEqual(problems({ template: "thumb", data: { layout: "impact-right", headline: "免費送吐司", subject: "right" } }, { series: "sothatswhy" }), ["thumbnail.data.subject cannot narrow a full-bleed impact thumbnail; remove subject"]);
});
