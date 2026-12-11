#!/usr/bin/env node
// node tools/article-capture/cli.mjs --plan <plan.json> --workspace <pack workspace> [--check]
//   [--channel chrome] [--profile <dir>]
//
// --check validates the plan and opens no browser. --profile is a persistent browser profile,
// for a page that only shows the thing behind a sign-in the owner has already done there.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { capturePlan, planProblems } from "./capture.mjs";

const { values } = parseArgs({
  options: {
    plan: { type: "string" }, workspace: { type: "string" }, check: { type: "boolean", default: false },
    channel: { type: "string" }, profile: { type: "string" },
  },
});
if (!values.plan || (!values.check && !values.workspace)) {
  process.stderr.write("usage: cli.mjs --plan <plan.json> --workspace <pack workspace> [--check] [--channel chrome] [--profile <dir>]\n");
  process.exit(2);
}
const plan = JSON.parse(readFileSync(values.plan, "utf8"));
const problems = planProblems(plan);
if (problems.length) {
  process.stderr.write(`${problems.map((line) => `- ${line}`).join("\n")}\n`);
  process.exit(1);
}
if (values.check) {
  process.stdout.write(`plan ok: ${plan.shots.length} shot(s) for ${plan.slug}\n`);
  process.exit(0);
}
try {
  const result = await capturePlan(plan, values.workspace, { channel: values.channel, profile: values.profile, log: (line) => process.stderr.write(line) });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}
