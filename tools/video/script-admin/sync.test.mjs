import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { scriptSyncAfterBackup } from '../automation/cli.mjs';
import { due, FILTERS, gather, listRunner, MAX_DOC_BYTES, MAX_DOCS, parseEntry, PER_ROUND, scriptSyncRound, seriesFrom } from './sync.mjs';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const file = (rel, extra = {}) => ({ Path: rel, Name: rel.split('/').pop(), Size: 10, ModTime: '2026-12-20T00:00:00Z', IsDir: false, ID: `file_${rel.length}_abcdefgh`, Hashes: { md5: 'a'.repeat(32) }, ...extra });
const dir = (rel, id = 'folder_abcdefghij') => ({ Path: rel, Name: rel.split('/').pop(), Size: -1, ModTime: '2026-12-20T00:00:00Z', IsDir: true, ID: id });
const EPISODE = 'H-歷史懸案/H01/製作檔/curio-h01-lost-colony';

/** A Drive of { series: [entries] } and { 'series/…/file': text }, answering lsjson and copy. */
function fakeDrive(series, texts = {}) {
  const calls = [];
  return {
    calls,
    list: async (args, onLine) => {
      calls.push(args);
      const name = args.at(-1).split('/').pop();
      if (!(name in series)) return { code: 3, stderr: 'ERROR : error in ListJSON: directory not found' };
      if (series[name] instanceof Error) return { code: 1, stderr: series[name].message };
      onLine('[');
      for (const entry of series[name]) onLine(`${JSON.stringify(entry)},`);
      onLine(']');
      return { code: 0, stderr: '' };
    },
    rclone: async (args) => {
      calls.push(args);
      if (args[0] !== 'copy') return { code: 1, stdout: '', stderr: `unexpected ${args[0]}` };
      const from = args[1].replace(/^videobackup:AI劇\//, '');
      for (const [name, text] of Object.entries(texts)) {
        if (!name.startsWith(`${from}/`)) continue;
        const target = path.join(args[2], ...name.slice(from.length + 1).split('/'));
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
}

function fakeSite(state = {}) {
  const uploads = [];
  const reports = [];
  return { uploads, reports, client: { state: async () => ({ episodes: {}, requested: false, requested_at: null, checked_at: null, status: null, ...state }), upload: async (body) => { uploads.push(body); return {}; }, report: async (body) => { reports.push(body); return {}; } } };
}

const curio = [
  dir('H-歷史懸案'), dir('H-歷史懸案/H01'), dir(`H-歷史懸案/H01/製作檔`), dir(EPISODE, 'episode_folder_id_1'),
  file(`${EPISODE}/SHA256SUMS`), dir(`${EPISODE}/腳本定稿`),
  file(`${EPISODE}/腳本定稿/brief.md`, { Size: 6 }), file(`${EPISODE}/腳本定稿/script.md`, { Size: 9 }), file(`${EPISODE}/腳本定稿/video.json`, { Size: 500 }),
  file(`${EPISODE}/腳本定稿/captions/zh-TW.srt`), file(`${EPISODE}/review/round-1.md`, { Size: 4 }),
  file(`${EPISODE}/dubs/en/track.wav`, { Size: 4000 }), file(`${EPISODE}/thumbnails/a.png`, { Size: 300 }),
];
const texts = { [`奇聞檔案局/${EPISODE}/腳本定稿/script.md`]: '\uFEFF# 消失的殖民地', [`奇聞檔案局/${EPISODE}/腳本定稿/brief.md`]: 'brief!', [`奇聞檔案局/${EPISODE}/review/round-1.md`]: 'pass' };

test('a series listing becomes its episodes, with what each folder holds and the texts to read', () => {
  const gathered = gather('奇聞檔案局');
  for (const entry of curio) gathered.add(entry);
  // Outside an episode folder, or not shaped like one: never an episode.
  gathered.add(file('H-歷史懸案/H01/upload/final.mp4'));
  gathered.add(file('H-歷史懸案/H01/製作檔/loose.md'));
  gathered.add(dir('H-歷史懸案/H02/製作檔/curio-h02-empty'));
  const [episode, ...rest] = gathered.episodes();
  assert.deepEqual(rest, []);
  assert.deepEqual({ path: episode.path, series: episode.series, category: episode.category, code: episode.code, slug: episode.slug, folder_id: episode.folder_id }, {
    path: `奇聞檔案局/${EPISODE}`, series: '奇聞檔案局', category: 'H-歷史懸案', code: 'H01', slug: 'curio-h01-lost-colony', folder_id: 'episode_folder_id_1',
  });
  assert.equal(episode.files, 8);
  assert.equal(episode.bytes, 10 + 6 + 9 + 500 + 10 + 4 + 4000 + 300);
  assert.deepEqual(episode.parts, [
    { name: '', files: 1, bytes: 10 }, { name: 'dubs', files: 1, bytes: 4000 }, { name: 'review', files: 1, bytes: 4 },
    { name: 'thumbnails', files: 1, bytes: 300 }, { name: '腳本定稿', files: 4, bytes: 525 },
  ]);
  // The script first, then the brief, then the rest by name; captions and JSON are not texts.
  assert.deepEqual(episode.docs.map((doc) => doc.name), ['腳本定稿/script.md', '腳本定稿/brief.md', 'review/round-1.md']);
  assert.match(episode.fingerprint, /^[a-f0-9]{64}$/);

  const changed = gather('奇聞檔案局');
  for (const entry of curio) changed.add(entry.Path.endsWith('track.wav') ? { ...entry, Hashes: { md5: 'b'.repeat(32) } } : entry);
  assert.notEqual(changed.episodes()[0].fingerprint, episode.fingerprint);
});

test('texts past the ceilings are left to Drive: too large, empty, or more than the admin shows', () => {
  const gathered = gather('奇聞檔案局');
  gathered.add(file(`${EPISODE}/腳本定稿/script.md`, { Size: MAX_DOC_BYTES + 1 }));
  gathered.add(file(`${EPISODE}/腳本定稿/empty.md`, { Size: 0 }));
  for (let index = 0; index < MAX_DOCS + 3; index += 1) gathered.add(file(`${EPISODE}/review/r${String(index).padStart(2, '0')}.md`));
  const [episode] = gathered.episodes();
  assert.equal(episode.docs.length, MAX_DOCS);
  assert.ok(episode.docs.every((doc) => doc.name.startsWith('review/')));
});

test('lsjson lines are read one entry at a time, brackets and broken lines ignored', () => {
  assert.equal(parseEntry('['), null);
  assert.equal(parseEntry(']'), null);
  assert.equal(parseEntry('{"Path":'), null);
  assert.deepEqual(parseEntry('{"Path":"a/b","IsDir":true},'), { Path: 'a/b', IsDir: true });
  assert.deepEqual(parseEntry('{"Path":"a/c","IsDir":false}'), { Path: 'a/c', IsDir: false });
});

test('Drive is listed when asked, unfinished, never read, or an interval ago', () => {
  const checked_at = new Date(NOW - 10 * 60_000).toISOString();
  assert.equal(due({ checked_at, status: 'unchanged' }, NOW, 60), false);
  assert.equal(due({ checked_at, status: 'unchanged' }, NOW, 10), true);
  assert.equal(due({ checked_at, status: 'partial' }, NOW, 60), true);
  assert.equal(due({ checked_at, status: 'unchanged', requested: true }, NOW, 60), true);
  assert.equal(due({ checked_at: null }, NOW, 60), true);
  assert.deepEqual(seriesFrom({}), ['原來如此事務所', '奇聞檔案局', 'Shorts']);
  assert.deepEqual(seriesFrom({ VIDEO_SCRIPT_DRIVE_SERIES: ' 奇聞檔案局 , 奇聞檔案局,新系列 ' }), ['奇聞檔案局', '新系列']);
});

test('a round sends each changed episode with its texts and reports what Drive holds', async () => {
  const drive = fakeDrive({ 奇聞檔案局: curio, 原來如此事務所: [] }, texts);
  const site = fakeSite({ episodes: { '奇聞檔案局/G-老片/G09/製作檔/curio-g09-gone': 'f'.repeat(64) }, requested: true, requested_at: '2026-12-24T11:59:00Z' });
  const { lines, status } = await scriptSyncRound({ env: {} }, { ...drive, client: site.client, now: NOW });
  assert.equal(status, 'updated');
  const listing = drive.calls[0];
  assert.deepEqual(listing.slice(0, 2), ['lsjson', '-R']);
  for (const flag of FILTERS) assert.ok(listing.includes(flag));
  assert.equal(listing.at(-1), 'videobackup:AI劇/原來如此事務所');
  assert.equal(site.uploads.length, 1);
  const [{ fingerprint, episode }] = site.uploads;
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(episode.slug, 'curio-h01-lost-colony');
  assert.equal(episode.fingerprint, undefined);
  // A byte-order mark is not part of the script.
  assert.deepEqual(episode.docs.map((doc) => [doc.name, doc.text]), [['腳本定稿/script.md', '# 消失的殖民地'], ['腳本定稿/brief.md', 'brief!'], ['review/round-1.md', 'pass']]);
  assert.deepEqual(site.reports, [{
    status: 'updated', remaining: 0, removed: ['奇聞檔案局/G-老片/G09/製作檔/curio-g09-gone'], answered: '2026-12-24T11:59:00Z',
    listed: [{ series: '原來如此事務所', episodes: 0, found: true }, { series: '奇聞檔案局', episodes: 1, found: true }, { series: 'Shorts', episodes: 0, found: false }],
  }]);
  assert.ok(lines.some((line) => line.includes('sent 1 episode(s)') && line.includes('asked for')));

  // The same Drive against a site that holds it: nothing is copied or sent.
  const again = fakeDrive({ 奇聞檔案局: curio }, texts);
  const holding = fakeSite({ episodes: { [`奇聞檔案局/${EPISODE}`]: fingerprint } });
  assert.equal((await scriptSyncRound({ env: {} }, { ...again, client: holding.client, now: NOW })).status, 'unchanged');
  assert.equal(holding.uploads.length, 0);
  assert.equal(again.calls.some((args) => args[0] === 'copy'), false);
  assert.equal(holding.reports[0].status, 'unchanged');
});

test('a recent check is not repeated, and a long backlog is finished over several rounds', async () => {
  const quiet = fakeSite({ checked_at: new Date(NOW - 5 * 60_000).toISOString(), status: 'unchanged' });
  const idle = fakeDrive({});
  const skipped = await scriptSyncRound({ env: {} }, { ...idle, client: quiet.client, now: NOW });
  assert.deepEqual([skipped.status, skipped.lines, idle.calls, quiet.reports], ['skipped', [], [], []]);

  const many = [];
  for (let index = 0; index < PER_ROUND + 2; index += 1) many.push(file(`A-分類/A${index}/製作檔/curio-a${index}/SHA256SUMS`));
  const backlog = fakeSite();
  const { status } = await scriptSyncRound({ env: { VIDEO_SCRIPT_DRIVE_SERIES: '奇聞檔案局' } }, { ...fakeDrive({ 奇聞檔案局: many }), client: backlog.client, now: NOW });
  assert.equal(status, 'partial');
  assert.equal(backlog.uploads.length, PER_ROUND);
  assert.equal(backlog.reports[0].remaining, 2);
});

test('a listing that fails stops the round before anything reads as removed', async () => {
  const site = fakeSite({ episodes: { '奇聞檔案局/x/y/製作檔/z': 'f'.repeat(64) }, requested_at: '2026-12-24T11:00:00Z', requested: true });
  const { status, lines } = await scriptSyncRound({ env: {} }, { ...fakeDrive({ 原來如此事務所: [], 奇聞檔案局: new Error('googleapi: Error 403: rate limit') }), client: site.client, now: NOW });
  assert.equal(status, 'failed');
  assert.deepEqual(site.reports, [{ status: 'failed', error: 'rclone lsjson AI劇/奇聞檔案局: googleapi: Error 403: rate limit', answered: '2026-12-24T11:00:00Z' }]);
  assert.ok(lines.at(-1).includes('failed'));

  const dry = fakeSite();
  const tried = await scriptSyncRound({ env: {} }, { ...fakeDrive({ 奇聞檔案局: curio }, texts), client: dry.client, now: NOW, dryRun: true });
  assert.equal(tried.status, 'updated');
  assert.deepEqual([dry.uploads, dry.reports], [[], []]);
});

test('the worker runs the script sync after its backup only where rclone is set, and survives it', async () => {
  const written = [];
  const stdout = { write: (text) => written.push(text) };
  const base = mkdtempSync(path.join(os.tmpdir(), 'script-sync-worker-'));
  try {
    const env = { MOKAAIR_VIDEO_WORK: base };
    await scriptSyncAfterBackup({ env, stdout });
    assert.deepEqual(written, []);
    await scriptSyncAfterBackup({ env, stdout, scriptSync: async () => ({ lines: ['script sync: Drive unchanged: 3 episode(s)'] }) });
    await scriptSyncAfterBackup({ env, stdout, scriptSync: async () => { throw new Error('boom'); } });
    assert.deepEqual(written, ['script sync: Drive unchanged: 3 episode(s)\n', 'script sync: stopped by an error (boom)\n']);
    // A round that ends in an error still reads Drive, and prints nothing before the exit line.
    let ran = 0;
    await scriptSyncAfterBackup({ env, stdout, scriptSync: async () => { ran += 1; return { lines: ['script sync: sent 2 episode(s)'] }; } }, { quiet: true });
    await scriptSyncAfterBackup({ env, stdout, scriptSync: async () => { ran += 1; throw new Error('boom'); } }, { quiet: true });
    assert.equal(ran, 2);
    assert.equal(written.length, 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('against a real rclone: the filters list only episode folders and the texts arrive', { skip: spawnSync('rclone', ['version']).status !== 0 && 'rclone is not installed' }, async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'script-sync-real-'));
  try {
    const put = (rel, text) => { const target = path.join(base, 'AI劇', ...rel.split('/')); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, text); };
    put(`奇聞檔案局/${EPISODE}/腳本定稿/script.md`, '# 消失的殖民地\n');
    put(`奇聞檔案局/${EPISODE}/腳本定稿/video.json`, '{}');
    put(`奇聞檔案局/${EPISODE}/review/round-1.md`, 'pass\n');
    put(`奇聞檔案局/${EPISODE}/flow-clips/s01.mp4`, 'clip');
    put('奇聞檔案局/H-歷史懸案/H01/upload/final.mp4', 'final');
    put('奇聞檔案局/_共用/製作檔/題庫-奇聞檔案局-latest/pools.json', '{}');
    put('奇聞檔案局/_總表/index.md', 'x');
    const env = { ...process.env, RCLONE_CONFIG: path.join(base, 'none.conf'), RCLONE_CONFIG_VIDEOBACKUP_TYPE: 'alias', RCLONE_CONFIG_VIDEOBACKUP_REMOTE: base, TMPDIR: base, VIDEO_SCRIPT_DRIVE_SERIES: '奇聞檔案局,還沒有的系列' };
    const { rcloneRunner } = await import('../automation/backup.mjs');
    const site = fakeSite();
    const { status, lines } = await scriptSyncRound({ env }, { rclone: rcloneRunner(env), list: listRunner(env), client: site.client, now: NOW });
    assert.equal(status, 'updated', lines.join('\n'));
    assert.equal(site.uploads.length, 1);
    const { episode } = site.uploads[0];
    assert.equal(episode.path, `奇聞檔案局/${EPISODE}`);
    assert.deepEqual(episode.parts.map((part) => [part.name, part.files]), [['flow-clips', 1], ['review', 1], ['腳本定稿', 2]]);
    assert.deepEqual(episode.docs.map((doc) => [doc.name, doc.text]), [['腳本定稿/script.md', '# 消失的殖民地\n'], ['review/round-1.md', 'pass\n']]);
    assert.deepEqual(site.reports[0].listed, [{ series: '奇聞檔案局', episodes: 1, found: true }, { series: '還沒有的系列', episodes: 0, found: false }]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
