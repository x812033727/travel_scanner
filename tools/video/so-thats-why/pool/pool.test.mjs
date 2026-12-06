import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assemble, normalizeUrl, urlsIn, readPool, similarityPairs, validateEditorial, CATEGORIES, classifyCandidate, DIR, ROOT, POOL_PARTS, splitPool, readSavedPool, writePool } from './core.mjs';
const NO_POOL = !fs.existsSync(path.join(ROOT, DIR, 'manifest.json')) && 'the pool lives on Google Drive (原來如此事務所/_共用/製作檔/題庫-原來如此事務所-latest); copy it into docs/videos/so-thats-why/pool to run this';
import { readBaseline, compareBaseline, validateBaseline, validateCheckpoints, sourceImpact } from './history.mjs';
import { openStore, ingest, assertSnapshot, search, lookup } from './store.mjs';
import { validateThemes, renderHtml, renderProducible, readingsForCandidate } from './render.mjs';
import { validateAudience } from './render.mjs';

const source = (id) => ({ id, url: `https://example.org/${id}`, readings: [{ origin: 'fixture', title: id, publisher: 'fixture', accessed_on: '2026-11-01', reading_scope: 'test fixture' }] });
const record = (id, question, target = 'different mechanism') => ({ id, origin: 'fixture', question, domain: 'test', mechanism_key: id, answer_target: target, scope: 'fixture scope', source_refs: [{ source_id: id, locator: `section ${id}` }], premise_status: 'screened', eligible: true, notes: '', local_references: [] });
const input = (rows) => ({ records: rows, sources: rows.map((row) => source(row.id)), inputs: [] });
const empty = () => ({ merges: [], distinct: [], excluded: [] });
const choose = (ids) => ({ ids, target_count: ids.length, reason: 'Test fixture selection' });

const DEMAND = { base: 7, demand: 5.5, demand_answers: { have: true, local: true, standard: false, lose_or_jp: false }, demand_reason: 'fixture', demand_review: 'reviews/demand-20261117.json' };
const AUDIENCE = { score: 6.75, rank: 1, of: 1, click: 7, hook: 7, surprise: 7, payoff: 7, share: 7, comment: 'fixture', reviewed_on: '2026-11-14', review: 'reviews/audience-20261114.json', ...DEMAND };

test('exact wording variants preserve both source histories and raw IDs', () => {
  const rows = [record('a', '門把為什麼會電人？', '電荷與放電'), record('b', '門把為什麼會電人?', '另一份資料')];
  const pool = assemble(input(rows), empty(), choose(['a']));
  assert.equal(pool.counts.raw_records, 2);
  assert.equal(pool.counts.canonical_questions, 1);
  assert.equal(pool.dedup.aliases.b, 'a');
  assert.deepEqual(pool.candidates[0].source_refs.map((ref) => ref.source_id), ['a', 'b']);
  assert.equal(pool.candidates[0].production_ready, false);
});

test('similarity never silently merges or publishes an unresolved pair', () => {
  const rows = [record('a', '冰箱的門打開為什麼不能讓房間變涼？', '房間邊界中的熱量收支'), record('b', '冰箱門打開為什麼不能讓整個房間變涼？', '房間邊界中的熱量收支')];
  const draft = assemble(input(rows));
  assert.equal(draft.counts.canonical_questions, 2);
  assert.equal(draft.counts.high_similarity_pending, 1);
  assert.throws(() => assemble(input(rows), empty(), choose(['a', 'b'])), /high-similarity/);
  const decisions = { ...empty(), merges: [{ duplicate_id: 'b', canonical_id: 'a', reason: 'Same boundary and causal question' }] };
  assert.equal(assemble(input(rows), decisions, choose(['a'])).counts.selected_candidates, 1);
});

test('rejected historical questions cannot be revived through a new alias', () => {
  const old = { ...record('old', '已拒絕的錯誤前提'), premise_status: 'excluded_legacy', eligible: false };
  const next = record('new', '同核心改成新標題');
  const decisions = { ...empty(), merges: [{ duplicate_id: 'old', canonical_id: 'new', reason: 'same rejected core' }] };
  assert.throws(() => assemble(input([old, next]), decisions, choose(['new'])), /eligible canonical/);
  assert.throws(() => assemble(input([next]), empty(), choose(['missing'])), /eligible canonical/);
});

test('common mechanism keys and answer-only matches still reach editorial review', () => {
  const rows = Array.from({ length: 45 }, (_, i) => ({ ...record(String(i), String.fromCodePoint(0x4e00 + i), `target ${i}`), mechanism_key: 'same_mechanism' }));
  assert.equal(similarityPairs(rows).filter((pair) => pair.required).length, 45 * 44 / 2);
  const differentTitles = [record('a', '鐘錶', '地球自轉造成觀測方向隨時間改變'), record('b', '雨鞋', '地球自轉造成觀測方向隨時間改變')];
  assert.equal(similarityPairs(differentTitles)[0].required, true);
});

test('source parser preserves balanced paths, splits prose and rejects unsafe URL schemes', () => {
  assert.deepEqual(urlsIn('[x](https://example.org/A_(B)/C)中文；https://example.org/q?id=1。'), ['https://example.org/A_(B)/C', 'https://example.org/q?id=1']);
  assert.equal(normalizeUrl('https://example.org/a?x=1&utm_source=test#part'), 'https://example.org/a?x=1');
  for (const url of ['file:///secret', 'javascript:alert(1)', 'https://u:p@example.org', 'http://127.0.0.1/']) assert.throws(() => normalizeUrl(url));
});

test('index import is idempotent, atomic, and retains earlier revisions', () => {
  const db = openStore(':memory:');
  try {
    const first = assemble(input([record('a', '冰箱怎麼搬走熱量？', '熱量與功'), record('b', '雲裡的水滴如何形成？', '凝結條件')]), empty(), choose(['a', 'b']));
    assert.equal(ingest(db, first).status, 'IMPORTED');
    assert.equal(ingest(db, first).writes, 0);
    assert.deepEqual(search(db, '冰箱').map((row) => row.id), ['a']);
    assert.deepEqual(search(db, '水滴如何').map((row) => row.id), ['b']);
    assert.deepEqual(search(db, '"; DROP TABLE candidates; --'), []);
    assert.equal(lookup(db, 'a').sources[0].id, 'a');
    const second = structuredClone(first);
    second.candidates[0].question = '冰箱換了一個研究角度？';
    assert.throws(() => ingest(db, second, { beforeCommit: () => { throw new Error('interrupt'); } }), /interrupt/);
    assertSnapshot(db, first);
    assert.equal(lookup(db, 'a').candidate.question, first.candidates[0].question);
    ingest(db, second);
    assert.throws(() => assertSnapshot(db, first), /stale/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM revisions WHERE kind='canonical_question' AND record_id='a'").get().n, 2);
    const third = assemble(input([record('b', '雲裡的水滴如何形成？', '凝結條件')]), empty(), choose(['b']));
    third.sources[0].readings[0].reading_scope = 'revised source scope';
    ingest(db, third);
    assert.equal(lookup(db, 'a').indexed_active, false);
    assert.equal(lookup(db, 'a').candidate.selected, false);
    assert.equal(db.prepare("SELECT count(*) AS n FROM revisions WHERE kind='source' AND record_id='b'").get().n, 2);
  } finally { db.close(); }
});

test('immutable first 1000 baseline remains readable with raw rows, aliases and themes', { skip: NO_POOL }, () => {
  const baseline = readBaseline();
  assert.equal(baseline.pool.counts.selected_candidates, 1000);
  assert.equal(baseline.pool.raw_records.length, 1224);
  assert.equal(baseline.pool.dedup.aliases.N098, 'L097');
  assert.equal(baseline.themes.episodes.length, 12);
  assert.equal(baseline.pool.candidates.filter((row) => row.selected).length, 1000);
});

test('immutable second revision has 2000 distinct candidates without rewriting baseline records', { skip: NO_POOL }, () => {
  const pool = readBaseline(ROOT, 'checkpoint-2000.json').pool;
  const selected = pool.candidates.filter((row) => row.selected);
  assert.equal(pool.revision, '2026-11-01-pool-2000');
  assert.equal(selected.length, 2000);
  assert.equal(new Set(selected.map((row) => row.id)).size, 2000);
  const changes = compareBaseline(readBaseline(), pool);
  assert.deepEqual(changes.changed_baseline_raw_ids, []);
  assert.equal(changes.added_selected_ids.length + changes.carried_distinct_cores, 2000);
  assert.equal(pool.counts.historical_records, 313);
  assert.equal(pool.counts.high_similarity_pending, 0);
  for (const row of selected) {
    assert.ok(row.source_refs.length);
    assert.ok(row.source_refs.every((ref) => pool.sources.some((source) => source.id === ref.source_id)));
    assert.equal(row.production_ready, false);
    assert.equal(row.eligible, true);
  }
});

test('immutable third revision preserves 2328 selections and all previous raw records', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2328.json');
  assert.equal(baseline.pool.revision, '2026-11-01-pool-2328');
  assert.equal(baseline.pool.raw_records.length, 2661);
  assert.equal(baseline.pool.counts.selected_candidates, 2328);
  assert.equal(baseline.themes.episodes.length, 38);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2000.json'), baseline.pool).changed_baseline_raw_ids, []);
  assert.equal(baseline.pool.dedup.aliases.L042, 'L041');
});

test('immutable fourth revision preserves 2449 selections, source aliases and timed themes', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2449.json');
  assert.equal(baseline.pool.revision, '2026-11-01-pool-2449');
  assert.equal(baseline.pool.raw_records.length, 2790);
  assert.equal(baseline.pool.counts.selected_candidates, 2449);
  assert.equal(baseline.themes.episodes.length, 48);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2328.json'), baseline.pool).changed_baseline_raw_ids, []);
  assert.equal(baseline.pool.dedup.aliases.F4018, 'D2025');
  assert.equal(baseline.themes.episodes.find((episode) => episode.id === 'G37').body_seconds, 220);
});

test('immutable fourteenth revision preserves a retired core as a sourced variant', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2921.json');
  const previous = readBaseline(ROOT, 'checkpoint-2897.json');
  assert.equal(baseline.pool.raw_records.length, 3287);
  assert.equal(baseline.pool.counts.selected_candidates, 2921);
  assert.equal(baseline.themes.episodes.length, 159);
  const comparison = compareBaseline(previous, baseline.pool);
  assert.deepEqual(comparison.changed_baseline_raw_ids, []);
  assert.deepEqual(comparison.removed_or_merged_baseline_ids, ['E2049']);
  assert.equal(baseline.pool.dedup.aliases.E2049, 'E2003');
  const original = previous.pool.candidates.find((row) => row.id === 'E2049');
  const retained = baseline.pool.candidates.find((row) => row.id === 'E2003');
  assert.ok(retained.selected && retained.question_variants.some((row) => row.id === 'E2049' && row.question === original.question));
  for (const ref of original.source_refs) assert.ok(retained.source_refs.some((row) => JSON.stringify(row) === JSON.stringify(ref)));
  assert.deepEqual(baseline.themes.episodes.slice(0, 147), previous.themes.episodes);
});

test('immutable thirteenth revision separates unused source provenance from selected material', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2897.json');
  assert.equal(baseline.pool.raw_records.length, 3262);
  assert.equal(baseline.pool.counts.selected_candidates, 2897);
  assert.equal(baseline.themes.episodes.length, 147);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2870.json'), baseline.pool).changed_baseline_raw_ids, []);
  const retiredSource = sourceImpact(baseline.pool, baseline.themes, 'https://arxiv.org/pdf/1408.3884');
  assert.ok(retiredSource.source);
  assert.deepEqual(retiredSource.candidates, []);
  assert.deepEqual(retiredSource.theme_ids, []);
  const srp = baseline.themes.episodes.find((episode) => episode.id === 'G138');
  assert.deepEqual(srp.candidate_ids, ['C13006']);
  assert.equal(srp.chapters.reduce((total, chapter) => total + chapter.seconds, 0), 125);
  assert.ok(baseline.pool.candidates.find((row) => row.id === 'C13003').selected);
  assert.ok(!baseline.themes.episodes.some((episode) => episode.candidate_ids.includes('C13003')));
});

test('immutable twelfth revision keeps a merged animal example within its shorter theme', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2870.json');
  assert.equal(baseline.pool.raw_records.length, 3235);
  assert.equal(baseline.pool.counts.selected_candidates, 2870);
  assert.equal(baseline.themes.episodes.length, 135);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2837.json'), baseline.pool).changed_baseline_raw_ids, []);
  assert.equal(baseline.pool.dedup.aliases.A12005, 'P164');
  assert.ok(!baseline.pool.candidates.some((row) => row.id === 'A12005'));
  const rolling = baseline.themes.episodes.find((episode) => episode.id === 'G134');
  assert.deepEqual(rolling.candidate_ids, ['P164', 'A12007']);
  assert.ok(rolling.variant_budget_ids.includes('A12005'));
  assert.equal(rolling.body_seconds, 150);
  assert.ok(!rolling.candidate_ids.includes('A12006'));
  assert.ok(baseline.pool.candidates.find((row) => row.id === 'A12006').selected);
});

test('immutable eleventh revision keeps the landform alias and shorter reviewed themes', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2837.json');
  assert.equal(baseline.pool.raw_records.length, 3201);
  assert.equal(baseline.pool.counts.selected_candidates, 2837);
  assert.equal(baseline.themes.episodes.length, 122);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2797.json'), baseline.pool).changed_baseline_raw_ids, []);
  assert.equal(baseline.pool.dedup.aliases.E11012, 'E7006');
  assert.ok(!baseline.pool.candidates.some((row) => row.id === 'E11012'));
  const permafrost = baseline.themes.episodes.find((episode) => episode.id === 'G120');
  assert.ok(permafrost.candidate_ids.includes('E7006'));
  assert.ok(permafrost.variant_budget_ids.includes('E11012'));
  for (const [id, seconds] of [['G108', 80], ['G111', 185], ['G116', 165], ['G120', 130]]) {
    assert.equal(baseline.themes.episodes.find((episode) => episode.id === id).body_seconds, seconds);
  }
});

test('immutable tenth revision preserves source revisions and unpadded decision themes', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2797.json');
  assert.equal(baseline.pool.raw_records.length, 3160);
  assert.equal(baseline.pool.counts.selected_candidates, 2797);
  assert.equal(baseline.themes.episodes.length, 110);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2757.json'), baseline.pool).changed_baseline_raw_ids, []);
  for (const [alias, core] of [['H10005', 'L003'], ['F10004', 'F10003'], ['R10001', 'LEG-A20'], ['R10002', 'LEG-A25'], ['R10003', 'LEG-A35']]) {
    assert.equal(baseline.pool.dedup.aliases[alias], core);
    assert.ok(!baseline.pool.candidates.some((row) => row.id === alias));
  }
  assert.equal(baseline.themes.episodes.find((episode) => episode.id === 'G108').body_seconds, 110);
  assert.equal(baseline.themes.episodes.find((episode) => episode.id === 'G110').body_seconds, 95);
  assert.ok(!baseline.themes.episodes.find((episode) => episode.id === 'G102').candidate_ids.includes('F10008'));
  assert.ok(baseline.pool.candidates.find((row) => row.id === 'F10008')?.selected);
});

test('immutable ninth revision preserves the shorter chocolate draft and removed theme branches', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2757.json');
  assert.equal(baseline.pool.raw_records.length, 3115);
  assert.equal(baseline.pool.counts.selected_candidates, 2757);
  assert.equal(baseline.themes.episodes.length, 98);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2711.json'), baseline.pool).changed_baseline_raw_ids, []);
  const chocolate = baseline.themes.episodes.find((episode) => episode.id === 'G79');
  assert.equal(chocolate.body_seconds, 85);
  assert.deepEqual(chocolate.candidate_ids, ['F8001', 'F8003']);
  for (const [id, removed, seconds] of [['G92', 'D9005', 165], ['G96', 'E9003', 180], ['G98', 'E9013', 170]]) {
    const theme = baseline.themes.episodes.find((episode) => episode.id === id);
    assert.equal(theme.body_seconds, seconds);
    assert.ok(!theme.candidate_ids.includes(removed));
    assert.ok(baseline.pool.candidates.find((row) => row.id === removed)?.selected);
  }
});

test('immutable eighth revision preserves source refresh aliases and the Btrfs variant budget', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2711.json');
  assert.equal(baseline.pool.raw_records.length, 3069);
  assert.equal(baseline.pool.counts.selected_candidates, 2711);
  assert.equal(baseline.themes.episodes.length, 88);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2667.json'), baseline.pool).changed_baseline_raw_ids, []);
  assert.equal(baseline.pool.dedup.aliases.R8001, 'LEG-S07');
  assert.equal(baseline.pool.dedup.aliases.I8013, 'I3039');
  const storage = baseline.themes.episodes.find((episode) => episode.id === 'G85');
  assert.deepEqual(storage.variant_budget_ids, ['I8013']);
  assert.equal(storage.chapters.filter((chapter) => chapter.candidate_ids.includes('I3039')).reduce((total, chapter) => total + chapter.seconds, 0), 60);
});

test('immutable seventh revision preserves 2667 topics and the reviewed narration budget', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2667.json');
  assert.equal(baseline.pool.raw_records.length, 3017);
  assert.equal(baseline.pool.counts.selected_candidates, 2667);
  assert.equal(baseline.themes.episodes.length, 78);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2609.json'), baseline.pool).changed_baseline_raw_ids, []);
  const lossless = baseline.themes.episodes.find((episode) => episode.id === 'G59');
  assert.equal(lossless.body_seconds, 130);
  assert.equal(lossless.narration_draft_path, 'treatments/G59/narration-draft.json');
  assert.deepEqual(lossless.candidate_ids, ['M5004', 'M5009']);
});

test('immutable sixth revision preserves 2609 topics and the shortened lossless treatment', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2609.json');
  assert.equal(baseline.pool.raw_records.length, 2959);
  assert.equal(baseline.pool.counts.selected_candidates, 2609);
  assert.equal(baseline.themes.episodes.length, 69);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2546.json'), baseline.pool).changed_baseline_raw_ids, []);
  const lossless = baseline.themes.episodes.find((episode) => episode.id === 'G59');
  assert.equal(lossless.body_seconds, 140);
  assert.deepEqual(lossless.candidate_ids, ['M5004', 'M5009']);
  assert.equal(baseline.pool.candidates.find((row) => row.id === 'J6016').selected, false);
});

test('immutable fifth revision preserves 2546 selected topics and canonical audio variants', { skip: NO_POOL }, () => {
  const baseline = readBaseline(ROOT, 'checkpoint-2546.json');
  assert.equal(baseline.pool.raw_records.length, 2895);
  assert.equal(baseline.pool.counts.selected_candidates, 2546);
  assert.equal(baseline.themes.episodes.length, 60);
  assert.deepEqual(compareBaseline(readBaseline(ROOT, 'checkpoint-2449.json'), baseline.pool).changed_baseline_raw_ids, []);
  assert.equal(baseline.pool.dedup.aliases.M5008, 'M5004');
  assert.equal(baseline.pool.dedup.aliases.M5012, 'I3036');
  assert.equal(baseline.themes.episodes.find((episode) => episode.id === 'G60').body_seconds, 135);
});

test('current expansion preserves all checkpoints and requires usable editorial fields on new records', { skip: NO_POOL }, () => {
  const pool = readPool();
  const previous = readBaseline(ROOT, 'checkpoint-2000.json');
  assert.deepEqual(validateBaseline(readBaseline(), pool).changed_baseline_raw_ids, []);
  for (const checkpoint of validateCheckpoints(pool)) assert.deepEqual(checkpoint.changed_baseline_raw_ids, []);
  const oldIds = new Set(previous.pool.raw_records.map((row) => row.id));
  const added = pool.raw_records.filter((row) => !oldIds.has(row.id));
  assert.ok(added.length > 0);
  for (const row of added) validateEditorial(row);
  assert.ok(pool.counts.selected_candidates > 2000);
  assert.equal(new Set(pool.candidates.filter((row) => row.selected).map((row) => row.id)).size, pool.counts.selected_candidates);
  assert.equal(pool.counts.high_similarity_pending, 0);
});

test('missing required checkpoint metadata and an empty registry cannot disable historical protection', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-checkpoint-test-'));
  const dir = path.join(root, DIR);
  fs.mkdirSync(dir, { recursive: true });
  const registry = path.join(dir, 'checkpoints.json');
  try {
    assert.throws(() => validateCheckpoints({}, root), /ENOENT/);
    fs.writeFileSync(registry, JSON.stringify({ checkpoints: ['checkpoint-2000.json'], editorial_baseline: 'checkpoint-2000.json' }));
    assert.throws(() => validateCheckpoints({}, root), /ENOENT/);
    fs.writeFileSync(registry, JSON.stringify({ checkpoints: [], editorial_baseline: 'checkpoint-2000.json' }));
    assert.throws(() => validateCheckpoints({}, root), /Invalid required checkpoint/);
    fs.writeFileSync(registry, JSON.stringify({ checkpoints: ['../checkpoint-2000.json'], editorial_baseline: '../checkpoint-2000.json' }));
    assert.throws(() => validateCheckpoints({}, root), /Invalid required checkpoint/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('new questions cannot omit payoff, visual or plausible segment duration', () => {
  const row = { id: 'new' };
  assert.throws(() => validateEditorial(row), /invalid editorial/);
  assert.doesNotThrow(() => validateEditorial(row, { required: false }));
  const editorial = { role: 'segment', payoff: 'new causal understanding', visual: 'one changing condition', seconds: [30, 75] };
  assert.doesNotThrow(() => validateEditorial({ ...row, editorial }));
  for (const override of [{ payoff: '' }, { payoff: 1 }, { visual: ' ' }, { seconds: [80, 40] }, { seconds: [0, 40] }, { seconds: [30, 601] }, { role: 'finished_film' }]) {
    assert.throws(() => validateEditorial({ ...row, editorial: { ...editorial, ...override } }), /invalid/);
  }
});

test('source changes identify canonical candidates and dependent themes without losing aliases', () => {
  const rows = [record('a', '測試的原始核心'), record('b', '另一個來源的別名', '完全另一份研究摘要')];
  const decisions = { ...empty(), merges: [{ duplicate_id: 'b', canonical_id: 'a', reason: 'Reviewed same core' }] };
  const pool = assemble(input(rows), decisions, choose(['a']));
  const themes = { episodes: [{ id: 'theme1', candidate_ids: ['a'] }, { id: 'theme2', candidate_ids: ['x'] }] };
  const report = sourceImpact(pool, themes, 'https://example.org/b?utm_source=discard#section');
  assert.deepEqual(report.candidates.map((row) => row.id), ['a']);
  assert.deepEqual(report.candidates[0].aliases, ['b']);
  assert.deepEqual(report.theme_ids, ['theme1']);
  assert.equal(report.production_ready, false);
  assert.throws(() => sourceImpact(pool, themes, 'https://example.org/missing'), /Unknown source/);
  const next = structuredClone(pool);
  next.sources[1].readings[0].reading_scope = 'New supported scope';
  next.raw_records[0].question = 'Edited old input';
  const changes = compareBaseline({ pool }, next);
  assert.deepEqual(changes.changed_source_record_ids, ['b']);
  assert.deepEqual(changes.changed_baseline_raw_ids, ['a']);
  assert.throws(() => validateBaseline({ pool }, next), /Baseline raw records changed/);
  const retired = structuredClone(pool);
  retired.candidates[0].selected = false;
  assert.throws(() => validateBaseline({ pool }, retired), /Missing baseline disposition/);
  retired.selection.baseline_changes = [{ id: 'a', reason: 'Explicit retirement with old rows retained' }];
  assert.deepEqual(validateBaseline({ pool }, retired).removed_or_merged_baseline_ids, ['a']);
});

test('same source and locator read in different batches retain both origins after merge', () => {
  const rows = [record('a', '同一核心問題'), record('b', '同一核心問題？')];
  rows[0].source_refs = [{ source_id: 'shared', locator: 'section1', origin: 'first-wave' }];
  rows[1].source_refs = [{ source_id: 'shared', locator: 'section1', origin: 'second-wave' }];
  const pool = assemble({ records: rows, sources: [source('shared')], inputs: [] }, empty(), choose(['a']));
  assert.deepEqual(pool.candidates[0].source_refs.map((ref) => ref.origin), ['first-wave', 'second-wave']);
});

test('source-only refreshes reach their intended canonical topic without leaking other readings', () => {
  const shared = { ...source('shared'), readings: [
    { origin: 'original' },
    { origin: 'refresh', applies_to_candidate_ids: ['core'] },
    { origin: 'alias-refresh', applies_to_candidate_ids: ['merged'] },
    { origin: 'unrelated-refresh', applies_to_candidate_ids: ['other'] },
    { origin: 'unscoped-new-reading' },
  ] };
  const row = { ...record('core', 'fixture'), provenance_ids: ['core', 'merged'], source_refs: [{ source_id: 'shared', origin: 'original' }] };
  assert.deepEqual(readingsForCandidate(shared, row).map((r) => r.origin), ['original', 'refresh', 'alias-refresh']);
  assert.deepEqual(readingsForCandidate(shared, { ...row, id: 'other', provenance_ids: ['other'] }).map((r) => r.origin), ['original', 'unrelated-refresh']);
  assert.deepEqual(readingsForCandidate({ ...shared, id: 'unreferenced-source' }, row), []);
});

test('excluded_source_refs removes an inherited off-scope source reference with a reason while preserving raw records', () => {
  const rows = [record('core', '核心問題'), record('alias', '合併進核心的別名', '同核心不同寫法')];
  const mergeOnly = { ...empty(), merges: [{ duplicate_id: 'alias', canonical_id: 'core', reason: 'Same core question' }] };
  const decisions = {
    ...mergeOnly,
    excluded_source_refs: [{ candidate_id: 'core', source_id: 'alias', reason: 'Alias source covers an unrelated subtopic not claimed by core' }],
  };
  const pool = assemble(input(rows), decisions, choose(['core']));
  assert.deepEqual(pool.candidates[0].source_refs.map((ref) => ref.source_id), ['core']);
  assert.deepEqual(pool.raw_records.find((row) => row.id === 'alias').source_refs.map((ref) => ref.source_id), ['alias']);
  assert.equal(pool.counts.selected_source_urls, 1);
  assert.throws(() => assemble(input(rows), { ...mergeOnly, excluded_source_refs: [{ candidate_id: 'alias', source_id: 'alias', reason: 'not canonical' }] }), /Invalid excluded_source_refs/);
  assert.throws(() => assemble(input(rows), { ...mergeOnly, excluded_source_refs: [{ candidate_id: 'core', source_id: 'alias', reason: ' ' }] }), /Invalid excluded_source_refs/);
  assert.throws(() => assemble(input(rows), { ...mergeOnly, excluded_source_refs: [{ candidate_id: 'core', source_id: 'core', origin: 'wrong-origin', reason: 'unmatched filter' }] }), /Stale excluded_source_refs/);
  assert.throws(() => assemble(input(rows), {
    ...mergeOnly,
    excluded_source_refs: [
      { candidate_id: 'core', source_id: 'core', reason: 'drop first' },
      { candidate_id: 'core', source_id: 'alias', reason: 'drop last' },
    ],
  }), /cannot remove every source reference/);
});

test('themes cannot reference excluded records or masquerade as approved scripts; HTML contains inert escaped data', () => {
  const pool = assemble(input([record('a', '</script><script>alert(1)</script>')]), empty(), choose(['a']));
  const theme = { id: 'G01', audience: AUDIENCE, title: 'fixture', core_question: 'fixture', connection: 'fixture', boredom_risk: 'fixture', drop_if: 'fixture', evidence_gaps: 'fixture', production_ready: false, status: 'EDITORIAL_THEME_NOT_SCRIPT', candidate_ids: ['a'], target_minutes: 10, range_minutes: [9, 11], chapters: Array.from({ length: 4 }, () => ({ title: 'fixture', new_information: 'fixture', candidate_ids: ['a'], seconds: 150 })) };
  validateThemes({ episodes: [theme] }, pool);
  assert.ok(!renderHtml(pool, { episodes: [theme] }).includes('</script><script>alert(1)</script>'));
  assert.throws(() => validateThemes({ episodes: [{ ...theme, candidate_ids: ['missing'] }] }, pool), /unselected/);
  assert.throws(() => validateThemes({ episodes: [{ ...theme, production_ready: true }] }, pool), /approval/);
  const short = { ...theme, format: 'short_explainer', target_minutes: 2, range_minutes: [1.5, 3], chapters: [{ title: 'observable comparison', new_information: 'hold the input fixed and change one condition', candidate_ids: ['a'], seconds: 45 }, { title: 'explanation and boundary', new_information: 'explain the changed outcome and where it stops applying', candidate_ids: ['a'], seconds: 75 }] };
  assert.doesNotThrow(() => validateThemes({ episodes: [short] }, pool));
  assert.throws(() => validateThemes({ episodes: [{ ...short, format: undefined }] }, pool), /every chapter/);
  assert.throws(() => validateThemes({ episodes: [{ ...short, chapters: [short.chapters[0]] }] }, pool), /every chapter/);
  assert.throws(() => validateThemes({ episodes: [{ ...short, target_minutes: 3 }] }, pool), /time budget/);
  const fractionalMinutes = { ...short, target_minutes: 250 / 60, range_minutes: [4, 5], chapters: short.chapters.map(chapter => ({ ...chapter, seconds: 125 })) };
  assert.doesNotThrow(() => validateThemes({ episodes: [fractionalMinutes] }, pool));
  assert.throws(() => validateThemes({ episodes: [{ ...fractionalMinutes, target_minutes: 251 / 60 }] }, pool), /time budget/);
  const review = { reviewed_on: '2026-11-11', review: 'reviews/material-20261111.json' };
  assert.doesNotThrow(() => validateThemes({ episodes: [{ ...theme, material: { ...review, verdict: 'ready', est_minutes: 9.3 } }] }, pool));
  assert.doesNotThrow(() => validateThemes({ episodes: [{ ...theme, material: { ...review, verdict: 'reserve', est_minutes: 7.2, missing: 'one more source' } }] }, pool));
  assert.throws(() => validateThemes({ episodes: [{ ...theme, material: { ...review, verdict: 'ready', est_minutes: 7.2 } }] }, pool), /8\.5 minutes/);
  assert.throws(() => validateThemes({ episodes: [{ ...theme, material: { ...review, verdict: 'reserve', est_minutes: 7.2 } }] }, pool), /says what is missing/);
  assert.throws(() => validateThemes({ episodes: [{ ...theme, material: { ...review, verdict: 'merge', est_minutes: 7.2, missing: 'x' } }] }, pool), /names what it merges with/);
  assert.throws(() => validateThemes({ episodes: [{ ...theme, material: { ...review, verdict: 'maybe', est_minutes: 9 } }] }, pool), /needs a verdict/);
  assert.throws(() => validateThemes({ episodes: [{ ...theme, category: '不存在的分類' }] }, pool), /unknown category/);
  assert.ok(!renderProducible(pool, { episodes: [theme] }).includes('</script><script>alert(1)</script>'));
});

test('every committed candidate and theme carries one of the 7 Drive categories', { skip: NO_POOL }, () => {
  assert.equal(CATEGORIES.length, 7);
  assert.equal(classifyCandidate({ id: 'LEG-S46', domain: 'science', question: '為什麼煮義大利麵要在水裡加鹽？' }), '飲食與廚房科學');
  assert.equal(classifyCandidate({ id: 'L60-001', domain: '動物社會資訊與群體決策', question: '文化學習' }), '生物動物與植物');
  assert.equal(classifyCandidate({ id: 'S52-001', domain: '量測與地圖', question: '海拔高度' }), '地球天氣與太空');
  const pool = readPool();
  assert.ok(pool.candidates.every((row) => CATEGORIES.includes(row.category)));
  const themes = JSON.parse(fs.readFileSync(path.join(ROOT, DIR, 'themes.json'), 'utf8'));
  assert.ok(themes.episodes.every((episode) => CATEGORIES.includes(episode.category)));
  validateThemes(themes, pool);
});

test('audience scores on a theme are 1–10 on five dimensions, ranked, and point at their review record', () => {
  const good = { score: 7.5, rank: 1, of: 3, click: 8, hook: 7, surprise: 7.5, payoff: 7, share: 8, comment: '想看', reviewed_on: '2026-11-14', review: 'reviews/audience-20261114.json' };
  assert.doesNotThrow(() => validateAudience('T1', good));
  assert.doesNotThrow(() => validateAudience('T1', undefined));
  assert.throws(() => validateAudience('T1', { ...good, hook: 11 }), /between 1 and 10/);
  assert.throws(() => validateAudience('T1', { ...good, rank: 4 }), /rank/);
  assert.throws(() => validateAudience('T1', { ...good, review: 'notes.md' }), /reviews\/audience/);
});

test('a theme scored after the baseline must be improved and rescored to at least the audience minimum', () => {
  const base = { score: 7, rank: 1, of: 1, click: 7, hook: 7, surprise: 7, payoff: 7, share: 7, comment: 'fixture', reviewed_on: '2026-11-20', review: 'reviews/audience-20261120.json' };
  const round = { score: 5.5, comment: '片名太長', changes: '縮短片名、刪掉術語章', reviewed_on: '2026-11-19', review: 'reviews/audience-20261119.json' };
  assert.throws(() => validateAudience('T1', { ...base, rounds: [{ ...round, changes: '' }] }), /changes made after it/);
  assert.doesNotThrow(() => validateAudience('T1', { ...base, rounds: [round] }));
});

test('the pool is written as three files and reads back as the same object', () => {
  const rows = [record('a', '門把為什麼會電人？', '電荷與放電')];
  const pool = assemble(input(rows), empty(), choose(['a']));
  const { main } = splitPool(pool);
  assert.deepEqual(Object.keys(main), Object.keys(pool));
  assert.deepEqual(main.sources, { file: 'pool-sources.json', count: pool.sources.length });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stw-split-test-'));
  try {
    assert.deepEqual(writePool(root, pool), ['pool.json', 'pool-sources.json', 'pool-records.json']);
    assert.equal(JSON.stringify(readSavedPool(root)), JSON.stringify(pool));
    const stale = path.join(root, DIR, 'pool-records.json');
    fs.writeFileSync(stale, JSON.stringify({ revision: 'older', raw_records: pool.raw_records }));
    assert.throws(() => readSavedPool(root), /does not belong to this pool\.json/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the committed pool export is internally consistent and each file is < 45 MB', { skip: NO_POOL }, () => {
  const pool = readSavedPool();
  for (const name of ['pool.json', ...Object.values(POOL_PARTS)]) assert.ok(fs.statSync(path.join(ROOT, DIR, name)).size < 45 * 1024 * 1024, `${name} is near GitHub's 50 MB warning; split it further`);
  assert.equal(pool.counts.high_similarity_pending, 0);
  assert.equal(pool.counts.approved_scripts, 0);
});

test('demand is four yes-or-no answers folded into the audience score as a sixth item', () => {
  const five = { score: 7, rank: 1, of: 3, click: 7, hook: 7, surprise: 7, payoff: 7, share: 7, comment: '想看', reviewed_on: '2026-11-14', review: 'reviews/audience-20261114.json' };
  assert.doesNotThrow(() => validateAudience('T1', five), 'a theme not yet scored for demand keeps its five-item score');
  assert.doesNotThrow(() => validateAudience('T1', { ...five, ...DEMAND, score: 6.75 }));
  assert.throws(() => validateAudience('T1', { ...five, ...DEMAND }), /base × 5 \+ demand/);
  assert.throws(() => validateAudience('T1', { ...five, ...DEMAND, score: 6.75, demand: 10 }), /demand must be 5.5/);
  assert.throws(() => validateAudience('T1', { ...five, ...DEMAND, score: 6.75, demand_answers: {} }), /true or false/);
  assert.throws(() => validateAudience('T1', { ...five, ...DEMAND, score: 6.75, demand_review: 'notes.md' }), /reviews\/demand/);
  assert.throws(() => validateAudience('T1', { ...five, demand: 5.5 }), /true or false/);
});
