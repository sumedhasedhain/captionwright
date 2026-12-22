/**
 * Lossless SRT and WebVTT reading and writing.
 *
 * A file becomes an ordered list of blocks. Anything that is not a cue (header, NOTE, STYLE, REGION,
 * stray text, unreadable timings) is kept verbatim. A cue remembers its original source lines, and the
 * writer reuses every line that was not edited, so an untouched file is written back byte for byte.
 */

export type Format = 'srt' | 'vtt';

export interface Cue {
  readonly kind: 'cue';
  readonly uid: number;
  /** SRT number line or WebVTT identifier line; null when absent. */
  readonly label: string | null;
  /** Milliseconds. */
  readonly start: number;
  readonly end: number;
  /** Everything after the end timestamp (WebVTT settings, SRT coordinates). */
  readonly settings: string;
  /** Raw payload, markup included, lines joined with \n. */
  readonly text: string;
  /** Verbatim line break and blank lines that follow the cue. */
  readonly tail: string;
  /** Why the timing line is not valid in this format, if it is not. */
  readonly malformed?: string;
  readonly src?: Source;
  /** Position in the file as it was opened. Undefined for cues made here. */
  readonly pos?: number;
}

interface Source {
  readonly line: number;
  readonly timing: string;
  readonly rawText: string;
  readonly text: string;
  /** Line break after the label and after the timing line. */
  readonly labelEol: string;
  readonly timingEol: string;
}

export type RawType = 'header' | 'note' | 'style' | 'region' | 'blank' | 'stray' | 'bad-timing';

export interface RawBlock {
  readonly kind: 'raw';
  readonly type: RawType;
  readonly text: string;
  readonly line: number;
  readonly pos?: number;
}

export type Block = Cue | RawBlock;

export interface Doc {
  readonly format: Format;
  readonly bom: boolean;
  /** Line break for new lines. In a double-spaced file this is the doubled break; see `isDoubled`. */
  readonly eol: string;
  /** Every readable timing line omits the hours field (allowed in WebVTT). */
  readonly shortTimes: boolean;
  readonly blocks: readonly Block[];
}

export class CaptionFileError extends Error {}

export const MAX_BYTES = 10 * 1024 * 1024;

let nextUid = 1;
export const newUid = () => nextUid++;

export function decode(bytes: Uint8Array): { text: string; notice?: string } {
  if (bytes.byteLength > MAX_BYTES)
    throw new CaptionFileError(
      `The file is ${(bytes.byteLength / 1048576).toFixed(1)} MB. The limit is 10 MB; is this really a caption file?`,
    );
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : null;
  if (utf16)
    return {
      text: new TextDecoder(utf16, { ignoreBOM: true }).decode(bytes),
      notice: 'This file was UTF-16. It will be saved as UTF-8.',
    };
  const guess = unmarkedUtf16(bytes);
  if (guess)
    return {
      text: new TextDecoder(guess).decode(bytes),
      notice:
        'This file looks like UTF-16 without the usual mark. Check the text; it will be saved as UTF-8.',
    };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    if (bytes.includes(0))
      throw new CaptionFileError(
        'This looks like a binary file, not captions. Choose an .srt or .vtt file.',
      );
    return {
      text: new TextDecoder('windows-1252').decode(bytes),
      notice:
        'This file is not valid UTF-8, so it was read as Windows-1252. Check accented letters; it will be saved as UTF-8.',
    };
  }
}

/** Digits, spaces and line breaks have a zero byte in UTF-16, always on the same side. */
function unmarkedUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const size = Math.min(bytes.length, 4096);
  let even = 0;
  let odd = 0;
  for (let i = 0; i < size; i++)
    if (bytes[i] === 0) {
      if (i % 2) odd++;
      else even++;
    }
  if (even === 0 && odd > 3 && odd > size / 20) return 'utf-16le';
  if (odd === 0 && even > 3 && even > size / 20) return 'utf-16be';
  return null;
}

// Deliberately wider than either specification, so that near misses can be repaired, not dropped.
const STAMP = String.raw`(?:(\d{1,4}) ?: ?)?(\d{1,2}) ?: ?(\d{1,2})(?: ?([.,]) ?(\d{1,9}))?`;
const DASH = String.raw`[-\u2010-\u2015\u2212=~]`;
const HEAD = String.raw`(?:>+|&gt;|\u203A|\u00BB)`;
const ARROW_SIGN = String.raw`[\u2192\u21D2\u279C\u2794\u27F6]`;
const TIMING = new RegExp(
  String.raw`^\s*${STAMP}\s*((?:${DASH} ?)*${HEAD}|${ARROW_SIGN}|(?:${DASH} ?)+)\s*${STAMP}(?=\s|$)(.*)$`,
  's',
);

// Lines that hold cue times but cannot be read as a timing line. They are never caption text.
const PART = String.raw`\d{1,2} ?: ?\d{1,2} ?[.,;:] ?\d{1,3}(?!\d)`;
const FULL = String.raw`(?<![<\d:.,])\d{1,4} ?: ?\d{1,2} ?: ?\d{1,2} ?[.,;:] ?\d{2,3}(?!\d)`;
const NEAR_ARROW = new RegExp(
  [
    String.raw`\d[:.,;]\d+\s*-->`,
    String.raw`-->\s*\d+[:.,;]\d`,
    String.raw`${PART}\s*(?:(?:${DASH} ?)+${HEAD}|${ARROW_SIGN})`,
    String.raw`(?:${DASH} ?${HEAD}|${ARROW_SIGN})\s*(?:\d{1,4} ?: ?)?${PART}`,
  ].join('|'),
);
const LONE_TIME = new RegExp(String.raw`^\s*${FULL}\s*$`);
const TIMES = new RegExp(FULL, 'g');

/** In WebVTT, "--&gt;" is the proper way to write an arrow inside a caption. */
const escaped = (line: string, format: Format) => format === 'vtt' && line.includes('&gt;');

export const looksTimed = (line: string, format: Format): boolean =>
  !escaped(line, format) &&
  (line.includes('-->') || /\d ?:/.test(line)) &&
  (NEAR_ARROW.test(line) || LONE_TIME.test(line) || (line.match(TIMES)?.length ?? 0) > 1);
const STRICT = {
  srt: /^\s*\d{2,}:\d{2}:\d{2},\d{3} --> \d{2,}:\d{2}:\d{2},\d{3}(\s|$)/,
  vtt: /^[ \t\f]*(\d{2,}:)?\d{2}:\d{2}\.\d{3}[ \t\f]*-->[ \t\f]*(\d{2,}:)?\d{2}:\d{2}\.\d{3}([ \t\f]|$)/,
};

interface Timing {
  start: number;
  end: number;
  settings: string;
  malformed?: string;
  short: boolean;
}

function toMs(h = '0', m = '', s = '', frac = ''): number | null {
  if (+m > 59 || +s > 59) return null;
  return +h * 3600000 + +m * 60000 + +s * 1000 + +frac.padEnd(3, '0').slice(0, 3);
}

export function parseTiming(line: string, format: Format): Timing | null {
  const m = TIMING.exec(line);
  if (!m) return null;
  const arrow = m[6]!;
  if (escaped(arrow, format)) return null;
  if (arrow !== '-->') {
    // "10:30 -> 11:45" and "1:23.45 - 1:24.10" are things people write in captions.
    const hours = m[1] && m[7];
    const fractions = m[5] && m[11];
    const pointed = /[>;\u203A\u00BB\u2192\u21D2\u279C\u2794\u27F6]/.test(arrow);
    if (pointed ? !hours && !fractions : !hours || !fractions) return null;
  }
  const start = toMs(m[1], m[2], m[3], m[5]);
  const end = toMs(m[7], m[8], m[9], m[11]);
  if (start === null || end === null) return null;
  const t: Timing = {
    start,
    end,
    settings: m[12] ?? '',
    short: m[1] === undefined && m[7] === undefined,
  };
  if (!STRICT[format].test(line))
    t.malformed =
      format === 'srt'
        ? 'SRT times are written 00:00:00,000 --> 00:00:00,000'
        : 'WebVTT times are written 00:00.000 --> 00:00.000';
  return t;
}

/** Parse one timestamp typed by a person: "12.5", "1:02.250", "0:01:02,250". */
export function parseClock(input: string): number | null {
  const s = input.trim();
  if (/^\d{1,6}([.,]\d{1,3})?$/.test(s)) return Math.round(parseFloat(s.replace(',', '.')) * 1000);
  const m = new RegExp(`^${STAMP}$`).exec(s);
  return m ? toMs(m[1], m[2], m[3], m[5]) : null;
}

export function formatTime(ms: number, format: Format, short = false): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const h = Math.floor(ms / 3600000);
  const rest = `${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${format === 'srt' ? ',' : '.'}${p(ms % 1000, 3)}`;
  return short && h === 0 ? rest : `${p(h)}:${rest}`;
}

interface Line {
  text: string;
  eol: string;
}

function splitLines(text: string): Line[] {
  const parts = text.split(/(\r\n|\n|\r)/);
  const lines: Line[] = [];
  for (let i = 0; i < parts.length; i += 2)
    if (parts[i] !== '' || parts[i + 1]) lines.push({ text: parts[i]!, eol: parts[i + 1] ?? '' });
  return lines;
}

/** Programs that translate line breaks twice leave CR CR LF, or an empty line after every line. */
export const isDoubled = (eol: string) => /^(\r\r\n|\r\n\r\n|\n\n|\r\r)$/.test(eol);

/** The lines of a double-spaced file with each empty line folded into the break above it, or null. */
function undouble(lines: Line[]): Line[] | null {
  if (lines.length < 3) return null;
  const out: Line[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const spare = lines[i + 1];
    if (spare && spare.text !== '') return null;
    out.push({ text: lines[i]!.text, eol: lines[i]!.eol + (spare?.eol ?? '') });
  }
  const { eol } = out[0]!;
  if (!isDoubled(eol) || out.some((l, i) => l.eol !== eol && i < out.length - 1)) return null;
  if (eol === '\r\r\n') return out;
  // Plain blank lines could also be a file of empty captions. A double-spaced file still has a wider
  // space above every timing line.
  const clear = (i: number) => (i < 0 ? !isVtt(out[0]!.text) : out[i]!.text === '');
  const spaced = out.every((l, i) => !l.text.includes('-->') || clear(i - 1) || clear(i - 2));
  return spaced && out.some((l) => l.text === '') ? out : null;
}

const join = (lines: Line[]) => lines.map((l) => l.text + l.eol).join('');

export const isVtt = (text: string) => /^\uFEFF?WEBVTT(?=[ \t\r\n]|$)/.test(text);

export function parse(input: string, fileName = ''): Doc {
  const bom = input.startsWith('\uFEFF');
  const text = bom ? input.slice(1) : input;
  const format: Format = isVtt(input) || /\.vtt$/i.test(fileName) ? 'vtt' : 'srt';
  const found = splitLines(text);
  const folded = undouble(found);
  const lines = folded ?? found;
  const crlf = lines.filter((l) => l.eol === '\r\n').length;
  const lf = lines.filter((l) => l.eol === '\n').length;
  const cr = lines.filter((l) => l.eol === '\r').length;
  const usual = crlf > lf && crlf >= cr ? '\r\n' : cr > lf ? '\r' : '\n';
  const blocks = format === 'vtt' ? parseVtt(lines, isVtt(input)) : parseSrt(lines);
  const cues = blocks.filter((b) => b.kind === 'cue');
  if (cues.length === 0 && !isVtt(input))
    throw new CaptionFileError(
      'No captions found. An SRT or WebVTT file has timing lines such as 00:00:01,000 --> 00:00:03,000.',
    );
  const shortTimes =
    format === 'vtt' &&
    cues.length > 0 &&
    cues.every((c) => parseTiming(c.src!.timing, 'vtt')!.short);
  return {
    format,
    bom,
    eol: folded ? folded[0]!.eol : usual,
    shortTimes,
    blocks: blocks.map((b, pos) =>
      folded && b.kind === 'raw' ? { ...b, pos, line: b.line * 2 - 1 } : { ...b, pos },
    ),
  };
}

function makeCue(
  /** The number or identifier, and any blank lines wrongly left below it. */
  above: Line[],
  timing: Line,
  t: Timing,
  body: Line[],
  after: Line[],
  line: number,
): Cue {
  const last = body.at(-1);
  // The line break after the last text line belongs to the tail, so text edits never disturb it.
  const rawText = body.map((l) => l.text + (l === last ? '' : l.eol)).join('');
  const text = body.map((l) => l.text).join('\n');
  const { short: _short, ...times } = t;
  return {
    kind: 'cue',
    uid: newUid(),
    label: above[0]?.text ?? null,
    ...times,
    text,
    tail: (last ? last.eol : '') + join(after),
    src: {
      line,
      timing: timing.text,
      rawText,
      text,
      labelEol: join(above).slice(above[0]?.text.length ?? 0),
      timingEol: timing.eol,
    },
  };
}

const isBlankSrt = (l: Line) => l.text.trim() === '';
const isNumber = (l: Line | undefined) => !!l && /^\s*\d+\s*$/.test(l.text);

/**
 * Index of the number line that belongs to the timing line at `i`, or `i` if there is none. A number
 * cut off from its times by a blank line counts, unless it could be the text of the caption above.
 */
function labelIndex(lines: Line[], i: number, from: number, lost = false): number {
  if (i - 1 < from) return i;
  if (isNumber(lines[i - 1])) return i - 1;
  let n = i - 1;
  while (n > from && isBlankSrt(lines[n]!)) n--;
  if (!isNumber(lines[n]) || (n > 0 && !isBlankSrt(lines[n - 1]!))) return i;
  let above = n - 1;
  while (above >= from && isBlankSrt(lines[above]!)) above--;
  return lost || above >= from || from === 0 ? n : i;
}

function parseSrt(lines: Line[]): Block[] {
  // Anchor on timing lines, not blank lines: SRT files in the wild have blank lines inside captions
  // and missing blank lines between them.
  const anchors: { label: number; timing: number; t: Timing }[] = [];
  lines.forEach((l, i) => {
    const t = parseTiming(l.text, 'srt');
    if (!t) return;
    const label = labelIndex(lines, i, (anchors.at(-1)?.timing ?? -1) + 1);
    if (label < i - 1) t.malformed ??= 'A blank line separates the number from its times';
    anchors.push({ label, timing: i, t });
  });

  const blocks: Block[] = [];
  raw(blocks, lines.slice(0, anchors[0]?.label ?? lines.length), 1);
  anchors.forEach((a, n) => {
    const stop = anchors[n + 1]?.label ?? lines.length;
    // A cue with an unreadable timing line must not become part of the previous caption's text.
    let bad = stop;
    for (let i = a.timing + 1; i < stop; i++)
      if (looksTimed(lines[i]!.text, 'srt')) {
        bad = labelIndex(lines, i, a.timing + 1, true);
        break;
      }
    let end = bad;
    while (end > a.timing + 1 && isBlankSrt(lines[end - 1]!)) end--;
    blocks.push(
      makeCue(
        lines.slice(a.label, a.timing),
        lines[a.timing]!,
        a.t,
        lines.slice(a.timing + 1, end),
        lines.slice(end, bad),
        a.timing + 1,
      ),
    );
    if (bad < stop)
      blocks.push({
        kind: 'raw',
        type: 'bad-timing',
        text: join(lines.slice(bad, stop)),
        line: bad + 1,
      });
  });
  return blocks;
}

function raw(blocks: Block[], lines: Line[], line: number) {
  if (lines.length === 0) return;
  const type: RawType = lines.every(isBlankSrt)
    ? 'blank'
    : lines.some((l) => l.text.includes('-->') || looksTimed(l.text, 'srt'))
      ? 'bad-timing'
      : 'stray';
  blocks.push({ kind: 'raw', type, text: join(lines), line });
}

/**
 * Block splitting follows "collect a WebVTT block" in https://www.w3.org/TR/webvtt1/#file-parsing,
 * except that a near-miss timing line also starts a cue. Browsers would show it as text or drop it.
 */
function parseVtt(lines: Line[], signed: boolean): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  if (signed) {
    let end = 1;
    const open = (l: string) => l !== '' && !l.includes('-->') && !looksTimed(l, 'vtt');
    while (end < lines.length && open(lines[end]!.text)) end++;
    while (end < lines.length && lines[end]!.text === '') end++;
    blocks.push({ kind: 'raw', type: 'header', text: join(lines.slice(0, end)), line: 1 });
    i = end;
  }
  let seenCue = false;
  while (i < lines.length) {
    const start = i;
    const first = lines[start]!.text;
    const kept: RawType | null = /^NOTE(?=[ \t]|$)/.test(first)
      ? 'note'
      : !seenCue && /^STYLE[ \t]*$/.test(first)
        ? 'style'
        : !seenCue && /^REGION[ \t]*$/.test(first)
          ? 'region'
          : null;
    // Within a note, only a proper arrow starts a cue.
    const starts = (l: string) => l.includes('-->') || (!kept && parseTiming(l, 'vtt') !== null);
    let timing = -1;
    while (i < lines.length && lines[i]!.text !== '') {
      if (starts(lines[i]!.text)) {
        if (timing >= 0 || i - start > 1) break;
        timing = i;
      } else if (timing >= 0 && looksTimed(lines[i]!.text, 'vtt')) break;
      i++;
    }
    const end = i;
    while (i < lines.length && lines[i]!.text === '') i++;
    const t = timing >= 0 ? parseTiming(lines[timing]!.text, 'vtt') : null;
    if (t) {
      seenCue = true;
      blocks.push(
        makeCue(
          lines.slice(start, timing),
          lines[timing]!,
          t,
          lines.slice(timing + 1, end),
          lines.slice(end, i),
          timing + 1,
        ),
      );
      continue;
    }
    const lost = () => lines.slice(start, end).some((l) => looksTimed(l.text, 'vtt'));
    const type: RawType =
      timing >= 0
        ? 'bad-timing'
        : end === start
          ? 'blank'
          : (kept ?? (lost() ? 'bad-timing' : 'stray'));
    blocks.push({ kind: 'raw', type, text: join(lines.slice(start, i)), line: start + 1 });
  }
  return blocks;
}

function cueHead(cue: Cue, doc: Doc, moved: boolean): string {
  const { src } = cue;
  const eol = doc.eol;
  const label = cue.label === null ? '' : cue.label + ((!moved && src?.labelEol) || eol);
  const stamp = (ms: number) => formatTime(ms, doc.format, doc.shortTimes);
  const timing = src ? src.timing : `${stamp(cue.start)} --> ${stamp(cue.end)}${cue.settings}`;
  return label + timing;
}

export function serialize(opened: Doc): string {
  // Edits could leave a double-spaced file half and half, which no program would read correctly.
  const doc = isDoubled(opened.eol) && !untouched(opened) ? closeUp(opened) : opened;
  let out = doc.bom ? '\uFEFF' : '';
  const { eol, blocks } = doc;
  blocks.forEach((b, i) => {
    let s: string;
    if (b.kind === 'raw') s = b.text;
    else {
      const textRaw = b.src && b.text === b.src.text ? b.src.rawText : b.text.split('\n').join(eol);
      s = cueHead(b, doc, i > 0 && !undisturbed(blocks[i - 1]!, b));
      // An untouched cue may legitimately end right after its timing line.
      if (textRaw !== '') s += (b.src?.timingEol || eol) + textRaw + b.tail;
      else s += (b.src && b.src.text === '' ? b.src.timingEol : eol) + b.tail;
    }
    // Blocks that were moved, inserted or came last may lack the blank line that separates them.
    const next = blocks[i + 1];
    if (next && !undisturbed(b, next)) s = ensureBlankLine(s, eol);
    out += s;
  });
  return out;
}

const untouched = (doc: Doc) =>
  doc.blocks.every(
    (b, i) => b.pos === i && (b.kind === 'raw' || (!!b.src && b.text === b.src.text)),
  );

/** Untouched blocks that sat next to each other in the opened file keep whatever separated them. */
function undisturbed(a: Block, b: Block): boolean {
  if (a.pos === undefined || b.pos !== a.pos + 1) return false;
  return a.kind === 'raw' || a.text === a.src?.text;
}

const ensureBlankLine = (s: string, eol: string) =>
  isDoubled(eol)
    ? s + (s.endsWith(eol + eol) ? '' : s.endsWith(eol) ? eol : eol + eol)
    : /(\r\n\r\n|\n\n|\r\r|\n\r\n)$/.test(s)
      ? s
      : /[\r\n]$/.test(s)
        ? s + eol
        : s + eol + eol;

/** Give a double-spaced file ordinary line breaks. */
export function closeUp(doc: Doc): Doc {
  if (!isDoubled(doc.eol)) return doc;
  const eol = doc.eol.slice(Math.floor(doc.eol.length / 2));
  const fix = (s: string) => s.replaceAll(doc.eol, eol);
  return {
    ...doc,
    eol,
    blocks: doc.blocks.map((b): Block => {
      if (b.kind === 'raw') return { ...b, text: fix(b.text) };
      const src = b.src && {
        ...b.src,
        rawText: fix(b.src.rawText),
        labelEol: fix(b.src.labelEol),
        timingEol: fix(b.src.timingEol),
      };
      return { ...b, tail: fix(b.tail), ...(src && { src }) };
    }),
  };
}

export const cuesOf = (doc: Doc): Cue[] => doc.blocks.filter((b): b is Cue => b.kind === 'cue');

/**
 * The caption text a payload may contain: no blank lines, no arrow and nothing that reads as a timing
 * line, any of which would end the cue when the file is opened again.
 */
export function safePayload(text: string, format: Format): string {
  return text
    .split(/\r\n|\n|\r/)
    .filter((l) => l.trim() !== '')
    .join('\n')
    .replace(/-->/g, format === 'vtt' ? '--&gt;' : '->')
    .split('\n')
    .map((l) => (looksTimed(l, format) ? l.replace(/(\d) ?[:.,;] ?(?=\d)/g, '$1 ') : l))
    .join('\n');
}

/** Edit a cue. The original timing line survives unless a time, the settings or its validity changed. */
export function editCue(
  cue: Cue,
  patch: Partial<Pick<Cue, 'start' | 'end' | 'text' | 'label' | 'settings'>>,
): Cue {
  const next: Cue = { ...cue, ...patch };
  const retimed =
    next.start !== cue.start || next.end !== cue.end || next.settings !== cue.settings;
  return retimed ? repairTiming(next) : next;
}

export function repairTiming(cue: Cue): Cue {
  const { src: _src, malformed: _malformed, pos: _pos, ...rest } = cue;
  return rest;
}
