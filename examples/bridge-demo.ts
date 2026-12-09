import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeReport } from '../src/file/system.js';
import { reviewTransition, type TransitionReview } from '../src/rehearsal/transition.js';
import {
  bridgeSheet, bridgeVenue, naiveOld, naiveNew, fixedOld, fixedNew,
  ambiguousExtra, exclusiveInsert, packScore, truncatedNewPacket,
} from './bridge-scene.js';

const here = dirname(fileURLToPath(import.meta.url));
const reportDir = join(here, '..', '..', 'examples', 'bridge', 'reports');

interface Case {
  name: string;
  sheet: unknown;
  packets: Buffer[];
  file: string;
}

const groupOnlySheet = { ...bridgeSheet, oldTitle: undefined, newTitle: undefined };
const truncatedSheet = {
  ...bridgeSheet,
  newTitle: 'bridge-new-clip',
  curve: [{ at: 16, side: 'new' as const, track: 'wash' }],
};

const cases: Case[] = [
  { name: 'naive-additive-overlap', sheet: bridgeSheet,
    packets: [packScore(naiveOld), packScore(naiveNew)], file: 'review-naive.json' },
  { name: 'coordinated-crossfade', sheet: bridgeSheet,
    packets: [packScore(fixedOld), packScore(fixedNew)], file: 'review-fixed.json' },
  { name: 'correspondence-ambiguous', sheet: groupOnlySheet,
    packets: [packScore(naiveOld), packScore(naiveNew), packScore(ambiguousExtra)], file: 'review-ambiguous.json' },
  { name: 'curve-segment-truncated', sheet: truncatedSheet,
    packets: [packScore(fixedOld), truncatedNewPacket()], file: 'review-truncated.json' },
  { name: 'exclusive-program-inserted', sheet: bridgeSheet,
    packets: [packScore(fixedOld), packScore(fixedNew), packScore(exclusiveInsert)], file: 'review-exclusive.json' },
];

function summary(review: TransitionReview) {
  return {
    verdict: review.verdict,
    blocks: review.blocks,
    notices: review.notices,
    correspondence: review.correspondence.unique ? 'unique' : 'ambiguous',
    codes: [...new Set(review.findings.map(row => row.code))].sort(),
    windows: review.windows.map(row => ({ from: row.from, to: row.to, dimension: row.dimension, codes: row.codes })),
  };
}

for (const testCase of cases) {
  const review = reviewTransition(bridgeVenue, testCase.sheet, testCase.packets);
  await writeReport(join(reportDir, testCase.file), JSON.stringify(review, null, 2) + '\n');
  console.log(JSON.stringify({ case: testCase.name, report: `examples/bridge/reports/${testCase.file}`, ...summary(review) }, null, 2));
}
