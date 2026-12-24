#!/usr/bin/env node
// /admin/drive follows Google Drive (owner, 2026-12-24). The backups, rules, index sheets and
// database dumps all live on Drive, and the admin showed only the videos' backup card. The host's
// video worker runs this after its backup, at most once an hour unless the owner asked: it lists
// the rule files under AI劇/_規則 and reads the end of their change log, lists the index sheets in
// _總表 and the nightly database dumps under 主機/資料庫/nightly, and reports them to the site
// (POST /api/video/drive/sync → apps/api/app/drive_overview). Drive is only read; a section that
// cannot be read is named and the others still go.
// By hand: node tools/video/drive-admin/sync.mjs [--dry-run]
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_REMOTE, REMOTE_ENV, rcloneEnvironment } from '../automation/backup.mjs';
import { DEFAULT_DRIVE_ROOT, DRIVE_ROOT_ENV, listRunner, parseEntry } from '../script-admin/sync.mjs';
import { USER_AGENT } from '../tts/client.mjs';
import { readCredentials } from '../tts/credentials.mjs';

export const EVERY_ENV = 'VIDEO_DRIVE_OVERVIEW_MINUTES';
export const DEFAULT_EVERY_MINUTES = 60;
// Under the video series' root (AI劇): the rules of Route B, whose older copies sit in _history.
export const RULES = '_規則';
export const CHANGELOG = 'CHANGELOG.md';
// Under the remote's own root (AI/備份): the index sheets, and the dumps ops/backup/offsite.py copies.
export const SHEETS = '_總表';
export const DUMPS = '主機/資料庫/nightly';
// The end of the change log: about the last sixty entries.
export const CHANGELOG_TAIL_BYTES = 20_000;
export const MAX_RULES = 600;
export const MAX_SHEETS = 200;
const RUN = /^[0-9]{8}T[0-9]{6}Z$/;
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
// Google's own documents are listed under the name rclone would export them as.
const EXPORTED = /\.(xlsx|docx|pptx)$/i;

export class DriveOverviewError extends Error {}

const lastLine = (text) => String(text ?? '').trim().split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 300) || '';
const driveId = (value) => (typeof value === 'string' && DRIVE_ID.test(value) ? value : null);
const modified = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null);
const missing = (result) => /directory not found/i.test(result.stderr ?? '');
const clean = (name) => String(name ?? '').normalize('NFC');

/** Every entry of one `rclone lsjson`, or { found: false } when the folder is not on Drive. */
async function listing(list, args, target) {
  const entries = [];
  const result = await list(['lsjson', '--no-mimetype', ...args, target], (line) => {
    const entry = parseEntry(line);
    if (entry) entries.push(entry);
  });
  if (result.code === 0) return { found: true, entries };
  if (missing(result)) return { found: false, entries: [] };
  throw new DriveOverviewError(`rclone lsjson ${target}: ${lastLine(result.stderr) || `exit ${result.code}`}`);
}

/** The rule files, by path: everything under _規則 but the older copies in _history. */
export async function readRules(list, base) {
  const { found, entries } = await listing(list, ['-R', '--files-only', '--fast-list', '--filter', '- /_history/**'], `${base}/${RULES}`);
  const files = entries
    .map((entry) => ({ path: clean(entry.Path), bytes: Math.max(0, Number(entry.Size) || 0), modified: modified(entry.ModTime), id: driveId(entry.ID) }))
    .filter((file) => file.path && file.path.length <= 500 && !file.path.split('/').some((part) => !part || part === '.' || part === '..'))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { found, files: files.slice(0, MAX_RULES) };
}

/**
 * The end of the change log as whole lines. `rclone cat --tail` starts wherever the byte count
 * falls, so the first line is dropped when the file is longer than what was read.
 */
export async function readChangelog(list, base, size) {
  const lines = [];
  const target = `${base}/${RULES}/${CHANGELOG}`;
  const result = await list(['cat', '--tail', String(CHANGELOG_TAIL_BYTES), target], (line) => lines.push(line));
  if (result.code !== 0) {
    if (/not found/i.test(result.stderr ?? '')) return '';
    throw new DriveOverviewError(`rclone cat ${target}: ${lastLine(result.stderr) || `exit ${result.code}`}`);
  }
  if (!(size <= CHANGELOG_TAIL_BYTES)) lines.shift();
  return lines.join('\n').replace(/^\uFEFF/, '');
}

/** The index sheets, by name. A Google sheet is named without the extension rclone lists it under. */
export async function readSheets(list, remote) {
  const { found, entries } = await listing(list, ['--files-only'], `${remote}:${SHEETS}`);
  const files = entries
    .map((entry) => ({ name: clean(Number(entry.Size) < 0 ? String(entry.Name ?? '').replace(EXPORTED, '') : entry.Name), modified: modified(entry.ModTime), id: driveId(entry.ID) }))
    .filter((file) => file.name && file.name.length <= 300 && !/[/\\]/.test(file.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  return { found, files: files.slice(0, MAX_SHEETS) };
}

/** The nightly database dumps: how many runs Drive holds, and what the newest one weighs. */
export async function readDumps(list, remote) {
  const target = `${remote}:${DUMPS}`;
  const { found, entries } = await listing(list, ['--dirs-only'], target);
  const runs = entries.filter((entry) => RUN.test(String(entry.Name ?? ''))).sort((a, b) => (a.Name < b.Name ? -1 : 1));
  if (!runs.length) return { found, runs: 0, oldest: null, newest: null };
  const last = runs.at(-1);
  const held = await listing(list, ['-R', '--files-only'], `${target}/${last.Name}`);
  return {
    found: true,
    runs: runs.length,
    oldest: runs[0].Name,
    newest: {
      name: last.Name,
      files: held.entries.length,
      bytes: held.entries.reduce((sum, entry) => sum + Math.max(0, Number(entry.Size) || 0), 0),
      folder_id: driveId(last.ID),
    },
  };
}

/** Whether this round reads Drive: asked for, never done, or the interval has passed. */
export function due(state, now, everyMinutes) {
  if (state.requested || !state.checked_at) return true;
  const checked = Date.parse(state.checked_at);
  return !Number.isFinite(checked) || now - checked >= everyMinutes * 60_000;
}

/** The site's side, with the video tool token: whether to read Drive, and the round's end. */
export function overviewClient({ env = process.env, home, fetchImpl = globalThis.fetch } = {}) {
  const { site, token } = readCredentials({ env, home });
  if (!token) throw new DriveOverviewError('no video tool token yet: run `node tools/video/cli.mjs login`');
  const url = `${site}/api/video/drive/sync`;
  async function call(method, body) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, 'Accept-Language': 'zh-TW', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      throw new DriveOverviewError(`cannot reach ${site}: ${error.message}`);
    }
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new DriveOverviewError(`${method} ${url}: ${answer.detail || `HTTP ${response.status}`}`);
    return answer;
  }
  return { state: () => call('GET'), report: (body) => call('POST', body) };
}

/**
 * One round: { lines, status }. Skipped unless the hour has passed or the owner asked. Never
 * throws: what went wrong is reported to the site, so the admin shows it, and printed. `list`,
 * `client` and `now` are injectable for the tests.
 */
export async function driveOverviewRound(ctx = {}, { list: lister, client: given, dryRun = false, now = Date.now() } = {}) {
  const env = ctx.env ?? process.env;
  const lines = [];
  const say = (line) => lines.push(`drive overview: ${line}`);
  let client;
  try {
    client = given ?? overviewClient({ env, home: ctx.home, fetchImpl: ctx.fetch });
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
  let answered;
  try {
    const state = await client.state();
    const every = Number(env[EVERY_ENV]) > 0 ? Number(env[EVERY_ENV]) : DEFAULT_EVERY_MINUTES;
    if (!due(state, now, every)) return { lines, status: 'skipped' };
    if (state.requested_at) answered = state.requested_at;
    let list = lister;
    if (!list) {
      const environment = rcloneEnvironment({ env });
      if (environment.problem) throw new DriveOverviewError(environment.problem);
      list = listRunner(environment.env);
    }
    const remote = String(env[REMOTE_ENV] || DEFAULT_REMOTE);
    const root = String(env[DRIVE_ROOT_ENV] || DEFAULT_DRIVE_ROOT).replace(/^\/+|\/+$/g, '');
    const base = `${remote}:${root}`;
    const read = {};
    const problems = [];
    const attempt = async (section, reader) => {
      try {
        read[section] = await reader();
      } catch (error) {
        problems.push({ section, message: String(error.message ?? error).slice(0, 1000) });
      }
    };
    await attempt('rules', () => readRules(list, base));
    // The log is read only where the listing found it, with its size, so a missing log is not an error.
    const log = read.rules?.files.find((file) => file.path === CHANGELOG);
    if (read.rules) await attempt('changelog', () => (log ? readChangelog(list, base, log.bytes) : ''));
    await attempt('sheets', () => readSheets(list, remote));
    await attempt('dumps', () => readDumps(list, remote));
    if (!Object.keys(read).length) throw new DriveOverviewError(problems.map((problem) => `${problem.section}: ${problem.message}`).join('; '));
    const status = problems.length ? 'partial' : 'ok';
    for (const problem of problems) say(`could not read ${problem.section} (${problem.message})`);
    say(`${dryRun ? 'would report' : 'read'} ${read.rules ? `${read.rules.files.length} rule file(s)` : 'no rules'}, ${read.sheets ? `${read.sheets.files.length} sheet(s)` : 'no sheets'}, ${read.dumps ? `${read.dumps.runs} database run(s)` : 'no database runs'}${state.requested ? ' (asked for on /admin/drive)' : ''}`);
    await report({ status, ...read, problems, ...(answered ? { answered } : {}) });
    return { lines, status };
  } catch (error) {
    const message = String(error.message ?? error).slice(0, 2000);
    await report({ status: 'failed', error: message, ...(answered ? { answered } : {}) });
    say(`failed: ${message}`);
    return { lines, status: 'failed' };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes('--dry-run');
  const { lines, status } = await driveOverviewRound({ env: process.env }, { dryRun });
  for (const line of lines) console.log(line);
  if (status === 'failed') process.exitCode = 1;
}
