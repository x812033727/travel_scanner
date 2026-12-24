#!/usr/bin/env node
// The admin's scripts tab follows Google Drive (owner, 2026-12-24). Since Route B a finished
// episode's script lives only on Drive, under AI劇/<series>/<category>/<code>/製作檔/<slug>/, put there
// by `npm run vdrive -- push-episode`; the image's packaged scripts stopped on 2026-11-25. The host's
// video worker runs this after its backup: one `rclone lsjson -R` per series lists every episode
// folder, and an episode whose files changed is sent to the site with the text of its script and
// review notes (POST /api/video/scripts/sync → apps/api/app/video_scripts). Drive is only read.
// By hand: node tools/video/script-admin/sync.mjs [--dry-run]
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { DEFAULT_REMOTE, REMOTE_ENV, rcloneEnvironment, rcloneRunner } from '../automation/backup.mjs';
import { USER_AGENT } from '../tts/client.mjs';
import { readCredentials } from '../tts/credentials.mjs';

// Under the rclone remote's root (AI/備份), the same root the topic pools are read from.
export const DRIVE_ROOT_ENV = 'VIDEO_POOL_DRIVE_ROOT';
export const DEFAULT_DRIVE_ROOT = 'AI劇';
// The series folders that hold episodes made in conversations, comma-separated.
export const SERIES_ENV = 'VIDEO_SCRIPT_DRIVE_SERIES';
export const DEFAULT_SERIES = ['原來如此事務所', '奇聞檔案局', 'Shorts'];
// Drive is listed whole at most this often; the owner's "read Drive again" and an unfinished
// round do not wait for it.
export const EVERY_ENV = 'VIDEO_SCRIPT_SYNC_MINUTES';
export const DEFAULT_EVERY_MINUTES = 60;
// Episodes sent in one round (a request each; the token's window is 120 a minute). The rest wait
// for the next round, which the site's "partial" lets through the interval.
export const PER_ROUND = 40;
export const PRODUCTION = '製作檔';
// Only episode folders: <category>/<code>/製作檔/<slug>/… . The series' shared folders (_共用, _總表)
// and each episode's uploaded files beside 製作檔 are never listed.
export const FILTERS = ['--filter', '- /_*/**', '--filter', `+ /*/*/${PRODUCTION}/*/**`, '--filter', '- *'];
// The texts the admin can read: the finished script's Markdown and the review notes.
const DOC = /^(腳本定稿|review)\/(?:[^/]+\/)?[^/]+\.md$/i;
const DOC_ORDER = ['腳本定稿/script.md', '腳本定稿/brief.md', '腳本定稿/claims.md'];
export const MAX_DOCS = 12;
export const MAX_DOC_BYTES = 400 * 1024;
// One episode's texts together, under the site's 2 MiB request ceiling with room for JSON escapes.
export const MAX_EPISODE_TEXT_BYTES = 1200 * 1024;
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const NAME_MAX = 200;

export class ScriptSyncError extends Error {}

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const lastLine = (text) => String(text ?? '').trim().split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 300) || '';
const driveId = (value) => (typeof value === 'string' && DRIVE_ID.test(value) ? value : null);

export function seriesFrom(env = process.env) {
  const given = String(env[SERIES_ENV] ?? '').split(',').map((name) => name.trim().normalize('NFC')).filter(Boolean);
  return given.length ? [...new Set(given)] : DEFAULT_SERIES;
}

/**
 * `rclone <args>` with stdout read a line at a time: a series is tens of thousands of entries,
 * far past the 64 KiB the shared runner keeps. Resolves { code, stderr } once every line was given.
 */
export function listRunner(env) {
  return (args, onLine) => new Promise((resolve) => {
    let child;
    try {
      child = spawn('rclone', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stderr: error.message });
      return;
    }
    let stderr = '';
    let code = null;
    let read = false;
    const done = () => { if (read && code !== null) resolve({ code, stderr }); };
    child.stderr.on('data', (chunk) => { if (stderr.length < 16 * 1024) stderr += chunk; });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', onLine);
    lines.on('close', () => { read = true; done(); });
    child.on('error', (error) => { stderr += error.message; code = -1; read = true; done(); });
    child.on('close', (status) => { code = status ?? -1; done(); });
  });
}

/** One line of `rclone lsjson` (an array printed an entry a line), or null for the brackets. */
export function parseEntry(line) {
  const text = line.trim().replace(/,$/, '');
  if (!text.startsWith('{')) return null;
  try {
    const entry = JSON.parse(text);
    return typeof entry?.Path === 'string' ? entry : null;
  } catch {
    return null;
  }
}

/**
 * Gathers a series' listing into its episodes. `add(entry)` for every lsjson entry (its Path is
 * relative to the series folder), then `episodes()`: sorted by path, each with its Drive folder
 * id, what each of its folders holds, the texts the admin can read, and a fingerprint of every
 * file's size and md5, so a change anywhere in the episode sends it again.
 */
export function gather(series) {
  const found = new Map();
  const at = (category, code, slug) => {
    const key = `${series}/${category}/${code}/${PRODUCTION}/${slug}`;
    if (!found.has(key)) found.set(key, { path: key, series, category, code, slug, folder_id: null, files: [] });
    return found.get(key);
  };
  return {
    add(entry) {
      const parts = String(entry.Path).normalize('NFC').split('/');
      if (parts.length < 4 || parts[2] !== PRODUCTION || parts.some((part) => !part || part.length > NAME_MAX)) return;
      const [category, code, , slug, ...rest] = parts;
      if (entry.IsDir) {
        if (!rest.length) at(category, code, slug).folder_id = driveId(entry.ID);
        return;
      }
      if (!rest.length) return;
      const md5 = String(entry.Hashes?.md5 ?? entry.Hashes?.MD5 ?? '').toLowerCase();
      at(category, code, slug).files.push({
        rel: rest.join('/'), size: Number.isInteger(entry.Size) && entry.Size >= 0 ? entry.Size : 0,
        md5: /^[a-f0-9]{32}$/.test(md5) ? md5 : null, modified: entry.ModTime ? String(entry.ModTime).slice(0, 40) : null, id: driveId(entry.ID),
      });
    },
    episodes() {
      return [...found.values()].filter((episode) => episode.files.length).map(describe).sort((a, b) => a.path.localeCompare(b.path));
    },
  };
}

function describe({ files, ...episode }) {
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const parts = new Map();
  for (const file of files) {
    const name = file.rel.includes('/') ? file.rel.split('/')[0] : '';
    const part = parts.get(name) ?? { name, files: 0, bytes: 0 };
    part.files += 1;
    part.bytes += file.size;
    parts.set(name, part);
  }
  const rank = (rel) => { const index = DOC_ORDER.indexOf(rel); return index < 0 ? DOC_ORDER.length : index; };
  const readable = files.filter((file) => DOC.test(file.rel) && file.size > 0 && file.size <= MAX_DOC_BYTES).sort((a, b) => rank(a.rel) - rank(b.rel) || a.rel.localeCompare(b.rel));
  const docs = [];
  let text = 0;
  for (const file of readable) {
    if (docs.length >= MAX_DOCS || text + file.size > MAX_EPISODE_TEXT_BYTES) break;
    docs.push({ name: file.rel, id: file.id, bytes: file.size });
    text += file.size;
  }
  const modified = files.map((file) => file.modified).filter(Boolean).sort().slice(-1)[0] ?? null;
  return {
    ...episode,
    modified,
    files: files.length,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
    parts: [...parts.values()].sort((a, b) => a.name.localeCompare(b.name)),
    docs,
    fingerprint: sha256(JSON.stringify([episode.path, episode.folder_id, files.map((file) => [file.rel, file.size, file.md5 ?? file.modified])])),
  };
}

/** The site's side, with the video tool token: what it holds, one episode, the round's end. */
export function syncClient({ env = process.env, home, fetchImpl = globalThis.fetch } = {}) {
  const { site, token } = readCredentials({ env, home });
  if (!token) throw new ScriptSyncError('no video tool token yet: run `node tools/video/cli.mjs login`');
  const base = `${site}/api/video/scripts/sync`;
  async function call(method, url, body) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, 'Accept-Language': 'zh-TW', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      throw new ScriptSyncError(`cannot reach ${site}: ${error.message}`);
    }
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new ScriptSyncError(`${method} ${url}: ${answer.detail || `HTTP ${response.status}`}`);
    return answer;
  }
  return {
    state: () => call('GET', base),
    upload: (body) => call('POST', `${base}/episode`, body),
    report: (body) => call('POST', base, body),
  };
}

/** Whether this round lists Drive: asked for, unfinished, never done, or the interval has passed. */
export function due(state, now, everyMinutes) {
  if (state.requested || state.status === 'partial' || !state.checked_at) return true;
  const checked = Date.parse(state.checked_at);
  return !Number.isFinite(checked) || now - checked >= everyMinutes * 60_000;
}

/**
 * One round: { lines, status }. Lists every series, sends the episodes whose fingerprint the
 * site does not hold (at most PER_ROUND), names the ones Drive no longer has, and reports the
 * round's end. Never throws: what went wrong is reported to the site, so the admin shows it, and
 * printed. `rclone`, `list`, `client` and `now` are injectable for the tests.
 */
export async function scriptSyncRound(ctx = {}, { rclone: runner, list: lister, client: given, dryRun = false, now = Date.now() } = {}) {
  const env = ctx.env ?? process.env;
  const lines = [];
  const say = (line) => lines.push(`script sync: ${line}`);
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
  let scratch;
  let answered;
  let sent = 0;
  try {
    const state = await client.state();
    const every = Number(env[EVERY_ENV]) > 0 ? Number(env[EVERY_ENV]) : DEFAULT_EVERY_MINUTES;
    if (!due(state, now, every)) return { lines, status: 'skipped' };
    if (state.requested_at) answered = state.requested_at;
    let rclone = runner;
    let list = lister;
    if (!rclone || !list) {
      const environment = rcloneEnvironment({ env });
      if (environment.problem) throw new ScriptSyncError(environment.problem);
      rclone ??= rcloneRunner(environment.env);
      list ??= listRunner(environment.env);
    }
    const remote = String(env[REMOTE_ENV] || DEFAULT_REMOTE);
    const root = String(env[DRIVE_ROOT_ENV] || DEFAULT_DRIVE_ROOT).replace(/^\/+|\/+$/g, '');
    const episodes = [];
    const listed = [];
    for (const series of seriesFrom(env)) {
      const gathered = gather(series);
      const result = await list(['lsjson', '-R', '--fast-list', '--no-mimetype', '--hash', '--hash-type', 'md5', ...FILTERS, `${remote}:${root}/${series}`], (line) => {
        const entry = parseEntry(line);
        if (entry) gathered.add(entry);
      });
      if (result.code !== 0) {
        // A series with no folder on Drive yet has no episodes; anything else stops the round, so
        // a listing cut short never reads as "these episodes are gone".
        if (!/directory not found/i.test(result.stderr)) throw new ScriptSyncError(`rclone lsjson ${root}/${series}: ${lastLine(result.stderr) || `exit ${result.code}`}`);
        listed.push({ series, episodes: 0, found: false });
        continue;
      }
      const found = gathered.episodes();
      episodes.push(...found);
      listed.push({ series, episodes: found.length, found: true });
    }
    const held = state.episodes ?? {};
    const current = new Set(episodes.map((episode) => episode.path));
    const removed = Object.keys(held).filter((key) => !current.has(key));
    const changed = episodes.filter((episode) => held[episode.path] !== episode.fingerprint);
    for (const episode of changed.slice(0, PER_ROUND)) {
      const { fingerprint, docs, ...summary } = episode;
      const texts = [];
      if (docs.length && !dryRun) {
        scratch ??= mkdtempSync(path.join(env.TMPDIR || os.tmpdir(), 'script-sync-'));
        const local = path.join(scratch, String(sent));
        const names = path.join(scratch, `${sent}.txt`);
        writeFileSync(names, `${docs.map((doc) => doc.name).join('\n')}\n`);
        const copied = await rclone(['copy', `${remote}:${root}/${episode.path}`, local, '--files-from-raw', names, '--retries', '3']);
        if (copied.code !== 0) throw new ScriptSyncError(`rclone copy ${episode.path}: ${lastLine(copied.stderr || copied.stdout) || `exit ${copied.code}`}`);
        for (const doc of docs) {
          let text;
          try {
            text = readFileSync(path.join(local, ...doc.name.split('/')), 'utf8');
          } catch {
            throw new ScriptSyncError(`${episode.path}/${doc.name} was listed but could not be read`);
          }
          texts.push({ ...doc, text: text.replace(/^\uFEFF/, '') });
        }
        rmSync(local, { recursive: true, force: true });
      }
      if (dryRun) {
        say(`would send ${episode.path} (${episode.files} files, ${docs.length} texts)`);
      } else {
        await client.upload({ fingerprint, episode: { ...summary, docs: texts } });
      }
      sent += 1;
    }
    const remaining = changed.length - sent;
    if (sent) say(`${dryRun ? 'would send' : 'sent'} ${sent} episode(s)${remaining ? `, ${remaining} more next round` : ''}${state.requested ? ' (asked for on /admin/videos)' : ''}`);
    if (removed.length) say(`${removed.length} episode(s) are no longer on Drive`);
    if (!sent && !removed.length) say(`Drive unchanged: ${episodes.length} episode(s)`);
    const status = remaining ? 'partial' : sent || removed.length ? 'updated' : 'unchanged';
    await report({ status, listed, removed, remaining, ...(answered ? { answered } : {}) });
    return { lines, status };
  } catch (error) {
    const message = String(error.message ?? error).slice(0, 2000);
    // Episodes sent before the error stay sent; the next round sends only what is still behind.
    await report({ status: 'failed', error: message, ...(answered ? { answered } : {}) });
    say(`failed: ${message}`);
    return { lines, status: 'failed' };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes('--dry-run');
  const { lines, status } = await scriptSyncRound({ env: process.env }, { dryRun });
  for (const line of lines) console.log(line);
  process.exitCode = status === 'failed' ? 1 : 0;
}
