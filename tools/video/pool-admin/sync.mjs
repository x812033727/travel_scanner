#!/usr/bin/env node
// 後台題目池跟著雲端走（站主 2026-12-06）。路線 B 之後兩個題庫都在 Google 雲端硬碟長大，擴池的對話每次會把
// 該系列的後台資料包（pools.json）一起放在「題庫-<系列>-latest」資料夾；這支由主機的影片工人每輪執行：
// 用 rclone 看兩個檔案的 md5，有變（或站主在題目池分頁按了「立即從雲端同步」）才下載、各取自己系列那一段、
// 合成一包、gzip 後交給網站（POST /api/video/pools/sync → apps/api/app/video_pools/admin_sync.py）。
// 雲端只讀不寫；沒變的回合只回報「已檢查」。手動跑：node tools/video/pool-admin/sync.mjs [--dry-run]
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REMOTE_ENV, DEFAULT_REMOTE, rcloneEnvironment, rcloneRunner } from '../automation/backup.mjs';
import { USER_AGENT } from '../tts/client.mjs';
import { readCredentials } from '../tts/credentials.mjs';

// Under the rclone remote's root (AI/備份): the series' "-latest" pool folder on Drive, where the
// sessions that grow a pool leave its admin bundle. The first file that exists wins: the curio
// sessions keep it in admin-bundle/, the so-thats-why sessions beside the pool files.
export const DRIVE_ROOT_ENV = 'VIDEO_POOL_DRIVE_ROOT';
export const DEFAULT_DRIVE_ROOT = 'AI劇';
export const SOURCES = [
  { key: 'curio', folder: '奇聞檔案局/_共用/製作檔/題庫-奇聞檔案局-latest' },
  { key: 'so-thats-why', folder: '原來如此事務所/_共用/製作檔/題庫-原來如此事務所-latest' },
];
export const CANDIDATE_FILES = ['admin-bundle/pools.json', 'pools.json'];
// The API keeps the same ceiling on the inflated bundle (catalog.MAX_BUNDLE_BYTES).
export const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;

export class PoolSyncError extends Error {}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const lastLine = (result) => (result.stderr || result.stdout).trim().split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 300) || `exit ${result.code}`;

/** Where one source's bundle sits on Drive and what Drive says about it, or why it is not there. */
export async function locate(rclone, remote, root, source) {
  const tried = [];
  for (const file of CANDIDATE_FILES) {
    const rel = `${root}/${source.folder}/${file}`;
    const stat = await rclone(['lsjson', '--stat', '--hash', '--hash-type', 'md5', `${remote}:${rel}`]);
    if (stat.code === 0) {
      let entry;
      try {
        entry = JSON.parse(stat.stdout);
      } catch {
        throw new PoolSyncError(`rclone lsjson ${rel}: unreadable answer`);
      }
      if (entry && !entry.IsDir) {
        const md5 = String(entry.Hashes?.md5 ?? entry.Hashes?.MD5 ?? '').toLowerCase();
        return { key: source.key, path: rel, md5: /^[a-f0-9]{32}$/.test(md5) ? md5 : null, size: Number.isInteger(entry.Size) ? entry.Size : null, modified: entry.ModTime ? String(entry.ModTime).slice(0, 40) : null };
      }
    }
    tried.push(`${rel} (${lastLine(stat)})`);
  }
  throw new PoolSyncError(`雲端找不到 ${source.key} 的後台資料包：${tried.join('；')}`);
}

/** The fingerprint the site keeps for a series: what Drive says about its file. */
export const fingerprint = ({ key, path: rel, md5, size, modified }) => sha256(JSON.stringify([key, rel, md5, size, md5 ? null : modified]));

/** A series' own entry from the bundle on its Drive folder (the other series in it is stale). */
export function seriesFrom(bundle, key) {
  if (!bundle || bundle.schema_version !== 1 || !Array.isArray(bundle.series)) throw new PoolSyncError(`${key}: the Drive file is not a pool bundle (schema_version 1)`);
  const entry = bundle.series.find((item) => item?.key === key);
  if (!entry || !Array.isArray(entry.themes)) throw new PoolSyncError(`${key}: the Drive bundle has no ${key} series`);
  return entry;
}

/** The site's side, with the video tool token: what it holds, a series upload, the round's end. */
export function syncClient({ env = process.env, home, fetchImpl = globalThis.fetch } = {}) {
  const { site, token } = readCredentials({ env, home });
  if (!token) throw new PoolSyncError('no video tool token yet: run `node tools/video/cli.mjs login`');
  const base = `${site}/api/video/pools/sync`;
  async function call(method, url, body) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, 'Accept-Language': 'zh-TW', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      throw new PoolSyncError(`cannot reach ${site}: ${error.message}`);
    }
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new PoolSyncError(`${method} ${url}: ${answer.detail || `HTTP ${response.status}`}`);
    return answer;
  }
  return {
    state: () => call('GET', base),
    upload: (key, body) => call('POST', `${base}/${key}`, body),
    report: (body) => call('POST', base, body),
  };
}

/**
 * One round: { lines, status }. Each series whose Drive file changed (all of them when the owner
 * asked on /admin/videos) is uploaded on its own, so no request comes near the API's body limit;
 * then the round's end is reported. Never throws: what went wrong is reported to the site (so the
 * admin shows it) and printed. `rclone` and `client` are injectable for the tests.
 */
export async function syncRound(ctx = {}, { rclone: runner, client: given, dryRun = false } = {}) {
  const env = ctx.env ?? process.env;
  const lines = [];
  const say = (line) => lines.push(`pool sync: ${line}`);
  let client;
  try {
    client = given ?? syncClient({ env, home: ctx.home, fetchImpl: ctx.fetch });
  } catch (error) {
    say(`not run: ${error.message}`);
    return { lines, status: 'skipped' };
  }
  const report = async (body) => {
    if (dryRun) return;
    try {
      await client.report(body);
    } catch (error) {
      say(`the site did not take the report (${error.message})`);
    }
  };
  let rclone = runner;
  let scratch;
  const updated = [];
  // The admin's "sync now" this round saw; echoed back so only that one is marked answered.
  let answered;
  try {
    if (!rclone) {
      const environment = rcloneEnvironment({ env });
      if (environment.problem) throw new PoolSyncError(environment.problem);
      rclone = rcloneRunner(environment.env);
    }
    const remote = String(env[REMOTE_ENV] || DEFAULT_REMOTE);
    const root = String(env[DRIVE_ROOT_ENV] || DEFAULT_DRIVE_ROOT).replace(/^\/+|\/+$/g, '');
    const state = await client.state();
    const held = state.source_hashes ?? {};
    if (state.requested_at) answered = state.requested_at;
    const sources = [];
    for (const source of SOURCES) sources.push(await locate(rclone, remote, root, source));
    for (const source of sources) {
      const hash = fingerprint(source);
      if (hash === held[source.key] && !state.requested) continue;
      scratch ??= mkdtempSync(path.join(env.TMPDIR || os.tmpdir(), 'pool-sync-'));
      const local = path.join(scratch, `${source.key}.json`);
      const copied = await rclone(['copyto', `${remote}:${source.path}`, local, '--retries', '3']);
      if (copied.code !== 0) throw new PoolSyncError(`rclone copyto ${source.path}: ${lastLine(copied)}`);
      const content = readFileSync(local);
      if (content.length > MAX_BUNDLE_BYTES) throw new PoolSyncError(`${source.path} is larger than ${MAX_BUNDLE_BYTES} bytes`);
      let bundle;
      try {
        bundle = JSON.parse(content.toString('utf8'));
      } catch (error) {
        throw new PoolSyncError(`${source.path} is not JSON (${error.message})`);
      }
      const series = seriesFrom(bundle, source.key);
      const json = Buffer.from(JSON.stringify(series));
      if (dryRun) {
        say(`would send ${source.key} ${series.revision} (${json.length} bytes)`);
      } else {
        await client.upload(source.key, { source_hash: hash, source, series_gzip_b64: gzipSync(json, { level: 9 }).toString('base64') });
        say(`sent ${source.key} ${series.revision}${state.requested ? ' (asked for on /admin/videos)' : ''}`);
      }
      updated.push(source.key);
    }
    if (!updated.length) say('Drive unchanged since the last sync');
    const round = updated.length ? { status: 'updated', updated, sources } : { status: 'unchanged', sources };
    await report(answered ? { ...round, answered } : round);
    return { lines, status: updated.length ? 'updated' : 'unchanged' };
  } catch (error) {
    const message = String(error.message ?? error).slice(0, 2000);
    // A series sent before the error stays sent; the next round sends only what is still behind.
    await report(answered ? { status: 'failed', error: message, answered } : { status: 'failed', error: message });
    say(`failed: ${message}`);
    return { lines, status: 'failed' };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes('--dry-run');
  const { lines, status } = await syncRound({ env: process.env }, { dryRun });
  for (const line of lines) console.log(line);
  process.exitCode = status === 'failed' ? 1 : 0;
}
