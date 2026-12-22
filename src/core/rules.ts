import {
  closeUp,
  cuesOf,
  editCue,
  isDoubled,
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
  spacing: 'Every line break doubled',
  numbering: 'Caption numbers out of sequence',
  timestamp: 'Badly written timestamp',
  order: 'Captions out of order',
  restart: 'Times start again',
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
  rolling: 'Rolling captions',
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
  /** Set when a caption that was already too fast had to become faster, to remove another error. */
  faster?: string;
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

/**
 * A number or a WebVTT keyword below a blank line is what remains of something else, usually a caption
 * whose times were lost. Closing up the blank line would put it on screen.
 */
function hasRemains(text: string): boolean {
  let blank = false;
  for (const line of text.split('\n')) {
    const l = line.trim();
    if (blank && /^(?:\d+|NOTE(?:\s.*)?|STYLE|REGION)$/.test(l)) return true;
    blank = l === '';
  }
  return false;
}

/** In WebVTT only a truly empty line ends a cue, and the parser never puts one inside. */
function dropBlankLines(text: string, format: Format): string {
  if (format === 'vtt' || hasRemains(text)) return text;
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .join('\n');
}

function textProblems(cue: Cue, p: Profile, format: Format): RuleId[] {
  const m = cueMetrics(cue, format);
  const rules: RuleId[] = [];
  if (p.maxLineChars !== null && m.lengths.some((n) => n > p.maxLineChars!))
    rules.push('line-length');
  if (m.lines.filter((l) => l.trim() !== '').length > p.maxLines) rules.push('lines');
  if (format === 'srt' && m.chars > 0 && m.lines.some((l) => l.trim() === ''))
    rules.push('blank-line');
  if (isOrphaned(m, cue.text, format)) rules.push('orphan');
  return rules;
}

/** Milliseconds the text needs on screen to stay within the reading speed. */
function toRead(cue: Cue, p: Profile, format: Format): number {
  const m = cueMetrics(cue, format);
  return Math.max(
    p.maxCps ? (m.chars * 1000) / p.maxCps : 0,
    p.maxWpm ? (m.words * 60000) / p.maxWpm : 0,
  );
}
const tooFast = (cue: Cue, p: Profile, format: Format) =>
  cue.end - cue.start < toRead(cue, p, format) - 1e-3;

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
  const reading = toRead(cue, p, format);
  // A cue with no duration is only given one where it can be read: not on top of an earlier caption
  // that is still showing, and not squeezed in before the next.
  const room = Math.min(limit - start, Math.max(longest, floor));
  if (end <= start && (busyUntil > start || room < Math.max(floor, reading))) return end;
  if (next && end > start && next.start - end < Math.floor(gapMs(p)) && !placedApart(cue, next)) {
    // Never trade a small gap or an overlap for a new reading-speed error. A caption that is already
    // too fast gives up its overlap, but no more than that.
    const target =
      limit - start >= reading
        ? limit
        : next.start - start >= reading || tooFast(cue, p, format)
          ? Math.min(end, next.start)
          : end;
    if (target - start >= floor) end = target;
  }

  const needed = Math.max(p.minDuration ?? (end <= start ? FALLBACK_MIN_DURATION : 0), reading);
  if (cueMetrics(cue, format).chars > 0)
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
  const timed = (c: Cue) => {
    const end = fixEnd(c, next, busyUntil, p, format);
    return end === c.end ? c : editCue(c, { end });
  };
  const text = dropBlankLines(cue.text, format);
  const base = text === cue.text ? cue : editCue(cue, { text });
  let out = timed(base);
  const problems = textProblems(base, p, format).filter((r) => r !== 'blank-line');
  if (problems.length > 0 && !(format === 'srt' && hasRemains(text))) {
    const wrapped = rewrap(text, format, p.maxLineChars ?? FALLBACK_LINE_CHARS, p.maxLines) ?? text;
    if (wrapped !== text) {
      // Joining lines adds a space to read. A lone word is never worth more speed; a real error is, but
      // only where the caption was too fast to begin with.
      const next = timed(editCue(base, { text: wrapped }));
      const minor = problems.every((r) => r === 'orphan');
      if (!tooFast(next, p, format) || (!minor && tooFast(cue, p, format))) out = next;
    }
  }
  if (out.malformed) out = repairTiming(out);
  return out;
}

const TEXT_RULES = new Set<RuleId>(['line-length', 'lines', 'orphan', 'blank-line']);

/** In words, how much faster a caption became, if it is over the limit. */
function speedUp(before: Cue, after: Cue, p: Profile, format: Format): string | undefined {
  const say = (rate: typeof cps, limit: number | null, unit: string, digits: number) => {
    const [a, b] = [rate(before, format), rate(after, format)];
    return limit && b > limit + 1e-6 && b > a + 1e-6
      ? `Now ${b.toFixed(digits)} ${unit}, was ${a.toFixed(digits)}; the limit is ${limit}.`
      : undefined;
  };
  return (
    say(cps, p.maxCps, 'characters per second', 1) ?? say(wpm, p.maxWpm, 'words per minute', 0)
  );
}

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
  if (format === 'srt' && !/^(\s+[a-z]\w*:\S*)*\s*$/i.test(cue.settings))
    add(
      'stray',
      'warning',
      `The timing line also holds text that will not be shown: ${cue.settings.trim().slice(0, 80)}`,
    );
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
  const text = new Set(textProblems(cue, p, format));
  if (text.has('line-length'))
    add(
      'line-length',
      'error',
      `Longest line has ${longest} characters; the limit is ${p.maxLineChars}.`,
    );
  if (text.has('lines')) add('lines', 'error', `${lineCount} lines; the limit is ${p.maxLines}.`);
  if (text.has('blank-line'))
    add(
      'blank-line',
      'error',
      hasRemains(cue.text)
        ? 'What follows the blank line looks like the rest of something else. Delete it, or give it its own times.'
        : 'A blank line ends the caption early in most players.',
    );
  if (text.has('orphan')) add('orphan', 'warning', 'One short word sits alone on a line.');

  if (issues.length > 0) {
    const fixed = fixCue(cue, next, busyUntil, p, format);
    if (fixed !== cue)
      for (const issue of issues) {
        if (issue.severity === 'info') continue;
        if (issue.rule === 'timestamp') issue.fixable = true;
        else if (TEXT_RULES.has(issue.rule))
          issue.fixable = !textProblems(fixed, p, format).includes(issue.rule);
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

/** More backward jumps than this is a jumble, not a few files joined together. */
const MAX_RUNS = 50;

/**
 * Cues in time order, in parts. There is one part, unless the times start again as they do when files
 * are joined end to end. Sorting across that point would shuffle two videos together.
 */
export function timeParts(cues: readonly Cue[]): Cue[][] {
  const runs: Cue[][] = [];
  cues.forEach((c, i) => {
    if (i === 0 || c.start < cues[i - 1]!.start) runs.push([c]);
    else runs.at(-1)!.push(c);
  });
  const parts: Cue[][] = [];
  for (const run of runs) {
    const above = parts.at(-1);
    if (!above || (runs.length <= MAX_RUNS && restarts(above, run))) parts.push(run);
    else for (const c of run) above.push(c);
  }
  return parts.map((p) => p.sort((a, b) => a.start - b.start));
}

/** Heuristic: the run goes back over at least half of the part above it and then runs alongside it. */
function restarts(above: Cue[], run: Cue[]): boolean {
  if (run.length < 3) return false;
  const passed = above.filter((c) => c.start >= run[0]!.start).length;
  const first = above.reduce((n, c) => Math.min(n, c.start), Infinity);
  return passed >= 3 && passed * 2 >= above.length && run.at(-1)!.start > first;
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
  if (renumber(doc) !== doc)
    file('numbering', 'warning', 'Caption numbers are missing or do not count up by one.', true);

  if (isDoubled(doc.eol))
    file(
      'spacing',
      'error',
      'Every line is followed by an empty one, so most players show no text. The line breaks were probably converted twice.',
      true,
    );

  const parts = timeParts(cues);
  const sorted = parts.flat();
  const starts = new Set(parts.map((p) => p[0]));
  let busyUntil = 0;
  sorted.forEach((cue, i) => {
    const next = starts.has(sorted[i + 1]) ? undefined : sorted[i + 1];
    if (starts.has(cue)) busyUntil = 0;
    if (i > 0 && starts.has(cue))
      issues.push({
        rule: 'restart',
        severity: 'error',
        message:
          'The times start again here, as if two files were joined. Shift this caption and those below it to where the second part begins.',
        uid: cue.uid,
        fixable: false,
      });
    const busy = busyUntil > cue.start;
    let hit = cache.get(cue);
    if (!hit || hit.next !== next || hit.busy !== busy || hit.profile !== profile) {
      hit = { next, busy, profile, issues: inspect(cue, next, busyUntil, profile, format) };
      cache.set(cue, hit);
    }
    issues.push(...hit.issues);
    busyUntil = Math.max(busyUntil, cue.end);
  });
  if (sorted.some((c, i) => c !== cues[i])) {
    // The first caption of each part as it stands in the file, which may not be its earliest.
    const heads = new Set<Cue | undefined>();
    let n = 0;
    for (const p of parts) {
      heads.add(cues[n]);
      n += p.length;
    }
    cues.forEach((cue, i) => {
      if (i > 0 && cue.start < cues[i - 1]!.start && !heads.has(cue))
        issues.push({
          rule: 'order',
          severity: 'error',
          message: 'Starts before the caption above it.',
          uid: cue.uid,
          fixable: true,
        });
    });
  }

  if (rolls(cues, format))
    file(
      'rolling',
      'info',
      'These look like rolling captions, where each one repeats the line before, as in automatic captions from YouTube. Their reading speeds mean little, and the repeats are not removed.',
    );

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

function rolls(cues: readonly Cue[], format: Format): boolean {
  let repeats = 0;
  let last = '';
  for (const c of cues) {
    const lines = cueMetrics(c, format).lines.filter((l) => l.trim() !== '');
    if (lines.length > 1 && last && lines[0]!.trim() === last) repeats++;
    last = lines.at(-1)?.trim() ?? last;
  }
  return repeats >= 5 && repeats * 3 >= cues.length;
}

// Heuristics for the whole-file hints above.
const SPEAKER =
  /<v[ .][^<>]*>|^[ \t]*(?:[-–—]|>>)[ \t]*\S|^[ \t]*[[(]?\p{Lu}[\p{L}\d .'-]{0,24}[\])]?:/mu;
const SOUND = /\[[^[\]]+\]|\([^()]+\)|[♪♫]/;

/**
 * The number each caption should have. Unreadable captions kept in the file use up their own numbers,
 * so that no number appears twice.
 */
function numbers(doc: Doc, first: number): Map<Block, string> {
  const out = new Map<Block, string>();
  let n = first;
  for (const b of doc.blocks)
    if (b.kind === 'cue') out.set(b, String(n++));
    else if (b.type === 'bad-timing')
      for (const l of b.text.split(/[\r\n]+/)) if (l.trim() === String(n)) n++;
  return out;
}

const isNumbered = (doc: Doc, wanted: Map<Block, string>) =>
  cuesOf(doc).every(
    (c) => /^\s*0*\d+\s*$/.test(c.label ?? '') && Number(c.label) === Number(wanted.get(c)),
  );

/** The number the first caption has now, if the file is numbered at all. */
export const firstNumber = (doc: Doc) => {
  const label = cuesOf(doc)[0]?.label?.trim() ?? '';
  return /^\d+$/.test(label) ? Number(label) : 1;
};

/** Give SRT cues consecutive numbers, starting from `first`. */
export function renumber(doc: Doc, first?: number): Doc {
  if (doc.format !== 'srt') return doc;
  if (first === undefined && isNumbered(doc, numbers(doc, firstNumber(doc)))) return doc;
  const wanted = numbers(doc, first ?? (firstNumber(doc) === 0 ? 0 : 1));
  if (isNumbered(doc, wanted)) return doc;
  return {
    ...doc,
    blocks: doc.blocks.map((b) => {
      const label = wanted.get(b);
      return b.kind !== 'cue' || b.label?.trim() === label ? b : editCue(b, { label });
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
export function applyFixes(opened: Doc, profile: Profile, uid?: number): FixResult {
  const { format } = opened;
  const doc = uid === undefined ? closeUp(opened) : opened;
  const notes: string[] = [];
  const before = check(doc, profile);
  const cues = cuesOf(doc);
  const parts = timeParts(cues);
  const sorted = parts.flat();
  const starts = new Set(parts.map((p) => p[0]));
  const changes: Change[] = [];
  const replaced = new Map<Cue, Cue>();
  let busyUntil = 0;
  sorted.forEach((cue, i) => {
    if (starts.has(cue)) busyUntil = 0;
    const next = starts.has(sorted[i + 1]) ? undefined : sorted[i + 1];
    const skip = uid !== undefined && cue.uid !== uid;
    const fixed = skip ? cue : fixCue(cue, next, busyUntil, profile, format);
    busyUntil = Math.max(busyUntil, fixed.end);
    if (fixed === cue) return;
    replaced.set(cue, fixed);
    const faster = speedUp(cue, fixed, profile, format);
    changes.push({ uid: cue.uid, rules: [], before: cue, after: fixed, ...(faster && { faster }) });
  });
  const rulesOf = new Map<number, RuleId[]>();
  for (const i of before)
    if (i.uid !== undefined && (i.fixable || i.rule === 'end-before-start') && i.rule !== 'order')
      rulesOf.set(i.uid, [...(rulesOf.get(i.uid) ?? []), i.rule]);
  for (const c of changes) c.rules = rulesOf.get(c.uid) ?? [];

  if (doc !== opened) notes.push('Removed the doubled line breaks.');
  const order = uid === undefined ? sorted : cues;
  let n = 0;
  let blocks: Block[] = doc.blocks.map((b) => {
    if (b.kind !== 'cue') return b;
    const cue = order[n++]!;
    return replaced.get(cue) ?? cue;
  });
  if (order.some((c, i) => c !== cues[i])) notes.push('Sorted the captions by start time.');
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
