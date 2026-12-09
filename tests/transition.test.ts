import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  bridgeSheet, bridgeVenue, naiveOld, naiveNew, fixedOld, fixedNew,
  ambiguousExtra, exclusiveInsert, packScore, truncatedNewPacket,
} from '../examples/bridge-scene.js';
import { reviewTransition, parseTransitionSheet, colourDistance } from '../src/rehearsal/transition.js';
import { packet, interlude } from '../examples/scenes.js';

const sheet = structuredClone(bridgeSheet) as unknown as Parameters<typeof reviewTransition>[1];

function review(packs: Buffer[], sheetInput: unknown = sheet) {
  return reviewTransition(bridgeVenue, sheetInput, packs);
}

function codes(report: ReturnType<typeof review>) {
  return report.findings.map(row => row.code);
}

test('coordinated bridge handoff passes endpoint, curve, continuity, dark and budget gates', () => {
  const report = review([packScore(fixedOld), packScore(fixedNew)]);
  assert.equal(report.verdict, 'passed', JSON.stringify(report.findings, null, 2));
  assert.equal(report.blocks, 0);
  assert.equal(report.correspondence.unique, true);
  assert.equal(report.correspondence.old?.title, 'bridge-old');
  assert.equal(report.correspondence.new?.title, 'bridge-new');
  const start = report.endpoints.find(row => row.role === 'start')!;
  const end = report.endpoints.find(row => row.role === 'end')!;
  assert.deepEqual(start.actual, [255, 0, 0]);
  assert.deepEqual(end.actual, [0, 255, 0]);
  assert.ok(start.ok && end.ok);
  assert.equal(report.cells.length, 13);
  const worst = Math.max(...report.cells.flatMap(cell => Object.values(cell.delta)));
  assert.ok(worst <= 40, `worst step ${worst}`);
  assert.ok(!codes(report).includes('dark-gap'));
  assert.ok(!codes(report).includes('load-budget'));
  assert.ok(!codes(report).includes('load-hard'));
  const endCell = report.cells.at(-1)!;
  assert.deepEqual(endCell.tracks.arch, ['thread/bridge-new/wash']);
  const north = report.load.find(row => row.circuit === 'north')!;
  assert.ok(north.peak <= 140 + 1e-9, `north peak ${north.peak}`);
});

test('the naive full-level additive overlap fails colour, continuity, provenance and budget windows', () => {
  const report = review([packScore(naiveOld), packScore(naiveNew)]);
  assert.equal(report.verdict, 'failed');
  const list = codes(report);
  assert.ok(list.includes('endpoint-colour'));
  assert.ok(list.includes('continuity-jump'));
  assert.ok(list.includes('end-provenance'));
  assert.ok(list.includes('curve-colour'));
  assert.ok(list.includes('load-budget'));
  assert.ok(list.includes('load-hard'));
  assert.ok(!list.includes('correspondence-missing'));
  const jump = report.findings.find(row => row.code === 'continuity-jump')!;
  assert.equal(jump.from, 9);
  assert.equal(jump.to, 10);
  assert.equal(jump.fixture, 'arch');
  assert.ok((jump.actual as number) > 200);
  const budget = report.findings.find(row => row.code === 'load-budget')!;
  assert.equal(budget.circuit, 'north');
  assert.equal(budget.from, 10);
  assert.equal(budget.to, 18);
  assert.equal(budget.actual, 225);
  const hardStart = report.findings.find(row => row.code === 'load-hard' && row.from === 6)!;
  assert.ok(hardStart);
  const merged = report.windows.filter(row => row.dimension === 'budget');
  assert.ok(merged.some(row => row.from === 10 && row.to === 18 && row.codes.includes('load-budget')));
  // The start boundary still shows the complete old pattern.
  assert.ok(!list.includes('pattern-incomplete'));
});

test('non-unique correspondence between the two groups rejects the switch', () => {
  const groupOnly = { ...structuredClone(bridgeSheet), oldTitle: undefined, newTitle: undefined };
  delete (groupOnly as Record<string, unknown>).oldTitle;
  delete (groupOnly as Record<string, unknown>).newTitle;
  const report = review([
    packScore(naiveOld), packScore(naiveNew), packScore(ambiguousExtra),
  ], groupOnly);
  assert.equal(report.verdict, 'failed');
  assert.ok(codes(report).some(code => code === 'correspondence-ambiguous'));
  assert.equal(report.correspondence.unique, false);
  assert.ok(report.correspondence.candidates.some(row => row.title === 'bridge-alt'));

  const missing = review([packScore(naiveNew)], { ...bridgeSheet, oldGroup: 'paper', oldTitle: 'bridge-old' });
  assert.equal(missing.verdict, 'failed');
  assert.ok(codes(missing).includes('correspondence-missing'));
});

test('a curve point aimed at a truncated extracted segment rejects the switch', () => {
  const clippedSheet = {
    ...structuredClone(bridgeSheet),
    newTitle: 'bridge-new-clip',
    curve: [{ at: 16, side: 'new', track: 'wash' }],
  };
  const report = review([packScore(fixedOld), truncatedNewPacket()], clippedSheet);
  assert.equal(report.verdict, 'failed');
  const truncation = report.findings.find(row => row.code === 'curve-truncated')!;
  assert.ok(truncation);
  assert.deepEqual(truncation.actual, { start: 0, end: 8 });
  assert.equal(report.curve.truncated, 1);
});

test('an inserted exclusive programme is flagged even when it collides on the rail', () => {
  const report = review([packScore(fixedOld), packScore(fixedNew), packScore(exclusiveInsert)]);
  assert.equal(report.verdict, 'failed');
  const insertion = report.findings.find(row => row.code === 'exclusive-insertion')!;
  assert.equal(insertion.fixture, 'rail');
  assert.equal(insertion.from, 12);
  assert.equal(insertion.to, 16);
  assert.ok(codes(report).includes('exclusive-overlap'));
  assert.equal(report.rehearsalOutcome, 'conflict');
  // The review still carries preview cells for the crew.
  assert.equal(report.cells.length, 13);
});

test('existing additive-only and exclusive-only conventional scores keep rehearsing unchanged', () => {
  const classicSheet = {
    edition: 'walk-v1', zone: 'bridge', fixture: 'arch', from: 7, to: 10, cellTicks: 1,
    maxDelta: 255, tolerance: 0,
    startColour: [255, 255, 0], endColour: [0, 0, 0],
    budget: { north: 300 },
    oldGroup: 'paper', oldTitle: 'opening',
    newGroup: 'thread', newTitle: 'weave', curve: [],
  };
  const report = review([packet(), packet(interlude)], classicSheet);
  assert.equal(report.rehearsalOutcome, 'blocked');
  const north = report.load.find(row => row.circuit === 'north')!;
  assert.equal(north.peak, 225);
  assert.equal(north.peakTick, 7);
  assert.deepEqual(report.cells[0]!.colours.arch, [255, 255, 0]);
  // The lone opening score (additive arch plus exclusive rail) also reviews cleanly.
  const solo = review([packet()], {
    edition: 'walk-v1', zone: 'bridge', fixture: 'arch', from: 0, to: 10, cellTicks: 10,
    maxDelta: 255, startColour: [255, 0, 0], endColour: [255, 0, 0],
    budget: { north: 300 }, oldGroup: 'paper', oldTitle: 'opening',
    newGroup: 'paper', newTitle: 'opening', curve: [],
  });
  assert.equal(solo.cells[0]!.colours.arch.join(','), '255,0,0');
  assert.ok(solo.load.some(row => row.circuit === 'north'));
});

test('sheet validation rejects bad grids, unknown circuits and unknown fields', () => {
  assert.throws(() => parseTransitionSheet({ ...bridgeSheet, cellTicks: 7 }), /divide/);
  assert.throws(() => reviewTransition(bridgeVenue, { ...bridgeSheet, budget: { nope: 1 } }, [packScore(fixedOld)]),
    /unknown circuit/);
  assert.throws(() => parseTransitionSheet({ ...bridgeSheet, unexpected: 1 }), /unsupported fields/);
  assert.throws(() => parseTransitionSheet({ ...bridgeSheet, maxDelta: -1 }), /maxDelta/);
  assert.throws(() => parseTransitionSheet({ ...bridgeSheet, curve: [{ at: 99 }] }), /outside/);
  assert.equal(colourDistance([0, 0, 0], [3, 4, 0]), 5);
});

async function cliWork(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'lantern-transition-'));
  t.after(async () => rm(home, { recursive: true, force: true }));
  const venuePath = join(home, 'venue.json');
  const sheetPath = join(home, 'sheet.json');
  const oldPath = join(home, 'old.cue');
  const newPath = join(home, 'new.cue');
  const reportPath = join(home, 'review.json');
  await writeFile(venuePath, JSON.stringify(bridgeVenue));
  await writeFile(sheetPath, JSON.stringify(bridgeSheet));
  await writeFile(oldPath, packScore(naiveOld));
  await writeFile(newPath, packScore(naiveNew));
  return { home, venuePath, sheetPath, oldPath, newPath, reportPath };
}

function request(...args: string[]) {
  const result = spawnSync(process.execPath, ['dist/src/main.js', ...args], { encoding: 'utf8', timeout: 4000 });
  if (result.error) {
    throw result.error;
  }
  const text = result.status === 1 ? result.stderr : result.stdout;
  return { status: result.status, body: JSON.parse(text) };
}

test('CLI transition writes the full review and exits 2 while the switch fails', async t => {
  const files = await cliWork(t);
  const run = request('transition', files.venuePath, files.sheetPath, files.reportPath, files.oldPath, files.newPath);
  assert.equal(run.status, 2);
  assert.equal(run.body.verdict, 'failed');
  assert.ok(run.body.findings.some((row: { code: string }) => row.code === 'load-budget'));
  const saved = JSON.parse(await import('node:fs/promises').then(fs => fs.readFile(files.reportPath, 'utf8')));
  assert.equal(saved.verdict, 'failed');
  assert.ok(Array.isArray(saved.cells));
  assert.ok(saved.windows.length > 0);
  // The report fingerprint ties the review to the rehearsed packets and venue.
  assert.equal(typeof saved.fingerprint, 'string');
});

test('CLI transition exits 0 for the coordinated pair and rejects malformed sheets with status 1', async t => {
  const files = await cliWork(t);
  const fixedOldPath = join(files.home, 'fixed-old.cue');
  const fixedNewPath = join(files.home, 'fixed-new.cue');
  await writeFile(fixedOldPath, packScore(fixedOld));
  await writeFile(fixedNewPath, packScore(fixedNew));
  const passReport = join(files.home, 'fixed.json');
  const run = request('transition', files.venuePath, files.sheetPath, passReport, fixedOldPath, fixedNewPath);
  assert.equal(run.status, 0, JSON.stringify(run.body));
  assert.equal(run.body.verdict, 'passed');
  const badSheet = join(files.home, 'bad-sheet.json');
  await writeFile(badSheet, JSON.stringify({ ...bridgeSheet, cellTicks: 7 }));
  const bad = request('transition', files.venuePath, badSheet, join(files.home, 'x.json'), files.oldPath, files.newPath);
  assert.equal(bad.status, 1);
  assert.match(bad.body.error, /divide/);
  // Alias command names reach the same reviewer.
  const alias = request('handoff', files.venuePath, files.sheetPath, join(files.home, 'alias.json'), fixedOldPath, fixedNewPath);
  assert.equal(alias.status, 0);
  assert.equal(alias.body.verdict, 'passed');
});
