import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  HOLD_FRESH_MS,
  buildDelegateCommand,
  classifyPath,
  copyTree,
  removeTree,
  detectAgent,
  detectEnvironment,
  finishTask,
  holdBlocks,
  initWorkspace,
  isRcloneRemote,
  listTasks,
  openStore,
  pullWorkspace,
  pushWorkspace,
  resolveDriveTarget,
  sanitizeWorkspaceId,
  saveTask,
  startTask,
  takeTask,
  verifyCapsuleDir,
} from "./workspace-sync.mjs";

function initTempGitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "ws-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test Agent"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "agent@example.com"], { cwd: dir });
  mkdirSync(join(dir, "tasks", "open"), { recursive: true });
  writeFileSync(
    join(dir, "tasks", "open", "2026-11-20-demo.md"),
    "---\nid: 2026-11-20-demo\nbranch: claude/demo-task\n---\n# Demo\n",
    "utf8",
  );
  writeFileSync(join(dir, "README.md"), "# Demo repo\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });
  execFileSync("git", ["checkout", "-q", "-b", "claude/demo-task"], { cwd: dir });
  return dir;
}

/** A Drive folder, a "local work" root per machine, and two identities. */
function sandbox(t) {
  const made = [];
  const temp = (prefix) => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    made.push(d);
    return d;
  };
  t.after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const drive = temp("ws-drive-");
  const machine = (name) => ({ envVars: { WORKSPACE_LOCAL_ROOT: temp(`ws-local-${name}-`) } });
  return { drive, store: openStore(drive), temp, machine };
}

const CLAUDE_PC = { agent: "claude", env: "本機", host: "pc" };
const CODEX_VPS = { agent: "codex", env: "VPS", host: "srv1" };

test("detectAgent identifies Claude, Codex and Gemini from environment variables", () => {
  assert.equal(detectAgent({ CLAUDE_CODE: "1" }), "claude");
  assert.equal(detectAgent({ CODEX_HOME: "/var/lib/mokaair-ai-accounts/codex-a" }), "codex");
  assert.equal(detectAgent({ USER: "antigravity" }), "gemini");
  assert.equal(detectAgent({ WORKSPACE_AGENT: "Codex", USER: "antigravity" }), "codex");
});

test("detectEnvironment tells the PC, the VPS and a cloud session apart", () => {
  assert.equal(detectEnvironment({}, { platform: "win32", exists: () => false }), "本機");
  assert.equal(detectEnvironment({}, { platform: "linux", exists: (p) => p === "/etc/travel-scanner" }), "VPS");
  assert.equal(detectEnvironment({ CLAUDE_CODE_REMOTE: "true" }, { platform: "linux", exists: () => true }), "雲端");
  assert.equal(detectEnvironment({}, { platform: "linux", exists: () => false }), "雲端");
  assert.equal(detectEnvironment({ WORKSPACE_ENV: "Colab" }, { platform: "linux", exists: () => false }), "Colab");
});

test("resolveDriveTarget uses the Drive mount, else the aiworkspace remote (never videobackup, which is AI/備份)", () => {
  assert.equal(resolveDriveTarget(undefined, {}, (p) => p === "G:/我的雲端硬碟/AI"), "G:/我的雲端硬碟/AI/工作區");
  assert.equal(resolveDriveTarget(undefined, {}, () => false), "aiworkspace:");
  assert.equal(resolveDriveTarget(undefined, { WORKSPACE_DRIVE_TARGET: "x:/y" }, () => false), "x:/y");
});

test("isRcloneRemote distinguishes rclone remotes from Windows drive paths and POSIX paths", () => {
  assert.equal(isRcloneRemote("aiworkspace:"), true);
  assert.equal(isRcloneRemote("G:/我的雲端硬碟/AI/工作區"), false);
  assert.equal(isRcloneRemote("C:\\Users\\Public\\workspace"), false);
  assert.equal(isRcloneRemote("/content/drive/MyDrive/AI/工作區"), false);
});

test("classifyPath excludes secrets and rebuildable directories while keeping work files", () => {
  assert.deepEqual(classifyPath(".env"), { excluded: true, reason: "credential-or-secret" });
  assert.deepEqual(classifyPath("apps/web/.env.local"), { excluded: true, reason: "credential-or-secret" });
  assert.deepEqual(classifyPath("oauth-token.json"), { excluded: true, reason: "credential-or-secret" });
  assert.deepEqual(classifyPath("mokaair-backup.key"), { excluded: true, reason: "credential-or-secret" });
  assert.deepEqual(classifyPath("node_modules/pkg/index.js"), { excluded: true, reason: "rebuildable-dependency" });
  assert.deepEqual(classifyPath("apps/api/.venv/pyvenv.cfg"), { excluded: true, reason: "rebuildable-dependency" });
  assert.deepEqual(classifyPath("docs/videos/curio-h01/draft.md"), { excluded: false, reason: null });
  assert.deepEqual(classifyPath("a/../b"), { excluded: true, reason: "invalid-path" });
  assert.deepEqual(classifyPath("notes..v2.md"), { excluded: false, reason: null });
});

test("sanitizeWorkspaceId keeps Chinese names and strips path characters", () => {
  assert.equal(sanitizeWorkspaceId("種田 第2季/e061"), "種田-第2季-e061");
  assert.throws(() => sanitizeWorkspaceId("  "), /cannot be empty/);
});

test("holdBlocks refuses only someone else's fresh hold", () => {
  const now = Date.parse("2026-12-11T10:00:00Z");
  const fresh = { ...CLAUDE_PC, heartbeat: "2026-12-11T09:00:00Z", released: false };
  assert.match(holdBlocks(fresh, CODEX_VPS, now), /claude @ 本機/);
  assert.equal(holdBlocks(fresh, CLAUDE_PC, now), null);
  assert.equal(holdBlocks({ ...fresh, released: true }, CODEX_VPS, now), null);
  const stale = { ...fresh, heartbeat: new Date(now - HOLD_FRESH_MS - 1000).toISOString() };
  assert.equal(holdBlocks(stale, CODEX_VPS, now), null);
});

test("a task moves from Claude on the PC to Codex on the VPS with its git work and files intact", (t) => {
  const box = sandbox(t);
  const repoA = initTempGitRepo();
  const repoB = initTempGitRepo();
  t.after(() => [repoA, repoB].forEach((d) => rmSync(d, { recursive: true, force: true })));
  const pc = box.machine("pc");
  const vps = box.machine("vps");

  // Claude starts the task on the PC with an existing work folder.
  const work = box.temp("ws-work-");
  mkdirSync(join(work, "研究"), { recursive: true });
  writeFileSync(join(work, "研究", "大綱.md"), "第一幕\n", "utf8");
  writeFileSync(join(work, "clip.bin"), Buffer.from([0, 1, 2, 3]));
  writeFileSync(join(work, ".env"), "KEY=secret\n", "utf8");
  mkdirSync(join(work, "node_modules", "x"), { recursive: true });
  writeFileSync(join(work, "node_modules", "x", "i.js"), "x\n", "utf8");

  const started = startTask(repoA, "demo-任務", {
    store: box.store, ...CLAUDE_PC, ...pc, title: "示範任務", files: work, now: "2026-12-11T01:00:00Z",
  });
  assert.equal(started.task.code, true);
  assert.equal(started.task.branch, "claude/demo-task");
  assert.ok(existsSync(join(box.drive, "_START-HERE.md")));
  assert.deepEqual(readdirSync(join(box.drive, "demo-任務", "檔案")).sort(), ["clip.bin", "研究"]);

  // More work, then save: an uncommitted repo change, a new file, a deleted file.
  writeFileSync(join(repoA, "README.md"), "# Demo repo\nEdited by Claude\n", "utf8");
  writeFileSync(join(work, "研究", "第二幕.md"), "第二幕\n", "utf8");
  rmSync(join(work, "clip.bin"));
  const saved = saveTask(repoA, "demo-任務", {
    store: box.store, ...CLAUDE_PC, ...pc, note: "第二幕寫完，下一步：查核", now: "2026-12-11T02:00:00Z",
  });
  assert.equal(saved.files.total, 2);
  assert.equal(saved.files.uploaded, 1);
  assert.equal(saved.files.removed, 1);
  assert.equal(existsSync(join(box.drive, "demo-任務", "檔案", "clip.bin")), false);
  assert.equal(existsSync(join(box.drive, "demo-任務", "檔案", ".env")), false);

  // Codex on the VPS is refused while Claude's heartbeat is fresh...
  assert.throws(
    () => takeTask(repoB, "demo-任務", { store: box.store, ...CODEX_VPS, ...vps, now: "2026-12-11T03:00:00Z" }),
    /in use: claude @ 本機/,
  );

  // ...and takes over once Claude releases.
  saveTask(repoA, "demo-任務", { store: box.store, ...CLAUDE_PC, ...pc, release: true, note: "額度用完", now: "2026-12-11T03:10:00Z" });
  execFileSync("git", ["checkout", "-q", "main"], { cwd: repoB });
  const taken = takeTask(repoB, "demo-任務", { store: box.store, ...CODEX_VPS, ...vps, now: "2026-12-11T03:20:00Z" });

  assert.equal(taken.previousHolder.released, true);
  assert.equal(taken.code.meta.branch, "claude/demo-task");
  assert.equal(readFileSync(join(repoB, "README.md"), "utf8").replace(/\r\n/g, "\n"), "# Demo repo\nEdited by Claude\n");
  assert.equal(taken.files.total, 2);
  assert.equal(readFileSync(join(taken.filesDir, "研究", "第二幕.md"), "utf8"), "第二幕\n");
  assert.ok(taken.progress.some((line) => line.includes("第二幕寫完，下一步：查核")));
  assert.ok(taken.progress.some((line) => line.includes("release｜額度用完")));
  assert.match(taken.taskMarkdown, /# 示範任務/);

  const hold = JSON.parse(readFileSync(join(box.drive, "demo-任務", "持有.json"), "utf8"));
  assert.deepEqual([hold.agent, hold.env, hold.released], ["codex", "VPS", false]);

  // Now Claude is the one refused, unless it forces.
  assert.throws(
    () => saveTask(repoA, "demo-任務", { store: box.store, ...CLAUDE_PC, ...pc, now: "2026-12-11T03:30:00Z" }),
    /Not saving demo-任務: codex @ VPS/,
  );

  // The index lists it as in progress by Codex.
  const rows = listTasks({ store: box.store, now: "2026-12-11T03:30:00Z" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "進行中");
  assert.equal(rows[0].holder, "codex｜VPS");
  assert.match(readFileSync(join(box.drive, "_索引.md"), "utf8"), /\| demo-任務 \| 示範任務 \| 進行中 \|/);

  // Done moves it out of the way.
  finishTask("demo-任務", { store: box.store, ...CODEX_VPS, now: "2026-12-11T04:00:00Z" });
  assert.ok(existsSync(join(box.drive, "_完成", "demo-任務", "進度.md")));
  assert.equal(listTasks({ store: box.store, dryRun: true }).length, 0);
});

test("a stale hold can be taken without --force, and a fresh one with it", (t) => {
  const box = sandbox(t);
  const repo = initTempGitRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  startTask(repo, "files-only", { store: box.store, ...CLAUDE_PC, ...box.machine("a"), code: false, now: "2026-12-11T01:00:00Z" });

  const fresh = takeTask(repo, "files-only", { store: box.store, ...CODEX_VPS, ...box.machine("b"), force: true, now: "2026-12-11T01:30:00Z" });
  assert.equal(fresh.code, null);
  assert.ok(fresh.progress.at(-1).includes("take --force"));

  const later = new Date(Date.parse("2026-12-11T01:30:00Z") + HOLD_FRESH_MS + 60_000).toISOString();
  const stale = takeTask(repo, "files-only", { store: box.store, ...CLAUDE_PC, ...box.machine("c"), now: later });
  assert.ok(stale.progress.at(-1).includes("｜take｜"));
});

test("take refuses files that do not match the manifest", (t) => {
  const box = sandbox(t);
  const repo = initTempGitRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const work = box.temp("ws-work-");
  writeFileSync(join(work, "a.txt"), "original\n", "utf8");
  startTask(repo, "tamper", { store: box.store, ...CLAUDE_PC, ...box.machine("a"), files: work, code: false });
  saveTask(repo, "tamper", { store: box.store, ...CLAUDE_PC, ...box.machine("a"), files: work, release: true });
  writeFileSync(join(box.drive, "tamper", "檔案", "a.txt"), "corrupted\n", "utf8");
  assert.throws(
    () => takeTask(repo, "tamper", { store: box.store, ...CODEX_VPS, ...box.machine("b") }),
    /1 file\(s\) differ from 檔案清單\.json: a\.txt/,
  );
});

test("verifyCapsuleDir rejects a tampered untracked file", (t) => {
  const box = sandbox(t);
  const repo = initTempGitRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));

  writeFileSync(join(repo, "draft.txt"), "original content\n", "utf8");
  pushWorkspace(repo, { store: box.store, id: "tamper-check", agent: "codex" });
  const capsuleDir = join(box.drive, "tamper-check", "code");
  writeFileSync(join(capsuleDir, "untracked", "draft.txt"), "corrupted content\n", "utf8");
  assert.throws(() => verifyCapsuleDir(capsuleDir), /SHA-256 mismatch for draft\.txt/);
});

test("pullWorkspace still restores a capsule pushed on its own", (t) => {
  const box = sandbox(t);
  const repoA = initTempGitRepo();
  const repoB = initTempGitRepo();
  t.after(() => [repoA, repoB].forEach((d) => rmSync(d, { recursive: true, force: true })));
  mkdirSync(join(repoA, "scratch"), { recursive: true });
  writeFileSync(join(repoA, "scratch", "notes.md"), "Scene 1\n", "utf8");
  writeFileSync(join(repoA, ".env.local"), "SECRET_KEY=x\n", "utf8");
  const pushed = pushWorkspace(repoA, { store: box.store, agent: "claude", note: "Gemini please audit" });
  assert.equal(pushed.meta.workspaceId, "2026-11-20-demo");
  assert.ok(pushed.meta.excluded.some((e) => e.path === ".env.local"));
  execFileSync("git", ["checkout", "-q", "main"], { cwd: repoB });
  const pulled = pullWorkspace(repoB, "2026-11-20-demo", { store: box.store });
  assert.match(pulled.handoff, /Gemini please audit/);
  assert.equal(readFileSync(join(repoB, "scratch", "notes.md"), "utf8"), "Scene 1\n");
});

/** rclone over a real folder: `aiworkspace:` is `drive`. Enough of rclone for the store. */
function fakeRclone(drive) {
  const calls = [];
  const local = (where) =>
    where.startsWith("aiworkspace:") ? join(drive, ...where.slice("aiworkspace:".length).split("/").filter(Boolean)) : where;
  const listOf = (args) => {
    const i = args.indexOf("--files-from-raw");
    return i < 0 ? null : readFileSync(args[i + 1], "utf8").split("\n").filter(Boolean);
  };
  const runner = (cmd, args, opts = {}) => {
    calls.push([cmd, ...args]);
    const [sub] = args;
    const pos = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--files-from-raw").slice(1);
    if (sub === "cat") {
      const p = local(pos[0]);
      if (!existsSync(p)) throw new Error("not found");
      return readFileSync(p, "utf8");
    }
    if (sub === "rcat") {
      const p = local(pos[0]);
      mkdirSync(join(p, ".."), { recursive: true });
      writeFileSync(p, opts.input, "utf8");
      return "";
    }
    if (sub === "lsf") {
      const p = local(pos[0]);
      if (!existsSync(p)) throw new Error("not found");
      return readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `${e.name}/`).join("\n");
    }
    if (sub === "copy" || sub === "sync") {
      const [src, dst] = pos.map(local);
      const files = listOf(args);
      if (sub === "sync") rmSync(dst, { recursive: true, force: true });
      if (files) for (const f of files) { mkdirSync(join(dst, f, ".."), { recursive: true }); copyTree(join(src, f), join(dst, f)); }
      else copyTree(src, dst, { recursive: true });
      return "";
    }
    if (sub === "delete") {
      for (const f of listOf(args)) rmSync(join(local(pos[0]), f), { force: true });
      return "";
    }
    if (sub === "moveto") {
      const [src, dst] = pos.map(local);
      mkdirSync(join(dst, ".."), { recursive: true });
      copyTree(src, dst, { recursive: true });
      rmSync(src, { recursive: true, force: true });
      return "";
    }
    if (sub === "check") return "";
    throw new Error(`fake rclone: ${sub}`);
  };
  return { calls, runner };
}

test("the same hand-over works through the aiworkspace rclone remote", (t) => {
  const box = sandbox(t);
  const repo = initTempGitRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const rclone = fakeRclone(box.drive);
  const store = openStore("aiworkspace:", { runner: rclone.runner });

  const work = box.temp("ws-work-");
  writeFileSync(join(work, "稿.md"), "v1\n", "utf8");
  writeFileSync(join(repo, "README.md"), "# changed\n", "utf8");
  startTask(repo, "remote-task", { store, ...CODEX_VPS, ...box.machine("vps"), files: work, title: "遠端" });
  saveTask(repo, "remote-task", { store, ...CODEX_VPS, ...box.machine("vps"), files: work, release: true, note: "交給雲端" });

  assert.ok(rclone.calls.some((c) => c[1] === "sync" && c.at(-1) === "aiworkspace:remote-task/code"));
  assert.ok(rclone.calls.some((c) => c[1] === "check"));
  assert.equal(readFileSync(join(box.drive, "remote-task", "檔案", "稿.md"), "utf8"), "v1\n");

  const cloud = box.machine("cloud");
  const taken = takeTask(repo, "remote-task", { store, agent: "claude", env: "雲端", host: "c1", ...cloud, noCheckout: true, dryRun: true });
  assert.equal(readFileSync(join(taken.filesDir, "稿.md"), "utf8"), "v1\n");
  assert.ok(taken.progress.some((l) => l.includes("交給雲端")));
  assert.equal(listTasks({ store, dryRun: true })[0].holder, "claude｜雲端");
});

test("initWorkspace writes the start-here page every environment reads", (t) => {
  const box = sandbox(t);
  initWorkspace(box.store);
  const text = readFileSync(join(box.drive, "_START-HERE.md"), "utf8");
  assert.match(text, /npm run ws -- take <id>/);
  assert.match(text, /3 小時/);
});

test("buildDelegateCommand targets host account wrappers when present and safe CLI flags otherwise", (t) => {
  const fakeHostPool = mkdtempSync(join(tmpdir(), "ai-accounts-"));
  t.after(() => rmSync(fakeHostPool, { recursive: true, force: true }));

  assert.deepEqual(
    buildDelegateCommand({ to: "codex", slot: "b", prompt: "Audit facts in article pack", hostAccountsDir: fakeHostPool }),
    { binary: "/usr/local/bin/codex-b", args: ["exec", "--sandbox", "read-only", "Audit facts in article pack"] },
  );
  assert.deepEqual(
    buildDelegateCommand({ to: "claude", slot: "c", prompt: "Review storyboard continuity", hostAccountsDir: fakeHostPool }),
    { binary: "/usr/local/bin/claude-c", args: ["-p", "Review storyboard continuity"] },
  );
  assert.deepEqual(
    buildDelegateCommand({ to: "gemini", slot: "a", prompt: "Check 2x zoom keyframes", hostAccountsDir: fakeHostPool }),
    { binary: "/usr/local/bin/agy-a", args: ["-p", "Check 2x zoom keyframes"] },
  );
});
