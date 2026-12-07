import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import test from 'node:test';

import { fingerprint, seriesFrom, syncRound } from './sync.mjs';

const CURIO = 'AI劇/奇聞檔案局/_共用/製作檔/題庫-奇聞檔案局-latest';
const STW = 'AI劇/原來如此事務所/_共用/製作檔/題庫-原來如此事務所-latest';

const series = (key, revision) => ({ key, revision, themes: [], cores: [] });
const bundle = (curio, stw) => ({ schema_version: 1, status: 'EDITORIAL_THEMES_NOT_SCRIPTS', series: [series('curio', curio), series('so-thats-why', stw)] });

/** A Drive of { path: { md5, json } } as rclone would answer for it; every call is recorded. */
function fakeRclone(files) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    const target = args.find((arg) => arg.startsWith('videobackup:'))?.slice('videobackup:'.length);
    const file = files[target];
    if (args[0] === 'lsjson') {
      if (!file) return { code: 3, stdout: '', stderr: 'error: object not found' };
      return { code: 0, stdout: JSON.stringify({ Path: 'pools.json', Name: 'pools.json', Size: 10, ModTime: '2026-12-03T00:00:00Z', IsDir: false, Hashes: { md5: file.md5 } }), stderr: '' };
    }
    if (args[0] === 'copyto') {
      writeFileSync(args[2], JSON.stringify(file.json));
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected ${args[0]}` };
  };
  return { run, calls };
}

function fakeSite(state = { source_hashes: {}, requested: false }) {
  const reports = [];
  const uploads = [];
  return {
    reports,
    uploads,
    client: {
      state: async () => state,
      upload: async (key, body) => { uploads.push({ key, ...body }); return {}; },
      report: async (body) => { reports.push(body); return {}; },
    },
  };
}

const drive = () => ({
  // The curio sessions keep the bundle in admin-bundle/, the so-thats-why ones beside the pool.
  [`${CURIO}/admin-bundle/pools.json`]: { md5: 'a'.repeat(32), json: bundle('curio-3178', 'stale-8855') },
  [`${STW}/pools.json`]: { md5: 'b'.repeat(32), json: bundle('stale-2110', 'pool-10583') },
});
const env = { VIDEO_BACKUP_REMOTE: 'videobackup', TMPDIR: process.env.TMPDIR || undefined };
const unpack = (upload) => JSON.parse(gunzipSync(Buffer.from(upload.series_gzip_b64, 'base64')).toString('utf8'));
const held = (site) => Object.fromEntries(site.uploads.map((upload) => [upload.key, upload.source_hash]));

test('each series is taken from its own pool bundle on Drive and sent on its own', async () => {
  const rclone = fakeRclone(drive());
  const site = fakeSite();
  const { status, lines } = await syncRound({ env }, { rclone: rclone.run, client: site.client });
  assert.equal(status, 'updated');
  assert.deepEqual(site.uploads.map((upload) => [upload.key, unpack(upload).key, unpack(upload).revision]), [['curio', 'curio', 'curio-3178'], ['so-thats-why', 'so-thats-why', 'pool-10583']]);
  assert.deepEqual(site.uploads.map((upload) => upload.source.path), [`${CURIO}/admin-bundle/pools.json`, `${STW}/pools.json`]);
  for (const upload of site.uploads) assert.equal(upload.source_hash, fingerprint(upload.source));
  assert.deepEqual(site.reports, [{ status: 'updated', updated: ['curio', 'so-thats-why'], sources: site.uploads.map((upload) => upload.source) }]);
  assert.match(lines.join(' | '), /sent curio curio-3178/);
  // Drive is only read.
  assert.ok(rclone.calls.every((args) => ['lsjson', 'copyto'].includes(args[0])));
  assert.ok(rclone.calls.filter((args) => args[0] === 'copyto').every((args) => args[1].startsWith('videobackup:')));
});

test('an unchanged Drive downloads nothing and only says it was checked', async () => {
  const first = fakeSite();
  await syncRound({ env }, { rclone: fakeRclone(drive()).run, client: first.client });
  const rclone = fakeRclone(drive());
  const site = fakeSite({ source_hashes: held(first), requested: false });
  const { status } = await syncRound({ env }, { rclone: rclone.run, client: site.client });
  assert.equal(status, 'unchanged');
  assert.deepEqual(site.uploads, []);
  assert.deepEqual(site.reports.map((report) => report.status), ['unchanged']);
  assert.ok(!rclone.calls.some((args) => args[0] === 'copyto'));
});

test('"sync now" from the admin downloads again even when Drive looks the same', async () => {
  const first = fakeSite();
  await syncRound({ env }, { rclone: fakeRclone(drive()).run, client: first.client });
  const site = fakeSite({ source_hashes: held(first), requested: true, requested_at: '2026-12-06T01:02:03Z' });
  const { status } = await syncRound({ env }, { rclone: fakeRclone(drive()).run, client: site.client });
  assert.equal(status, 'updated');
  assert.equal(site.uploads.length, 2);
  // The request it saw is echoed back, so a newer one made meanwhile is kept for the next round.
  assert.equal(site.reports[0].answered, '2026-12-06T01:02:03Z');
  assert.equal(first.reports[0].answered, undefined);
});

test('only the series whose Drive file changed is sent', async () => {
  const first = fakeSite();
  await syncRound({ env }, { rclone: fakeRclone(drive()).run, client: first.client });
  const changed = drive();
  changed[`${STW}/pools.json`].md5 = 'c'.repeat(32);
  const site = fakeSite({ source_hashes: held(first), requested: false });
  assert.equal((await syncRound({ env }, { rclone: fakeRclone(changed).run, client: site.client })).status, 'updated');
  assert.deepEqual(site.uploads.map((upload) => upload.key), ['so-thats-why']);
  assert.deepEqual(site.reports[0].updated, ['so-thats-why']);
});

test('a missing Drive file is reported to the site as a failure, naming where it looked', async () => {
  const files = drive();
  delete files[`${STW}/pools.json`];
  const site = fakeSite();
  const { status } = await syncRound({ env }, { rclone: fakeRclone(files).run, client: site.client });
  assert.equal(status, 'failed');
  assert.deepEqual(site.uploads, []);
  assert.equal(site.reports[0].status, 'failed');
  assert.match(site.reports[0].error, /so-thats-why/);
  assert.match(site.reports[0].error, /admin-bundle\/pools\.json/);
});

test('a bundle without its own series is refused before anything is sent', () => {
  assert.throws(() => seriesFrom({ schema_version: 1, series: [series('curio', 'x')] }, 'so-thats-why'), /no so-thats-why series/);
  assert.throws(() => seriesFrom({ series: [] }, 'curio'), /not a pool bundle/);
});

test('a dry run reads Drive and reports nothing', async () => {
  const site = fakeSite();
  const { status, lines } = await syncRound({ env }, { rclone: fakeRclone(drive()).run, client: site.client, dryRun: true });
  assert.equal(status, 'updated');
  assert.deepEqual([site.uploads, site.reports], [[], []]);
  assert.match(lines.join(' | '), /would send curio/);
});

test('the worker runs the sync after each backup, only where rclone is set up, and never stops on it', async () => {
  const { poolSyncAfterBackup } = await import('../automation/cli.mjs');
  const { mkdtempSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const work = mkdtempSync(path.join(os.tmpdir(), 'pool-sync-work-'));
  const out = [];
  const stdout = { write: (text) => out.push(text) };
  const base = { stdout, home: work, env: { VIDEO_WORKDIR: work } };
  await poolSyncAfterBackup(base);
  assert.deepEqual(out, [], 'no rclone file and no injected round: nothing runs');
  await poolSyncAfterBackup({ ...base, poolSync: async () => ({ lines: ['pool sync: Drive unchanged since the last sync'] }) });
  assert.deepEqual(out, ['pool sync: Drive unchanged since the last sync\n']);
  await poolSyncAfterBackup({ ...base, poolSync: async () => { throw new Error('boom'); } });
  assert.match(out.at(-1), /pool sync: stopped by an error \(boom\)/);
});
