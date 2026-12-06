import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { EXIT, main } from "./cli.mjs";
import { sandbox } from "./core/fixtures/load.mjs";

// The fixture videos run seconds; the eight-minute floor has tests of its own.
process.env.VIDEO_MIN_EPISODE_MINUTES ??= "0";

function capture(overrides = {}) {
  const out = { stdout: "", stderr: "" };
  const ctx = { stdout: { write: (text) => (out.stdout += text) }, stderr: { write: (text) => (out.stderr += text) }, ...overrides };
  return { out, ctx };
}

test("lexicon-pull merges the pulled Drive lexicon into the one file lint reads, and run-time additions stay out of the pull cache", async () => {
  const { mergeSharedLexicon } = await import("./core/lexicon-store.mjs");
  const { driveLexiconFile, lexiconFile } = await import("./core/paths.mjs");
  const box = sandbox();
  const file = path.join(box.dir, "video.json");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  const line = doc.scenes.flatMap((scene) => scene.lines ?? [])[0];
  line.text = `${line.text} Zyxqdrive Zyxqlocal`;
  writeFileSync(file, JSON.stringify(doc, null, 2));
  const lint = async () => { const { out, ctx } = capture({ root: box.root }); await main(["lint", "--slug", box.slug, "--json"], ctx); return JSON.stringify(JSON.parse(out.stdout).errors); };
  assert.match(await lint(), /Zyxqdrive/);

  const usage = capture({ root: box.root });
  assert.equal(await main(["lexicon-pull"], usage.ctx), EXIT.usage, "nothing pulled yet");

  const pulled = driveLexiconFile(box.root);
  mkdirSync(path.dirname(pulled), { recursive: true });
  const working = JSON.parse(readFileSync(lexiconFile(box.root), "utf8"));
  const drive = { schema_version: 1, terms: { ...working.terms, Zyxqdrive: "drive" } };
  writeFileSync(pulled, JSON.stringify(drive));
  mergeSharedLexicon(box.root, { Zyxqlocal: null });
  const { out, ctx } = capture({ root: box.root });
  assert.equal(await main(["lexicon-pull"], ctx), EXIT.ok, out.stdout);
  assert.match(out.stdout, /1 added/);
  assert.match(out.stdout, /only here, not on Drive.*Zyxqlocal/);
  assert.equal(await lint(), "[]", "lint sees both the Drive term and the run-time one");
  assert.deepEqual(JSON.parse(readFileSync(pulled, "utf8")), drive, "the pull cache is never written");

  writeFileSync(pulled, JSON.stringify({ schema_version: 1, terms: { "8B": null } }));
  const bad = capture({ root: box.root });
  assert.equal(await main(["lexicon-pull"], bad.ctx), EXIT.lint);
  assert.match(bad.out.stdout, /starts with a Latin letter/);
  assert.equal(await lint(), "[]", "a refused Drive copy leaves the working lexicon as it was");
});
