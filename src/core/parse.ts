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

// Deliberately wider than either specification, so that near misses can be repaired, not dropped.
const STAMP = String.raw`(?:(\d{1,4}):)?(\d{1,2}):(\d{1,2})(?:([.,])(\d{1,9}))?`;
const TIMING = new RegExp(String.raw`^\s*${STAMP}\s*-->\s*${STAMP}(?=\s|$)(.*)$`, 's');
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
  const start = toMs(m[1], m[2], m[3], m[5]);
  const end = toMs(m[6], m[7], m[8], m[10]);
  if (start === null || end === null) return null;
  const t: Timing = {
    start,
    end,
    settings: m[11] ?? '',
    short: m[1] === undefined && m[6] === undefined,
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

const join = (lines: Line[]) => lines.map((l) => l.text + l.eol).join('');

export const isVtt = (text: string) => /^\uFEFF?WEBVTT(?=[ \t\r\n]|$)/.test(text);

export function parse(input: string, fileName = ''): Doc {
  const bom = input.startsWith('\uFEFF');
  const text = bom ? input.slice(1) : input;
  const format: Format = isVtt(input) || /\.vtt$/i.test(fileName) ? 'vtt' : 'srt';
  const lines = splitLines(text);
  const crlf = lines.filter((l) => l.eol === '\r\n').length;
  const lf = lines.filter((l) => l.eol === '\n').length;
  const cr = lines.filter((l) => l.eol === '\r').length;
  const eol = crlf > lf && crlf >= cr ? '\r\n' : cr > lf ? '\r' : '\n';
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
    eol,
    shortTimes,
    blocks: blocks.map((b, pos) => ({ ...b, pos })),
  };
}

function makeCue(
  label: Line | null,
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
    label: label ? label.text : null,
    ...times,
    text,
    tail: (last ? last.eol : '') + join(after),
    src: {
      line,
      timing: timing.text,
      rawText,
      text,
      labelEol: label?.eol ?? '',
      timingEol: timing.eol,
    },
  };
}

const LOOKS_TIMED = /\d[:.,]\d+\s*-->|-->\s*\d+[:.,]\d/;

const isBlankSrt = (l: Line) => l.text.trim() === '';

function parseSrt(lines: Line[]): Block[] {
  // Anchor on timing lines, not blank lines: SRT files in the wild have blank lines inside captions
  // and missing blank lines between them.
  const anchors: { label: number; timing: number; t: Timing }[] = [];
  lines.forEach((l, i) => {
    const t = l.text.includes('-->') ? parseTiming(l.text, 'srt') : null;
    if (!t) return;
    const prev = lines[i - 1];
    const label = prev && /^\s*\d+\s*$/.test(prev.text) ? i - 1 : i;
    anchors.push({ label, timing: i, t });
  });

  const blocks: Block[] = [];
  raw(blocks, lines.slice(0, anchors[0]?.label ?? lines.length), 1);
  anchors.forEach((a, n) => {
    const stop = anchors[n + 1]?.label ?? lines.length;
    // A cue with an unreadable timing line must not become part of the previous caption's text.
    let bad = stop;
    for (let i = a.timing + 1; i < stop; i++)
      if (LOOKS_TIMED.test(lines[i]!.text)) {
        bad = i > a.timing + 1 && /^\s*\d+\s*$/.test(lines[i - 1]!.text) ? i - 1 : i;
        break;
      }
    let end = bad;
    while (end > a.timing + 1 && isBlankSrt(lines[end - 1]!)) end--;
    blocks.push(
      makeCue(
        a.label < a.timing ? lines[a.label]! : null,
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
    : lines.some((l) => l.text.includes('-->'))
      ? 'bad-timing'
      : 'stray';
  blocks.push({ kind: 'raw', type, text: join(lines), line });
}

/** Block splitting follows "collect a WebVTT block" in https://www.w3.org/TR/webvtt1/#file-parsing */
function parseVtt(lines: Line[], signed: boolean): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  if (signed) {
    let end = 1;
    while (end < lines.length && lines[end]!.text !== '' && !lines[end]!.text.includes('-->'))
      end++;
    while (end < lines.length && lines[end]!.text === '') end++;
    blocks.push({ kind: 'raw', type: 'header', text: join(lines.slice(0, end)), line: 1 });
    i = end;
  }
  let seenCue = false;
  while (i < lines.length) {
    const start = i;
    let timing = -1;
    while (i < lines.length && lines[i]!.text !== '') {
      if (lines[i]!.text.includes('-->')) {
        if (timing >= 0 || i - start > 1) break;
        timing = i;
      }
      i++;
    }
    const end = i;
    while (i < lines.length && lines[i]!.text === '') i++;
    const t = timing >= 0 ? parseTiming(lines[timing]!.text, 'vtt') : null;
    if (t) {
      seenCue = true;
      blocks.push(
        makeCue(
          timing > start ? lines[start]! : null,
          lines[timing]!,
          t,
          lines.slice(timing + 1, end),
          lines.slice(end, i),
          timing + 1,
        ),
      );
      continue;
    }
    const first = lines[start]!.text;
    const type: RawType =
      timing >= 0
        ? 'bad-timing'
        : end === start
          ? 'blank'
          : /^NOTE(?=[ \t]|$)/.test(first)
            ? 'note'
            : !seenCue && /^STYLE[ \t]*$/.test(first)
              ? 'style'
              : !seenCue && /^REGION[ \t]*$/.test(first)
                ? 'region'
                : 'stray';
    blocks.push({ kind: 'raw', type, text: join(lines.slice(start, i)), line: start + 1 });
  }
  return blocks;
}

function cueHead(cue: Cue, doc: Doc): string {
  const { src } = cue;
  const eol = doc.eol;
  const label = cue.label === null ? '' : cue.label + (src?.labelEol || eol);
  const stamp = (ms: number) => formatTime(ms, doc.format, doc.shortTimes);
  const timing = src ? src.timing : `${stamp(cue.start)} --> ${stamp(cue.end)}${cue.settings}`;
  return label + timing;
}

export function serialize(doc: Doc): string {
  let out = doc.bom ? '\uFEFF' : '';
  const { eol, blocks } = doc;
  blocks.forEach((b, i) => {
    let s: string;
    if (b.kind === 'raw') s = b.text;
    else {
      const textRaw = b.src && b.text === b.src.text ? b.src.rawText : b.text.split('\n').join(eol);
      s = cueHead(b, doc);
      // An untouched cue may legitimately end right after its timing line.
      if (textRaw !== '') s += (b.src?.timingEol || eol) + textRaw + b.tail;
      else s += (b.src && b.src.text === '' ? b.src.timingEol : eol) + b.tail;
    }
    // Blocks that were moved, inserted or came last may lack the blank line that separates them.
    const next = blocks[i + 1];
    if (next?.kind === 'cue' && !undisturbed(b, next)) s = ensureBlankLine(s, eol);
    out += s;
  });
  return out;
}

/** Blocks that sat next to each other in the opened file keep whatever separated them. */
function undisturbed(a: Block, b: Cue): boolean {
  if (a.pos === undefined || b.pos !== a.pos + 1) return false;
  return a.kind === 'raw' || (!!a.src && (a.text === '') === (a.src.text === ''));
}

const ensureBlankLine = (s: string, eol: string) =>
  /(\r\n\r\n|\n\n|\r\r|\n\r\n)$/.test(s) ? s : /[\r\n]$/.test(s) ? s + eol : s + eol + eol;

export const cuesOf = (doc: Doc): Cue[] => doc.blocks.filter((b): b is Cue => b.kind === 'cue');

/** The caption text a payload may contain: no blank lines and no arrow, which would end the cue. */
export function safePayload(text: string, format: Format): string {
  return text
    .split(/\r\n|\n|\r/)
    .filter((l) => l.trim() !== '')
    .join('\n')
    .replace(/-->/g, format === 'vtt' ? '--&gt;' : '->');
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
