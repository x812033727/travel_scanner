import assert from "node:assert/strict";
import test from "node:test";
import { applySpokenLexicon, evaluateLine } from "./audit-zhtw-audio.mjs";

test("catches G797-style CJK mispronunciation (鯖魚 -> 生魚) as a blocker", () => {
  const res = evaluateLine({
    id: "p021",
    speaker: "chief",
    intended: "鯖魚、秋刀魚和野生鮭再吃蝦。",
    heard: "生魚、秋刀魚和野生鮭再吃蝦。",
    duration: 2.8,
  });
  assert.equal(res.severity, "blocker");
  assert.ok(res.issues.some((i) => i.startsWith("mispronunciation:鯖(") && i.includes("->生(")));
});

test("passes true homophones cleanly and downgrades tone-only diffs to warn", () => {
  const passRes = evaluateLine({
    id: "p044",
    speaker: "chief",
    intended: "係數拉高到零點八，它就是這樣。",
    heard: "細數拉高到0.8，他就是這樣。",
    duration: 2.6,
  });
  assert.equal(passRes.severity, "pass");
  assert.deepEqual(passRes.issues, []);

  const toneRes = evaluateLine({
    id: "p100a",
    speaker: "chief",
    intended: "特別是李斯特菌。",
    heard: "特別是李斯特俊。",
    duration: 1.6,
  });
  assert.equal(toneRes.severity, "warn");
  assert.ok(toneRes.issues.some((i) => i.startsWith("tone_diff:")));
});

test("catches truncated/dropped endings and double-readings as blockers", () => {
  const dropped = evaluateLine({
    id: "p050",
    intended: "這才是真正讓食物變質的主因。",
    heard: "這才是真正讓食物",
    duration: 2.2,
  });
  assert.equal(dropped.severity, "blocker");
  assert.ok(dropped.issues.some((i) => i.startsWith("dropped:")));

  const doubled = evaluateLine({
    id: "p051",
    intended: "關機放著不動。",
    heard: "關機放著不動關機放著不動。",
    duration: 2.5,
  });
  assert.equal(doubled.severity, "blocker");
  assert.ok(doubled.issues.some((i) => i.startsWith("extra_or_double:")));
});

test("catches empty transcript and CPS outliers as blockers", () => {
  const empty = evaluateLine({ id: "p060", intended: "測試一句。", heard: "", duration: 1.0 });
  assert.equal(empty.severity, "blocker");
  assert.ok(empty.issues.includes("empty_transcript"));

  const tooSlow = evaluateLine({ id: "p061", intended: "這是一句正常測試。", heard: "這是一句正常測試。", duration: 5.0 });
  assert.equal(tooSlow.severity, "blocker");
  assert.ok(tooSlow.issues.some((i) => i.startsWith("cps_outlier:")));
});

test("applySpokenLexicon applies whole-word Latin and longest-first CJK overrides without mutating captions", () => {
  const orig = "東京超過三成案例來自醋漬鯖魚，IEC 標準寫著 IP68。";
  const spoken = applySpokenLexicon(orig, {
    latinTerms: { IEC: "I E C", IP68: "I P 六八" },
    cjkOverrides: { "鯖魚": "青魚", "醋漬鯖魚": "醋漬青魚" },
  });
  assert.equal(spoken, "東京超過三成案例來自醋漬青魚，I E C 標準寫著 I P 六八。");
  assert.ok(orig.includes("鯖魚"));
});

test("downgrades Taiwan soft retroflex/nasal merges to warn while keeping real misreads as blockers", () => {
  const soft = evaluateLine({
    id: "p005",
    intended: "台灣全印有效日期，過期仍可能好吃，別早丟零食。",
    heard: "台灣全應有效日期，過期人可能好吃，別找丟臨時。",
    duration: 4.2,
  });
  assert.equal(soft.severity, "warn");
  assert.ok(soft.issues.some((i) => i.startsWith("tw_accent_soft:")));

  const realErr = evaluateLine({
    id: "p056",
    intended: "美國食藥局有組數據。",
    heard: "美國消防局有組數據。",
    duration: 2.0,
  });
  assert.equal(realErr.severity, "blocker");
  assert.ok(realErr.issues.some((i) => i.startsWith("mispronunciation:")));
});
