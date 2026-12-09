import { encodeScore, type RGB, type Score } from '../src/file/score.js';
import { extractWindow } from '../src/file/window.js';
import { venue } from './scenes.js';

/**
 * Bridge-zone shared-transition scenario for pq-20261209-004-005.
 *
 * The walk-v1 venue places the two groups on the bridge zone:
 *  - arch: blend fixture granted to both paper and thread (the shared canvas)
 *  - rail: non-blend fixture granted to paper only (the old edge)
 */
export const bridgeVenue = venue;

function tint(rgb: RGB, level: number): RGB {
  return [
    Math.round(rgb[0] * level / 63),
    Math.round(rgb[1] * level / 63),
    Math.round(rgb[2] * level / 63),
  ];
}

function ramp(count: number, levelAt: (index: number) => number, colour: number) {
  return Array.from({ length: count }, (_, index) => ({
    duration: 1, colour, level: Math.max(0, Math.min(63, levelAt(index))),
  }));
}

/** Intended smooth colour curve on arch for ticks 6..18 (grid step 1). */
export const bridgeCurve: { at: number; colour: RGB }[] = (() => {
  const points: { at: number; colour: RGB }[] = [];
  for (let k = 0; k < 12; k += 1) {
    const oldLevel = Math.round(63 * (1 - k / 12));
    const newLevel = Math.round(63 * (k / 12));
    const oldColour = tint([255, 0, 0], oldLevel);
    const newColour = tint([0, 255, 0], newLevel);
    points.push({ at: 6 + k, colour: [oldColour[0]!, newColour[1]!, 0] });
  }
  points.push({ at: 18, colour: [0, 255, 0] });
  return points;
})();

/** The rehearsal sheet (彩排单): endpoints, window, preview step, delta cap, budget. */
export const bridgeSheet = {
  edition: 'walk-v1',
  zone: 'bridge',
  fixture: 'arch',
  from: 6,
  to: 18,
  cellTicks: 1,
  maxDelta: 40,
  tolerance: 0,
  startColour: [255, 0, 0] as RGB,
  endColour: [0, 255, 0] as RGB,
  budget: { north: 180 },
  oldGroup: 'paper',
  oldTitle: 'bridge-old',
  newGroup: 'thread',
  newTitle: 'bridge-new',
  curve: bridgeCurve,
};

/** Current way of staging the handoff: both washes hit full level together. */
export const naiveOld: Score = {
  edition: 'walk-v1',
  title: 'bridge-old',
  producer: 'paper',
  palette: [[255, 0, 0]],
  tracks: [
    { fixture: 'arch', label: 'wash', start: 0, mode: 'add',
      runs: [{ duration: 20, colour: 0, level: 63 }] },
    { fixture: 'rail', label: 'edge', start: 4, mode: 'exclusive',
      runs: [{ duration: 14, colour: 0, level: 63 }] },
  ],
};

export const naiveNew: Score = {
  edition: 'walk-v1',
  title: 'bridge-new',
  producer: 'thread',
  palette: [[0, 255, 0]],
  tracks: [
    { fixture: 'arch', label: 'wash', start: 10, mode: 'add',
      runs: [{ duration: 12, colour: 0, level: 63 }] },
  ],
};

/** Coordinated handoff: old fades out while new fades in one tick at a time. */
export const fixedOld: Score = {
  edition: 'walk-v1',
  title: 'bridge-old',
  producer: 'paper',
  palette: [[255, 0, 0]],
  tracks: [
    { fixture: 'arch', label: 'wash', start: 6, mode: 'add',
      runs: ramp(12, k => Math.round(63 * (1 - k / 12)), 0) },
    // The paper-only edge eases its load down while the shared wash crossfades.
    { fixture: 'rail', label: 'edge', start: 6, mode: 'exclusive',
      runs: ramp(12, k => [52, 48, 44, 40, 36, 32, 28, 24, 20, 16, 12, 8]![k]!, 0) },
  ],
};

export const fixedNew: Score = {
  edition: 'walk-v1',
  title: 'bridge-new',
  producer: 'thread',
  palette: [[0, 255, 0]],
  tracks: [
    { fixture: 'arch', label: 'wash', start: 6, mode: 'add',
      runs: [
        ...ramp(12, k => Math.round(63 * (k / 12)), 0),
        { duration: 6, colour: 0, level: 63 },
      ] },
  ],
};

/** A second paper programme also touching the window -> correspondence is not unique. */
export const ambiguousExtra: Score = {
  edition: 'walk-v1',
  title: 'bridge-alt',
  producer: 'paper',
  palette: [[255, 0, 0]],
  tracks: [
    { fixture: 'arch', label: 'wash', start: 7, mode: 'add',
      runs: [{ duration: 4, colour: 0, level: 63 }] },
  ],
};

/** A third, exclusive programme inserted on the paper-only rail during the handoff. */
export const exclusiveInsert: Score = {
  edition: 'walk-v1',
  title: 'rail-comeback',
  producer: 'paper',
  palette: [[255, 0, 0]],
  tracks: [
    { fixture: 'rail', label: 'comeback', start: 12, mode: 'exclusive',
      runs: [{ duration: 4, colour: 0, level: 63 }] },
  ],
};

export function packScore(score: Score): Buffer {
  return encodeScore(structuredClone(score));
}

/** The new programme clipped by the range extractor: its curve target is cut. */
export function truncatedNewPacket(): Buffer {
  return extractWindow(packScore(fixedNew), { start: 6, end: 14 }, 'bridge-new-clip', ['wash']).packet;
}
