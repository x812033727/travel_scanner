import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { capturePlan, planProblems, shotBlock } from "./article-capture/capture.mjs";

const steps = (url = "https://example.com/settings") => [
  { action: "goto", url },
  { action: "mask", selector: ".account-email" },
  { action: "capture" },
];
const plan = () => ({
  slug: "chatgpt-memory-off",
  shots: [
    { id: "step-01", alt: "設定頁的資料控制區塊", caption: "關掉記憶的開關在這裡", steps: steps() },
    { id: "step-02", alt: "確認對話框", steps: steps("https://example.com/confirm") },
  ],
});

test("a plan that names its article, its shots and what each shows can run", () => {
  assert.deepEqual(planProblems(plan()), []);
});

test("a plan says what is wrong with each shot", () => {
  const bad = plan();
  bad.slug = "Not A Slug";
  bad.shots[0].alt = " ";
  bad.shots[1].id = "step-01";
  bad.shots.push({ id: "two-stills", alt: "x", steps: [...steps(), { action: "capture" }] });
  bad.shots.push({ id: "local", alt: "x", steps: steps("http://localhost:3000/") });
  bad.shots.push({ id: "typed", alt: "x", steps: [{ action: "goto", url: "https://example.com/" }, { action: "fill", selector: "#password", value: "hunter2" }, { action: "capture" }] });
  const problems = planProblems(bad).join("\n");
  assert.match(problems, /slug must be the article's slug/);
  assert.match(problems, /shots\[0\] \(step-01\): alt must say/);
  assert.match(problems, /shots\[1\] \(step-01\): id is used twice/);
  assert.match(problems, /two-stills\): one shot takes one still/);
  // The screencast rules still apply: no private hosts, no typing into a password field.
  assert.match(problems, /shots\[3\] \(local\): steps\[0\]/);
  assert.match(problems, /shots\[4\] \(typed\): steps\[1\]/);
  assert.deepEqual(planProblems({ slug: "a", shots: [] }), ["shots must be 1 to 40 entries"]);
});

test("a shot becomes an image block ingest can finish", () => {
  assert.deepEqual(shotBlock("chatgpt-memory-off", plan().shots[0]), {
    type: "image", src: "/guides/chatgpt-memory-off/step-01.webp", alt: "設定頁的資料控制區塊", width: 1, height: 1, caption: "關掉記憶的開關在這裡",
  });
  assert.equal("caption" in shotBlock("a", plan().shots[1]), false);
});

test("a run writes each still, records where and when it was taken, and keeps other manifest entries", async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), "article-capture-"));
  writeFileSync(path.join(workspace, "images.json"), JSON.stringify({ hero: { title: "File:Desk.jpg" }, screenshots: { old: { file: "old.png" } } }));
  let closed = 0;
  const open = async () => ({ newDriver: async () => ({}), close: async () => { closed += 1; } });
  const run = async (data) => ({ captures: [{ png: Buffer.from(`png:${data.steps[0].url}`), url: data.steps[0].url }] });
  const result = await capturePlan(plan(), workspace, { open, run, today: () => "2026-12-11" });
  assert.deepEqual(result.shots.map((shot) => shot.file), ["step-01.png", "step-02.png"]);
  assert.equal(closed, 1);
  assert.equal(readFileSync(path.join(workspace, "step-02.png"), "utf8"), "png:https://example.com/confirm");
  const manifest = JSON.parse(readFileSync(path.join(workspace, "images.json"), "utf8"));
  assert.deepEqual(manifest.hero, { title: "File:Desk.jpg" });
  assert.deepEqual(manifest.screenshots, {
    old: { file: "old.png" },
    "step-01": { file: "step-01.png", taken_on: "2026-12-11", source_url: "https://example.com/settings" },
    "step-02": { file: "step-02.png", taken_on: "2026-12-11", source_url: "https://example.com/confirm" },
  });
  assert.equal(JSON.parse(readFileSync(path.join(workspace, "capture-blocks.json"), "utf8")).length, 2);
  assert.equal(JSON.parse(readFileSync(path.join(workspace, "capture-plan.json"), "utf8")).slug, "chatgpt-memory-off");
});

test("a shot that fails keeps the stills before it, closes the browser and opens nothing for a bad plan", async () => {
  const workspace = mkdtempSync(path.join(tmpdir(), "article-capture-"));
  let opened = 0;
  let closed = 0;
  const open = async () => { opened += 1; return { newDriver: async () => ({}), close: async () => { closed += 1; } }; };
  const run = async (data) => {
    if (data.steps[0].url.endsWith("/confirm")) throw new Error("steps[1] mask: matches nothing");
    return { captures: [{ png: Buffer.from("png"), url: data.steps[0].url }] };
  };
  await assert.rejects(capturePlan(plan(), workspace, { open, run, today: () => "2026-12-11" }), /matches nothing/);
  assert.equal(closed, 1);
  const manifest = JSON.parse(readFileSync(path.join(workspace, "images.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.screenshots), ["step-01"]);
  await assert.rejects(capturePlan({ slug: "x", shots: [] }, workspace, { open, run }), /the plan cannot run/);
  assert.equal(opened, 1);
});
