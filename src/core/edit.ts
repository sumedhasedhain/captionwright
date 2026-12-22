/** Editing operations. Each returns a new document; none of them mutates. */
import {
  cuesOf,
  editCue,
  newUid,
  parseClock,
  safePayload,
  type Block,
  type Cue,
  type Doc,
  type Format,
} from './parse.ts';
import type { Profile } from './profiles.ts';
import { firstNumber, renumber } from './rules.ts';
import { cutText, graphemes, rewrap, splitPoint, tokenize, visibleText } from './text.ts';

export class EditError extends Error {}

export const MAX_MS = 100 * 3600000 - 1;

/** Replace one cue with zero or more blocks. SRT numbering is kept consecutive. */
function splice(doc: Doc, uid: number, make: (cue: Cue) => Block[]): Doc {
  return renumber(
    {
      ...doc,
      blocks: doc.blocks.flatMap((b) => (b.kind === 'cue' && b.uid === uid ? make(b) : [b])),
    },
    firstNumber(doc),
  );
}

function find(doc: Doc, uid: number): Cue {
  const cue = cuesOf(doc).find((c) => c.uid === uid);
  if (!cue) throw new EditError('That caption no longer exists.');
  return cue;
}

export function updateCue(
  doc: Doc,
  uid: number,
  patch: Partial<Pick<Cue, 'start' | 'end' | 'text'>>,
): Doc {
  const clean = { ...patch };
  if (clean.text !== undefined) clean.text = safePayload(clean.text, doc.format);
  if (clean.start !== undefined) clean.start = clamp(clean.start);
  if (clean.end !== undefined) clean.end = clamp(clean.end);
  return {
    ...doc,
    blocks: doc.blocks.map((b) => (b.kind === 'cue' && b.uid === uid ? editCue(b, clean) : b)),
  };
}

const clamp = (ms: number) => Math.min(MAX_MS, Math.max(0, Math.round(ms)));

export const deleteCue = (doc: Doc, uid: number): Doc => splice(doc, uid, () => []);

const blankCue = (doc: Doc, start: number, end: number, text: string): Cue => ({
  kind: 'cue',
  uid: newUid(),
  label: doc.format === 'srt' ? '' : null,
  start: clamp(start),
  end: clamp(end),
  settings: '',
  text,
  tail: doc.eol + doc.eol,
});

/** Add an empty caption at a time, in time order. */
export function insertCue(doc: Doc, at: number): { doc: Doc; uid: number } {
  const cue = blankCue(doc, at, at + 2000, '');
  const cues = cuesOf(doc);
  const next = cues.find((c) => c.start > cue.start);
  if (next && next.start < cue.end && next.start - cue.start >= 500) {
    const shorter = { ...cue, end: next.start };
    return { doc: place(doc, shorter, next), uid: cue.uid };
  }
  return { doc: place(doc, cue, next), uid: cue.uid };
}

function place(doc: Doc, cue: Cue, before: Cue | undefined): Doc {
  if (before) return splice(doc, before.uid, (b) => [cue, b]);
  return renumber({ ...doc, blocks: [...doc.blocks, cue] }, firstNumber(doc));
}

/**
 * Split a caption in two. The second starts at the word timestamp at the cut, if there is one;
 * otherwise the time is estimated from the share of text on each side.
 */
export function splitCue(
  doc: Doc,
  uid: number,
  profile: Profile,
  offset?: number,
): { doc: Doc; uid: number; exact: boolean } {
  const cue = find(doc, uid);
  const { format } = doc;
  const at = offset ?? splitPoint(cue.text, format);
  const [a, b, spoken] = at === null ? ['', ''] : cutText(cue.text, at, format);
  const [na, nb] = [a, b].map((t) => graphemes(visibleText(t, format).replace(/\n/g, '')));
  if (!na || !nb) throw new EditError('There must be text on both sides of the split.');
  const gap = Math.ceil((profile.minGapFrames * 1000) / profile.fps);
  const room = cue.end - cue.start - gap;
  if (room < 200) throw new EditError('This caption is too short to split.');
  const known = spoken ? (parseClock(spoken) ?? 0) - gap : 0;
  const cut =
    known > cue.start && known + gap < cue.end
      ? known
      : cue.start + Math.round((room * na) / (na + nb));
  const wrap = (t: string) => rewrap(t, format, profile.maxLineChars ?? 42, profile.maxLines) ?? t;
  const second: Cue = {
    ...blankCue(doc, cut + gap, cue.end, safePayload(wrap(b), format)),
    settings: cue.settings,
    tail: cue.tail || doc.eol + doc.eol,
  };
  const first = editCue(cue, { end: cut, text: safePayload(wrap(a), format) });
  return { doc: splice(doc, uid, () => [first, second]), uid: second.uid, exact: cut === known };
}

/** Join a caption with the one after it in the file. */
export function mergeNext(doc: Doc, uid: number, profile: Profile): Doc {
  const cues = cuesOf(doc);
  const i = cues.findIndex((c) => c.uid === uid);
  const cue = find(doc, uid);
  const next = cues[i + 1];
  if (!next) throw new EditError('There is no caption after this one to merge with.');
  const joined = [cue.text, next.text].filter(Boolean).join('\n');
  const text = rewrap(joined, doc.format, profile.maxLineChars ?? 42, profile.maxLines) ?? joined;
  const merged = editCue(cue, {
    start: Math.min(cue.start, next.start),
    end: Math.max(cue.end, next.end),
    text: safePayload(text, doc.format),
  });
  return splice(
    { ...doc, blocks: doc.blocks.map((b) => (b === cue ? merged : b)) },
    next.uid,
    () => [],
  );
}

/** Move every time, including WebVTT timestamps inside the text, through one function. */
function retime(doc: Doc, map: (ms: number) => number, from = 0): Doc {
  const cues = cuesOf(doc).slice(from);
  if (cues.length === 0) return doc;
  let lowest = Infinity;
  let highest = -Infinity;
  for (const c of cues) {
    lowest = Math.min(lowest, map(c.start), map(c.end));
    highest = Math.max(highest, map(c.start), map(c.end));
  }
  if (lowest < 0)
    throw new EditError(
      `That would put a caption ${(-lowest / 1000).toFixed(3)} s before the start of the video. Use a smaller amount.`,
    );
  if (highest > MAX_MS) throw new EditError('That would put a caption past 99:59:59.');
  const moved = new Set(cues);
  const inner = (text: string) =>
    doc.format === 'vtt'
      ? text.replace(/<(?:(\d{2,}):)?(\d{2}):(\d{2})\.(\d{3})>/g, (_, h, m, s, f) => {
          const ms = map(+(h ?? 0) * 3600000 + +m * 60000 + +s * 1000 + +f);
          return `<${stamp(ms)}>`;
        })
      : text;
  return {
    ...doc,
    blocks: doc.blocks.map((b) =>
      b.kind === 'cue' && moved.has(b)
        ? editCue(b, {
            start: Math.round(map(b.start)),
            end: Math.round(map(b.end)),
            text: inner(b.text),
          })
        : b,
    ),
  };
}

function stamp(ms: number): string {
  const n = Math.max(0, Math.round(ms));
  const p = (v: number, w = 2) => String(v).padStart(w, '0');
  return `${p(Math.floor(n / 3600000))}:${p(Math.floor(n / 60000) % 60)}:${p(Math.floor(n / 1000) % 60)}.${p(n % 1000, 3)}`;
}

/** Shift all captions, or the one with `uid` and those below it in the file. */
export function shift(doc: Doc, by: number, uid?: number): Doc {
  const from = uid === undefined ? 0 : cuesOf(doc).indexOf(find(doc, uid));
  return by === 0 ? doc : retime(doc, (ms) => ms + by, from);
}

/** Stretch linearly so that time a1 lands on a2 and b1 lands on b2. */
export function correctDrift(doc: Doc, a1: number, a2: number, b1: number, b2: number): Doc {
  if (b1 <= a1 || b2 <= a2)
    throw new EditError('The second point must come after the first, both now and corrected.');
  const rate = (b2 - a2) / (b1 - a1);
  if (rate < 0.5 || rate > 2)
    throw new EditError(
      `Those points change the speed by a factor of ${rate.toFixed(2)}. Check the times; drift is normally under 5%.`,
    );
  return rate === 1 && a1 === a2 ? doc : retime(doc, (ms) => a2 + (ms - a1) * rate);
}

export interface FindOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
}

function pattern(query: string, o: FindOptions): RegExp | null {
  const q = query.trim();
  if (!q) return null;
  const body = q
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    // A phrase still matches where a line break falls inside it.
    .join('(\\s+)');
  const word = o.wholeWord ? ['(?<![\\p{L}\\p{N}_])', '(?![\\p{L}\\p{N}_])'] : ['', ''];
  return new RegExp(word[0] + body + word[1], o.matchCase ? 'gu' : 'giu');
}

export function findCues(doc: Doc, query: string, o: FindOptions = {}): Set<number> {
  const re = pattern(query, o);
  const hits = new Set<number>();
  if (re)
    for (const c of cuesOf(doc))
      if (runs(c.text, doc.format).some((r) => !r.tag && r.visible.search(re) >= 0))
        hits.add(c.uid);
  return hits;
}

/** Replace in caption text only: tags are never matched or altered. */
export function replaceText(
  doc: Doc,
  query: string,
  replacement: string,
  o: FindOptions = {},
  uid?: number,
): { doc: Doc; count: number } {
  const re = pattern(query, o);
  if (!re) return { doc, count: 0 };
  let count = 0;
  const blocks = doc.blocks.map((b) => {
    if (b.kind !== 'cue' || (uid !== undefined && b.uid !== uid)) return b;
    const text = runs(b.text, doc.format)
      .map((run) =>
        run.tag
          ? run.raw
          : run.visible.search(re) < 0
            ? run.raw
            : escape(
                run.visible.replace(re, (...args) => {
                  count++;
                  const spaces = (args.slice(1) as unknown[]).filter(
                    (a): a is string => typeof a === 'string' && /^\s+$/.test(a),
                  );
                  // Keep the original line breaks where the replacement has as many words.
                  return replacement.replace(/\s+/g, (s) => spaces.shift() ?? s);
                }),
                doc.format,
              ),
      )
      .join('');
    return text === b.text ? b : editCue(b, { text: safePayload(text, doc.format) });
  });
  return { doc: count ? { ...doc, blocks } : doc, count };
}

/** Neighbouring text tokens (entities included) joined, so a match can span an &amp;. */
function runs(text: string, format: Format) {
  const out: { tag: boolean; raw: string; visible: string }[] = [];
  for (const t of tokenize(text, format)) {
    const last = out.at(-1);
    if (t.kind === 'text' && last && !last.tag) {
      last.raw += t.raw;
      last.visible += t.visible;
    } else out.push({ tag: t.kind === 'tag', raw: t.raw, visible: t.visible });
  }
  return out;
}

function escape(text: string, format: Format): string {
  if (format === 'srt') return text;
  const named: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '\u00A0': '&nbsp;',
    '\u200E': '&lrm;',
    '\u200F': '&rlm;',
  };
  return text.replace(/[&<>\u00A0\u200E\u200F]/g, (c) => named[c]!);
}
