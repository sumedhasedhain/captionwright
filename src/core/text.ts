/** Caption payloads: markup tokens, visible text, measuring, and choosing line breaks. */
import { looksTimed, type Format } from './parse.ts';

export interface Token {
  kind: 'text' | 'tag';
  raw: string;
  /** What a viewer sees; empty for tags. */
  visible: string;
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': '\u00A0',
  '&lrm;': '\u200E',
  '&rlm;': '\u200F',
};
// Tags stop at the next opening character, which keeps matching linear on hostile input.
const VTT_TOKEN = /<[^<>]*>|&(?:amp|lt|gt|nbsp|lrm|rlm);/g;
// SRT has no specification. Only the tags players commonly honour count as markup.
const SRT_TOKEN = /<\/?(?:i|b|u|s)>|<font\b[^<>]*>|<\/font>|\{\\[^{}]*\}/gi;

export function tokenize(text: string, format: Format): Token[] {
  const out: Token[] = [];
  const push = (raw: string) => raw && out.push({ kind: 'text', raw, visible: raw });
  let at = 0;
  for (const m of text.matchAll(format === 'vtt' ? VTT_TOKEN : SRT_TOKEN)) {
    push(text.slice(at, m.index));
    const entity = ENTITIES[m[0]];
    out.push(
      entity
        ? { kind: 'text', raw: m[0], visible: entity }
        : { kind: 'tag', raw: m[0], visible: '' },
    );
    at = m.index + m[0].length;
  }
  push(text.slice(at));
  return out;
}

export const visibleText = (text: string, format: Format): string =>
  /[<&{]/.test(text)
    ? tokenize(text, format)
        .map((t) => t.visible)
        .join('')
    : text;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const INVISIBLE = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** Length as a reader sees it: grapheme clusters, without zero-width characters. */
export function graphemes(s: string): number {
  // Latin, Greek and Cyrillic letters, punctuation, arrows and symbols such as ♪ stand alone unless a
  // combining character follows, and none of those are in this set.
  if (
    /^[\x20-\x7E\u00A0-\u00AC\u00AE-\u02FF\u0370-\u0482\u2010-\u2027\u2030-\u205E\u2190-\u2BFF]*$/.test(
      s,
    )
  )
    return s.length;
  let n = 0;
  for (const _ of segmenter.segment(s.replace(INVISIBLE, ''))) n++;
  return n;
}

export interface Metrics {
  lines: string[];
  lengths: number[];
  /** All visible characters including spaces, excluding line breaks. */
  chars: number;
  words: number;
}

export function measure(text: string, format: Format): Metrics {
  const lines = visibleText(text, format).split('\n');
  const lengths = lines.map((l) => graphemes(l.trim()));
  return {
    lines,
    lengths,
    chars: lengths.reduce((a, b) => a + b, 0),
    words: lines.reduce((n, l) => n + (l.match(/[\p{L}\p{N}][^\s]*/gu)?.length ?? 0), 0),
  };
}

// Where English reads badly or well when broken. A small list, used only as a preference.
const KEEP_WITH_NEXT = new Set(
  'a an the my your his her its our their this that these those i you he she it we they is are was were be been am will would can could should must may might have has had do does did not no to mr mrs ms dr very'.split(
    ' ',
  ),
);
const BREAK_BEFORE = new Set(
  'and but or so because if when while although that which who where than as in on at by for from with into onto over under about after before between through during without of to'.split(
    ' ',
  ),
);

const bare = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/** Lower is better. Follows the "Line treatment" advice in Netflix's general requirements. */
function breakCost(before: string, after: string): number {
  if (/[.!?…]["'”’)]?$/.test(before)) return 0;
  if (/[,;:–—-]["'”’)]?$/.test(before)) return 2;
  if (KEEP_WITH_NEXT.has(bare(before))) return 16;
  if (BREAK_BEFORE.has(bare(after))) return 4;
  return 9;
}

interface Word {
  raw: string;
  visible: string;
  width: number;
}

/** Split on whitespace outside tags, keeping every tag attached to a neighbouring word. */
function words(text: string, format: Format): Word[] {
  const out: Word[] = [];
  let raw = '';
  let visible = '';
  let pending = false;
  const flush = () => {
    if (visible === '') return;
    out.push({ raw, visible, width: graphemes(visible) });
    raw = visible = '';
  };
  for (const t of tokenize(text, format)) {
    if (t.kind === 'tag') {
      // An opening tag after a space belongs to the next word; a closing tag to the previous one.
      if (pending && !/^<\//.test(t.raw)) {
        flush();
        pending = false;
      }
      raw += t.raw;
      continue;
    }
    if (t.visible !== t.raw) {
      if (pending) flush();
      pending = false;
      raw += t.raw;
      visible += t.visible;
      continue;
    }
    for (const part of t.raw.split(/([ \t\n]+)/)) {
      if (part === '') continue;
      if (/^[ \t\n]/.test(part)) pending = true;
      else {
        if (pending) flush();
        pending = false;
        raw += part;
        visible += part;
      }
    }
  }
  flush();
  if (raw && out.length) out.at(-1)!.raw += raw;
  return out;
}

const DIALOGUE = /^\s*(?:[-–—]|>>)\s*\S/;
const WHOLE_LINE_LABEL = /^\s*(?:\[[^\]]*\]|\([^)]*\)|[♪♫].*[♪♫])\s*$/;

const NAMED = /^\s*[[(]?\p{Lu}[\p{L}\d .'’-]{0,24}[\])]?:(?=\s|$)/u;
// Writing without spaces between words, and its punctuation.
const UNSPACED = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\p{sc=Tibetan}\u3000-\u303F\uFF00-\uFFEF]`;
const NO_SPACE_AFTER = new RegExp(String.raw`(?:${UNSPACED}|\S[-\u00AD\u2010-\u2015/])$`, 'u');
const NO_SPACE_BEFORE = new RegExp(`^${UNSPACED}`, 'u');

/**
 * Line breaks that carry meaning: a dash, >>, a voice tag or a name marks a change of speaker, a
 * bracketed line is a sound description, and a break after a hyphen or in text written without spaces
 * does not stand for a space. Such captions are never rewrapped automatically.
 */
export function hasFixedLines(text: string, format: Format): boolean {
  const lines = visibleText(text, format).split('\n');
  if (lines.length < 2) return false;
  if (format === 'vtt' && /<v[ .\t]/.test(text.slice(text.indexOf('\n')))) return true;
  return lines.some(
    (l, i) =>
      WHOLE_LINE_LABEL.test(l) ||
      (i > 0 && (DIALOGUE.test(l) || NAMED.test(l) || NO_SPACE_BEFORE.test(l.trimStart()))) ||
      (i < lines.length - 1 && NO_SPACE_AFTER.test(l.trimEnd())),
  );
}

/**
 * Break text into at most maxLines lines of at most maxChars, choosing the most readable break.
 * Returns null when it cannot fit.
 */
export function rewrap(
  text: string,
  format: Format,
  maxChars: number,
  maxLines: number,
): string | null {
  if (hasFixedLines(text, format)) return null;
  const ws = words(text, format);
  if (ws.length === 0) return null;
  const width = (from: number, to: number) => {
    let n = to - from - 1;
    for (let i = from; i < to; i++) n += ws[i]!.width;
    return n;
  };
  const line = (from: number, to: number) =>
    ws
      .slice(from, to)
      .map((w) => w.raw)
      .join(' ');
  const total = width(0, ws.length);
  if (total <= maxChars) {
    const whole = line(0, ws.length);
    return looksTimed(whole, format) ? null : whole;
  }
  if (ws.length > 400) return null;

  for (let count = 2; count <= maxLines; count++) {
    const ideal = total / count;
    // best[k][i]: cheapest way to set the first i words on k lines.
    let best: ({ cost: number; cuts: number[] } | null)[] = ws.map(() => null);
    best = [{ cost: 0, cuts: [] }, ...best];
    for (let k = 1; k <= count; k++) {
      const next: typeof best = Array(ws.length + 1).fill(null);
      for (let i = k; i <= ws.length; i++)
        for (let j = i - 1; j >= k - 1; j--) {
          const w = width(j, i);
          if (w > maxChars) break;
          const prev = best[j];
          if (!prev) continue;
          const lonely = i - j === 1 && ws.length > 2 ? 30 : 0;
          const cost =
            prev.cost +
            ((w - ideal) / 4) ** 2 +
            lonely +
            (j > 0 ? breakCost(ws[j - 1]!.visible, ws[j]!.visible) : 0);
          const cell = next[i];
          if (!cell || cost < cell.cost) next[i] = { cost, cuts: [...prev.cuts, i] };
        }
      best = next;
    }
    const done = best[ws.length];
    if (done) {
      const out = done.cuts.map((cut, n) => line(n ? done.cuts[n - 1]! : 0, cut));
      return out.some((l) => looksTimed(l, format)) ? null : out.join('\n');
    }
  }
  return null;
}

/** Best place to cut a caption in two: an offset into the raw text, at whitespace. */
export function splitPoint(text: string, format: Format): number | null {
  const ws = words(text, format);
  if (ws.length < 2) return null;
  const total = ws.reduce((n, w) => n + w.width, 0);
  let bestAt = 1;
  let bestCost = Infinity;
  let run = 0;
  for (let i = 1; i < ws.length; i++) {
    run += ws[i - 1]!.width;
    const cost =
      ((run / total - 0.5) * 20) ** 2 + 2 * breakCost(ws[i - 1]!.visible, ws[i]!.visible);
    if (cost < bestCost) [bestAt, bestCost] = [i, cost];
  }
  // Walk the raw text to the end of word bestAt - 1.
  let at = 0;
  for (let i = 0; i < bestAt; i++) {
    at += /^[ \t\n]*/.exec(text.slice(at))![0].length;
    at += rawLength(text.slice(at), ws[i]!.raw);
  }
  return at;
}

/** Length of `word` inside the source, which may hold whitespace the word join dropped. */
function rawLength(source: string, word: string): number {
  let i = 0;
  for (const ch of word) {
    while (source[i] !== ch[0] && /[ \t\n]/.test(source[i] ?? '')) i++;
    i += ch.length;
  }
  return i;
}

/**
 * Cut raw text at an offset, closing open tags before the cut and reopening them after it. When a
 * WebVTT word timestamp sits at the cut, it is taken out and returned as the third value.
 */
export function cutText(text: string, at: number, format: Format): [string, string, string?] {
  let pos = 0;
  let head = '';
  let tail = '';
  const open: string[] = [];
  let anchor = '';
  for (const t of tokenize(text, format)) {
    const from = pos;
    pos += t.raw.length;
    if (t.kind === 'tag' && from < at) {
      head += t.raw;
      if (t.raw.startsWith('{')) anchor ||= t.raw;
      else if (t.raw.startsWith('</')) open.pop();
      else if (!/^<[\d:.]+>$/.test(t.raw)) open.push(t.raw);
    } else if (pos <= at) head += t.raw;
    else if (from >= at || t.visible !== t.raw) tail += t.raw;
    else {
      head += t.raw.slice(0, at - from);
      tail += t.raw.slice(at - from);
    }
  }
  const closers = open
    .map((tag) => `</${/^<([a-z]+)/i.exec(tag)?.[1] ?? 'c'}>`)
    .reverse()
    .join('');
  if (format === 'srt') return [head.trim() + closers, anchor + open.join('') + tail.trim()];

  // The cut can leave empty tags and the timestamp on either side of it.
  let stamp: string | undefined;
  let a = head.trim() + closers;
  let b = open.join('') + tail.trim();
  for (let before = ''; before !== a + b;) {
    before = a + b;
    a = a
      .replace(/<([a-z]+)[^<>]*><\/\1>$/i, '')
      .replace(/<([\d:.]+)>((?:<\/[a-z]*>)*)$/i, (_, t: string, closing: string) => {
        stamp = t;
        return closing;
      })
      .trimEnd();
    b = b
      .replace(/^((?:<[a-z][^<>]*>)*?)<([a-z]+)[^<>]*><\/\2>/i, '$1')
      .replace(/^((?:<[a-z][^<>]*>)*)\s*<([\d:.]+)>/i, (_, opening: string, t: string) => {
        stamp = t;
        return opening;
      });
  }
  return stamp ? [a, b, stamp] : [a, b];
}
