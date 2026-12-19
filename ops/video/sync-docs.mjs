import { spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The image copies tools/video beside ops/video, so the worker validates and merges like lint does.
import { mergeDriveLexicon, validateLexicon } from "../../tools/video/core/lexicon.mjs";

const SEED = "/opt/mokaair/docs-seed/videos";
const TARGET = "/opt/mokaair/docs/videos";

// Google Drive `AI/備份/AI劇/_規則/通用/lexicon.json` is the pronunciation lexicon's source of truth
// (Route B, 2026-11-25). The backup remote is rooted at AI/備份 (ops/video/rclone-videos.conf.example).
export const DRIVE_LEXICON_PATH = "AI劇/_規則/通用/lexicon.json";
const MAX_LEXICON_BYTES = 8 * 1024 * 1024;

/**
 * Read the Drive lexicon with the worker's backup rclone remote: { lexicon } or { problem }.
 * Never throws: without a config, rclone or network the worker starts on the image seed.
 * The mounted config is copied first because rclone rewrites the token when it refreshes it.
 */
export function fetchDriveLexicon({ env = process.env, run = spawnSync, tmp = os.tmpdir() } = {}) {
  const mounted = env.VIDEO_BACKUP_RCLONE_CONFIG;
  if (!mounted) return { problem: "VIDEO_BACKUP_RCLONE_CONFIG is not set" };
  if (!existsSync(mounted)) return { problem: `no rclone config at ${mounted}` };
  const remote = env.VIDEO_BACKUP_REMOTE || "videobackup";
  const source = `${remote}:${env.VIDEO_RULES_LEXICON_PATH || DRIVE_LEXICON_PATH}`;
  const scratch = mkdtempSync(path.join(tmp, "video-lexicon-"));
  try {
    const config = path.join(scratch, "rclone.conf");
    copyFileSync(mounted, config);
    chmodSync(config, 0o600);
    const result = run("rclone", ["cat", source, "--config", config, "--retries", "2"], {
      encoding: "utf8", timeout: 60_000, maxBuffer: MAX_LEXICON_BYTES, stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error) return { problem: `rclone cat ${source}: ${result.error.message}` };
    if (result.status !== 0) {
      const why = String(result.stderr ?? "").trim().split("\n").filter(Boolean).pop() ?? `exit ${result.status}`;
      return { problem: `rclone cat ${source}: ${why}` };
    }
    let lexicon;
    try { lexicon = JSON.parse(String(result.stdout).replace(/^\uFEFF/, "")); }
    catch (error) { return { problem: `${source} is not JSON: ${error.message}` }; }
    const problems = validateLexicon(lexicon);
    if (problems.length) return { problem: `${source}: ${problems.slice(0, 3).map((each) => `${each.path || "(file)"} ${each.message}`).join("; ")}` };
    return { lexicon };
  } catch (error) {
    // Anything else (an unreadable mounted config, a full /tmp) must not stop the worker either:
    // worker.sh exits when this script fails, and the image's lexicon is still good.
    return { problem: `${mounted}: ${error.code ?? error.message}` };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Bring the volume's lexicon up to the Drive copy (mergeDriveLexicon): Drive's readings win, a term
 * only the worker has (added since the last push) is kept, so a restart never loses a reading.
 */
function applyDriveLexicon(targetRoot, drive) {
  const destination = path.join(targetRoot, "lexicon.json");
  const existing = statIfPresent(destination);
  if (existing) requireMatchingType(existing, false, destination);
  let local = null;
  if (existing) {
    try { local = JSON.parse(readFileSync(destination, "utf8").replace(/^﻿/, "")); }
    catch { /* an unreadable local copy is replaced by Drive's */ }
  }
  const { lexicon } = mergeDriveLexicon(local, drive);
  const staging = path.join(targetRoot, `.lexicon-${process.pid}.tmp`);
  writeFileSync(staging, `${JSON.stringify(lexicon, null, 2)}
`);
  renameSync(staging, destination);
}

function statIfPresent(file) {
  try { return lstatSync(file); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Resolve existing ancestors too, so aliases cannot put the output inside its seed.
function realLocation(file) {
  if (statIfPresent(file)) return realpathSync(file);
  const parent = path.dirname(file);
  if (parent === file) throw new Error(`No existing ancestor for docs path: ${file}`);
  return path.join(realLocation(parent), path.basename(file));
}

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!path.isAbsolute(relative)
    && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function requireDirectory(file) {
  const stat = statIfPresent(file);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Expected a real directory: ${file}`);
  }
}

function requireMatchingType(stat, directory, file) {
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile())) {
    throw new Error(`Docs entry has an incompatible type: ${file}`);
  }
}

function copySeed(source, destination) {
  const stat = lstatSync(source);
  if (stat.isFile()) {
    copyFileSync(source, destination);
  } else if (stat.isDirectory()) {
    mkdirSync(destination);
    for (const name of readdirSync(source).sort()) {
      copySeed(path.join(source, name), path.join(destination, name));
    }
  } else {
    throw new Error(`Seed must contain only regular files and directories: ${source}`);
  }
}

/**
 * Refresh image-owned files before the worker starts; preserve all existing video folders.
 * `driveLexicon`, when given, is the Drive lexicon (fetchDriveLexicon) merged over the volume's.
 */
export function syncDocs(seedDir = SEED, targetDir = TARGET, { driveLexicon = null } = {}) {
  const seed = path.resolve(seedDir);
  const target = path.resolve(targetDir);
  requireDirectory(seed);
  if (statIfPresent(target)) requireDirectory(target);
  const sourceRoot = realLocation(seed);
  const targetRoot = realLocation(target);
  if (contains(sourceRoot, targetRoot) || contains(targetRoot, sourceRoot)) {
    throw new Error("Docs seed and target must be separate, non-overlapping directories");
  }
  mkdirSync(targetRoot, { recursive: true });
  // Stage on the same volume: failed copies cannot leave a partial video directory
  // that the next startup would mistake for a worker-owned draft.
  const staging = mkdtempSync(path.join(targetRoot, ".docs-seed-"));
  try {
    for (const name of readdirSync(sourceRoot).sort()) {
      const source = path.join(sourceRoot, name);
      const destination = path.join(targetRoot, name);
      const sourceStat = lstatSync(source);
      const existing = statIfPresent(destination);
      if (!sourceStat.isDirectory() && !sourceStat.isFile()) {
        throw new Error(`Seed must contain only regular files and directories: ${source}`);
      }
      if (existing) requireMatchingType(existing, sourceStat.isDirectory(), destination);
      if (existing && (sourceStat.isDirectory() || name === "lexicon.json")) continue;
      const staged = path.join(staging, name);
      copySeed(source, staged);
      if (name === "lexicon.json" && sourceStat.isFile()) {
        // Publish a missing dictionary without replacing one created concurrently.
        // Staging is on the same volume; cleanup removes only the temporary link.
        try { linkSync(staged, destination); }
        catch (error) {
          if (error.code !== "EEXIST") throw error;
          requireMatchingType(lstatSync(destination), false, destination);
        }
        continue;
      }
      // Only this startup writes before the worker loop. Recheck a folder in
      // case an operator added one while the copy was being prepared.
      if (sourceStat.isDirectory()) {
        const appeared = statIfPresent(destination);
        if (appeared) {
          requireMatchingType(appeared, true, destination);
          continue;
        }
      }
      renameSync(staged, destination);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  if (driveLexicon) applyDriveLexicon(targetRoot, driveLexicon);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 0 && args.length !== 2) {
      throw new Error("Usage: node sync-docs.mjs [seed-directory target-directory]");
    }
    const drive = fetchDriveLexicon();
    if (drive.problem) console.error(`video-worker: Drive lexicon not pulled, keeping the image seed: ${drive.problem}`);
    else console.error(`video-worker: lexicon merged from Drive ${DRIVE_LEXICON_PATH} (${Object.keys(drive.lexicon.terms).length} terms)`);
    const [seedDir = SEED, targetDir = TARGET] = args;
    syncDocs(seedDir, targetDir, { driveLexicon: drive.lexicon ?? null });
  } catch (error) {
    console.error(`video-worker: docs sync failed: ${error.message}`);
    process.exitCode = 1;
  }
}
