// Take the screenshots of an article and hand them to the content pack.
//
// A plan names an article and its shots. Each shot is a list of the same steps a screencast
// scene uses (tools/video/screencast/steps.mjs: goto, wait, click, fill, mask, capture), so the
// rules that protect a video still protect an article: public https pages only, no typing into
// a password or personal field, no still while a password field holds a value, and masks drawn
// before the still is taken.
//
// The output goes into the article's pack workspace, where `pack_cli ingest` reads it:
//   <id>.png             one still per shot
//   images.json          gains screenshots.<id> = { file, taken_on, source_url }
//   capture-blocks.json  the image blocks to place in pack.json, one per shot
//
// The tool takes pictures; it does not decide what an article claims. A first-person sentence
// ("we asked each model the same question") is true only if the plan that produced its
// screenshot is kept beside the article, so the plan file is copied into the workspace too.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

import { openScreencastBrowser } from "../video/screencast/browser.mjs";
import { runSteps } from "../video/screencast/runner.mjs";
import { stepProblems } from "../video/screencast/steps.mjs";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SHOTS = 40;
export const ALT_MAX = 200;
export const CAPTION_MAX = 300;

const isText = (value) => typeof value === "string" && value.trim().length > 0;

/** Everything wrong with a plan, as sentences that name the shot; empty when it can run. */
export function planProblems(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return ["the plan must be an object with slug and shots"];
  const problems = [];
  if (!isText(plan.slug) || !SLUG.test(plan.slug)) problems.push("slug must be the article's slug (lowercase letters, digits and hyphens)");
  if (!Array.isArray(plan.shots) || !plan.shots.length || plan.shots.length > MAX_SHOTS) {
    problems.push(`shots must be 1 to ${MAX_SHOTS} entries`);
    return problems;
  }
  const seen = new Set();
  plan.shots.forEach((shot, index) => {
    const where = `shots[${index}]${isText(shot?.id) ? ` (${shot.id})` : ""}`;
    if (!shot || typeof shot !== "object") return problems.push(`${where} must be an object`);
    if (!isText(shot.id) || !SLUG.test(shot.id)) problems.push(`${where}: id must be a file stem like "step-01"`);
    else if (seen.has(shot.id)) problems.push(`${where}: id is used twice`);
    else seen.add(shot.id);
    // The alt text is what a reader who cannot see the picture gets, so the plan writes it,
    // while the page is in front of whoever wrote the steps.
    if (!isText(shot.alt) || [...shot.alt].length > ALT_MAX) problems.push(`${where}: alt must say what the picture shows, in at most ${ALT_MAX} characters`);
    if (shot.caption !== undefined && !(typeof shot.caption === "string" && [...shot.caption].length <= CAPTION_MAX)) problems.push(`${where}: caption must be text of at most ${CAPTION_MAX} characters`);
    for (const problem of stepProblems({ steps: shot.steps })) problems.push(`${where}: ${problem}`);
    const stills = Array.isArray(shot.steps) ? shot.steps.filter((step) => step?.action === "capture").length : 0;
    if (stills > 1) problems.push(`${where}: one shot takes one still; split it into ${stills} shots`);
    return undefined;
  });
  return problems;
}

/** The image block a shot becomes. Width and height are placeholders ingest replaces. */
export function shotBlock(slug, shot) {
  return {
    type: "image",
    src: `/guides/${slug}/${shot.id}.webp`,
    alt: shot.alt.trim(),
    width: 1,
    height: 1,
    ...(shot.caption?.trim() ? { caption: shot.caption.trim() } : {}),
  };
}

const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);

/**
 * Run a plan and write its stills into `workspace`. Returns { shots: [{ id, file, url }] }.
 * `open` and `run` are injectable so the tests need no browser. A failed shot stops the run
 * and nothing is written for it; the shots already taken stay.
 */
export async function capturePlan(plan, workspace, {
  channel, profile, open = openScreencastBrowser, run = runSteps, today = () => new Date().toISOString().slice(0, 10), log = () => {},
} = {}) {
  const problems = planProblems(plan);
  if (problems.length) throw new Error(`the plan cannot run:\n- ${problems.join("\n- ")}`);
  mkdirSync(workspace, { recursive: true });
  const manifestFile = path.join(workspace, "images.json");
  const manifest = readJson(manifestFile, {});
  manifest.screenshots = manifest.screenshots ?? {};
  const taken = [];
  const browser = await open({ channel, profile });
  try {
    for (const shot of plan.shots) {
      log(`capturing ${shot.id}\n`);
      const driver = await browser.newDriver();
      const { captures } = await run({ steps: shot.steps }, driver);
      const [still] = captures;
      if (!still?.url) throw new Error(`${shot.id}: the still has no public page address, so it cannot be credited`);
      const file = `${shot.id}.png`;
      writeFileSync(path.join(workspace, file), still.png);
      manifest.screenshots[shot.id] = { file, taken_on: today(), source_url: still.url };
      // After every shot, so a later failure does not lose the record of the stills on disk.
      writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
      taken.push({ id: shot.id, file, url: still.url });
    }
  } finally {
    await browser.close();
  }
  writeFileSync(path.join(workspace, "capture-blocks.json"), `${JSON.stringify(plan.shots.map((shot) => shotBlock(plan.slug, shot)), null, 2)}\n`);
  writeFileSync(path.join(workspace, "capture-plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
  return { shots: taken };
}
