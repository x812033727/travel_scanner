import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { dramaBrief, dramaFixture, enFixture, explainerBrief, explainerFixture, fixture, fixtureBrief, fixtureLexicon, storyBrief, storyFixture, storySeries } from "./fixtures/load.mjs";
import { announcesList, billableEstimate, briefSections, checkBrief, episodeScriptProblems, HEDGE_AFTER_UNWRITTEN, HEDGE_FAMILY, lintVideo, OPENING_CHAPTER_SECONDS, OPENING_SECONDS, STORY_OPENING_CHAPTER_SECONDS, OUTRO_SENTENCES, productionShotProblems, SOURCING_FAMILY, SOURCING_MAX, stancePoints, stanceProblems, templateSimilarity, thumbnailHeadlineProblems } from "./lint.mjs";
import { captionsItem } from "../qa/checks.mjs";
import { estimateTimeline, FPS } from "./timeline.mjs";
import { eachLine, MIN_EPISODE_MINUTES, minEpisodeMinutes, textHash } from "./schema.mjs";
import { sourceHashes } from "./translations.mjs";

// The fixture videos run seconds; the eight-minute floor has tests of its own.
process.env.VIDEO_MIN_EPISODE_MINUTES ??= "0";

const context = (overrides = {}) => ({ lexicon: fixtureLexicon(), brief: fixtureBrief(), others: [], translations: {}, ...overrides });
const messages = (problems) => problems.map((problem) => problem.message).join("\n");

test("the minimal example lints clean", () => {
  const result = lintVideo(fixture(), context());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.summary.chapters.length, 3);
});

test("the production profile blocks stills, frozen tails and estimated or measured shots over eight seconds", () => {
  const doc = dramaFixture();
  const series = { production: { profile: { visual_tier: "clips" } } };
  for (const scene of doc.scenes) delete scene.data.fit;
  for (const scene of doc.scenes) for (const line of scene.lines) line.text = "走。";
  const short = estimateTimeline(doc);
  assert.deepEqual(productionShotProblems(doc, series, short), []);
  doc.scenes[1].data.visual = "still";
  doc.scenes[2].data.fit = "freeze";
  const changed = structuredClone(short);
  changed.scenes[0].end_frame = changed.scenes[0].start_frame + 241;
  const errors = productionShotProblems(doc, series, changed);
  assert.match(messages(errors), /animated clips, not stills/);
  assert.match(messages(errors), /does not allow freeze-frame padding/);
  assert.match(messages(errors), /8 seconds including pauses/);
  assert.deepEqual(productionShotProblems(doc, null, changed), [], "legacy dramas retain their existing fitting rules");
  const result = lintVideo(doc, context({ brief: dramaBrief(), series }));
  assert.match(messages(result.errors), /animated clips, not stills/);
  assert.match(messages(result.errors), /freeze-frame padding/);
  delete doc.scenes[1].data.visual;
  delete doc.scenes[2].data.fit;
  doc.scenes[0].lines[0].text = "風".repeat(40);
  assert.match(messages(lintVideo(doc, context({ brief: dramaBrief(), series })).errors), /8 seconds including pauses/);
});

test("schema errors stop lint before any other rule runs", () => {
  const doc = fixture();
  doc.scenes = [];
  const result = lintVideo(doc, context());
  assert.equal(result.summary, null);
  assert.deepEqual(result.errors.map((error) => error.path), ["scenes"]);
});

test("every Latin term must be in the pronunciation dictionary", () => {
  const doc = fixture();
  doc.scenes[0].lines[0].text = "Gemini 和 LLM 有什麼不一樣？";
  const { errors } = lintVideo(doc, context());
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /"Gemini" is not in docs\/videos\/lexicon\.json/);
});

test("a say written for an older text is an error that names the new hash", () => {
  const doc = fixture();
  doc.scenes[2].lines[1].text = "完整比較表在說明欄，下一支見。";
  const { errors } = lintVideo(doc, context());
  assert.match(messages(errors), new RegExp(textHash("完整比較表在說明欄，下一支見。")));
});

test("URLs and written language are errors; narrating the checking process is a warning", () => {
  const doc = fixture();
  doc.scenes[0].lines[0].text = "詳細請看 mokaair.com 上的資料。";
  doc.scenes[0].lines[1].text = "綜上所述，經查證這三個問題就夠了。";
  const result = lintVideo(doc, context());
  assert.match(messages(result.errors), /never read a URL aloud/);
  assert.match(messages(result.errors), /"綜上所述" is written language/);
  assert.match(messages(result.warnings), /"經查證" narrates the process/);
});

test("本文 is written language only when it is not part of 日本文", () => {
  const cases = [
    ["原廠說，日本文字的筆畫較密，原來的筆尖留下新的要求。", false],
    ["日本文化有不同的書寫傳統。", false],
    ["本文指出原因。", true],
    ["在本文我們會比較兩種設計。", true],
    ["日本文字的筆畫較密，本文指出筆尖為何要變細。", true],
  ];
  for (const [text, expected] of cases) {
    const doc = fixture();
    doc.scenes[0].lines[0].text = text;
    const found = lintVideo(doc, context()).errors.filter((problem) => problem.message.includes('"本文" is written language'));
    assert.equal(found.length, expected ? 1 : 0, text);
  }
});

test("long sentences and parentheses are warnings", () => {
  const doc = fixture();
  doc.scenes[1].lines[0].text = "第一個問題是你要它做什麼工作，因為寫程式、寫文章、整理資料、翻譯和陪你聊天需要的能力完全不一樣。";
  doc.scenes[1].lines[1].text = "第二個問題（也很重要）是你能等多久。";
  const { errors, warnings } = lintVideo(doc, context());
  assert.deepEqual(errors, []);
  assert.match(messages(warnings), /spoken units; split sentences/);
  assert.match(messages(warnings), /parentheses/);
});

test("the brief must state the owner's view and what the viewer can do afterwards", () => {
  assert.deepEqual(checkBrief(fixtureBrief()), []);
  assert.match(checkBrief(null)[0], /brief\.md is missing/);
  const placeholder = fixtureBrief().replace("排行榜只是起點；我自己是先看工作類型，再看等待時間和價格。", "（待填）<!-- 站主寫 -->");
  assert.deepEqual(checkBrief(placeholder), ['brief.md needs a non-empty "## 站主觀點" section']);
  assert.equal(Object.keys(briefSections("## A\nx\n## B\n")).join(","), "A,B");
});

test("with a channel stance, 站主觀點 opens by naming the stance points it applies", () => {
  const stance = "頻道立場\n1. 先把帳算清楚再花錢。\n2、官方原文優先。\n\n３．AI 的整理要點開來源核對。\n不是條目的一行";
  assert.deepEqual(stancePoints(stance), { 1: "先把帳算清楚再花錢。", 2: "官方原文優先。", 3: "AI 的整理要點開來源核對。" });
  assert.deepEqual(stancePoints(""), {});
  assert.deepEqual(stancePoints(null), {});
  const withLine = (line) => fixtureBrief().replace("排行榜只是起點；我自己是先看工作類型，再看等待時間和價格。", `${line}\n排行榜只是起點；我自己是先看工作類型。`);
  assert.deepEqual(stanceProblems(fixtureBrief(), ""), [], "a blank stance is not checked");
  assert.deepEqual(stanceProblems(fixtureBrief(), "no numbered points here"), [], "a stance without numbered points has nothing to apply");
  assert.deepEqual(stanceProblems(withLine("套用立場：1、3"), stance), []);
  assert.deepEqual(stanceProblems(withLine("套用立場: 2, ３"), stance), [], "an ASCII colon, commas and full-width digits read the same");
  assert.deepEqual(stanceProblems(withLine("\n套用立場：2"), stance), [], "a blank line before it is fine");
  assert.match(stanceProblems(fixtureBrief(), stance)[0], /^the first line of "## 站主觀點" must read 「套用立場：N、M」.*\(found 「排行榜只是起點/);
  assert.match(stanceProblems(withLine("套用立場：4"), stance)[0], /names point 4, but the stance has only 1, 2, 3/);
  assert.deepEqual(stanceProblems(withLine("套用立場：1、4、5"), stance).length, 2, "every unknown number is named");
  assert.match(stanceProblems(withLine("套用立場："), stance)[0], /names no stance point; the stance has 1, 2, 3/);
  assert.match(stanceProblems(withLine("套用立場：一"), stance)[0], /"一", which is not a point number/);
  assert.match(stanceProblems("# x\n## 觀眾\ny\n", stance)[0], /needs a "## 站主觀點" section/);
  assert.match(stanceProblems(null, stance)[0], /brief\.md is missing/);
});

test("a slide cannot reveal more elements than it has", () => {
  const doc = fixture();
  doc.scenes[1].lines[0].reveal = 3;
  assert.match(messages(lintVideo(doc, context()).errors), /reveals 5 elements but the bullets slide has 3/);
});

test("scene data the renderer would refuse is a lint error, so the writer fixes it before the audio", () => {
  const doc = fixture();
  doc.scenes[1].template = "chat";
  doc.scenes[1].data = { messages: [{ side: "right", name: "你", text: "可以用中文嗎？" }, { side: "left", name: "說明頁", text: "只支援英文。" }, { side: "left", name: "建議", text: "先備英文提示。" }] };
  doc.scenes[1].lines.forEach((line) => delete line.reveal);
  const errors = lintVideo(doc, context()).errors;
  assert.deepEqual(errors.map((error) => `${error.path}: ${error.message}`), ["scenes[1] (" + doc.scenes[1].id + ").data: named chat messages are limited to 2"]);
  doc.scenes[1].data.messages.forEach((message) => delete message.name);
  assert.deepEqual(lintVideo(doc, context()).errors, []);
});

test("a terminal scene without the real run's date and tool version is refused, and its reveals count output parts", () => {
  const doc = fixture();
  doc.scenes[1].template = "terminal";
  doc.scenes[1].data = { command: "claude --version", output: ["2.1.285 (Claude Code)", "second part", "third part"], ran_on: "2026-10-01", tool_version: "2.1.285 (Claude Code)" };
  assert.deepEqual(lintVideo(doc, context()).errors, [], "three reveals over three output parts");
  const where = `scenes[1] (${doc.scenes[1].id}).data`;
  delete doc.scenes[1].data.ran_on;
  delete doc.scenes[1].data.tool_version;
  const errors = lintVideo(doc, context()).errors;
  assert.deepEqual(errors.map((error) => error.path), [where, where]);
  assert.match(errors[0].message, /^ran_on is required: the date \(YYYY-MM-DD\) the command was really run/);
  assert.match(errors[1].message, /^tool_version is required/);
  doc.scenes[1].data.ran_on = "2026-10-01";
  doc.scenes[1].data.tool_version = "2.1.285 (Claude Code)";
  doc.scenes[1].data.output.pop();
  assert.match(messages(lintVideo(doc, context()).errors), /reveals 3 elements but the terminal slide has 2/);
});

test("fewer than three chapters is an error; a short estimated chapter is a warning", () => {
  const doc = fixture();
  delete doc.scenes[1].chapter;
  delete doc.scenes[2].chapter;
  assert.match(messages(lintVideo(doc, context()).errors), /1 chapters; YouTube needs at least 3/);
  const short = fixture();
  short.scenes[2].lines = [{ id: "zzzz", text: "再見。" }];
  assert.match(messages(lintVideo(short, context()).warnings), /estimated; the real check runs on the synthesized timeline/);
});

test("YouTube limits apply to the composed description, chapters and sources included", () => {
  const doc = fixture();
  doc.youtube.description = "字".repeat(1650);
  assert.match(messages(lintVideo(doc, context()).errors), /bytes once composed/);
});

test("a source guide that does not exist is an error", () => {
  const doc = fixture();
  doc.source_guide = "no-such-article";
  assert.match(messages(lintVideo(doc, context({ pack: null })).errors), /no content pack named no-such-article/);
});

test("stale and missing translations are listed per locale", () => {
  const doc = fixture();
  const lines = {};
  for (const scene of doc.scenes) for (const line of scene.lines) lines[line.id] = { source_hash: textHash(line.text), text: "x" };
  delete lines.k7p2;
  lines.m4qa.source_hash = "000000000000";
  const { warnings } = lintVideo(doc, context({ translations: { en: { lines } } }));
  assert.match(messages(warnings), /1 lines not translated: k7p2/);
  assert.match(messages(warnings), /1 translations older than the zh-TW line: m4qa/);
});

test("the title, description, tags and chapters are stale, unknown or missing against their zh-TW hashes", () => {
  const doc = fixture();
  const lines = {};
  for (const scene of doc.scenes) for (const line of scene.lines) lines[line.id] = { source_hash: textHash(line.text), text: "x" };
  const hashes = sourceHashes(doc);
  const current = { title: "T", description: "D", tags: ["AI"], chapters: { hook: "Intro", questions: "Q", wrap: "End" }, source_hashes: hashes, lines };
  assert.deepEqual(lintVideo(doc, context({ translations: { en: current } })).warnings, []);

  const reordered = structuredClone(doc);
  reordered.youtube.tags.reverse();
  const translation = {
    ...current,
    tags: [],
    chapters: { hook: "Intro", questions: "Q", moved: "Old place" },
    source_hashes: { title: hashes.title, description: "000000000000", tags: hashes.tags, chapters: { hook: "000000000000" } },
  };
  const found = lintVideo(reordered, context({ translations: { ko: translation } })).warnings.filter((warning) => warning.path === "i18n/ko.json");
  assert.deepEqual(found.map((warning) => warning.message), [
    "not translated: tags, chapter wrap",
    "translations older than the zh-TW text: description, chapter hook",
    "translations merged before i18n-merge hashed their zh-TW text, so possibly stale: chapter questions; i18n-sheet marks them todo",
    "chapter titles for scenes that no longer open a chapter: moved; i18n-merge drops them",
  ]);
  const withTags = { ...translation, tags: ["AI"] };
  assert.match(messages(lintVideo(reordered, context({ translations: { ko: withTags } })).warnings), /older than the zh-TW text: description, tags, chapter hook/);
});

test("a translation whose description passes 5,000 bytes once composed is flagged, before package refuses it", () => {
  const doc = fixture();
  const lines = {};
  for (const scene of doc.scenes) for (const line of scene.lines) lines[line.id] = { source_hash: textHash(line.text), text: "x" };
  const hashes = sourceHashes(doc);
  const short = { title: "T", description: "짧은 설명", tags: ["AI"], chapters: { hook: "I", questions: "Q", wrap: "E" }, source_hashes: hashes, lines };
  assert.deepEqual(lintVideo(doc, context({ translations: { ko: short } })).warnings, []);
  // 1,700 Hangul syllables are 5,100 bytes on their own, before the chapters and sources.
  const long = { ...short, description: "가".repeat(1700) };
  const found = lintVideo(doc, context({ translations: { ko: long } })).warnings.filter((warning) => warning.path === "i18n/ko.json");
  assert.equal(found.length, 1);
  assert.match(found[0].message, /^ko\.description: \d+ bytes once composed, at most 5000 \(package refuses it\)$/);
});

test("a ja or ko number with a zero inside, before 億 or 억, is flagged; round numbers and other locales are not", () => {
  const doc = fixture();
  const ids = [...doc.scenes.flatMap((scene) => scene.lines.map((line) => line.id))];
  const translate = (texts) => ({ lines: Object.fromEntries(ids.map((id, index) => [id, { source_hash: textHash(doc.scenes.flatMap((scene) => scene.lines)[index].text), text: texts[index] ?? "x" }])) });
  const ja = translate(["128GBなら4050億パラメータ", "1200億と11万6175人、3,000万", "4千50億"]);
  const ko = translate(["4,050억 파라미터", "1080p", "4천50억"]);
  const en = translate(["405 billion, 4050億"]);
  const found = lintVideo(doc, context({ translations: { ja, ko, en } })).warnings.filter((warning) => /zero inside/.test(warning.message));
  assert.deepEqual(found.map((warning) => warning.path), ["i18n/ja.json", "i18n/ko.json"]);
  assert.match(found[0].message, new RegExp(`${ids[0]} \\(4050\\); write the thousands out, like 4千50$`));
  assert.match(found[1].message, new RegExp(`${ids[0]} \\(4,050\\); write the thousands out, like 4천50$`));
});

test("a slide sequence that copies another video's is flagged", () => {
  const doc = fixture();
  const extra = ["big", "compare", "steps"].map((template, index) => ({ id: `extra-${index}`, chapter: `章${index}`, template, data: {}, lines: [{ id: `e${index}xx`, text: "這是一句夠長的旁白，讓這一章超過十秒鐘以上。" }] }));
  doc.scenes.push(...extra);
  const copy = structuredClone(doc);
  assert.equal(templateSimilarity(doc, copy), 1);
  const { warnings } = lintVideo(doc, context({ others: [{ slug: "older-video", doc: copy }] }));
  assert.match(messages(warnings), /100% the same as older-video/);
});

/** The drama example as episode 1 of a series, with series.json's cast beside it. */
function episode() {
  const doc = { ...dramaFixture(), series: { slug: "xianxia", episode: 1, chapter: 1 } };
  const series = { slug: "xianxia", episode: 1, characters: doc.characters.map((character) => ({ ...character })) };
  return { doc, series, context: context({ brief: dramaBrief(), series }) };
}

function animeEpisode() {
  const doc = dramaFixture();
  doc.slug = "borrowed-dawn-production-e001";
  doc.category = "anime";
  doc.look = { preset: "anime-2d" };
  doc.target_minutes = [22, 22];
  doc.production_policy = "long-anime-v1";
  doc.runtime_spec = { body_target_seconds: 1320, op_ed_budget_seconds: 180, broadcast_slot_seconds: 1800, slot_reserve_seconds: 300 };
  doc.series = { slug: "borrowed-dawn-production", episode: 1, chapter: 1, kind: "series", genre: "custom", lead: "ensemble", planned_episodes: 120, open_ended: false, closed_ending: false };
  for (const scene of doc.scenes) {
    delete scene.data.fit;
    for (const line of scene.lines) line.text = "走。";
  }
  const series = {
    ...doc.series, category: "anime", style_preset: "anime-2d", target_minutes: 22,
    production_policy: doc.production_policy, runtime_spec: structuredClone(doc.runtime_spec),
    characters: structuredClone(doc.characters), visual_tier: "clips", compilation: false,
  };
  return { doc, series, context: context({ brief: dramaBrief(), series }) };
}

test("a native anime lints against its current approved series and reports body duration as an estimate", () => {
  const { doc, context: ctx } = animeEpisode();
  const result = lintVideo(doc, ctx);
  assert.deepEqual(result.errors, []);
  assert.ok(result.summary.minutes < 1, "this short fixture does not pretend to contain 22 minutes of measured media");
  assert.ok(result.warnings.some((warning) => warning.path === "runtime_spec" && /estimated story body/.test(warning.message) && /measured acceptance is 1260–1380 seconds/.test(warning.message) && /excluding OP\/ED and broadcast reserve/.test(warning.message)));
  assert.equal(Object.hasOwn(result.summary, "ready_for_production"), false);
  assert.equal(Object.hasOwn(result.summary, "measured_body_seconds"), false);
});

test("anime requires its approved series context and rejects missing or incomplete snapshot policies", () => {
  const absent = animeEpisode();
  delete absent.context.series;
  const result = lintVideo(absent.doc, absent.context);
  assert.ok(result.errors.some((error) => error.path === "series" && /no series.json/.test(error.message)));
  assert.ok(!result.warnings.some((warning) => /no series.json/.test(warning.message)), "missing trusted anime context is an error");
  for (const change of [
    (series) => { delete series.production_policy; },
    (series) => { delete series.runtime_spec; },
    (series) => { series.production_policy = "long-anime-v2"; },
    (series) => { series.category = "drama"; },
    (series) => { series.style_preset = "cinematic-3d"; },
    (series) => { series.target_minutes = 3; },
    (series) => { series.runtime_spec.op_ed_budget_seconds = -1; },
  ]) {
    const current = animeEpisode();
    change(current.series);
    assert.ok(lintVideo(current.doc, current.context).errors.some((error) => error.path === "series" && /complete approved long-anime production policy/.test(error.message)));
  }
});

test("a stale anime snapshot cannot change identity, counts or closed-ending declarations", () => {
  for (const [key, value] of [
    ["slug", "another-production"], ["episode", 2], ["chapter", 2],
    ["planned_episodes", 119], ["open_ended", true], ["closed_ending", true],
    ["kind", "one-off"], ["genre", "urban-return"], ["lead", "male"],
  ]) {
    const current = animeEpisode();
    current.series[key] = value;
    const result = lintVideo(current.doc, current.context);
    assert.ok(result.errors.length > 0, `${key} drift must not pass`);
    if (["kind", "genre", "lead"].includes(key)) assert.match(messages(result.errors), /complete approved long-anime production policy/);
    else assert.ok(result.errors.some((error) => error.path === "series" || error.path === `series.${key}` || error.path === "runtime_spec"), `${key}: ${messages(result.errors)}`);
  }
  for (const key of ["planned_episodes", "open_ended", "closed_ending"]) {
    const current = animeEpisode();
    delete current.series[key];
    assert.ok(lintVideo(current.doc, current.context).errors.length > 0, `${key} must not be inferred from the video`);
  }
});

test("different valid runtime budgets still fail the approved anime snapshot binding", () => {
  const current = animeEpisode();
  current.series.target_minutes = 21;
  current.series.runtime_spec.body_target_seconds = 1260;
  current.series.runtime_spec.slot_reserve_seconds = 360;
  assert.ok(lintVideo(current.doc, current.context).errors.some((error) => error.path === "runtime_spec" && /differs from the approved series production policy/.test(error.message)));
  const casting = animeEpisode();
  casting.series.characters[0].voice.name = "Puck";
  assert.ok(lintVideo(casting.doc, casting.context).errors.some((error) => error.path === "characters[0].voice" && /series' setting book/.test(error.message)));
});

test("a character the setting book gives no voice carries the worker's cast; one it names is copied", () => {
  const casting = animeEpisode();
  delete casting.series.characters[0].voice;
  assert.ok(!lintVideo(casting.doc, casting.context).errors.some((error) => error.path === "characters[0].voice"), "the book names none: the episode's pick stands");
  casting.doc.characters[0].voice = { provider: "gemini", name: "Puck" };
  assert.ok(!lintVideo(casting.doc, casting.context).errors.some((error) => error.path === "characters[0].voice"), "whichever valid voice the worker cast");
  delete casting.doc.characters[0].voice;
  assert.ok(lintVideo(casting.doc, casting.context).errors.some((error) => error.path === "characters[0].voice" && /provider and name/.test(error.message)), "but every character still needs one");
});

test("an anime episode cannot lose its policy and fall back to ordinary drama", () => {
  const current = animeEpisode();
  delete current.doc.production_policy;
  delete current.doc.runtime_spec;
  current.doc.target_minutes = [1, 8];
  const { slug, episode: number, chapter } = current.doc.series;
  current.doc.series = { slug, episode: number, chapter };
  assert.ok(lintVideo(current.doc, current.context).errors.some((error) => error.path === "production_policy" && /lost its series' long-anime production policy/.test(error.message)));
  const ordinary = episode();
  delete ordinary.context.series;
  const result = lintVideo(ordinary.doc, ordinary.context);
  assert.deepEqual(result.errors, [], "ordinary drama retains its existing missing-snapshot warning");
  assert.ok(result.warnings.some((warning) => /no series.json/.test(warning.message)));
});

test("native anime's production profile accepts silent action but rejects stills and frame padding", () => {
  const current = animeEpisode();
  current.series.production = { profile: { visual_tier: "clips" } };
  current.doc.scenes[1].action_seconds = 8;
  current.doc.scenes[1].lines = [];
  current.doc.scenes[1].data.motion = "the worker lifts the valve handle and seats it in the bracket";
  assert.deepEqual(lintVideo(current.doc, current.context).errors, []);
  const actual = estimateTimeline(current.doc);
  const action = actual.scenes.find((scene) => scene.id === current.doc.scenes[1].id);
  assert.equal(action.end_frame - action.start_frame, 240);
  assert.deepEqual(productionShotProblems(current.doc, current.series, actual), []);
  action.end_frame++;
  assert.match(messages(productionShotProblems(current.doc, current.series, actual)), /limits a shot to 8 seconds/);
  const still = animeEpisode();
  still.series.production = { profile: { visual_tier: "clips" } };
  still.doc.scenes[1].data.visual = "still";
  assert.match(messages(lintVideo(still.doc, still.context).errors), /animated clips, not stills/);
  for (const fit of ["freeze", "slow"]) {
    const padded = animeEpisode();
    padded.series.production = { profile: { visual_tier: "clips" } };
    padded.doc.scenes[1].data.fit = fit;
    assert.match(messages(lintVideo(padded.doc, padded.context).errors), /frozen tails or slowed clips/);
  }
});

test("a binge series' visual tier in series.json caps the clips, before the clips stage spends anything", () => {
  const plain = episode();
  assert.deepEqual(lintVideo(plain.doc, plain.context).errors, [], "no tier in series.json, no cap");

  const stills = episode();
  stills.series.visual_tier = "stills";
  const capped = lintVideo(stills.doc, stills.context);
  assert.deepEqual(capped.errors.map((error) => [error.path, error.message]), [["scenes", '4 of 4 shots are clips; the "stills" tier allows at most 1: mark the rest visual "still"']]);
  for (const id of ["farewell", "sea-storm", "bird"]) stills.doc.scenes.find((scene) => scene.id === id).data.visual = "still";
  const kept = lintVideo(stills.doc, stills.context);
  assert.deepEqual(kept.errors, []);
  assert.ok(!kept.warnings.some((warning) => /tier/.test(warning.message)));

  const hybrid = episode();
  hybrid.series.visual_tier = "hybrid";
  assert.match(messages(lintVideo(hybrid.doc, hybrid.context).errors), /4 of 4 shots are clips; the "hybrid" tier allows at most 2/);
  hybrid.doc.scenes[0].data.visual = "still";
  hybrid.doc.scenes[1].data.visual = "still";
  assert.deepEqual(lintVideo(hybrid.doc, hybrid.context).errors, []);

  const clips = episode();
  clips.series.visual_tier = "clips";
  clips.doc.scenes[2].data.visual = "still";
  const remarked = lintVideo(clips.doc, clips.context);
  assert.deepEqual(remarked.errors, []);
  assert.match(messages(remarked.warnings), /the clips tier plays every shot as a clip; 1 still shots/);

  const unknown = episode();
  unknown.series.visual_tier = "gold";
  assert.match(messages(lintVideo(unknown.doc, unknown.context).errors), /"gold" is not a visual tier/);
  const nothing = episode();
  nothing.series.visual_tier = null;
  assert.deepEqual(lintVideo(nothing.doc, nothing.context).errors, [], "a null tier is no tier");
});

test("an episode of a compilation opens cold: no title card first", () => {
  const { doc, series, context: ctx } = episode();
  doc.scenes.unshift({ id: "card", chapter: "開場", template: "title", data: { title: "精衛填海", subtitle: "山海經" }, lines: [{ id: "t1tl", text: "第一集。" }] });
  assert.deepEqual(lintVideo(doc, ctx).errors, [], "a plain episode may still open on a card");
  series.compilation = true;
  const cold = lintVideo(doc, ctx);
  const outro = doc.scenes.findIndex((scene) => scene.template === "outro");
  assert.deepEqual(cold.errors.map((error) => [error.path, error.message]), [
    ["scenes[0]", "a binge episode opens cold: the first line is the hook; drop the title card"],
    [`scenes[${outro}]`, "a binge episode ends on its cliffhanger: the compilation adds the cards; drop the outro"],
  ], "the fixture closes on an outro card, which the compilation's own cards replace");
  doc.scenes.shift();
  doc.scenes.splice(outro - 1, 1);
  doc.scenes.at(-1).chapter = "結尾";
  assert.deepEqual(lintVideo(doc, ctx).errors, [], "without the cards the last shot carries the closing chapter");
  series.compilation = false;
  doc.scenes.push({ id: "bye", chapter: "結尾", template: "outro", data: { title: "下一集", cta: "完整故事在說明欄" }, lines: [{ id: "outr", text: "下一集見。" }] });
  assert.deepEqual(lintVideo(doc, ctx).errors, [], "a plain episode may close on a card");
});

test("series.json's kind decides whether the brand story rules apply", () => {
  const doc = storyFixture();
  doc.scenes[4].data.visual = "clip";
  doc.scenes[5].data.camera = "slow pan past an IBM reading machine";
  const story = lintVideo(doc, context({ brief: storyBrief(), series: storySeries() }));
  assert.deepEqual(story.errors.map((error) => error.path), ["scenes[4].data.visual", "scenes[5].data.camera"]);
  const plain = { ...storySeries(), kind: undefined };
  assert.deepEqual(lintVideo(doc, context({ brief: storyBrief(), series: plain })).errors, [], "the same script in a plain series may buy one clip and name a brand in a picture");
});

test("local lint applies Curio visual limits only to story-everyday episodes of kind story", () => {
  const doc = storyFixture();
  doc.slug = "story-everyday-test-c04";
  doc.look = { preset: "cute-mystery" };
  const options = context({ brief: storyBrief(), series: storySeries() });
  const visual = (result) => result.errors.filter((error) => /cute-mystery stories/.test(error.message));
  assert.deepEqual(visual(lintVideo(doc, options)), [], "ten illustrated body scenes pass");

  const badLook = structuredClone(doc);
  badLook.look.style = "additional style";
  assert.deepEqual(visual(lintVideo(badLook, options)).map((error) => error.path), ["look"]);

  const badMix = structuredClone(doc);
  for (let index = 5; index < 9; index++) {
    badMix.scenes[index].template = "stats";
    badMix.scenes[index].data = { title: "單一數字", stats: [{ value: "1", label: "註記" }] };
  }
  assert.deepEqual(visual(lintVideo(badMix, options)).map((error) => error.path), ["scenes[8]", "scenes[8]"], "60% shots and four cards fail before media");
  assert.deepEqual(visual(lintVideo(badMix, { ...options, series: { ...storySeries(), kind: undefined } })), [], "a non-story series is unchanged");
  assert.deepEqual(visual(lintVideo({ ...badMix, slug: "story-legacy-example" }, options)), [], "an unrelated story slug is unchanged");
});

test("Azure bills each Chinese character twice, plus markup", () => {
  const doc = { scenes: [{ lines: [{ id: "aaaa", text: "中文AB" }] }] };
  assert.equal(billableEstimate(doc), 4 + 2 + 30);
});

test("illustrated slides lint clean, warn on cadence, and are compared by their cards alone", async () => {
  const { illustratedFixture, illustratedBrief } = await import("./fixtures/load.mjs");
  const context = { lexicon: fixtureLexicon(), brief: illustratedBrief(), others: [], translations: {} };
  const clean = lintVideo(illustratedFixture(), context);
  assert.deepEqual(clean.errors, []);
  assert.deepEqual(clean.warnings, []);
  // A shot holding three sentences is past the 8 s a picture may stay: a warning, never a block.
  const slow = illustratedFixture();
  slow.scenes[1].lines.push({ id: "z1zz", text: "這一句讓圖停太久，觀眾會滑走。" });
  const result = lintVideo(slow, context);
  assert.deepEqual(result.errors, []);
  assert.ok(result.warnings.some((warning) => warning.path === "scenes (podium state 0)" && /estimated/.test(warning.message)), JSON.stringify(result.warnings));
  // A look on a video with nothing to draw is an error; music under slides is not a warning.
  const bare = fixture();
  bare.look = { preset: "tech-story" };
  assert.ok(lintVideo(bare, { ...context, brief: fixtureBrief() }).errors.some((error) => error.path === "look"));
  const music = fixture();
  music.music = { track: "bed.mp3" };
  assert.ok(!lintVideo(music, { ...context, brief: fixtureBrief() }).warnings.some((warning) => warning.path === "music"));
  // Two illustrated videos with the same cards but different pictures are still look-alikes; shots do not count.
  const a = illustratedFixture();
  const b = illustratedFixture();
  b.scenes.splice(2, 0, { id: "extra", template: "shot", data: { prompt: "flat illustration of a lighthouse", camera: "drift", visual: "still" }, lines: [{ id: "z3zz", text: "多一張圖。" }] });
  assert.equal(templateSimilarity(a, b), 1);
});

test("every episode but a drama's runs at least eight minutes: slides and the explainer are held to it, a drama is not", () => {
  assert.equal(MIN_EPISODE_MINUTES, 8);
  assert.equal(minEpisodeMinutes({}), 8);
  assert.equal(minEpisodeMinutes({ VIDEO_MIN_EPISODE_MINUTES: "0" }), 8, "an ordinary process cannot lower the floor");
  assert.equal(minEpisodeMinutes({ NODE_TEST_CONTEXT: "child-v8", VIDEO_MIN_EPISODE_MINUTES: "0" }), 0, "only fixture runners may use short test videos");
  assert.equal(minEpisodeMinutes({ VIDEO_MIN_EPISODE_MINUTES: "nonsense" }), 8);
  const saved = process.env.VIDEO_MIN_EPISODE_MINUTES;
  delete process.env.VIDEO_MIN_EPISODE_MINUTES;
  try {
    const slides = lintVideo(fixture(), context());
    assert.ok(slides.errors.some((each) => each.path === "target_minutes" && /at least 8/.test(each.message)), messages(slides.errors));
    assert.ok(slides.errors.some((each) => each.path === "scenes" && /at least 8: write more narration/.test(each.message)), messages(slides.errors));
    const explainer = lintVideo(explainerFixture(), context({ brief: explainerBrief() }));
    assert.ok(explainer.errors.some((each) => /at least 8/.test(each.message)), messages(explainer.errors));
    const drama = lintVideo(dramaFixture(), context({ brief: dramaBrief() }));
    assert.ok(!drama.errors.some((each) => /at least 8/.test(each.message)), messages(drama.errors));
  } finally {
    if (saved === undefined) delete process.env.VIDEO_MIN_EPISODE_MINUTES;
    else process.env.VIDEO_MIN_EPISODE_MINUTES = saved;
  }
});

test("the upper end of target_minutes is an aim, not a limit, where the eight-minute floor holds; a drama keeps both sides", () => {
  const length = (result) => result.warnings.filter((each) => each.path === "scenes" && /minutes; the target is/.test(each.message));
  const over = (doc) => ({ ...doc, target_minutes: [0.1, 0.2] });
  const slides = lintVideo(over(fixture()), context());
  assert.deepEqual(slides.errors, []);
  assert.deepEqual(length(slides), [], "slides over the upper end lint with no length warning");
  assert.deepEqual(length(lintVideo(over(explainerFixture()), context({ brief: explainerBrief() }))), []);
  assert.match(messages(length(lintVideo({ ...fixture(), target_minutes: [5, 6] }, context()))), /the target is 5-6/, "under the lower end still warns");
  assert.match(messages(length(lintVideo(over(dramaFixture()), context({ brief: dramaBrief() })))), /the target is 0\.1-0\.2/);
  // A brand story (preset "custom") is a drama without the explainer preset: both sides stay.
  assert.match(messages(length(lintVideo(over(storyFixture()), context({ brief: storyBrief(), series: storySeries() })))), /the target is 0\.1-0\.2/);
  // Under the floor is still an error, whatever the target says.
  const saved = process.env.VIDEO_MIN_EPISODE_MINUTES;
  delete process.env.VIDEO_MIN_EPISODE_MINUTES;
  try {
    const short = lintVideo({ ...fixture(), target_minutes: [8, 12] }, context());
    assert.ok(short.errors.some((each) => each.path === "scenes" && /at least 8: write more narration/.test(each.message)), messages(short.errors));
    const low = lintVideo({ ...fixture(), target_minutes: [7, 12] }, context());
    assert.ok(low.errors.some((each) => each.path === "target_minutes" && /starts at 7 minutes/.test(each.message)), messages(low.errors));
  } finally {
    if (saved === undefined) delete process.env.VIDEO_MIN_EPISODE_MINUTES;
    else process.env.VIDEO_MIN_EPISODE_MINUTES = saved;
  }
});

test("a drama with a cast is read against the craft spec: the missed rows are warnings, a narrated drama gets none", () => {
  const drama = lintVideo(dramaFixture(), context({ brief: dramaBrief() }));
  assert.deepEqual(drama.errors, []);
  const craft = drama.warnings.filter((warning) => /^craft /.test(warning.message));
  assert.ok(craft.some((warning) => warning.path === "scenes" && /^craft hook\.opening: shots that start in the first 10 s 2, target ≥ 4; open inside the event/.test(warning.message)), messages(drama.warnings));
  assert.ok(craft.every((warning) => /drama-craft\.md\)$/.test(warning.message)), "every row points at the spec");
  assert.ok(!craft.some((warning) => /craft pace\.short|craft size\.setups|craft motion\.locked/.test(warning.message)), "rows that only report numbers are not warnings");
  const narrated = dramaFixture();
  narrated.characters = [];
  for (const scene of narrated.scenes) {
    delete scene.data.characters;
    for (const line of scene.lines) delete line.speaker;
  }
  const result = lintVideo(narrated, context({ brief: dramaBrief() }));
  assert.deepEqual(result.errors, []);
  assert.ok(!result.warnings.some((warning) => /^craft /.test(warning.message)), "a retelling with no cast follows its own references");
});

test("the median-shot warning starts under 2 s for a drama with a cast and points at the craft spec; a narrated drama keeps 3 s", () => {
  const quick = (doc, text) => {
    for (const scene of doc.scenes) {
      delete scene.data.fit;
      scene.lines = [{ ...scene.lines[0], text }];
    }
  };
  const cast = dramaFixture();
  quick(cast, "走。");
  const fast = lintVideo(cast, context({ brief: dramaBrief() }));
  assert.ok(fast.warnings.some((warning) => /the median shot is 1\.3 s; the measured dramas sit at 1\.5–2\.25 s, but under 2 s this pipeline pays a clip per cut: merge some shots \(.*drama-craft\.md §五\)/.test(warning.message)), messages(fast.warnings));
  const steady = dramaFixture();
  quick(steady, "媽，請喝茶，先別急。");
  assert.ok(!lintVideo(steady, context({ brief: dramaBrief() })).warnings.some((warning) => /median shot/.test(warning.message)), "about 2.7 s a shot is what the spec asks for, not a montage");
  const narrated = dramaFixture();
  narrated.characters = [];
  quick(narrated, "媽，請喝茶，先別急。");
  for (const scene of narrated.scenes) {
    delete scene.data.characters;
    for (const line of scene.lines) delete line.speaker;
  }
  assert.ok(lintVideo(narrated, context({ brief: dramaBrief() })).warnings.some((warning) => /the median shot is 2\.7 s; cuts this fast read as a montage/.test(warning.message)), "a narrated drama keeps the older threshold");
});

test("a drama with a cast may time a silent shot with action_seconds; a narrated one may not", () => {
  const doc = dramaFixture();
  doc.scenes[1].action_seconds = 3;
  doc.scenes[1].lines = [];
  const result = lintVideo(doc, context({ brief: dramaBrief() }));
  assert.deepEqual(result.errors, [], messages(result.errors));
  const timeline = estimateTimeline(doc);
  const silent = timeline.scenes.find((scene) => scene.id === doc.scenes[1].id);
  assert.equal(silent.end_frame - silent.start_frame, 90);
  assert.ok(!result.warnings.some((warning) => /craft lines\.empty/.test(warning.message)), "a timed shot is not an empty one");
  const narrated = dramaFixture();
  narrated.characters = [];
  for (const scene of narrated.scenes) {
    delete scene.data.characters;
    for (const line of scene.lines) delete line.speaker;
  }
  narrated.scenes[1].action_seconds = 3;
  narrated.scenes[1].lines = [];
  assert.match(messages(lintVideo(narrated, context({ brief: dramaBrief() })).errors), /requires a drama with a cast and no length floor, or a complete long-anime production policy/);
});

test("a shot cut from another shot's clip must end inside that clip, and the production profile's eight seconds", () => {
  const doc = dramaFixture();
  const bird = doc.scenes.find((scene) => scene.id === "bird");
  delete bird.data.start_frame;
  bird.data.source = { shot: "sea-storm", from_s: 2 };
  const result = lintVideo(doc, context({ brief: dramaBrief() }));
  assert.ok(result.errors.some((error) => error.path === "scenes[3] (bird).data.source" && /cut from sea-storm's clip at 2 s and about [\d.]+ s long, it ends past 10 s/.test(error.message)), messages(result.errors));
  bird.data.source.from_s = 0.3;
  assert.deepEqual(lintVideo(doc, context({ brief: dramaBrief() })).errors, []);
  const series = { production: { profile: { visual_tier: "clips" } } };
  for (const scene of doc.scenes) {
    delete scene.data.fit;
    for (const line of scene.lines) line.text = "媽，請喝茶，先別急。";
  }
  bird.data.source.from_s = 6;
  assert.ok(productionShotProblems(doc, series, estimateTimeline(doc)).some((problem) => problem.path === "scenes[3] (bird).data.source" && /must end inside them/.test(problem.message)));
  bird.data.source.from_s = 1;
  assert.deepEqual(productionShotProblems(doc, series, estimateTimeline(doc)), []);
});

// The minimal example stretched to episode length, its outro still last. The script's shape
// (episodeScriptProblems) is read only on a narrated video of MIN_EPISODE_MINUTES or more, so
// the examples that run seconds stay the templates' shape and never a script's.
// What the example's opening chapter needs to be an episode's condensation (OPENING_CHAPTER_SECONDS):
// moments told up to what happened, left without their answer.
const CONDENSATION = [
  { id: "cd01", text: "同一個問題，有人多付了十倍的錢。" },
  { id: "cd02", text: "有一家回答得快到讓人起疑。" },
  { id: "cd03", text: "還有一個設定，關掉之後反而更準。" },
  { id: "cd04", text: "最貴的那一個，也不是最好用的。" },
  { id: "cd05", text: "三個答案，都跟你想的不一樣。" },
  { id: "cd06", text: "那到底差在哪裡？" },
];
function stretched(doc = fixture()) {
  doc.target_minutes = [MIN_EPISODE_MINUTES, MIN_EPISODE_MINUTES + 4];
  doc.scenes[0].lines.push(...structuredClone(CONDENSATION));
  let n = 0;
  const payoffs = [];
  while (estimateTimeline(doc).total_frames / FPS / 60 < MIN_EPISODE_MINUTES + 0.5) {
    // An episode keeps an open loop inside every HOOK_GAP_SECONDS (core/narrative.mjs): each padded
    // scene opens on an escalation, and its last line is where one of the condensation's loops lands.
    const lines = Array.from({ length: 6 }, (_, index) => ({ id: `pad${(n++).toString(36).padStart(4, "0")}`, text: index === 0 ? "但這還不是最怪的，這一句只是把範例拉長。" : "這一句只是把範例拉長到一集的長度，數字留在正文裡。" }));
    payoffs.push(lines.at(-1).id);
    doc.scenes.splice(doc.scenes.length - 1, 0, { id: `pad-${n}`, template: "bullets", data: { title: "拉長", items: ["一"] }, lines });
  }
  doc.loops = ["cd01", "cd02", "cd03"].map((setup, index) => ({ setup, payoff: payoffs[index], what: "範例拉長用的鉤子" }));
  return doc;
}

function sevenMinuteStory(target = 7.1) {
  const doc = storyFixture();
  doc.slug = "story-rolling-suitcase-v2";
  doc.category = "story";
  doc.series = { slug: "brand-stories-curio-pilot-v2", episode: 1, chapter: 1 };
  doc.look = { preset: "cute-mystery" };
  doc.target_minutes = [7, 8];
  doc.scenes.at(-1).lines = [{ id: "cl01", text: "故事到這裡。" }];
  let index = 0;
  while (estimateTimeline(doc).total_frames / FPS / 60 < target) {
    const suffix = (index++).toString(36).padStart(4, "0");
    doc.scenes.splice(doc.scenes.length - 1, 0, {
      id: `compact-${suffix}`, template: "shot", chapter: index % 6 === 0 ? `轉折 ${index}` : undefined,
      data: { prompt: "a generic traveler pulling an unbranded wheeled suitcase around a corner, cute cartoon illustration, no text", camera: "slow push in", visual: "still" },
      lines: [
        { id: `c${suffix}a`, text: "旅客拉著箱子往前走，到了轉角卻又卡住。" },
        { id: `c${suffix}b`, text: "有人換了做法，卻還得回答另一個問題。" },
      ],
    });
  }
  return doc;
}

test("A01 retains the narrated episode and open-loop lint at seven minutes; B18 waits for eight", () => {
  const a01 = sevenMinuteStory();
  const minutes = estimateTimeline(a01).total_frames / FPS / 60;
  assert.ok(minutes >= 7 && minutes < 8, `the regression fixture is a compact episode, not an eight-minute one: ${minutes}`);
  const series = { ...storySeries(), slug: "brand-stories-curio-pilot-v2", episode: 1, look: { preset: "cute-mystery" } };
  const options = context({ brief: storyBrief(), series });
  const result = lintVideo(a01, options);
  assert.ok(result.summary, messages(result.errors));
  assert.ok(result.warnings.some((warning) => /the outro asks for no subscription/.test(warning.message)),
    "the seven-minute A01 still runs episodeScriptProblems");
  assert.ok(result.warnings.some((warning) => warning.kind === "narrative" && warning.path === "loops"),
    "the seven-minute A01 still runs narrativeProblems");
  assert.ok(result.warnings.some((warning) => /the opening chapter runs about/.test(warning.message)),
    "the seven-minute A01 still checks its condensed opening");
  const earlyDraft = lintVideo(sevenMinuteStory(6.8), options);
  assert.ok(earlyDraft.warnings.some((warning) => warning.kind === "narrative" && warning.path === "loops"),
    "a shorter A01 draft still receives narrative lint before measured audio exists");

  const b18 = { ...a01, slug: "story-conveyor-belt-sushi-v2", series: { ...a01.series, episode: 2 }, target_minutes: [9, 11] };
  const other = lintVideo(b18, { ...options, series: { ...series, episode: 2 } });
  assert.ok(other.summary, messages(other.errors));
  assert.ok(!other.warnings.some((warning) => /the outro asks for no subscription|the opening chapter runs about/.test(warning.message)
    || warning.kind === "narrative"), "a B18 draft under eight minutes does not get the A01-only narrative exception");
});

test("only the frozen C08 short-v8 identity uses a four-minute draft floor", () => {
  const dir = new URL("../../../docs/videos/story-everyday-kikkoman-c08-short-v8/", import.meta.url);
  const video = JSON.parse(readFileSync(new URL("video.json", dir), "utf8"));
  const series = JSON.parse(readFileSync(new URL("series.json", dir), "utf8"));
  const brief = readFileSync(new URL("brief.md", dir), "utf8");
  const oldFloor = process.env.VIDEO_MIN_EPISODE_MINUTES;
  process.env.VIDEO_MIN_EPISODE_MINUTES = "8";
  try {
    const result = lintVideo(video, context({ series, brief }));
    assert.ok(!result.errors.some((error) => error.path === "target_minutes" || /every episode but a drama's runs at least/.test(error.message)),
      messages(result.errors));
    assert.ok(result.warnings.some((warning) => /no open loop between/.test(warning.message)),
      "the C08 short route still receives narrated-story checks");
    for (const changed of [
      { slug: "story-everyday-kikkoman-c08" },
      { series: { ...video.series, episode: 9 } },
      { target_minutes: [9, 11] },
    ]) {
      const other = lintVideo({ ...video, ...changed }, context({ series, brief }));
      assert.ok(other.errors.some((error) => /every episode but a drama's runs at least 8/.test(error.message)),
        messages(other.errors));
    }
  } finally {
    if (oldFloor === undefined) delete process.env.VIDEO_MIN_EPISODE_MINUTES;
    else process.env.VIDEO_MIN_EPISODE_MINUTES = oldFloor;
  }
});

test("only the frozen C20 short-v8 identity uses a five-minute draft floor", () => {
  const dir = new URL("../../../docs/videos/story-everyday-zippo-c20-short-v8/", import.meta.url);
  const video = JSON.parse(readFileSync(new URL("video.json", dir), "utf8"));
  const series = JSON.parse(readFileSync(new URL("series.json", dir), "utf8"));
  const brief = readFileSync(new URL("brief.md", dir), "utf8");
  const oldFloor = process.env.VIDEO_MIN_EPISODE_MINUTES;
  process.env.VIDEO_MIN_EPISODE_MINUTES = "8";
  try {
    const result = lintVideo(video, context({ series, brief }));
    assert.ok(!result.errors.some((error) => error.path === "target_minutes" || /every episode but a drama's runs at least/.test(error.message)),
      messages(result.errors));
    assert.ok(result.warnings.some((warning) => warning.kind === "narrative" && /no open loop between/.test(warning.message)),
      "the C20 short route still receives narrated-story checks");
    const changedWords = structuredClone(video);
    changedWords.scenes[0].lines[0].text += "改";
    const changedSpeech = structuredClone(video);
    changedSpeech.scenes[1].lines[0].say += "改";
    for (const other of [
      { ...video, slug: "story-everyday-zippo-c20" },
      { ...video, series: { ...video.series, episode: 19 } },
      { ...video, target_minutes: [6, 7] },
      changedWords, changedSpeech,
    ]) {
      const check = lintVideo(other, context({ series, brief }));
      assert.ok(check.errors.some((error) => /every episode but a drama's runs at least 8/.test(error.message)),
        messages(check.errors));
    }
  } finally {
    if (oldFloor === undefined) delete process.env.VIDEO_MIN_EPISODE_MINUTES;
    else process.env.VIDEO_MIN_EPISODE_MINUTES = oldFloor;
  }
});
// The close as script-writing.md §結尾 has it: the answer with its number, a comment question,
// a subscribe invitation with a reason.
const THREE_SENTENCES = [
  { id: "cl01", text: "所以答案是，三個問題問完，五分鐘就能選好。" },
  { id: "cl02", text: "你每天最常叫模型做的是哪一種工作？留言告訴我。" },
  { id: "cl03", text: "這個頻道每週拆一個這種數字，訂閱就不會錯過。" },
];
const closed = (doc) => {
  doc.scenes.at(-1).lines = structuredClone(THREE_SENTENCES);
  return doc;
};

test("the script's shape is read on an episode, not on a fixture-length example: the minimal close has two sentences", () => {
  assert.deepEqual(lintVideo(fixture(), context()).warnings, [], "the example runs seconds");
  const long = stretched();
  const result = lintVideo(long, context());
  assert.deepEqual(result.errors, []);
  const where = `scenes[${long.scenes.length - 1}] (wrap)`;
  assert.deepEqual(result.warnings.map((warning) => warning.path), [where]);
  assert.match(messages(result.warnings), new RegExp(`the outro has 2 sentences; the close is ${OUTRO_SENTENCES}`));
  const silent = stretched();
  silent.scenes.at(-1).lines.at(-1).text = "完整的比較表放在說明欄的文章裡。";
  delete silent.scenes.at(-1).lines.at(-1).say;
  delete silent.scenes.at(-1).lines.at(-1).say_for;
  assert.match(messages(lintVideo(silent, context()).warnings), /the outro asks for no subscription/);
  assert.deepEqual(lintVideo(closed(long), context()).warnings, []);
  // The function itself has no length gate: the gate is lintVideo's.
  assert.equal(episodeScriptProblems(fixture(), estimateTimeline(fixture())).length, 1);
  assert.deepEqual(episodeScriptProblems(closed(fixture()), estimateTimeline(fixture())), []);
  // An explainer's outro card carries the subscribe line alone; its comment question sits on the shot before it.
  assert.deepEqual(episodeScriptProblems(fixture(), estimateTimeline(fixture()), { outroCount: false }), []);
});

test("an episode's opening chapter is the condensation: 30 to 60 seconds, a warning on either side; the examples are not read", () => {
  assert.deepEqual(OPENING_CHAPTER_SECONDS, [30, 60]);
  const opening = (doc) => lintVideo(doc, context()).warnings.filter((warning) => /the opening chapter runs/.test(warning.message));
  assert.deepEqual(opening(closed(stretched())), [], "the stretched example's condensation is within the window");
  const short = closed(stretched());
  short.scenes[0].lines = short.scenes[0].lines.slice(0, 2);
  // The loops this example plants sit in the lines just cut; a loop with no line is a schema error.
  delete short.loops;
  const [warning] = opening(short);
  assert.equal(warning.path, "scenes[0]");
  assert.match(warning.message, /^the opening chapter runs about 1\d s; it is the condensation, 30 to 60 s before the first real chapter/);
  const long = closed(stretched());
  long.scenes[0].lines.push(...Array.from({ length: 12 }, (_, index) => ({ id: `cx${index.toString(36).padStart(2, "0")}`, text: "這一句把濃縮拉得比一分鐘還長，觀眾等不到正片。" })));
  assert.match(messages(opening(long)), /the opening chapter runs about \d+ s; it is the condensation/);
  assert.deepEqual(opening(fixture()), [], "the example runs seconds");
});

// 奇聞檔案局 and the brand stories open on the hook and the promise instead (register.mjs
// STORY_OPENING_RULE; owner, 2026-11-05): 「今天我們就來聊聊」 lands at about 0:40 to 1:05, so their
// first chapter runs 40 to 90 seconds and the 30-to-60 condensation window is not theirs.
test("a curio- or story- episode's first chapter is the hook and the promise: 40 to 90 seconds, a warning on either side", () => {
  assert.deepEqual(STORY_OPENING_CHAPTER_SECONDS, [40, 90]);
  const opening = (doc) => lintVideo(doc, context()).warnings.filter((warning) => /the opening chapter runs/.test(warning.message));
  const withOpening = (count, slug) => {
    const doc = closed(stretched());
    doc.slug = slug;
    doc.scenes[0].lines.push(...Array.from({ length: count }, (_, index) => ({ id: `ho${index.toString(36).padStart(2, "0")}`, text: "你有沒有想過，這個東西最後大到這種程度？" })));
    return doc;
  };
  // The stretched example's opening (about half a minute) is a condensation for the other videos,
  // and too short for these two series' hook and promise.
  assert.deepEqual(opening(withOpening(0, "ai-term-x01")), []);
  const [short] = opening(withOpening(0, "curio-x01"));
  assert.match(short.message, /^the opening chapter runs about \d+ s; in this series it is the hook and the promise, 40 to 90 s/);
  assert.match(opening(withOpening(0, "story-x01"))[0].message, /in this series it is the hook and the promise/);
  // About 75 seconds: inside the series window, past the condensation's 60.
  const fitted = withOpening(8, "curio-x01");
  assert.deepEqual(opening(fitted), [], messages(opening(fitted)));
  assert.match(messages(opening(withOpening(8, "ai-term-x01"))), /it is the condensation, 30 to 60 s/);
  // A plot told up front runs past 90.
  assert.match(messages(opening(withOpening(20, "curio-x01"))), /in this series it is the hook and the promise/);
});

test("the hedge family is counted across the whole narration: twice is a warning that names each phrase, once is the description's sentence", () => {
  for (const phrase of ["以官網為準", "公告沒寫", "我不唸", "不在這裡唸", "不替你填"]) assert.ok(HEDGE_FAMILY.includes(phrase), phrase);
  assert.deepEqual(HEDGE_AFTER_UNWRITTEN, ["不代表", "不等於"]);
  const long = closed(stretched());
  long.scenes[1].lines[0].text = "價格多少，以官網為準。";
  assert.deepEqual(lintVideo(long, context()).warnings, []);
  long.scenes[1].lines[1].text = "公告沒寫，不代表沒有。";
  const result = lintVideo(long, context());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings.map((warning) => warning.path), ["scenes"]);
  assert.match(result.warnings[0].message, /hedges 3 times \(「以官網為準」×1, 「公告沒寫」×1, 「不代表」×1\)/);
  assert.match(result.warnings[0].message, /leave the disclaimer to the description/);
});

test("sourcing talk is counted across the whole narration: a third 「文件寫」 or 「官方說」 is a warning that names each phrase, a company's own claim is not counted", () => {
  for (const phrase of ["文件寫", "文件說", "部落格說", "官方說", "根據官方"]) assert.ok(SOURCING_FAMILY.includes(phrase), phrase);
  assert.equal(SOURCING_MAX, 2);
  const long = closed(stretched());
  long.scenes[1].lines[0].text = "文件寫，它用你的權限執行。";
  long.scenes[1].lines[1].text = "谷歌說它比較快。";
  long.scenes[2].lines[0].text = "官方說預設就是開的。";
  assert.deepEqual(lintVideo(long, context()).warnings, [], "twice is allowed, and a named company is not sourcing talk");
  long.scenes[2].lines[1].text = "部落格說只裝信得過的來源。";
  const result = lintVideo(long, context());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings.map((warning) => warning.path), ["scenes"]);
  assert.match(result.warnings[0].message, /names its source 3 times \(「文件寫」×1, 「官方說」×1, 「部落格說」×1\)/);
  assert.match(result.warnings[0].message, /state the fact, and leave where it is from to the card's source field and the description/);
});

test("the bare 「不代表」 is the channel's rhetoric, not a hedge: two plain 「X 不代表 Y」 sentences do not warn, 「沒列，不代表沒有」 does", () => {
  assert.equal(HEDGE_FAMILY.includes("不代表"), false);
  const long = closed(stretched());
  long.scenes[1].lines[0].text = "便宜不代表好用。";
  long.scenes[1].lines[1].text = "免費不代表沒有上限。";
  long.scenes[2].lines[0].text = "字數少，不等於 token 少。";
  assert.deepEqual(lintVideo(long, context()).warnings, []);
  // The shape that stands in for a number counts, once alone and twice with the disclaimer.
  long.scenes[2].lines[1].text = "官網沒列，不代表沒有。";
  assert.deepEqual(lintVideo(long, context()).warnings, []);
  long.scenes[3].lines[0].text = "價格多少，以官網為準。";
  const result = lintVideo(long, context());
  assert.match(messages(result.warnings), /hedges 2 times \(「不代表」×1, 「以官網為準」×1\)/);
  assert.match(messages(result.warnings), /and 不代表／不等於 in a sentence that says something was not written/);
});

test("a table of contents in the opening is a warning: the announced parts, 「看完你會知道」, or 第一，…第二，…最後 within the first 60 seconds, the longest condensation", () => {
  assert.equal(OPENING_SECONDS, 60);
  assert.equal(OPENING_SECONDS, OPENING_CHAPTER_SECONDS[1]);
  const long = closed(stretched());
  long.scenes[0].lines[1].text = "接下來分三段，先講價格，再講額度，最後講怎麼選。";
  const announced = lintVideo(long, context());
  assert.deepEqual(announced.warnings.map((warning) => warning.path), ["scenes[0]"]);
  assert.match(announced.warnings[0].message, /the first 60 s read a table of contents/);
  long.scenes[0].lines[1].text = "看完你會知道價格、額度和怎麼選。";
  assert.match(messages(lintVideo(long, context()).warnings), /table of contents/);
  // The ordinal run needs all three; two ordinals are a list.
  long.scenes[0].lines[1].text = "今天用三個問題，幫你在五分鐘內決定要用哪一個 AI 模型。";
  long.scenes[1].lines[0].text = "第一，你要它做什麼工作。";
  long.scenes[1].lines[1].text = "第二，你能接受它想多久才回答。";
  assert.deepEqual(lintVideo(long, context()).warnings, []);
  long.scenes[1].lines[2].text = "最後，你每個月願意為它付多少錢。";
  assert.match(messages(lintVideo(long, context()).warnings), /table of contents/);
  // The same run after the opening is a chapter's own list.
  const late = closed(stretched());
  const middle = late.scenes[Math.floor(late.scenes.length / 2)];
  [middle.lines[0].text, middle.lines[1].text, middle.lines[2].text] = ["第一，先看價格。", "第二，再看額度。", "最後，看怎麼選。"];
  assert.deepEqual(lintVideo(late, context()).warnings, []);
});

// The openings the shipped scripts read (docs/videos, D07: 13 of 18 read a table of contents),
// as the first lines of the stretched example: each shape in the warning's list is one of them.
const SHIPPED_TOC = [
  ["看完這支影片你會知道價格", "看完這支影片你會知道價格、額度和怎麼選。"],
  ["ai-real-jobs-chart: 接下來我會告訴你", "接下來我會告訴你，這個測驗在量什麼、為什麼公司還是照樣裁員，還有三個問題，讓你知道這對你的工作代表什麼。"],
  ["ai-price-war: 先…再…最後", "這支影片，我們跟著價目表一格一格讀。先讀懂這八個價格。再算三種用量的每月帳單。最後拆開新聞裡的三個數字。"],
  ["openai-agents-broke-in: 這集就來講 A、B，還有 C", "這集就來講發生了什麼、代理為什麼沒人叫也會這樣做，還有把你的代理關好的三道牆。"],
  ["ai-bug-fix-pr-review: 我帶你看 A、B 與 C", "AI 送來一份修補程式，你會直接合併嗎？我帶你看需求、差異與回歸，三道關都要過。"],
  ["ai-citation-check: 跟我用三步，最後", "只看連結有沒有，你可能會把錯誤轉出去。跟我用三步拆開，最後一起把答案修好。"],
  ["rtx-spark: 這集算 A。再看 B，還有 C", "兩句都對，差在一個你算得出來的數字。這集用它算出裝得下什麼。再看決定速度的數字，還有能不能取代訂閱。"],
  ["why-openai-killed-sora: 這集攤開 A、B，和 C", "這集攤開 OpenAI 的原話、各家一秒的價錢，和付錢前要查的兩個頁面。"],
];
const SHIPPED_HOOKS = [
  ["ai-coding-tools-same-task", "三支工具做同一題，兩支修好、一支卡登入。一起看差異和測試，再決定哪支適合你。先看真實結果，再談選擇。先講限制：這只是一次小型試跑，不是能力排名。"],
  ["gpt6-vs-opus55-worth-paying", "看跑分挑，會花冤枉錢；看價格挑，做出來的還要重做。所以我拿三件每月真的會做的事，照今天的官方價，每個模型都算一遍。贏家不是最聰明的模型。算式跟三個問題都在這，讓它變成你的算式。首先，把各家的價目表排在一起看，數字都是今天從各家自己的定價頁上看到的。"],
  ["google-vids-free-ai-video-omni-1-1", "這個免費的 AI 影片工具，有五件事，Google 的公告沒有寫清楚。答案散在其他官方頁面，這支影片幫你找齊。那它到底是什麼？先用一句話講清楚。"],
  ["siri-ai-ios-27-how-to-get-it", "Apple 的支援頁面，至少列了這五個來源。訊息和郵件。行事曆。備忘錄和提醒事項。那三個助理放在一起，差在哪？先把三個助理放進一張表，看它們怎麼拿到你的資料。"],
];

test("the shipped openings' tables of contents warn and the shipped hooks do not", () => {
  const opening = (text) => {
    const long = closed(stretched());
    long.scenes[0].lines[0].text = text;
    long.scenes[0].lines[1].text = "這一句是開場的第二句。";
    return lintVideo(long, context()).warnings.filter((warning) => /table of contents/.test(warning.message)).map((warning) => warning.path);
  };
  for (const [label, text] of SHIPPED_TOC) assert.deepEqual(opening(text), ["scenes[0]"], label);
  for (const [label, text] of SHIPPED_HOOKS) assert.deepEqual(opening(text), [], label);
  // The announcement needs its list: one item is a promise, not a table of contents.
  assert.equal(announcesList("答案散在其他官方頁面，這支影片幫你找齊。那它到底是什麼？"), false);
  assert.equal(announcesList("這支告訴你它貴在哪。"), false);
  assert.equal(announcesList("這集攤開 OpenAI 的原話、各家一秒的價錢，和付錢前要查的兩個頁面。"), true);
});

test("the thumbnail headline is read as the qa stage will read it, as warnings under thumbnail: six characters, two Latin words, no break inside a word, not the title again; a series' own thumbnail, a compilation's title and another narration language are left alone", () => {
  for (const example of [fixture(), dramaFixture(), storyFixture(), explainerFixture(), enFixture()]) assert.deepEqual(thumbnailHeadlineProblems(example), [], "the examples keep the rule");
  const doc = dramaFixture();
  doc.thumbnail.data.headline = "精衛為什麼填海";
  const problems = thumbnailHeadlineProblems(doc);
  assert.deepEqual(problems.map((problem) => problem.path), ["thumbnail", "thumbnail", "thumbnail"]);
  assert.match(problems[0].message, /^the headline counts 7 characters \(a Latin word or a number counts one\); at most 6 read at a glance, so say one thing in six \(qa fails it\)$/);
  assert.match(problems[1].message, /^a line break falls inside the word 「為什麼」; put \\n where a word ends \(qa fails it\)$/);
  assert.match(problems[2].message, /^the headline repeats the title: 「精衛為什麼」 is in the title's first 10 characters; say what the title does not$/);
  const linted = lintVideo(doc, context({ brief: dramaBrief() }));
  assert.deepEqual(linted.errors, [], "a warning for the writer, never a block");
  assert.deepEqual(linted.warnings.filter((warning) => warning.path === "thumbnail").map((warning) => warning.message), problems.map((problem) => problem.message));
  doc.thumbnail.data.headline = "Gemini 3 Pro 來了";
  assert.match(thumbnailHeadlineProblems(doc)[0].message, /^the headline has 3 Latin words or numbers \(Gemini, 3, Pro\); at most 2 fit the column \(qa fails it\)$/);
  for (const headline of ["Anthropic", "Perplexity 來了", "Microsoft\n買了"]) {
    doc.thumbnail.data.headline = headline;
    assert.deepEqual(thumbnailHeadlineProblems(doc).map((problem) => problem.message), ["the headline shrinks to about 21 px at 320 px wide; at least 24 px reads on a phone, so shorten it (qa fails it)"], `「${headline}」: a Latin word of eight or more letters is wider than the column at the renderer's floor, the qa stage's fourth rule`);
  }
  doc.thumbnail.data.headline = "ChatGPT 有 Claude";
  assert.deepEqual(thumbnailHeadlineProblems(doc), [], "two short Latin words and a glyph fit");
  doc.thumbnail.data.headline = "填不完的海";
  doc.thumbnail.variants = [{ data: { headline: "精衛為什麼填海" } }, { data: { tag: "山海經" } }];
  assert.deepEqual(thumbnailHeadlineProblems(doc).map((problem) => problem.path), ["thumbnail.variants (b)", "thumbnail.variants (b)", "thumbnail.variants (b)"], "the B and C variants are read on their own headline; C has A's");
  delete doc.thumbnail.variants;
  const compilation = { ...doc, compilation: { series: "jingwei", episodes: ["e1"] }, youtube: { ...doc.youtube, title: "精衛填海 全集：第一部完整版" }, thumbnail: { template: "thumb", data: { headline: "精衛填海\n全集" } } };
  assert.deepEqual(thumbnailHeadlineProblems(compilation), [], "a compilation's headline is its series' name, which opens the title by design");
  compilation.thumbnail.data.headline = "精衛填海全集第一部";
  const held = thumbnailHeadlineProblems(compilation).map((problem) => problem.message);
  assert.match(held[0], /^the headline counts 9 characters/, "the length still holds a compilation");
  assert.ok(held.every((message) => !/repeats the title/.test(message)));
  const explainer = explainerFixture();
  explainer.thumbnail.data.headline = "一二三四五六七八九";
  assert.deepEqual(thumbnailHeadlineProblems(explainer), [], "a series' own thumbnail has its own length, checked where it is drawn");
  const heimaoCurio = { ...doc, thumbnail: { template: "thumb", data: { layout: "heimao-left", headline: "杜比憑什麼躺著賺？", sub: "93%營收都是授權費" } } };
  assert.deepEqual(thumbnailHeadlineProblems(heimaoCurio), [], "heimao-left allows up to 10 units on one top line without triggering the 6-unit narrow-column warning");
  const heimaoStw = { ...explainer, thumbnail: { template: "thumb", data: { layout: "heimao", headline: "GPS慢38微秒會怎樣？", sub: "一天定位直接歪十公里" } } };
  assert.deepEqual(thumbnailHeadlineProblems(heimaoStw), [], "heimao counts Latin words/numbers as 1 unit on So That's Why too");
  const heimaoBroken = { ...explainer, thumbnail: { template: "thumb", data: { layout: "heimao", headline: "兩行\n標題" } } };
  assert.match(thumbnailHeadlineProblems(heimaoBroken)[0].message, /one top line \(put the second line in sub\)/);
  const impactCurio = { ...doc, thumbnail: { template: "thumb", data: { layout: "impact-right", headline: "免費送吐司", sub: "竟賺18%！" } } };
  assert.deepEqual(thumbnailHeadlineProblems(impactCurio), [], "impact-right allows up to 8 units on 1–2 lines");
  const impactStw = { ...explainer, thumbnail: { template: "thumb", data: { layout: "impact-left", headline: "賣破2億把", sub: "為何慘賠？" } } };
  assert.deepEqual(thumbnailHeadlineProblems(impactStw), [], "impact-left works on So That's Why too");
  const impactTooLong = { ...explainer, thumbnail: { template: "thumb", data: { layout: "impact-right", headline: "一二三四五六七八九" } } };
  assert.match(thumbnailHeadlineProblems(impactTooLong)[0].message, /counts 9 characters.*at most 8 on the panel/);
  const english = enFixture();
  english.thumbnail.data.headline = "Not the top one, and not the cheapest either";
  assert.deepEqual(thumbnailHeadlineProblems(english), [], "the rules are written for a zh-TW headline");
  assert.deepEqual(thumbnailHeadlineProblems({ ...doc, thumbnail: undefined }), []);
});

test("the translated titles' channel warnings sit under youtube/<locale>, which the QA captions item does not read", () => {
  const long = closed(stretched());
  const lines = Object.fromEntries([...eachLine(long)].map(({ line }) => [line.id, { text: "x", source_hash: textHash(line.text) }]));
  const chapters = Object.fromEntries(long.scenes.filter((scene) => scene.chapter).map((scene) => [scene.id, "C"]));
  // 78 ASCII characters: 39 full-width, past the phone list's 36 and well within YouTube's 100.
  const title = "Why OpenAI killed Sora: the official reason and every rival's per-second price";
  const current = { title, description: "D", tags: ["AI"], chapters, source_hashes: sourceHashes(long), lines };
  const warnings = lintVideo(long, context({ translations: { en: current } })).warnings;
  assert.deepEqual(warnings.map((warning) => warning.path), ["youtube/en"]);
  assert.match(warnings[0].message, /^en\.title: 39 full-width characters wide/);
  const item = captionsItem({ lintWarnings: warnings, manifest: { locales: { "zh-TW": {}, en: {} } }, current: true, locales: ["zh-TW", "en"], hasCaptionFile: () => true });
  assert.equal(item.ok, true, item.detail);
  // The package's own refusals stay under i18n/<locale>.json, where the captions item fails them.
  const refused = lintVideo(long, context({ translations: { en: { ...current, title: "a<b>" } } })).warnings;
  assert.deepEqual(refused.map((warning) => warning.path), ["i18n/en.json"]);
  assert.match(refused[0].message, /package refuses it/);
  assert.equal(captionsItem({ lintWarnings: refused, manifest: { locales: { "zh-TW": {}, en: {} } }, current: true, locales: ["zh-TW", "en"], hasCaptionFile: () => true }).ok, false);
});

// A tutorial's one promise sentence (teaching-flow.md §一, 2026-10-21): the two reference
// tutorials open on what the viewer will be able to do; a table of contents still warns.
test("a tutorial's promise sentence is not a table of contents; sections and ordinals still are", () => {
  const opening = (text, category) => {
    const long = closed(stretched());
    if (category) long.category = category;
    long.scenes[0].lines[0].text = text;
    long.scenes[0].lines[1].text = "這一句是開場的第二句。";
    return lintVideo(long, context()).warnings.filter((warning) => /table of contents/.test(warning.message)).map((warning) => warning.path);
  };
  const skill = "今天不講艱深的東西，就用一個生活上的比喻，帶你幾分鐘把 Skill 完全搞懂。最後再教你在網頁版自己加一本。";
  const codex = "所以這支影片我會告訴你 Codex 是什麼，然後帶你學會四個一定要知道的基本功：專案、權限、上下文和 AGENTS.md。";
  assert.deepEqual(opening(skill, "tutorial"), []);
  assert.deepEqual(opening(codex, "tutorial"), []);
  assert.deepEqual(opening(codex, "explainer"), ["scenes[0]"], "the story route keeps its condensation");
  assert.deepEqual(opening(codex), ["scenes[0]"], "no category is the story route");
  assert.deepEqual(opening(skill), [], "one deliverable and no list was never a table of contents");
  assert.deepEqual(opening("接下來分成三段，帶你學會怎麼用。", "tutorial"), ["scenes[0]"], "sections named as such");
  assert.deepEqual(opening("第一，先看價格。第二，再看額度。最後，教你怎麼選。", "tutorial"), ["scenes[0]"], "an ordinal run");
  assert.deepEqual(opening("接下來我會告訴你，這個測驗在量什麼、為什麼公司還是照樣裁員，還有三個問題。", "tutorial"), ["scenes[0]"], "an announcement with no promise verb");
});

test("a manga shot held past 4 seconds on one picture is warned, as an estimate; the other tiers are not read (docs/videos/BINGE.md §畫面等級)", async () => {
  const { MANGA_SHOT_MAX_SECONDS, mangaShotLengthProblems } = await import("./lint.mjs");
  const { isShot } = await import("./drama.mjs");
  assert.equal(MANGA_SHOT_MAX_SECONDS, 4);
  // The drama fixture's opening shot narrates two sentences, about nine estimated seconds on one picture.
  const manga = episode();
  manga.series.visual_tier = "manga";
  for (const scene of manga.doc.scenes) if (isShot(scene)) scene.data.visual = "still";
  const warned = lintVideo(manga.doc, manga.context);
  assert.deepEqual(warned.errors, []);
  const held = warned.warnings.filter((warning) => /holds one picture for about/.test(warning.message));
  assert.ok(held.length >= 1, "a long manga shot is warned");
  assert.match(held[0].message, /^shot opening holds one picture for about \d+\.\d s; the manga tier cuts every 2 to 3.5 s, at most 4: give the shot one line and move the rest to a new picture \(docs\/videos\/BINGE.md §畫面等級\) \(estimated; the synthesized timeline decides\)$/);
  assert.equal(held[0].path, "scenes[0]");
  // One short line a shot, as the tier's rule asks, and nothing is warned.
  const brisk = structuredClone(manga.doc);
  for (const scene of brisk.scenes) if (isShot(scene)) scene.lines = [{ ...scene.lines[0], text: "叮。是否安裝？" }];
  assert.deepEqual(mangaShotLengthProblems(brisk, estimateTimeline(brisk)), []);
  // The clips tier plays the same long shots as clips, and no shot length is read.
  const clips = episode();
  clips.series.visual_tier = "clips";
  assert.deepEqual(lintVideo(clips.doc, clips.context).warnings.filter((warning) => /holds one picture/.test(warning.message)), []);
  assert.deepEqual(mangaShotLengthProblems(clips.doc, null), []);
});
