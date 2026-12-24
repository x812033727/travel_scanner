import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { driveOverviewAfterBackup } from '../automation/cli.mjs';
import { listRunner } from '../script-admin/sync.mjs';
import { CHANGELOG_TAIL_BYTES, driveOverviewRound, due, readChangelog, readDumps, readRules, readSheets } from './sync.mjs';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const file = (rel, extra = {}) => ({ Path: rel, Name: rel.split('/').pop(), Size: 10, ModTime: '2026-12-20T08:00:00+08:00', IsDir: false, ID: `file_${rel.length}_abcdefgh`, ...extra });
const dir = (name, id) => ({ Path: name, Name: name, Size: -1, ModTime: '2026-12-23T21:49:03Z', IsDir: true, ID: id });
const ENTRY = '- 2026-12-24 14:42Z | `gemini` | `通用/lexicon.json` | sha256:`f8605c37223c` | 補登詞條';
const NOT_FOUND = { code: 3, stderr: 'ERROR : error in ListJSON: directory not found' };

/** A Drive of { 'remote:path': [entries] | Error | text }, answering lsjson and cat. */
function fakeDrive(folders) {
  const calls = [];
  return {
    calls,
    list: async (args, onLine) => {
      calls.push(args);
      const held = folders[args.at(-1)];
      if (held === undefined) return args[0] === 'cat' ? { code: 3, stderr: 'ERROR : object not found' } : NOT_FOUND;
      if (held instanceof Error) return { code: 1, stderr: held.message };
      if (args[0] === 'cat') {
        for (const line of held.split('\n')) onLine(line);
        return { code: 0, stderr: '' };
      }
      onLine('[');
      for (const entry of held) onLine(`${JSON.stringify(entry)},`);
      onLine(']');
      return { code: 0, stderr: '' };
    },
  };
}

function fakeSite(state = {}) {
  const reports = [];
  return { reports, client: { state: async () => ({ requested: false, requested_at: null, checked_at: null, status: null, ...state }), report: async (body) => { reports.push(body); return { ok: true }; } } };
}

const DRIVE = {
  'videobackup:AI劇/_規則': [file('通用/lexicon.json', { Size: 900 }), file('CHANGELOG.md', { Size: 80 }), file('解說系列共用/SCRIPT-REVIEW-RULES.md'), file('奇聞檔案局/canon/chief.png', { ID: 'bad id' })],
  'videobackup:AI劇/_規則/CHANGELOG.md': `# 雲端規則正本異動紀錄\n${ENTRY}\n`,
  'videobackup:_總表': [file('奇聞檔案局.xlsx', { Size: -1, ID: 'synthetic-index-sheet-file-id-0002' }), file('travel.xlsx', { Size: -1 }), file('備註.txt', { Size: 4 })],
  'videobackup:主機/資料庫/nightly': [dir('20261222T201838Z', 'run_folder_id_22'), dir('20261223T201910Z', 'run_folder_id_23'), dir('tmp', 'run_folder_id_xx')],
  'videobackup:主機/資料庫/nightly/20261223T201910Z': [file('travel_scanner.dump.gz', { Size: 5_000_000 }), file('SHA256SUMS', { Size: 120 })],
};

test('a round reads the rules, the end of their log, the sheets and the newest database run', async () => {
  const drive = fakeDrive(DRIVE);
  const site = fakeSite({ requested: true, requested_at: '2026-12-24T11:59:00Z', checked_at: '2026-12-24T11:58:00Z' });
  const { lines, status } = await driveOverviewRound({ env: {} }, { list: drive.list, client: site.client, now: NOW });
  assert.equal(status, 'ok');
  assert.deepEqual(lines, ['drive overview: read 4 rule file(s), 3 sheet(s), 2 database run(s) (asked for on /admin/drive)']);
  const [report] = site.reports;
  assert.deepEqual(Object.keys(report).sort(), ['answered', 'changelog', 'dumps', 'problems', 'rules', 'sheets', 'status']);
  assert.equal(report.answered, '2026-12-24T11:59:00Z');
  assert.deepEqual(report.problems, []);
  // By path, with Drive's ids where they are ids, and times in UTC.
  assert.deepEqual(report.rules.files.map((item) => item.path), ['CHANGELOG.md', '奇聞檔案局/canon/chief.png', '解說系列共用/SCRIPT-REVIEW-RULES.md', '通用/lexicon.json']);
  assert.deepEqual(report.rules.files[3], { path: '通用/lexicon.json', bytes: 900, modified: '2026-12-20T00:00:00.000Z', id: 'file_15_abcdefgh' });
  assert.equal(report.rules.files[1].id, null);
  assert.equal(report.changelog, `# 雲端規則正本異動紀錄\n${ENTRY}\n`);
  // A Google sheet loses the extension rclone lists it under; a real file keeps its own.
  assert.deepEqual(report.sheets.files.map((item) => item.name).sort(), ['travel', '備註.txt', '奇聞檔案局']);
  assert.equal(report.sheets.files.find((item) => item.name === '奇聞檔案局').id, 'synthetic-index-sheet-file-id-0002');
  assert.deepEqual(report.dumps, { found: true, runs: 2, oldest: '20261222T201838Z', newest: { name: '20261223T201910Z', files: 2, bytes: 5_000_120, folder_id: 'run_folder_id_23' } });
  // The older copies of the rules are never listed.
  const rules = drive.calls.find((args) => args.at(-1) === 'videobackup:AI劇/_規則');
  assert.deepEqual(rules.slice(rules.indexOf('--filter'), rules.indexOf('--filter') + 2), ['--filter', '- /_history/**']);
  assert.ok(drive.calls.every((args) => args[0] === 'lsjson' || args[0] === 'cat'));
});

test('Drive is read once an hour, at once when the owner asks, and not at all in a dry run report', async () => {
  assert.equal(due({ checked_at: null }, NOW, 60), true);
  assert.equal(due({ checked_at: '2026-12-24T11:30:00Z' }, NOW, 60), false);
  assert.equal(due({ checked_at: '2026-12-24T11:30:00Z', requested: true }, NOW, 60), true);
  assert.equal(due({ checked_at: '2026-12-24T10:59:00Z' }, NOW, 60), true);
  // A partial round waits for the hour like any other: a section that keeps failing is not retried every round.
  assert.equal(due({ checked_at: '2026-12-24T11:30:00Z', status: 'partial' }, NOW, 60), false);

  const drive = fakeDrive(DRIVE);
  const idle = fakeSite({ checked_at: '2026-12-24T11:30:00Z', status: 'ok' });
  assert.deepEqual(await driveOverviewRound({ env: {} }, { list: drive.list, client: idle.client, now: NOW }), { lines: [], status: 'skipped' });
  assert.deepEqual([drive.calls, idle.reports], [[], []]);
  const sooner = await driveOverviewRound({ env: { VIDEO_DRIVE_OVERVIEW_MINUTES: '20' } }, { list: drive.list, client: idle.client, now: NOW });
  assert.equal(sooner.status, 'ok');

  const dry = fakeSite();
  const tried = await driveOverviewRound({ env: {} }, { list: fakeDrive(DRIVE).list, client: dry.client, now: NOW, dryRun: true });
  assert.deepEqual(tried.lines, ['drive overview: would report 4 rule file(s), 3 sheet(s), 2 database run(s)']);
  assert.deepEqual(dry.reports, []);
});

test('a section that cannot be read is named and the others still go; nothing read at all is a failed round', async () => {
  const site = fakeSite();
  const broken = fakeDrive({ ...DRIVE, 'videobackup:_總表': new Error('googleapi: Error 403: rate limit'), 'videobackup:主機/資料庫/nightly': undefined });
  const { status, lines } = await driveOverviewRound({ env: {} }, { list: broken.list, client: site.client, now: NOW });
  assert.equal(status, 'partial');
  assert.match(lines[0], /^drive overview: could not read sheets \(rclone lsjson videobackup:_總表: googleapi: Error 403: rate limit\)$/);
  const [report] = site.reports;
  assert.equal(report.sheets, undefined);
  assert.deepEqual(report.problems.map((item) => item.section), ['sheets']);
  // A folder that is not on Drive is an answer, not a problem.
  assert.deepEqual(report.dumps, { found: false, runs: 0, oldest: null, newest: null });

  // Rules that could not be listed leave the log unread, not reported as empty.
  const norules = fakeSite();
  await driveOverviewRound({ env: {} }, { list: fakeDrive({ ...DRIVE, 'videobackup:AI劇/_規則': new Error('boom') }).list, client: norules.client, now: NOW });
  assert.equal('changelog' in norules.reports[0], false);
  assert.deepEqual(norules.reports[0].problems.map((item) => item.section), ['rules']);
  // Rules with no log yet: an empty log, without asking rclone for a file that is not there.
  const nolog = fakeDrive({ ...DRIVE, 'videobackup:AI劇/_規則': [file('通用/lexicon.json')] });
  const fresh = fakeSite();
  await driveOverviewRound({ env: {} }, { list: nolog.list, client: fresh.client, now: NOW });
  assert.equal(fresh.reports[0].changelog, '');
  assert.equal(nolog.calls.some((args) => args[0] === 'cat'), false);

  const down = fakeSite({ requested: true, requested_at: '2026-12-24T11:59:00Z' });
  const every = new Error('Failed to create file system: didn\'t find section in config file');
  const dead = fakeDrive(Object.fromEntries(Object.keys(DRIVE).map((key) => [key, every])));
  const failed = await driveOverviewRound({ env: {} }, { list: dead.list, client: down.client, now: NOW });
  assert.equal(failed.status, 'failed');
  assert.deepEqual(Object.keys(down.reports[0]).sort(), ['answered', 'error', 'status']);
  assert.match(down.reports[0].error, /^rules: rclone lsjson .*; sheets: .*; dumps: /);
  assert.match(failed.lines.at(-1), /^drive overview: failed: rules: /);
});

test('the readers keep to what the site accepts', async () => {
  const many = Array.from({ length: 700 }, (_, index) => file(`通用/${String(index).padStart(4, '0')}.md`));
  const odd = [file('a//b.md'), file('../up.md'), file(`${'長'.repeat(501)}.md`)];
  const rules = await readRules(fakeDrive({ 'r:AI劇/_規則': [...odd, ...many] }).list, 'r:AI劇');
  assert.equal(rules.files.length, 600);
  assert.equal(rules.files[0].path, '通用/0000.md');
  assert.deepEqual(await readRules(fakeDrive({}).list, 'r:AI劇'), { found: false, files: [] });

  // A log longer than what was read starts mid-line: that line is dropped.
  const long = fakeDrive({ 'r:AI劇/_規則/CHANGELOG.md': `半行被切掉的\n${ENTRY}\n${ENTRY}` });
  assert.equal(await readChangelog(long.list, 'r:AI劇', CHANGELOG_TAIL_BYTES + 1), `${ENTRY}\n${ENTRY}`);
  assert.deepEqual(long.calls[0].slice(0, 3), ['cat', '--tail', String(CHANGELOG_TAIL_BYTES)]);
  assert.equal(await readChangelog(fakeDrive({}).list, 'r:AI劇', 10), '');

  const sheets = await readSheets(fakeDrive({ 'r:_總表': [file('a/b.xlsx', { Name: 'a/b.xlsx' }), file('全部.xlsx', { Size: -1 })] }).list, 'r');
  assert.deepEqual(sheets.files.map((item) => item.name), ['全部']);
  assert.deepEqual(await readDumps(fakeDrive({ 'r:主機/資料庫/nightly': [dir('notes', 'x')] }).list, 'r'), { found: true, runs: 0, oldest: null, newest: null });
});

test('the worker reads the overview after its backup only where rclone is set, quietly in a round that ends in an error', async () => {
  const written = [];
  const stdout = { write: (text) => written.push(text) };
  const base = mkdtempSync(path.join(os.tmpdir(), 'drive-overview-worker-'));
  try {
    const env = { VIDEO_WORKDIR: base };
    await driveOverviewAfterBackup({ env, stdout });
    assert.deepEqual(written, []);
    await driveOverviewAfterBackup({ env, stdout, driveOverview: async () => ({ lines: ['drive overview: read 4 rule file(s)'] }) });
    await driveOverviewAfterBackup({ env, stdout, driveOverview: async () => { throw new Error('boom'); } });
    assert.deepEqual(written, ['drive overview: read 4 rule file(s)\n', 'drive overview: stopped by an error (boom)\n']);
    let ran = 0;
    await driveOverviewAfterBackup({ env, stdout, driveOverview: async () => { ran += 1; return { lines: ['drive overview: read'] }; } }, { quiet: true });
    assert.deepEqual([ran, written.length], [1, 2]);
    writeFileSync(path.join(base, 'STOP'), '');
    await driveOverviewAfterBackup({ env, stdout, driveOverview: async () => { ran += 1; return { lines: [] }; } });
    assert.equal(ran, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('against a real rclone: the listings and the end of the log arrive as the site expects', { skip: spawnSync('rclone', ['version']).status !== 0 && 'rclone is not installed' }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'drive-overview-rclone-'));
  try {
    const put = (rel, text) => { const target = path.join(root, ...rel.split('/')); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, text); };
    const log = `# 紀錄\n${Array.from({ length: 400 }, (_, index) => `- 2026-12-${String(1 + (index % 28)).padStart(2, '0')} 0${index % 10}:00Z | \`agent\` | \`通用/第${index}份.md\` | sha256:\`${'ab'.repeat(6)}\` | 第 ${index} 次異動，補上教訓`).join('\n')}\n`;
    put('AI劇/_規則/CHANGELOG.md', log);
    put('AI劇/_規則/通用/lexicon.json', '{}');
    put('AI劇/_規則/_history/20261201-lexicon.json', '{}');
    put('_總表/備註.txt', 'note');
    put('主機/資料庫/nightly/20261222T201838Z/travel_scanner.dump.gz', 'older');
    put('主機/資料庫/nightly/20261223T201910Z/travel_scanner.dump.gz', 'newest dump');
    put('主機/資料庫/nightly/20261223T201910Z/SHA256SUMS', 'sums');
    const env = { ...process.env, RCLONE_CONFIG_VIDEOBACKUP_TYPE: 'alias', RCLONE_CONFIG_VIDEOBACKUP_REMOTE: root };
    const site = fakeSite();
    const { status, lines } = await driveOverviewRound({ env }, { list: listRunner(env), client: site.client, now: NOW });
    assert.equal(status, 'ok', lines.join('\n'));
    const [report] = site.reports;
    assert.deepEqual(report.rules.files.map((item) => item.path), ['CHANGELOG.md', '通用/lexicon.json']);
    assert.equal(report.rules.files[0].bytes, Buffer.byteLength(log));
    // Whole lines only, ending with the newest entry, within what the site accepts.
    const kept = report.changelog.split('\n').filter(Boolean);
    assert.ok(kept.length > 50 && kept.length < 400);
    assert.ok(kept.every((line) => /^- 2026-12-\d\d 0\d:00Z \| `agent` \| `通用\/第\d+份\.md` \| sha256:`(ab){6}` \| 第 \d+ 次異動，補上教訓$/.test(line)), kept[0]);
    assert.match(kept.at(-1), /第399份/);
    assert.ok(report.changelog.length <= 40_000);
    assert.deepEqual(report.sheets.files.map((item) => item.name), ['備註.txt']);
    assert.deepEqual(report.dumps, { found: true, runs: 2, oldest: '20261222T201838Z', newest: { name: '20261223T201910Z', files: 2, bytes: 'newest dump'.length + 'sums'.length, folder_id: null } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
