import { CueError, code, hash, natural } from '../file/octets.js';
import { decodeScore, MAX_TICK, type RGB, type Score, type Track } from '../file/score.js';
import { admit, parseVenue, type AdmittedTrack, type Venue } from '../fixture/venue.js';
import { inspectCoverage } from './coverage.js';
import { rehearse, viewAt, type Rehearsal } from './report.js';

export type TransitionVerdict = 'passed' | 'failed';
export type FindingDimension = 'coordination' | 'budget' | 'integrity';
export type FindingSeverity = 'block' | 'notice';

export interface CurvePoint {
  at: number;
  colour?: RGB;
  side?: 'old' | 'new';
  track?: string;
  segment?: number;
}

export interface TransitionSheet {
  edition: string;
  zone: string;
  fixture?: string;
  from: number;
  to: number;
  cellTicks: number;
  maxDelta: number;
  tolerance: number;
  startColour?: RGB;
  endColour?: RGB;
  startColours: Record<string, RGB>;
  endColours: Record<string, RGB>;
  budget: Record<string, number>;
  oldGroup?: string;
  oldTitle?: string;
  newGroup?: string;
  newTitle?: string;
  curve: CurvePoint[];
}

export interface TransitionFinding {
  code: string;
  dimension: FindingDimension;
  severity: FindingSeverity;
  message: string;
  from: number | null;
  to: number | null;
  fixture?: string;
  circuit?: string;
  expected?: unknown;
  actual?: unknown;
}

export interface PreviewCell {
  tick: number;
  colours: Record<string, RGB>;
  tracks: Record<string, string[]>;
  delta: Record<string, number>;
}

export interface ScoreRef {
  producer: string;
  title: string;
  fingerprint: string;
  fixtures: string[];
}

export interface Correspondence {
  old: ScoreRef | null;
  new: ScoreRef | null;
  candidates: ScoreRef[];
  unique: boolean;
  reasons: string[];
}

export interface TransitionWindow {
  from: number;
  to: number;
  dimension: FindingDimension;
  codes: string[];
  fixtures: string[];
  circuits: string[];
  message: string;
}

export interface TransitionReview {
  edition: string;
  fingerprint: string;
  verdict: TransitionVerdict;
  passed: boolean;
  blocks: number;
  notices: number;
  sheet: TransitionSheet;
  scores: ScoreRef[];
  correspondence: Correspondence;
  curve: { points: CurvePoint[]; checked: number; truncated: number };
  cells: PreviewCell[];
  endpoints: { tick: number; fixture: string; role: 'start' | 'end'; expected: RGB; actual: RGB; ok: boolean }[];
  findings: TransitionFinding[];
  windows: TransitionWindow[];
  load: Rehearsal['load'];
  rehearsalOutcome: Rehearsal['outcome'] | 'conflict';
  rehearsalError: string | null;
}

type SheetFields = Record<string, unknown>;

const SHEET_KEYS = [
  'edition', 'zone', 'fixture', 'from', 'to', 'cellTicks', 'maxDelta', 'tolerance',
  'startColour', 'endColour', 'startColours', 'endColours', 'budget',
  'oldGroup', 'oldTitle', 'newGroup', 'newTitle', 'curve',
];

function sheetObject(value: unknown): SheetFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CueError('invalid', 'rehearsal sheet must be an object');
  }
  return value as SheetFields;
}

function readColour(value: unknown, label: string): RGB {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
    const data = Buffer.from(value.slice(1), 'hex');
    return [data[0]!, data[1]!, data[2]!];
  }
  if (Array.isArray(value) && value.length === 3) {
    const channels = value.map(channel => natural(channel, label, 255));
    return [channels[0]!, channels[1]!, channels[2]!];
  }
  throw new CueError('invalid', `${label} must be three 0-255 channels or a #rrggbb string`);
}

function readColourMap(value: unknown, label: string): Record<string, RGB> {
  if (value === undefined) {
    return {};
  }
  const row = sheetObject(value);
  const result: Record<string, RGB> = {};
  for (const [fixture, colour] of Object.entries(row)) {
    code(fixture, `${label} fixture id`);
    result[fixture] = readColour(colour, `${label}.${fixture}`);
  }
  return result;
}

function readBudget(value: unknown): Record<string, number> {
  const row = sheetObject(value);
  const result: Record<string, number> = {};
  for (const [circuit, amount] of Object.entries(row)) {
    code(circuit, 'budget circuit id');
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000) {
      throw new CueError('invalid', `budget.${circuit} must be a non-negative estimated load`);
    }
    result[circuit] = Math.round(amount * 1000) / 1000;
  }
  return result;
}

function readCurve(value: unknown, from: number, to: number): CurvePoint[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > 64) {
    throw new CueError('invalid', 'curve must be an array of at most 64 points');
  }
  const points: CurvePoint[] = [];
  let previous = -1;
  for (const [index, entry] of value.entries()) {
    const row = sheetObject(entry);
    for (const key of Object.keys(row)) {
      if (!['at', 'colour', 'side', 'track', 'segment'].includes(key)) {
        throw new CueError('invalid', `curve point ${index} contains unsupported field ${key}`);
      }
    }
    const at = natural(row.at, `curve point ${index} at`, MAX_TICK);
    if (at < from || at > to) {
      throw new CueError('invalid', `curve point ${index} tick ${at} lies outside the transition window`);
    }
    if (at <= previous) {
      throw new CueError('invalid', 'curve points must be strictly ordered by tick');
    }
    previous = at;
    const point: CurvePoint = { at };
    if (row.colour !== undefined) {
      point.colour = readColour(row.colour, `curve point ${index} colour`);
    }
    if (row.side !== undefined) {
      if (row.side !== 'old' && row.side !== 'new') {
        throw new CueError('invalid', `curve point ${index} side must be old or new`);
      }
      point.side = row.side;
    }
    if (row.track !== undefined) {
      point.track = code(row.track, `curve point ${index} track`);
    }
    if (row.segment !== undefined) {
      point.segment = natural(row.segment, `curve point ${index} segment`, 511);
    }
    points.push(point);
  }
  return points;
}

export function parseTransitionSheet(input: unknown): TransitionSheet {
  const data = sheetObject(input);
  const unknown = Object.keys(data).filter(key => !SHEET_KEYS.includes(key));
  if (unknown.length) {
    throw new CueError('invalid', `rehearsal sheet contains unsupported fields: ${unknown.join(', ')}`);
  }
  const edition = code(data.edition, 'sheet venue edition');
  const zone = code(data.zone, 'sheet zone');
  const fixture = data.fixture === undefined ? undefined : code(data.fixture, 'sheet fixture');
  const from = natural(data.from, 'transition start', MAX_TICK - 1);
  const to = natural(data.to, 'transition end', MAX_TICK, from + 1);
  const span = to - from;
  const cellTicks = natural(data.cellTicks ?? 1, 'preview cell ticks', MAX_TICK, 1);
  if (span % cellTicks !== 0) {
    throw new CueError('invalid', 'preview cell grid must divide the transition window');
  }
  const maxDelta = typeof data.maxDelta === 'number' && Number.isFinite(data.maxDelta) &&
    data.maxDelta >= 0 && data.maxDelta <= 765
    ? Math.round(data.maxDelta * 1000) / 1000
    : (() => { throw new CueError('invalid', 'maxDelta must be a non-negative colour distance'); })();
  const tolerance = data.tolerance === undefined ? 0
    : natural(data.tolerance, 'colour tolerance', 255);
  const startColour = data.startColour === undefined ? undefined : readColour(data.startColour, 'startColour');
  const endColour = data.endColour === undefined ? undefined : readColour(data.endColour, 'endColour');
  if (startColour === undefined && endColour === undefined &&
      Object.keys(readColourMap(data.startColours, 'startColours')).length === 0 &&
      Object.keys(readColourMap(data.endColours, 'endColours')).length === 0) {
    throw new CueError('invalid', 'sheet must declare the endpoint colours for both ends');
  }
  const budget = data.budget === undefined ? {} : readBudget(data.budget);
  if (!Object.keys(budget).length) {
    throw new CueError('invalid', 'sheet must declare the approved estimated load budget');
  }
  const oldGroup = data.oldGroup === undefined ? undefined : code(data.oldGroup, 'old group');
  const oldTitle = data.oldTitle === undefined ? undefined : code(data.oldTitle, 'old score title');
  const newGroup = data.newGroup === undefined ? undefined : code(data.newGroup, 'new group');
  const newTitle = data.newTitle === undefined ? undefined : code(data.newTitle, 'new score title');
  return {
    edition, zone, from, to, cellTicks, maxDelta, tolerance,
    startColours: readColourMap(data.startColours, 'startColours'),
    endColours: readColourMap(data.endColours, 'endColours'),
    budget,
    curve: readCurve(data.curve, from, to),
    ...(fixture !== undefined ? { fixture } : {}),
    ...(startColour !== undefined ? { startColour } : {}),
    ...(endColour !== undefined ? { endColour } : {}),
    ...(oldGroup !== undefined ? { oldGroup } : {}),
    ...(oldTitle !== undefined ? { oldTitle } : {}),
    ...(newGroup !== undefined ? { newGroup } : {}),
    ...(newTitle !== undefined ? { newTitle } : {}),
  };
}

export function colourDistance(left: readonly number[], right: readonly number[]): number {
  return Math.hypot(left[0]! - right[0]!, left[1]! - right[1]!, left[2]! - right[2]!);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function tint(rgb: RGB, level: number): RGB {
  return [
    Math.round(rgb[0] * level / 63),
    Math.round(rgb[1] * level / 63),
    Math.round(rgb[2] * level / 63),
  ];
}

function trackEnd(track: Track): number {
  let end = track.start;
  for (const run of track.runs) {
    end += run.duration;
  }
  return end;
}

function contributionAt(score: Score & { fingerprint: string }, track: Track, tick: number): RGB | null {
  if (tick < track.start) {
    return null;
  }
  let cursor = track.start;
  for (const run of track.runs) {
    const end = cursor + run.duration;
    if (tick < end) {
      return tint(score.palette[run.colour]!, run.level);
    }
    cursor = end;
  }
  return null;
}

function makeFinding(
  code: string, dimension: FindingDimension, message: string,
  window: { from: number; to: number } | null,
  extra: Partial<TransitionFinding> = {},
): TransitionFinding {
  return {
    code, dimension, severity: 'block', message,
    from: window?.from ?? null, to: window?.to ?? null, ...extra,
  };
}

interface UniqueScore extends ScoreRef {
  score: Score & { fingerprint: string };
}

function uniqueScores(decoded: (Score & { fingerprint: string })[]): UniqueScore[] {
  const byFingerprint = new Map<string, UniqueScore>();
  for (const score of decoded) {
    if (byFingerprint.has(score.fingerprint)) {
      continue;
    }
    byFingerprint.set(score.fingerprint, {
      score, fingerprint: score.fingerprint, producer: score.producer, title: score.title, fixtures: [],
    });
  }
  return [...byFingerprint.values()].sort((a, b) =>
    a.producer.localeCompare(b.producer) || a.title.localeCompare(b.title) ||
    a.fingerprint.localeCompare(b.fingerprint));
}

function touchesZoneWindow(score: UniqueScore, admitted: AdmittedTrack[], zone: string, from: number, to: number): boolean {
  return admitted.some(({ score: admittedScore, track, fixture }) =>
    admittedScore.fingerprint === score.fingerprint && fixture.zone === zone &&
    track.start < to && trackEnd(track) > from);
}

function resolveSide(
  role: 'old' | 'new',
  group: string | undefined,
  title: string | undefined,
  candidates: UniqueScore[],
  sheet: TransitionSheet,
  admitted: AdmittedTrack[],
): { ref: ScoreRef | null; matches: UniqueScore[]; reasons: string[] } {
  const reasons: string[] = [];
  let matches = candidates;
  if (group !== undefined) {
    matches = matches.filter(row => row.producer === group);
    if (title !== undefined) {
      matches = matches.filter(row => row.title === title);
    }
  } else if (candidates.length === 2) {
    // No explicit roles: order the two programmes by which side holds the start
    // and end boundary of the window on the transition fixture.
    const boundary = (row: UniqueScore, tick: number): boolean => admitted.some(({ score: s, track, fixture }) =>
      s.fingerprint === row.fingerprint && fixture.zone === sheet.zone &&
      (sheet.fixture === undefined || fixture.id === sheet.fixture) &&
      track.start <= tick && trackEnd(track) > tick);
    const ordered = [...candidates].sort((a, b) =>
      Number(boundary(a, sheet.from)) - Number(boundary(b, sheet.from)) ||
      Number(boundary(a, sheet.to)) - Number(boundary(b, sheet.to)));
    return { ref: ordered[role === 'old' ? 0 : 1] ?? null, matches: ordered, reasons };
  }
  if (matches.length === 1) {
    const row = matches[0]!;
    return { ref: { producer: row.producer, title: row.title, fingerprint: row.fingerprint, fixtures: row.fixtures }, matches, reasons };
  }
  if (matches.length === 0) {
    reasons.push(`no ${role} programme matches group${group ? ` ${group}` : ''}${title ? `/title ${title}` : ''} in zone ${sheet.zone} during [${sheet.from},${sheet.to})`);
  } else {
    reasons.push(`${role} role is not unique: ${matches.map(row => `${row.producer}/${row.title}`).join(', ')}`);
  }
  return { ref: null, matches, reasons };
}

function gridTicks(sheet: TransitionSheet): number[] {
  const ticks: number[] = [];
  for (let tick = sheet.from; tick <= sheet.to; tick += sheet.cellTicks) {
    ticks.push(tick);
  }
  if (ticks[ticks.length - 1] !== sheet.to) {
    ticks.push(sheet.to);
  }
  return ticks;
}

function tolerantCells(
  venue: Venue, sheet: TransitionSheet, admitted: AdmittedTrack[], ticks: number[],
): PreviewCell[] {
  const zoneFixtures = venue.fixtures.filter(fixture => fixture.zone === sheet.zone);
  const byFixture = new Map<string, AdmittedTrack[]>();
  for (const row of admitted) {
    if (row.fixture.zone !== sheet.zone) {
      continue;
    }
    const list = byFixture.get(row.fixture.id) ?? [];
    list.push(row);
    byFixture.set(row.fixture.id, list);
  }
  const cells: PreviewCell[] = [];
  let previous: PreviewCell | null = null;
  for (const tick of ticks) {
    const colours: Record<string, RGB> = {};
    const tracks: Record<string, string[]> = {};
    const delta: Record<string, number> = {};
    for (const fixture of zoneFixtures) {
      let red = 0;
      let green = 0;
      let blue = 0;
      const ids: string[] = [];
      for (const row of byFixture.get(fixture.id) ?? []) {
        const colour = contributionAt(row.score, row.track, tick);
        if (colour === null) {
          continue;
        }
        ids.push(`${row.score.producer}/${row.score.title}/${row.track.label}`);
        red += colour[0];
        green += colour[1];
        blue += colour[2];
      }
      colours[fixture.id] = [Math.min(red, 255), Math.min(green, 255), Math.min(blue, 255)];
      tracks[fixture.id] = ids.sort();
      if (previous) {
        delta[fixture.id] = round3(colourDistance(previous.colours[fixture.id] ?? [0, 0, 0], colours[fixture.id]));
      }
    }
    const cell: PreviewCell = { tick, colours, tracks, delta };
    cells.push(cell);
    previous = cell;
  }
  return cells;
}

function mergeWindows(findings: TransitionFinding[]): TransitionWindow[] {
  const groups = new Map<string, TransitionFinding[]>();
  for (const finding of findings) {
    if (finding.from === null || finding.to === null) {
      continue;
    }
    const key = [finding.dimension, finding.code, finding.fixture ?? '', finding.circuit ?? ''].join('|');
    const list = groups.get(key) ?? [];
    list.push(finding);
    groups.set(key, list);
  }
  const windows: TransitionWindow[] = [];
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => (a.from! - b.from!) || (a.to! - b.to!));
    let current: TransitionWindow | null = null;
    for (const finding of sorted) {
      if (!current || finding.from! > current.to) {
        if (current) {
          windows.push(current);
        }
        current = {
          from: finding.from!, to: finding.to!, dimension: finding.dimension,
          codes: [finding.code],
          fixtures: finding.fixture ? [finding.fixture] : [],
          circuits: finding.circuit ? [finding.circuit] : [],
          message: finding.message,
        };
      } else {
        current.to = Math.max(current.to, finding.to!);
        if (!current.codes.includes(finding.code)) {
          current.codes.push(finding.code);
        }
        if (finding.fixture && !current.fixtures.includes(finding.fixture)) {
          current.fixtures.push(finding.fixture);
        }
        if (finding.circuit && !current.circuits.includes(finding.circuit)) {
          current.circuits.push(finding.circuit);
        }
      }
    }
    if (current) {
      windows.push(current);
    }
  }
  return windows.sort((a, b) => a.from - b.from || a.to - b.to || a.dimension.localeCompare(b.dimension));
}

export function reviewTransition(venueInput: unknown, sheetInput: unknown, packets: Buffer[]): TransitionReview {
  const venue = parseVenue(venueInput);
  const sheet = parseTransitionSheet(sheetInput);
  if (sheet.edition !== venue.edition) {
    throw new CueError('conflict', `sheet was prepared for venue ${sheet.edition} but catalogue is ${venue.edition}`);
  }
  const zoneFixtures = venue.fixtures.filter(fixture => fixture.zone === sheet.zone);
  if (!zoneFixtures.length) {
    throw new CueError('missing', 'preview zone does not occur in catalogue');
  }
  if (sheet.fixture !== undefined && !zoneFixtures.some(fixture => fixture.id === sheet.fixture)) {
    throw new CueError('missing', `sheet fixture ${sheet.fixture} does not occur in zone ${sheet.zone}`);
  }
  for (const circuit of Object.keys(sheet.budget)) {
    if (!venue.circuits.some(row => row.id === circuit)) {
      throw new CueError('invalid', `sheet budget references unknown circuit ${circuit}`);
    }
  }
  natural(packets.length, 'number of score packets', 16, 1);

  const decoded = packets.map(decodeScore);
  const admitted = admit(venue, decoded);
  const scores = uniqueScores(decoded);
  for (const row of scores) {
    row.fixtures = [...new Set(admitted
      .filter(({ score }) => score.fingerprint === row.fingerprint)
      .map(({ fixture }) => fixture.id))].sort();
  }
  const candidates = scores.filter(row => touchesZoneWindow(row, admitted, sheet.zone, sheet.from, sheet.to));

  const findings: TransitionFinding[] = [];

  // --- Correspondence of the two groups' materials to the transition ----------
  const oldSide = resolveSide('old', sheet.oldGroup, sheet.oldTitle, candidates, sheet, admitted);
  const newSide = resolveSide('new', sheet.newGroup, sheet.newTitle, candidates, sheet, admitted);
  const correspondence: Correspondence = {
    old: oldSide.ref, new: newSide.ref,
    candidates: candidates.map(({ producer, title, fingerprint, fixtures }) =>
      ({ producer, title, fingerprint, fixtures })),
    unique: oldSide.ref !== null && newSide.ref !== null &&
      oldSide.ref.fingerprint !== newSide.ref.fingerprint &&
      oldSide.ref.producer !== newSide.ref.producer,
    reasons: [...oldSide.reasons, ...newSide.reasons],
  };
  if (oldSide.matches.length > 1) {
    findings.push(makeFinding('correspondence-ambiguous', 'integrity',
      `old role is not unique for group ${sheet.oldGroup ?? '?'}: ${oldSide.matches.map(row => `${row.producer}/${row.title}`).join(', ')}; supply oldTitle to select the transition material`,
      null, { actual: oldSide.matches.map(row => `${row.producer}/${row.title}`) }));
  } else if (!oldSide.ref) {
    findings.push(makeFinding('correspondence-missing', 'integrity',
      oldSide.reasons[0] ?? 'old programme cannot be matched to the transition', null));
  }
  if (newSide.matches.length > 1) {
    findings.push(makeFinding('correspondence-ambiguous', 'integrity',
      `new role is not unique for group ${sheet.newGroup ?? '?'}: ${newSide.matches.map(row => `${row.producer}/${row.title}`).join(', ')}; supply newTitle to select the transition material`,
      null, { actual: newSide.matches.map(row => `${row.producer}/${row.title}`) }));
  } else if (!newSide.ref) {
    findings.push(makeFinding('correspondence-missing', 'integrity',
      newSide.reasons[0] ?? 'new programme cannot be matched to the transition', null));
  }
  if (oldSide.ref && newSide.ref && oldSide.ref.fingerprint === newSide.ref.fingerprint) {
    findings.push(makeFinding('correspondence-ambiguous', 'integrity',
      'the same packet is claimed as both the old and new programme', null));
  }
  if (oldSide.ref && newSide.ref && oldSide.ref.producer === newSide.ref.producer) {
    findings.push(makeFinding('correspondence-groups', 'integrity',
      `both ends of the transition are supplied by group ${oldSide.ref.producer}; the bridge handoff needs the two creation groups`, null));
  }

  const sideScore = (ref: ScoreRef | null): UniqueScore | null =>
    ref ? scores.find(row => row.fingerprint === ref.fingerprint) ?? null : null;
  const oldScore = sideScore(correspondence.old);
  const newScore = sideScore(correspondence.new);

  // --- Curve references and truncation ---------------------------------------
  let truncatedPoints = 0;
  for (const point of sheet.curve) {
    let owner: UniqueScore | null = null;
    if (point.side === 'old') {
      owner = oldScore;
    } else if (point.side === 'new') {
      owner = newScore;
    } else if (point.track) {
      owner = scores.find(row => row.score.tracks.some(track => track.label === point.track)) ?? null;
    }
    let track: Track | undefined;
    if (owner && point.track) {
      track = owner.score.tracks.find(row => row.label === point.track);
      if (!track) {
        findings.push(makeFinding('curve-reference-missing', 'integrity',
          `curve point at ${point.at} names track ${point.track} which ${owner.producer}/${owner.title} does not contain`,
          { from: point.at, to: point.at + 1 }, { fixture: owner.fixtures[0] }));
        continue;
      }
    } else if (owner && sheet.fixture) {
      track = owner.score.tracks.find(row => row.fixture === sheet.fixture);
    }
    if (track) {
      const end = trackEnd(track);
      if (point.segment !== undefined && point.segment >= track.runs.length) {
        truncatedPoints += 1;
        findings.push(makeFinding('curve-truncated', 'integrity',
          `curve point at ${point.at} points at segment ${point.segment} of ${track.label}, but the packet only has ${track.runs.length} segments`,
          { from: point.at, to: point.at + 1 }, { actual: { segments: track.runs.length } }));
        continue;
      }
      if (point.at < track.start || point.at >= end) {
        truncatedPoints += 1;
        findings.push(makeFinding('curve-truncated', 'integrity',
          `curve point at ${point.at} points at ${track.label}; the submitted segment only covers [${track.start},${end}) (the curve passage is truncated)`,
          { from: Math.max(point.at, sheet.from), to: Math.min(point.at + 1, sheet.to) },
          { expected: { at: point.at }, actual: { start: track.start, end } }));
      }
    } else if (point.track) {
      findings.push(makeFinding('curve-reference-missing', 'integrity',
        `curve point at ${point.at} names track ${point.track} which none of the submitted packets contain`,
        { from: point.at, to: point.at + 1 }));
    }
  }

  // --- Canonical rehearsal (exclusive overlaps are reported as findings) ------
  let report: Rehearsal | null = null;
  let rehearsalError: string | null = null;
  try {
    report = rehearse(venue, packets);
  } catch (error) {
    if (error instanceof CueError && error.kind === 'conflict' && /exclusive overlap/.test(error.message)) {
      rehearsalError = error.message;
    } else {
      throw error;
    }
  }

  const ticks = gridTicks(sheet);
  const cells: PreviewCell[] = [];
  if (report) {
    for (let index = 0; index < ticks.length; index += 1) {
      const tick = ticks[index]!;
      const view = viewAt(report, tick, sheet.zone);
      const colours: Record<string, RGB> = {};
      const tracksMap: Record<string, string[]> = {};
      for (const lamp of view.lamps) {
        colours[lamp.fixture] = [...lamp.colour] as RGB;
        tracksMap[lamp.fixture] = [...lamp.tracks];
      }
      const delta: Record<string, number> = {};
      if (index > 0) {
        const previous = cells[index - 1]!;
        for (const fixture of zoneFixtures) {
          delta[fixture.id] = round3(colourDistance(
            previous.colours[fixture.id] ?? [0, 0, 0], colours[fixture.id] ?? [0, 0, 0]));
        }
      }
      cells.push({ tick, colours, tracks: tracksMap, delta });
    }
  } else {
    cells.push(...tolerantCells(venue, sheet, admitted, ticks));
  }

  const targetFixtures = sheet.fixture
    ? zoneFixtures.filter(fixture => fixture.id === sheet.fixture)
    : zoneFixtures.filter(fixture => cells.some(cell => (cell.tracks[fixture.id]?.length ?? 0) > 0));

  // --- Endpoint colours and handoff provenance -------------------------------
  const endpoints: TransitionReview['endpoints'] = [];
  const startCell = cells[0]!;
  const endCell = cells[cells.length - 1]!;
  for (const fixture of targetFixtures) {
    const startExpected = sheet.startColours[fixture.id] ?? sheet.startColour;
    const endExpected = sheet.endColours[fixture.id] ?? sheet.endColour;
    const startActual = startCell.colours[fixture.id] ?? [0, 0, 0];
    const endActual = endCell.colours[fixture.id] ?? [0, 0, 0];
    if (startExpected) {
      const ok = startExpected.every((channel, index) =>
        Math.abs(channel - startActual[index]!) <= sheet.tolerance);
      endpoints.push({ tick: sheet.from, fixture: fixture.id, role: 'start', expected: startExpected, actual: startActual, ok });
      if (!ok) {
        findings.push(makeFinding('endpoint-colour', 'coordination',
          `start preview at ${sheet.from} on ${fixture.id} is ${startActual.join(',')} but the sheet requires ${startExpected.join(',')}`,
          { from: sheet.from, to: sheet.from + sheet.cellTicks },
          { fixture: fixture.id, expected: startExpected, actual: startActual }));
      }
    }
    if (endExpected) {
      const ok = endExpected.every((channel, index) =>
        Math.abs(channel - endActual[index]!) <= sheet.tolerance);
      endpoints.push({ tick: sheet.to, fixture: fixture.id, role: 'end', expected: endExpected, actual: endActual, ok });
      if (!ok) {
        findings.push(makeFinding('endpoint-colour', 'coordination',
          `end preview at ${sheet.to} on ${fixture.id} is ${endActual.join(',')} but the sheet requires ${endExpected.join(',')}`,
          { from: sheet.to - sheet.cellTicks, to: sheet.to },
          { fixture: fixture.id, expected: endExpected, actual: endActual }));
      }
    }
  }

  // Old pattern must be fully present at the start boundary.
  if (oldScore) {
    for (const track of oldScore.score.tracks) {
      const fixture = venue.fixtures.find(row => row.id === track.fixture);
      if (!fixture || fixture.zone !== sheet.zone) {
        continue;
      }
      if (track.start <= sheet.from && trackEnd(track) > sheet.from) {
        const present = startCell.tracks[track.fixture]?.includes(
          `${oldScore.producer}/${oldScore.title}/${track.label}`);
        if (!present) {
          findings.push(makeFinding('pattern-incomplete', 'coordination',
            `old pattern track ${track.label} on ${track.fixture} is scheduled at ${sheet.from} but is absent from the start preview`,
            { from: sheet.from, to: sheet.from + sheet.cellTicks }, { fixture: track.fixture }));
        }
      }
    }
  }

  // At the end boundary only the new programme may remain on the target fixture.
  if (newScore) {
    const endTracks = sheet.fixture
      ? (endCell.tracks[sheet.fixture] ?? [])
      : targetFixtures.flatMap(fixture => endCell.tracks[fixture.id] ?? []);
    const allowed = new Set([`${newScore.producer}/${newScore.title}/`]);
    const foreign = endTracks.filter(source => !allowed.has(source.slice(0, source.lastIndexOf('/') + 1)));
    if (foreign.length) {
      findings.push(makeFinding('end-provenance', 'coordination',
        `at the end of the transition (tick ${sheet.to}) the old or another programme is still active: ${foreign.sort().join(', ')}`,
        { from: sheet.to - sheet.cellTicks, to: sheet.to },
        { actual: foreign.sort(), ...(sheet.fixture !== undefined ? { fixture: sheet.fixture } : {}) }));
    }
  }

  // --- Adjacent preview cell continuity --------------------------------------
  for (let index = 1; index < cells.length; index += 1) {
    const cell = cells[index]!;
    const previous = cells[index - 1]!;
    for (const fixture of targetFixtures) {
      const delta = cell.delta[fixture.id] ?? 0;
      if (delta > sheet.maxDelta) {
        findings.push(makeFinding('continuity-jump', 'coordination',
          `colour step on ${fixture.id} between preview cells ${previous.tick} and ${cell.tick} is ${delta} (limit ${sheet.maxDelta})`,
          { from: previous.tick, to: cell.tick },
          { fixture: fixture.id, expected: sheet.maxDelta, actual: delta }));
      }
      const curvePoint = sheet.curve.find(point => point.at === cell.tick && point.colour);
      if (curvePoint?.colour) {
        const actual = cell.colours[fixture.id] ?? [0, 0, 0];
        const close = curvePoint.colour.every((channel, channelIndex) =>
          Math.abs(channel - actual[channelIndex]!) <= sheet.tolerance);
        if (!close) {
          findings.push(makeFinding('curve-colour', 'coordination',
            `curve at tick ${cell.tick} on ${fixture.id} expects ${curvePoint.colour.join(',')} but preview shows ${actual.join(',')}`,
            { from: cell.tick, to: Math.min(cell.tick + sheet.cellTicks, sheet.to) },
            { fixture: fixture.id, expected: curvePoint.colour, actual }));
        }
      }
    }
  }
  for (const point of sheet.curve) {
    if (!point.colour || point.at === sheet.to) {
      continue;
    }
    const cell = cells.find(row => row.tick === point.at);
    if (!cell) {
      continue;
    }
    for (const fixture of targetFixtures) {
      const actual = cell.colours[fixture.id] ?? [0, 0, 0];
      const close = point.colour.every((channel, index) =>
        Math.abs(channel - actual[index]!) <= sheet.tolerance);
      if (!close && !findings.some(f => f.code === 'curve-colour' && f.from === point.at && f.fixture === fixture.id)) {
        findings.push(makeFinding('curve-colour', 'coordination',
          `curve at tick ${point.at} on ${fixture.id} expects ${point.colour.join(',')} but preview shows ${actual.join(',')}`,
          { from: point.at, to: Math.min(point.at + sheet.cellTicks, sheet.to) },
          { fixture: fixture.id, expected: point.colour, actual }));
      }
    }
  }

  // --- No fully dark gap inside the transition -------------------------------
  if (report) {
    const coverage = inspectCoverage(report, sheet.from, sheet.to).find(row => row.zone === sheet.zone);
    if (coverage && coverage.entirelyDark > 0) {
      for (const gap of coverage.gaps.filter(row => row.inactive.length === zoneFixtures.length)) {
        findings.push(makeFinding('dark-gap', 'coordination',
          `zone ${sheet.zone} is fully dark over [${gap.start},${gap.end}) inside the transition`,
          { from: gap.start, to: gap.end }));
      }
    }
  } else {
    let runStart: number | null = null;
    for (const cell of cells) {
      const allDark = zoneFixtures.every(fixture =>
        (cell.colours[fixture.id] ?? [0, 0, 0]).every(channel => channel === 0));
      if (allDark && runStart === null) {
        runStart = cell.tick;
      }
      if (!allDark && runStart !== null) {
        findings.push(makeFinding('dark-gap', 'coordination',
          `zone ${sheet.zone} is fully dark from preview tick ${runStart} to ${cell.tick}`,
          { from: runStart, to: cell.tick }));
        runStart = null;
      }
    }
    if (runStart !== null) {
      findings.push(makeFinding('dark-gap', 'coordination',
        `zone ${sheet.zone} is fully dark from preview tick ${runStart} to ${sheet.to}`,
        { from: runStart, to: sheet.to }));
    }
  }

  // --- Inserted exclusive programmes and exclusive overlaps --------------------
  const sideIds = new Set(
    [correspondence.old, correspondence.new].filter((ref): ref is ScoreRef => ref !== null)
      .map(ref => `${ref.producer}/${ref.title}`));
  if (correspondence.unique) {
    for (const row of admitted) {
      if (row.fixture.zone !== sheet.zone || row.track.mode !== 'exclusive') {
        continue;
      }
      const start = Math.max(row.track.start, sheet.from);
      const end = Math.min(trackEnd(row.track), sheet.to);
      if (start >= end) {
        continue;
      }
      const id = `${row.score.producer}/${row.score.title}`;
      if (!sideIds.has(id)) {
        findings.push(makeFinding('exclusive-insertion', 'integrity',
          `another exclusive programme ${id}/${row.track.label} on ${row.fixture.id} is inserted into the ${sheet.zone} transition [${start},${end})`,
          { from: start, to: end }, { fixture: row.fixture.id }));
      }
    }
  }
  const occupancy = new Map<string, AdmittedTrack[]>();
  for (const row of admitted) {
    if (row.fixture.zone !== sheet.zone) {
      continue;
    }
    const list = occupancy.get(row.fixture.id) ?? [];
    list.push(row);
    occupancy.set(row.fixture.id, list);
  }
  for (const [fixtureId, rows] of occupancy) {
    for (let i = 0; i < rows.length; i += 1) {
      for (let j = i + 1; j < rows.length; j += 1) {
        const a = rows[i]!;
        const b = rows[j]!;
        const start = Math.max(a.track.start, b.track.start, sheet.from);
        const end = Math.min(trackEnd(a.track), trackEnd(b.track), sheet.to);
        if (start >= end) {
          continue;
        }
        if (a.track.mode !== 'exclusive' && b.track.mode !== 'exclusive') {
          continue;
        }
        findings.push(makeFinding('exclusive-overlap', 'coordination',
          `exclusive track ${a.score.producer}/${a.score.title}/${a.track.label} overlaps ${b.score.producer}/${b.score.title}/${b.track.label} on ${fixtureId} over [${start},${end})`,
          { from: start, to: end }, { fixture: fixtureId }));
      }
    }
  }
  if (rehearsalError && !findings.some(finding => finding.code === 'exclusive-overlap')) {
    findings.push(makeFinding('exclusive-overlap', 'coordination', rehearsalError,
      { from: sheet.from, to: sheet.to }));
  }

  // --- Approved load budget and platform limits over the handoff --------------
  const load = report?.load ?? [];
  for (const [circuit, limit] of Object.entries(sheet.budget)) {
    const branch = load.find(row => row.circuit === circuit);
    if (!branch) {
      // Conflict fallback: measure per preview cell from the tolerant colours.
      for (const cell of cells) {
        const amount = round3(zoneFixtures
          .filter(fixture => fixture.circuit === circuit)
          .reduce((sum, fixture) => {
            const colour = cell.colours[fixture.id] ?? [0, 0, 0];
            return sum + colour.reduce((units, channel, index) => units + channel * fixture.channels[index]!, 0) / 255;
          }, 0));
        if (amount > limit + 1e-9) {
          findings.push(makeFinding('load-budget', 'budget',
            `circuit ${circuit} load at preview tick ${cell.tick} is ${amount} against approved estimate ${limit}`,
            { from: cell.tick, to: Math.min(cell.tick + sheet.cellTicks, sheet.to) },
            { circuit, expected: limit, actual: amount }));
        }
      }
      continue;
    }
    for (const span of branch.spans) {
      const start = Math.max(span.start, sheet.from);
      const end = Math.min(span.end, sheet.to);
      if (start >= end) {
        continue;
      }
      const amount = round3(span.amount);
      if (amount > limit + 1e-9) {
        findings.push(makeFinding('load-budget', 'budget',
          `circuit ${circuit} load over [${start},${end}) is ${amount} against approved estimate ${limit}`,
          { from: start, to: end }, { circuit, expected: limit, actual: amount }));
      }
      if (span.state === 'blocked') {
        findings.push(makeFinding('load-hard', 'budget',
          `circuit ${circuit} exceeds the hard budget ${branch.hard} over [${start},${end}) (load ${amount})`,
          { from: start, to: end }, { circuit, expected: branch.hard, actual: amount, severity: 'block' }));
      } else if (span.state === 'notice') {
        findings.push(makeFinding('load-notice', 'budget',
          `circuit ${circuit} crosses the soft budget ${branch.soft} over [${start},${end}) (load ${amount})`,
          { from: start, to: end }, { circuit, expected: branch.soft, actual: amount, severity: 'notice' }));
      }
    }
  }

  const blockFindings = findings.filter(finding => finding.severity === 'block');
  const noticeFindings = findings.filter(finding => finding.severity === 'notice');
  const verdict: TransitionVerdict = blockFindings.length === 0 && correspondence.unique ? 'passed' : 'failed';
  const fingerprint = report?.fingerprint ??
    hash([venue.edition, ...scores.map(row => row.fingerprint)].join('|')).toString('hex');

  return {
    edition: venue.edition,
    fingerprint,
    verdict,
    passed: verdict === 'passed',
    blocks: blockFindings.length,
    notices: noticeFindings.length,
    sheet,
    scores: correspondence.candidates,
    correspondence,
    curve: { points: sheet.curve, checked: sheet.curve.length, truncated: truncatedPoints },
    cells,
    endpoints,
    findings: findings.sort((a, b) =>
      (a.from ?? -1) - (b.from ?? -1) || a.code.localeCompare(b.code)),
    windows: mergeWindows(findings),
    load,
    rehearsalOutcome: report?.outcome ?? 'conflict',
    rehearsalError,
  };
}

// Convenience aliases for the same review entry point and sheet parser.
export const auditTransition = reviewTransition;
export const evaluateTransition = reviewTransition;
export const checkTransition = reviewTransition;
export const reviewHandoff = reviewTransition;
export const reviewCrossfade = reviewTransition;
export const parseRehearsalSheet = parseTransitionSheet;
