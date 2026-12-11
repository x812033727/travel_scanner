import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { fixture, tempDir } from "../core/fixtures/load.mjs";
import { ARTIFACTS } from "../core/state.mjs";
import { thumbnailSourceHash } from "../core/translations.mjs";
import { THUMBNAIL_MAX_BYTES } from "../render/cli.mjs";
import { thumbnailItem } from "./cli.mjs";
import { THEME_FILE } from "../render/plan.mjs";
import { thumbnailHtml, THUMB_HEADLINE_MAX } from "../templates/templates.mjs";
import { jpegBytes, pngBytes } from "./test-images.mjs";
import { atPhoneWidth, CHANNEL_RULES_LOCALE, HEADLINE, HEADLINE_SERIES, headlineLayout, headlineRule, headlineSizeEstimate, headlineSplitWords, headlineTokens, imageSize, MAX_BYTES, MIN_HEADLINE_PX_AT_PHONE, PHONE_WIDTH, thumbnailChecks, TITLE_HEAD_CHARS, titleOverlap } from "./thumbnail.mjs";

test("width and height are read from JPEG and PNG headers, and nothing else is an image", () => {
  assert.deepEqual(imageSize(jpegBytes(1280, 720)), { format: "jpeg", width: 1280, height: 720 });
  // A progressive JPEG (SOF2) after a fill byte and a restart-interval marker.
  const progressive = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xdd, 0x00, 0x04, 0x00, 0x10, 0xff, 0xc2, 0x00, 0x0b, 0x08]), Buffer.from([0x02, 0xd0, 0x05, 0x00, 1, 1, 0x11, 0])]);
  assert.deepEqual(imageSize(progressive), { format: "jpeg", width: 1280, height: 720 });
  assert.deepEqual(imageSize(pngBytes(1280, 720)), { format: "png", width: 1280, height: 720 });
  assert.equal(imageSize(Buffer.from("GIF89a")), null);
  assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), null, "a JPEG with no frame has no size");
  assert.equal(imageSize(Buffer.alloc(0)), null);
});

test("the headline estimate follows the renderer's shrink in the channel's column: six characters keep the theme's size, more shrink to two lines", () => {
  assert.equal(headlineSizeEstimate("驗證碼\n別給"), HEADLINE.fontSize);
  assert.equal(headlineSizeEstimate("**不一定**最好用"), HEADLINE.fontSize, "three glyphs a line, two lines");
  assert.equal(headlineSizeEstimate("它會**闖進去**"), HEADLINE.fontSize, "an emphasised run of three fits a line");
  assert.equal(atPhoneWidth(HEADLINE.fontSize), 34);
  // Nine glyphs are three lines at 136 px; the column takes two, so the size settles where two fit.
  const nine = "第一名不一定最好用";
  const size = headlineSizeEstimate(nine);
  assert.ok(size < HEADLINE.fontSize && size >= HEADLINE.fontSize * HEADLINE.minScale, `${size}`);
  // At that size a third line fits the box whole (since 2026-10-31 the renderer no longer lets a
  // clipped foot through); the six-character rule is what keeps a headline to two lines, not the box.
  assert.equal(headlineLayout(headlineTokens(nine), size).lines, 3);
  assert.ok(atPhoneWidth(size) >= MIN_HEADLINE_PX_AT_PHONE, "nine characters would still read on a phone");
  // Twenty characters need more lines than the floor allows two of.
  assert.ok(atPhoneWidth(headlineSizeEstimate("字".repeat(20))) < MIN_HEADLINE_PX_AT_PHONE);
  // A Latin word never breaks inside; one wider than the box forces the shrink.
  const layout = headlineLayout(headlineTokens("Supercalifragilistic 很長"), 136);
  assert.equal(layout.tooWide, true);
  assert.equal(headlineTokens("AI 模型").length, 4, "a word, a space, two glyphs");
  assert.deepEqual(headlineTokens("NT$270\n一年").map((token) => token?.text ?? null), ["NT$270", null, "一", "年"], "a price is one run: no line ever starts at its digits");
  assert.deepEqual(headlineTokens("1,000 元").map((token) => token?.text).slice(0, 2), ["1,000", " "]);
  assert.ok(headlineSizeEstimate("字".repeat(400)) >= HEADLINE.fontSize * HEADLINE.minScale, "never below the renderer's floor");
  // A series keeps the full-width column: ten glyphs a line on two lines at the theme's size.
  assert.equal(HEADLINE_SERIES.fontSize, 150, "the series' bright look sets its headline larger than the channel's");
  assert.equal(headlineSizeEstimate("冰為什麼\n會**浮**？", HEADLINE_SERIES), HEADLINE_SERIES.fontSize);
  assert.equal(headlineSizeEstimate("一二三四五\n六七八九", HEADLINE_SERIES), HEADLINE_SERIES.fontSize, "five a line, the series' own rule");
  assert.ok(headlineSizeEstimate("一二三四五六\n七八九十") < HEADLINE.fontSize, "the channel's column cannot");
  assert.equal(headlineRule("sothatswhy"), HEADLINE_SERIES);
  assert.equal(headlineRule(null), HEADLINE);
  assert.equal(headlineRule("nosuch"), HEADLINE);
});

test("the layout says where each line starts, and whether the writer chose the break", () => {
  const { breaks } = headlineLayout(headlineTokens("Gem\n11月停用"), 136);
  assert.deepEqual(breaks, [{ at: 4, chosen: true }, { at: 7, chosen: false }], "after 'Gem ' the writer's line; 停用 wraps on its own at 136 px");
  assert.deepEqual(headlineLayout(headlineTokens("驗證碼\n別給"), 136).breaks, [{ at: 3, chosen: true }], "a break between CJK glyphs takes no character");
  assert.deepEqual(headlineLayout(headlineTokens("短"), 136).breaks, []);
});

test("a line break inside a word is found with Intl.Segmenter, whether the browser wraps there or the writer broke there", () => {
  assert.deepEqual(headlineSplitWords("驗證碼\n別給"), []);
  assert.deepEqual(headlineSplitWords("台灣\n能領嗎"), []);
  assert.deepEqual(headlineSplitWords("一半的攻\n擊"), [{ word: "攻擊", chosen: true }], "the first batch's 「一半的攻／擊」");
  assert.deepEqual(headlineSplitWords("建議日不是生效日"), [{ word: "不是", chosen: false }], "the browser's wrap splits 不是");
  assert.deepEqual(headlineSplitWords("Gem\n11月停用"), [], "a chosen break between a word and a number is not inside either");
  assert.deepEqual(headlineSplitWords("Can it cost\n**16x more?**"), [], "Latin words never break inside");
});

test("the headline and the title's first ten characters: their longest shared run, as a share of the headline", () => {
  assert.deepEqual(titleOverlap("ChatGPT 開始有廣告了", "ChatGPT 有廣告了 免費版 Go Plus 該升級嗎"), { shared: "ChatGPT", ratio: 7 / 13 });
  assert.deepEqual(titleOverlap("免費一年你\n符合資格嗎", "免費一年，你符合資格嗎？Gemini 學生方案"), { shared: "免費一年你符合資格嗎", ratio: 1 }, "punctuation and breaks aside, the title again");
  assert.deepEqual(titleOverlap("第一名**不一定**最好用", "AI 模型怎麼挑"), { shared: "", ratio: 0 });
  assert.equal(titleOverlap("它**闖進去**了", "OpenAI 的 AI 代理闖進一個政府入口網站").shared, "", "only the title's first ten characters count, and 闖進 is past them");
  assert.deepEqual(titleOverlap("它**闖進去**了", "AI 代理闖進政府網站"), { shared: "闖進", ratio: 0.4 });
  assert.equal(TITLE_HEAD_CHARS, 10);
});

test("the numbers the estimate rests on are the theme's and the renderer's", () => {
  const theme = readFileSync(THEME_FILE, "utf8");
  const h1 = /\.thumb h1 \{([^}]*)\}/.exec(theme)[1];
  assert.match(h1, new RegExp(`font-size: ${HEADLINE.fontSize}px`));
  assert.match(h1, new RegExp(`line-height: ${HEADLINE.lineHeight}\\b`));
  assert.match(h1, /max-height: 460px/, "the theme's own box, which the series no longer uses");
  // The series' box is its own CSS since the 2026-11-11 bright look: two lines above the stamp.
  const series = thumbnailHtml({ template: "thumb", data: { headline: "x" } }, { series: "sothatswhy" });
  assert.match(series, new RegExp(`\\.thumb\\.series h1\\{max-height:${HEADLINE_SERIES.maxHeight}px\\}`));
  assert.match(series, new RegExp(`\\.thumb h1\\{color:#1f2a44;font-size:${HEADLINE_SERIES.fontSize}px;line-height:${HEADLINE_SERIES.lineHeight};`));
  assert.match(theme, /\.thumb \{ position: absolute; inset: 0; padding: 64px 72px;/);
  assert.match(theme, /\.thumb\.series \{ padding-right: 340px; \}/);
  assert.equal(HEADLINE_SERIES.width, 1280 - 72 - 340);
  assert.match(theme, /\.thumb\.column \{ right: 60%; padding: 56px 24px 56px 56px;/);
  assert.match(theme, new RegExp(`\\.thumb\\.column h1 \\{ max-height: ${HEADLINE.maxHeight}px;`));
  assert.equal(HEADLINE.width, 1280 * 0.4 - 56 - 24);
  assert.doesNotMatch(theme, /thumb-art/, "the ring and the dot are gone");
  const renderer = readFileSync(new URL("../render/browser.mjs", import.meta.url), "utf8");
  assert.match(renderer, /size > start \* 0\.6/);
  assert.match(renderer, /size -= 2;/);
  assert.match(renderer, /\(1\.45 \* size - line\) \/ 2/);
  assert.match(renderer, /> size \* 0\.04/);
  assert.doesNotMatch(renderer, /closest\("\.thumb"\)\) return/, "a thumbnail is held to the slides' measure");
  assert.equal(HEADLINE.tolerance, Number(((1.45 - HEADLINE.lineHeight) / 2 + 0.04).toFixed(3)));
  assert.deepEqual([HEADLINE.minScale, HEADLINE.step], [0.6, 2]);
  assert.equal(MAX_BYTES, THUMBNAIL_MAX_BYTES);
  assert.equal(PHONE_WIDTH, 320);
});

test("the thumbnail item checks the size, the bytes and the headline's height on a phone", () => {
  const good = thumbnailChecks({ bytes: jpegBytes(1280, 720, 2000), headline: "驗證碼\n別給" });
  assert.deepEqual(good, { ok: true, detail: "1280x720 JPEG, 2 KB; the headline is about 34 px tall at 320 px wide", warnings: [] });
  const wrong = thumbnailChecks({ bytes: pngBytes(1920, 1080), headline: "字".repeat(40) });
  assert.equal(wrong.ok, false);
  assert.match(wrong.detail, /1920x1080; YouTube wants 1280x720/);
  assert.match(wrong.detail, /the headline shrinks to about \d+ px at 320 px wide; at least 24 px/);
  const heavy = thumbnailChecks({ bytes: jpegBytes(1280, 720, MAX_BYTES), headline: "短" });
  assert.match(heavy.detail, /bytes; YouTube's limit is 2 MB/);
  assert.match(thumbnailChecks({ bytes: Buffer.from("not an image"), headline: "短" }).detail, /not a JPEG or PNG/);
  assert.equal(thumbnailChecks({ bytes: jpegBytes(1280, 720), headline: undefined }).ok, true);
});

test("the thumbnail item holds the channel's headline to six characters, two Latin words and whole words on each line", () => {
  const bytes = jpegBytes(1280, 720, 2000);
  const check = (headline, extra = {}) => thumbnailChecks({ bytes, headline, ...extra });
  assert.equal(THUMB_HEADLINE_MAX, 6);
  const long = check("第一名不一定最好用");
  assert.equal(long.ok, false);
  assert.match(long.detail, /^the headline counts 9 characters \(a Latin word or a number counts one\); at most 6 read at a glance/);
  assert.equal(check("會回答 ≠ 有完成").ok, true, "six glyphs and a symbol");
  assert.equal(check("$50 vs **$20**").ok, false, "three Latin words");
  assert.match(check("$50 vs **$20**").detail, /3 Latin words or numbers \(\$50, vs, \$20\); at most 2/);
  assert.equal(check("**128 GB**\n裝得下嗎").ok, true, "two numbers and four glyphs");
  assert.equal(check("**NT$270**\n一年").ok, true, "a price is one number");
  assert.equal(check("**1,000** 元\n差在哪").ok, true, "a thousands separator does not split the number");
  const split = check("一半的攻\n擊");
  assert.equal(split.ok, false);
  assert.equal(split.detail, "a line break falls inside the word 「攻擊」; put \\n where a word ends");
  assert.equal(check("一半的\n攻擊").ok, true);
  // A series' thumbnail keeps its own length rule (templates.mjs THUMB_SERIES) and its wider column.
  assert.equal(check("冰為什麼\n會**浮**？", { series: "sothatswhy" }).ok, true);
  assert.equal(check("一二三四五六\n七八九十", { series: "sothatswhy" }).ok, true, "ten glyphs: the series' own length");
  assert.equal(check("一二三四五六\n七八九十").ok, false, "the channel's six");
});

test("a locale's own thumbnail keeps the size, bytes, height and title checks, not the channel's zh-TW word rules", () => {
  const bytes = jpegBytes(1280, 720, 2000);
  assert.equal(CHANNEL_RULES_LOCALE, "zh-TW");
  for (const [headline, locale] of [["Not always the best", "en"], ["最高とは限らない", "ja"], ["항상 최고는 아니다", "ko"]]) {
    const own = thumbnailChecks({ bytes, headline, locale });
    assert.deepEqual([own.ok, own.warnings], [true, []], `${locale}: ${own.detail}`);
    assert.match(own.detail, /^1280x720 JPEG, 2 KB; the headline is about \d+ px tall at 320 px wide$/);
  }
  assert.equal(thumbnailChecks({ bytes, headline: "Not always the best", locale: "zh-TW" }).ok, false, "the video's own language keeps the rules");
  assert.equal(thumbnailChecks({ bytes, headline: "Not always the best" }).ok, false);
  assert.match(thumbnailChecks({ bytes, headline: "字".repeat(40), locale: "ja" }).detail, /shrinks to about \d+ px/, "a headline too long to read still fails");
  assert.match(thumbnailChecks({ bytes: pngBytes(1920, 1080), headline: "Short", locale: "en" }).detail, /YouTube wants 1280x720/);
  assert.equal(thumbnailChecks({ bytes, headline: "Not the best", title: "Not the best model for you", locale: "en" }).warnings.length, 1, "the title check is a language's own");
});

test("a headline that says the title's first ten characters again warns, and only when the title is given", () => {
  const bytes = jpegBytes(1280, 720, 2000);
  const repeat = thumbnailChecks({ bytes, headline: "ChatGPT\n有廣告", title: "ChatGPT 有廣告了 免費版 Go Plus 該升級嗎" });
  assert.equal(repeat.ok, true, "a warning, not a fail");
  assert.deepEqual(repeat.warnings, ["the headline repeats the title: 「ChatGPT有廣告」 is in the title's first 10 characters; say what the title does not"]);
  assert.deepEqual(thumbnailChecks({ bytes, headline: "付錢也有廣告？", title: "ChatGPT 有廣告了 免費版 Go Plus 該升級嗎" }).warnings, []);
  assert.deepEqual(thumbnailChecks({ bytes, headline: "ChatGPT\n有廣告" }).warnings, [], "no title, no comparison");
  assert.deepEqual(thumbnailChecks({ bytes, headline: "ChatGPT\n有廣告", title: "  " }).warnings, []);
});

test("a curio thumbnail names the famous person, then the reversal, and its sub adds a fact the title does not say (review 2026-11-03)", () => {
  const bytes = jpegBytes(1280, 720, 2000);
  const title = "周瑜根本不是被氣死的？赤壁之後他還活了兩年｜奇聞檔案局";
  const good = thumbnailChecks({ bytes, headline: "周瑜\n**早死了？**", sub: "史書只寫『巴丘病卒』", title, curio: true });
  assert.equal(good.ok, true, good.detail);
  assert.deepEqual(good.warnings, []);
  const riddle = thumbnailChecks({ bytes, headline: "史書裡\n沒有他", title, curio: true });
  assert.equal(riddle.ok, true, "a warning, not a fail");
  assert.match(riddle.warnings.join(), /a curio headline is two lines: the famous name, then the \*\*reversal\*\*/);
  assert.match(thumbnailChecks({ bytes, headline: "**誰先上門？**", curio: true }).warnings.join(), /two lines/);
  assert.deepEqual(thumbnailChecks({ bytes, headline: "史書裡\n沒有他" }).warnings, [], "only a curio episode is held to the shape");
  assert.deepEqual(thumbnailChecks({ bytes, headline: "史書裡\n沒有他", curio: true, locale: "en" }).warnings, [], "a language's own thumbnail is not");
  assert.deepEqual(thumbnailChecks({ bytes, headline: "杜比憑什麼躺著賺？", layout: "heimao", curio: true }).warnings, [], "the heimao look takes one line");
  assert.match(thumbnailChecks({ bytes, headline: "杜比的專利", layout: "heimao-left", curio: true }).warnings.join(), /one question/);
  const repeat = thumbnailChecks({ bytes, headline: "周瑜\n**早死了？**", sub: "他還活了兩年", title, curio: true });
  assert.deepEqual(repeat.warnings, ["the sub repeats the title: 「他還活了兩年」 is in it; give a fact neither the headline nor the title says (a number, a year, the object)"]);
});

test("the thumbnail item checks each language's own thumbnail too, and what is wrong with one only warns", () => {
  const doc = fixture();
  doc.thumbnail.data.headline = "**不一定**最好用";
  const workdir = tempDir("video-qa-thumbs-");
  mkdirSync(path.join(workdir, "frames"));
  mkdirSync(path.join(workdir, "thumbnails"));
  writeFileSync(path.join(workdir, "thumbnail.jpg"), jpegBytes(1280, 720, 2000));
  const merged = (headline) => ({ thumbnail: { tag: "Picking a model", headline }, source_hashes: { thumbnail: thumbnailSourceHash(doc) } });
  const translations = { en: merged("**Not** always the best"), ja: merged("一位".repeat(40)) };
  writeFileSync(path.join(workdir, "thumbnails", "en.jpg"), jpegBytes(1280, 720, 2000));
  writeFileSync(path.join(workdir, "thumbnails", "ja.jpg"), jpegBytes(1280, 720, 2000));
  const drawn = { en: { file: "thumbnails/en.jpg", hash: "x" }, ja: { file: "thumbnails/ja.jpg", hash: "y" }, ko: { file: "thumbnails/ko.jpg", hash: "z" } };
  writeFileSync(path.join(workdir, ARTIFACTS.frames), JSON.stringify({ thumbnail: "thumbnail.jpg", thumbnail_locales: drawn }));
  const result = thumbnailItem(doc, workdir, translations);
  assert.equal(result.ok, true, "the video's own thumbnail decides the item");
  assert.match(result.detail, /; language thumbnails checked: en, ja$/);
  assert.equal(result.warnings.length, 2, `an English headline of four words is not held to two: ${result.warnings.join(" | ")}`);
  assert.match(result.warnings[0], /^ja thumbnail \(thumbnails\/ja\.jpg\): the headline shrinks to about \d+ px/);
  assert.match(result.warnings[1], /^ko thumbnail: thumbnails\/ko\.jpg is missing; run render$/);
  // A render from before localized thumbnails: the item reads as it always did.
  writeFileSync(path.join(workdir, ARTIFACTS.frames), JSON.stringify({ thumbnail: "thumbnail.jpg" }));
  const plain = thumbnailItem(doc, workdir, translations);
  assert.deepEqual([plain.ok, plain.warnings], [true, undefined], "no warnings key, as before");
  assert.match(plain.detail, /^1280x720 JPEG, 2 KB; the headline is about \d+ px tall at 320 px wide$/);
});

test("a compilation's headline is its series' name by design, so the title-repeat warning is not asked of it", () => {
  const doc = fixture();
  doc.thumbnail.data.headline = "仙門風雲\n全集";
  doc.youtube.title = "仙門風雲 全集：第一部完整版";
  const workdir = tempDir("video-qa-thumb-compilation-");
  writeFileSync(path.join(workdir, "thumbnail.jpg"), jpegBytes(1280, 720, 2000));
  const episode = thumbnailItem(doc, workdir);
  assert.equal(episode.ok, true);
  assert.equal(episode.warnings.length, 1, "an episode's headline that is the title again warns");
  assert.match(episode.warnings[0], /repeats the title/);
  doc.compilation = { series: "xianmen", part: 1 };
  assert.equal(thumbnailItem(doc, workdir).warnings, undefined, "no warnings key: nothing to warn about");
});

test("the AI look holds the headline to one line across the frame, read on a phone, not to six characters", async () => {
  const { HEADLINE_AI } = await import("./thumbnail.mjs");
  assert.equal(headlineRule(null, "ai"), HEADLINE_AI);
  assert.equal(headlineRule("sothatswhy", "ai"), HEADLINE_SERIES, "a series keeps its own");
  assert.equal(HEADLINE_AI.width, 1280 - 44 - 40);
  // Nine CJK characters and a Latin word fit at a size a phone reads; the channel's six-character rule does not apply.
  const fits = thumbnailChecks({ bytes: jpegBytes(1280, 720, 2000), headline: "Google 最強**先不給你**", layout: "ai" });
  assert.equal(fits.ok, true, fits.detail);
  assert.ok(headlineSizeEstimate("Google 最強**先不給你**", HEADLINE_AI) >= 112);
  // A headline too long for one line settles at the floor and fails the phone check.
  const long = thumbnailChecks({ bytes: jpegBytes(1280, 720, 2000), headline: "這是一個太長太長太長太長太長的**AI 縮圖大標題**", layout: "ai" });
  assert.equal(long.ok, false);
  assert.match(long.detail, /shrinks to about \d+ px at 320 px wide/);
  const broken = thumbnailChecks({ bytes: jpegBytes(1280, 720, 2000), headline: "Gemini 4\n**你找不到**", layout: "ai" });
  assert.match(broken.detail, /one line: the subject, then the \*\*hook\*\*/);
});

test("the Heimao layouts ('heimao' and 'heimao-left') hold both Curio and So That's Why headlines to one top line of up to 10 units", async () => {
  const { HEADLINE_HEIMAO, HEADLINE_HEIMAO_LEFT, HEIMAO_HEADLINE_MAX } = await import("./thumbnail.mjs");
  assert.equal(HEIMAO_HEADLINE_MAX, 10);
  assert.equal(headlineRule(null, "heimao"), HEADLINE_HEIMAO);
  assert.equal(headlineRule("sothatswhy", "heimao"), HEADLINE_HEIMAO, "heimao overrides series column rule");
  assert.equal(headlineRule(null, "heimao-left"), HEADLINE_HEIMAO_LEFT);
  assert.equal(headlineRule("sothatswhy", "heimao-left"), HEADLINE_HEIMAO_LEFT);

  const bytes = jpegBytes(1280, 720, 2000);
  const stw = thumbnailChecks({ bytes, headline: "鉛筆跟鑽石都是碳？", series: "sothatswhy", layout: "heimao" });
  assert.equal(stw.ok, true, stw.detail);
  const curio = thumbnailChecks({ bytes, headline: "杜比憑什麼躺著賺？", layout: "heimao-left" });
  assert.equal(curio.ok, true, curio.detail);
  const en = thumbnailChecks({ bytes, headline: "Square Wand, Round?", series: "sothatswhy", locale: "en", layout: "heimao" });
  assert.equal(en.ok, true, en.detail);
  const enTooLong = thumbnailChecks({ bytes, headline: "Why Does a Square Wand Blow a Round Bubble?", series: "sothatswhy", locale: "en", layout: "heimao" });
  assert.equal(enTooLong.ok, false);
  assert.match(enTooLong.detail, /shrinks to about \d+ px at 320 px wide/);

  const multi = thumbnailChecks({ bytes, headline: "方框吹出\n圓泡泡？", series: "sothatswhy", layout: "heimao" });
  assert.equal(multi.ok, false);
  assert.match(multi.detail, /one top line \(put the second line in sub\)/);

  const over = thumbnailChecks({ bytes, headline: "一二三四五六七八九十十一", layout: "heimao" });
  assert.equal(over.ok, false);
  assert.match(over.detail, /counts 12 characters.*at most 10 on one top line/);
});

test("the Impact layouts ('impact-right' and 'impact-left') hold both Curio and So That's Why headlines to up to 8 units on 1–2 lines", async () => {
  const { HEADLINE_IMPACT, IMPACT_HEADLINE_MAX } = await import("./thumbnail.mjs");
  assert.equal(IMPACT_HEADLINE_MAX, 8);
  assert.equal(headlineRule(null, "impact-right"), HEADLINE_IMPACT);
  assert.equal(headlineRule("sothatswhy", "impact-right"), HEADLINE_IMPACT, "impact overrides series column rule");
  assert.equal(headlineRule(null, "impact-left"), HEADLINE_IMPACT);
  assert.equal(headlineRule("sothatswhy", "impact-left"), HEADLINE_IMPACT);

  const bytes = jpegBytes(1280, 720, 2000);
  const zh = thumbnailChecks({ bytes, headline: "免費送吐司", layout: "impact-right" });
  assert.equal(zh.ok, true, zh.detail);
  const stw = thumbnailChecks({ bytes, headline: "賣破2億把", series: "sothatswhy", layout: "impact-left" });
  assert.equal(stw.ok, true, stw.detail);
  const en = thumbnailChecks({ bytes, headline: "FREE TOAST\nEVERY CUP", locale: "en", layout: "impact-right" });
  assert.equal(en.ok, true, en.detail);

  const threeLines = thumbnailChecks({ bytes, headline: "一\n二\n三", layout: "impact-right" });
  assert.equal(threeLines.ok, false);
  assert.match(threeLines.detail, /at most 2 headline lines/);

  const over = thumbnailChecks({ bytes, headline: "一二三四五六七八九", layout: "impact-right" });
  assert.equal(over.ok, false);
  assert.match(over.detail, /counts 9 characters.*at most 8 on the panel/);
});
