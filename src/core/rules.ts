import {
  cuesOf,
  editCue,
  repairTiming,
  type Block,
  type Cue,
  type Doc,
  type Format,
} from './parse.ts';
import { hasFixedLines, measure, rewrap, visibleText, type Metrics } from './text.ts';
import type { Profile } from './profiles.ts';

export const RULES = {
  signature: 'Missing WEBVTT header',
  'bad-timing': 'Unreadable timing line',
  stray: 'Text outside any caption',
  numbering: 'Caption numbers out of sequence',
  timestamp: 'Badly written timestamp',
  order: 'Captions out of order',
  'end-before-start': 'Ends before it starts',
  overlap: 'Overlap',
  gap: 'Gap too small',
  'close-gap': 'Gap that should be closed',
  speed: 'Reading speed',
  'min-duration': 'Too short on screen',
  'max-duration': 'Too long on screen',
  'line-length': 'Line too long',
  lines: 'Too many lines',
  orphan: 'Word left alone on a line',
  'blank-line': 'Blank line inside caption',
  empty: 'Empty caption',
  silence: 'Long stretch without captions',
  'no-speakers': 'No speakers identified',
  'no-sounds': 'No sounds described',
} as const;

export type RuleId = keyof typeof RULES;
export type Severity = 'error' | 'warning' | 'info';

export interface Issue {
  rule: RuleId;
  severity: Severity;
  message: string;
  /** Absent for problems with the file as a whole. */
  uid?: number;
  /** A safe automatic fix will remove or reduce this problem. */
  fixable: boolean;
}

export interface Change {
  uid: number;
  rules: RuleId[];
  before: Cue;
  after: Cue;
}

/** DCMP names no line length, so rewrapping to its line count needs a house figure. */
const FALLBACK_LINE_CHARS = 42;
/** Heuristic: never trim a caption below half a second when the guideline has no minimum. */
const FALLBACK_MIN_DURATION = 500;
const SILENCE_MS = 10000;
/** Whole-file heuristics need enough captions to mean anything. */
const HEURISTIC_MIN_CUES = 20;

const metrics = new WeakMap<Cue, Metrics>();
export function cueMetrics(cue: Cue, format: Format): Metrics {
  let m = metrics.get(cue);
  if (!m) metrics.set(cue, (m = measure(cue.text, format)));
  return m;
}

export const cps = (cue: Cue, format: Format) =>
  cue.end > cue.start ? (cueMetrics(cue, format).chars * 1000) / (cue.end - cue.start) : Infinity;
export const wpm = (cue: Cue, format: Format) =>
  cue.end > cue.start ? (cueMetrics(cue, format).words * 60000) / (cue.end - cue.start) : Infinity;

/** Frame-based limits are met by files that round either way, but fixes always round up. */
const gapMs = (p: Profile) => (p.minGapFrames * 1000) / p.fps;

const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 100 ? 3 : 2)} s`;

function isOrphaned(m: Metrics, text: string, format: Format): boolean {
  if (m.lines.length < 2 || m.words < 4 || hasFixedLines(text, format)) return false;
  const longest = m.lengths.reduce((a, b) => Math.max(a, b), 0);
  return m.lines.some((l, i) => {
    const t = l.trim();
    return t !== '' && !/[\s:\])]/.test(t) && m.lengths[i]! <= 10 && longest >= m.lengths[i]! * 2.5;
  });
}

/** WebVTT cues (or {\an8} SRT cues) placed in different spots may share the screen on purpose. */
function placedApart(a: Cue, b: Cue): boolean {
  const place = (c: Cue) =>
    (c.settings.match(/\b(region|line|position|vertical):\S+/g) ?? []).sort().join(' ') +
    (/^\s*(\{\\an?\d+\})/.exec(c.text)?.[1] ?? '');
  return place(a) !== place(b);
}

function fixText(cue: Cue, p: Profile, format: Format): string {
  let text = cue.text;
  if (/^[ \t]*\n|\n[ \t]*(\n|$)/.test(text))
    text = text
      .split('\n')
      .filter((l) => l.trim() !== '')
      .join('\n');
  const m = text === cue.text ? cueMetrics(cue, format) : measure(text, format);
  const maxChars = p.maxLineChars ?? FALLBACK_LINE_CHARS;
  const long = p.maxLineChars !== null && m.lengths.some((n) => n > maxChars);
  if (long || m.lines.length > p.maxLines || isOrphaned(m, text, format))
    return rewrap(text, format, maxChars, p.maxLines) ?? text;
  return text;
}

/**
 * The out-time a cue should have. In-times are never moved: they are what is synchronised to speech.
 * The result never passes the next cue's start, so this cannot create an overlap.
 */
function fixEnd(
  cue: Cue,
  next: Cue | undefined,
  busyUntil: number,
  p: Profile,
  format: Format,
): number {
  const { start } = cue;

  let { end } = cue;
  const limit = next ? next.start - Math.ceil(gapMs(p)) : Infinity;
  const floor = Math.ceil(p.minDuration ?? FALLBACK_MIN_DURATION);
  const longest = p.maxDuration ?? Infinity;
  // A cue with no duration is only given one where a real one fits: not on top of an earlier caption
  // that is still showing, and not squeezed in before the next.
  if (cue.end <= start && (busyUntil > start || limit - start < floor)) return cue.end;

  const apart = next && placedApart(cue, next);
  const tooClose = next && next.start - end < Math.floor(gapMs(p));
  if (tooClose && !apart && end > start && limit - start >= floor) end = limit;

  const m = cueMetrics(cue, format);
  const needed = Math.max(
    p.minDuration ?? (end <= start ? FALLBACK_MIN_DURATION : 0),
    p.maxCps ? (m.chars * 1000) / p.maxCps : 0,
    p.maxWpm ? (m.words * 60000) / p.maxWpm : 0,
  );
  if (m.chars > 0)
    end = Math.max(end, Math.min(start + Math.ceil(Math.min(needed, longest)), limit));

  if (
    p.closeGapsUnder !== null &&
    next &&
    end > start &&
    limit > end &&
    next.start - end < p.closeGapsUnder &&
    limit - start <= longest
  )
    end = limit;
  return end;
}

function fixCue(
  cue: Cue,
  next: Cue | undefined,
  busyUntil: number,
  p: Profile,
  format: Format,
): Cue {
  let out = cue;
  const text = fixText(cue, p, format);
  if (text !== cue.text) out = editCue(out, { text });
  const end = fixEnd(out, next, busyUntil, p, format);
  if (end !== out.end) out = editCue(out, { end });
  if (out.malformed) out = repairTiming(out);
  return out;
}

const TEXT_RULES = new Set<RuleId>(['line-length', 'lines', 'orphan', 'blank-line']);

function inspect(
  cue: Cue,
  next: Cue | undefined,
  busyUntil: number,
  p: Profile,
  format: Format,
): Issue[] {
  const issues: Issue[] = [];
  const m = cueMetrics(cue, format);
  const add = (rule: RuleId, severity: Severity, message: string) =>
    issues.push({
      rule,
      severity: severity === 'error' && p.advice.includes(rule) ? 'warning' : severity,
      message,
      uid: cue.uid,
      fixable: false,
    });
  const duration = cue.end - cue.start;

  if (cue.malformed) add('timestamp', 'error', `${cue.malformed}. Many players skip this caption.`);
  if (m.chars === 0) add('empty', 'warning', 'This caption has no visible text.');
  if (duration <= 0) add('end-before-start', 'error', 'The out time is not after the in time.');
  else if (m.chars > 0) {
    const c = cps(cue, format);
    const w = wpm(cue, format);
    if (p.maxCps && c > p.maxCps + 1e-6)
      add('speed', 'error', `${c.toFixed(1)} characters per second; the limit is ${p.maxCps}.`);
    if (p.maxWpm && w > p.maxWpm + 1e-6)
      add('speed', 'error', `${Math.round(w)} words per minute; the limit is ${p.maxWpm}.`);
    if (p.minDuration && duration < Math.floor(p.minDuration))
      add(
        'min-duration',
        'error',
        `On screen ${seconds(duration)}; the minimum is ${seconds(p.minDuration)}.`,
      );
    if (p.maxDuration && duration > Math.ceil(p.maxDuration))
      add(
        'max-duration',
        'error',
        `On screen ${seconds(duration)}; the maximum is ${seconds(p.maxDuration)}.`,
      );
  }

  if (next) {
    const gap = next.start - cue.end;
    if (gap < 0 && duration > 0) {
      if (placedApart(cue, next))
        add(
          'overlap',
          'info',
          `Shares the screen with the next caption for ${seconds(-gap)}, in a different position.`,
        );
      else add('overlap', 'error', `Runs ${seconds(-gap)} into the next caption.`);
    } else if (gap >= 0 && gap < Math.floor(gapMs(p)))
      add(
        'gap',
        'warning',
        `${gap} ms before the next caption; leave ${p.minGapFrames} frames (${Math.ceil(gapMs(p))} ms).`,
      );
    else if (p.closeGapsUnder !== null && gap > Math.ceil(gapMs(p)) && gap < p.closeGapsUnder)
      add(
        'close-gap',
        'warning',
        `A ${gap} ms gap flickers; close it to ${p.minGapFrames} frames or leave ${seconds(p.closeGapsUnder)}.`,
      );
    else if (gap >= SILENCE_MS)
      add(
        'silence',
        'info',
        `${seconds(gap)} without captions follows. Is there a sound or music to describe?`,
      );
  }

  const lineCount = m.lines.filter((l) => l.trim() !== '').length;
  const longest = m.lengths.reduce((a, b) => Math.max(a, b), 0);
  if (p.maxLineChars !== null && longest > p.maxLineChars)
    add(
      'line-length',
      'error',
      `Longest line has ${longest} characters; the limit is ${p.maxLineChars}.`,
    );
  if (lineCount > p.maxLines)
    add('lines', 'error', `${lineCount} lines; the limit is ${p.maxLines}.`);
  if (m.chars > 0 && m.lines.some((l) => l.trim() === ''))
    add('blank-line', 'error', 'A blank line ends the caption early in most players.');
  if (isOrphaned(m, cue.text, format))
    add('orphan', 'warning', 'One short word sits alone on a line.');

  if (issues.length > 0) {
    const fixed = fixCue(cue, next, busyUntil, p, format);
    if (fixed !== cue)
      for (const issue of issues) {
        if (issue.severity === 'info') continue;
        if (issue.rule === 'timestamp') issue.fixable = true;
        else if (TEXT_RULES.has(issue.rule)) issue.fixable = fixed.text !== cue.text;
        else if (issue.rule === 'overlap' || issue.rule === 'gap')
          issue.fixable =
            next !== undefined &&
            cue.end > next.start - Math.floor(gapMs(p)) &&
            fixed.end < cue.end;
        else if (issue.rule === 'close-gap') issue.fixable = fixed.end > cue.end;
        else if (
          issue.rule === 'speed' ||
          issue.rule === 'min-duration' ||
          issue.rule === 'end-before-start'
        )
          issue.fixable = fixed.end > cue.end;
      }
  }
  return issues;
}

/** Cues in time order; the array itself when it is already sorted. */
function byTime(cues: readonly Cue[]): readonly Cue[] {
  return cues.every((c, i) => i === 0 || cues[i - 1]!.start <= c.start)
    ? cues
    : cues.map((c) => c).sort((a, b) => a.start - b.start);
}

interface Cached {
  busy: boolean;
  next: Cue | undefined;
  profile: Profile;
  issues: Issue[];
}
// Cues are immutable, so an edit only re-inspects the cue that changed and its neighbour.
const cache = new WeakMap<Cue, Cached>();

export function check(doc: Doc, profile: Profile): Issue[] {
  const { format } = doc;
  const cues = cuesOf(doc);
  const issues: Issue[] = [];
  const file = (rule: RuleId, severity: Severity, message: string, fixable = false) =>
    issues.push({ rule, severity, message, fixable });

  if (format === 'vtt' && !doc.blocks.some((b) => b.kind === 'raw' && b.type === 'header'))
    file(
      'signature',
      'error',
      'A WebVTT file must begin with WEBVTT, or browsers ignore it.',
      true,
    );
  for (const b of doc.blocks) {
    if (b.kind === 'cue') continue;
    const excerpt = b.text
      .trim()
      .split(/[\r\n]+/)
      .slice(0, 2)
      .join(' / ')
      .slice(0, 80);
    if (b.type === 'bad-timing')
      file(
        'bad-timing',
        'error',
        `Line ${b.line} has a time that cannot be read, so players will not show it: ${excerpt}`,
      );
    if (b.type === 'stray')
      file(
        'stray',
        'warning',
        `Line ${b.line} is outside any caption and will not be shown: ${excerpt}`,
      );
  }
  if (format === 'srt' && !numbered(cues))
    file('numbering', 'warning', 'Caption numbers are missing or do not count up by one.', true);

  const sorted = byTime(cues);
  let busyUntil = 0;
  sorted.forEach((cue, i) => {
    const next = sorted[i + 1];
    const busy = busyUntil > cue.start;
    let hit = cache.get(cue);
    if (!hit || hit.next !== next || hit.busy !== busy || hit.profile !== profile) {
      hit = { next, busy, profile, issues: inspect(cue, next, busyUntil, profile, format) };
      cache.set(cue, hit);
    }
    issues.push(...hit.issues);
    busyUntil = Math.max(busyUntil, cue.end);
  });
  if (sorted !== cues)
    cues.forEach((cue, i) => {
      if (i > 0 && cue.start < cues[i - 1]!.start)
        issues.push({
          rule: 'order',
          severity: 'error',
          message: 'Starts before the caption above it.',
          uid: cue.uid,
          fixable: true,
        });
    });

  if (cues.length >= HEURISTIC_MIN_CUES) {
    const shown = cues.map((c) => c.text);
    if (!shown.some((t) => SPEAKER.test(t)))
      file(
        'no-speakers',
        'info',
        'No speaker names or change-of-speaker dashes found. If more than one person speaks, identify them.',
      );
    if (!cues.some((c) => SOUND.test(visibleText(c.text, format))))
      file(
        'no-sounds',
        'info',
        'No sound descriptions such as [applause] found. If sounds matter to the meaning, describe them.',
      );
  }
  return issues;
}

// Heuristics for the whole-file hints above.
const SPEAKER =
  /<v[ .][^<>]*>|^[ \t]*(?:[-–—]|>>)[ \t]*\S|^[ \t]*[[(]?\p{Lu}[\p{L}\d .'-]{0,24}[\])]?:/mu;
const SOUND = /\[[^[\]]+\]|\([^()]+\)|[♪♫]/;

function numbered(cues: readonly Cue[]): boolean {
  return cues.every((c, i) => {
    if (c.label === null || !/^\s*\d+\s*$/.test(c.label)) return false;
    return i === 0 || Number(c.label) === Number(cues[i - 1]!.label) + 1;
  });
}

/** Give SRT cues consecutive numbers, starting from `first`. */
export function renumber(doc: Doc, first?: number): Doc {
  const cues = cuesOf(doc);
  if (doc.format !== 'srt') return doc;
  if (numbered(cues) && (first === undefined || Number(cues[0]?.label) === first)) return doc;
  let n = first ?? (cues[0]?.label?.trim() === '0' ? 0 : 1);
  return {
    ...doc,
    blocks: doc.blocks.map((b) => {
      if (b.kind !== 'cue') return b;
      const label = String(n++);
      return b.label?.trim() === label ? b : editCue(b, { label });
    }),
  };
}

export interface FixResult {
  doc: Doc;
  changes: Change[];
  /** Whole-file changes, in words. */
  notes: string[];
}

/** Apply every safe fix, or only those for one cue. Applying it twice changes nothing more. */
export function applyFixes(doc: Doc, profile: Profile, uid?: number): FixResult {
  const { format } = doc;
  const notes: string[] = [];
  const before = check(doc, profile);
  const cues = cuesOf(doc);
  const sorted = byTime(cues);
  const changes: Change[] = [];
  const replaced = new Map<Cue, Cue>();
  let busyUntil = 0;
  sorted.forEach((cue, i) => {
    const skip = uid !== undefined && cue.uid !== uid;
    const fixed = skip ? cue : fixCue(cue, sorted[i + 1], busyUntil, profile, format);
    busyUntil = Math.max(busyUntil, fixed.end);
    if (fixed === cue) return;
    replaced.set(cue, fixed);
    changes.push({ uid: cue.uid, rules: [], before: cue, after: fixed });
  });
  const rulesOf = new Map<number, RuleId[]>();
  for (const i of before)
    if (i.uid !== undefined && (i.fixable || i.rule === 'end-before-start') && i.rule !== 'order')
      rulesOf.set(i.uid, [...(rulesOf.get(i.uid) ?? []), i.rule]);
  for (const c of changes) c.rules = rulesOf.get(c.uid) ?? [];

  const order = uid === undefined ? sorted : cues;
  let n = 0;
  let blocks: Block[] = doc.blocks.map((b) => {
    if (b.kind !== 'cue') return b;
    const cue = order[n++]!;
    return replaced.get(cue) ?? cue;
  });
  if (order !== cues) notes.push('Sorted the captions by start time.');
  if (uid === undefined && before.some((i) => i.rule === 'signature')) {
    blocks = [
      { kind: 'raw', type: 'header', text: 'WEBVTT' + doc.eol + doc.eol, line: 1 },
      ...blocks,
    ];
    notes.push('Added the WEBVTT header.');
  }
  let next: Doc = { ...doc, blocks };
  if (uid === undefined) {
    const counted = renumber(next);
    if (counted !== next) notes.push('Renumbered the captions.');
    next = counted;
  }
  return { doc: changes.length || notes.length ? next : doc, changes, notes };
}
