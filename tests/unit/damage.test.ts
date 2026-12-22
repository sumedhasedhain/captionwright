/**
 * Fixing must never turn something that is not caption text into caption text, and must never report
 * success on a file it did not understand. Everything here is judged on the saved, reopened file.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  deleteCue,
  EditError,
  insertCue,
  mergeNext,
  replaceText,
  shift,
  splitCue,
  updateCue,
} from '../../src/core/edit.ts';
import { cuesOf, decode, parse, serialize, type Doc } from '../../src/core/parse.ts';
import { PROFILES } from '../../src/core/profiles.ts';
import { applyFixes, check } from '../../src/core/rules.ts';

const netflix = PROFILES[0]!;
const texts = (doc: Doc) => cuesOf(doc).map((c) => c.text);
const fixed = (source: string, name = 'x.srt', p = netflix) => {
  const out = serialize(applyFixes(parse(source, name), p).doc);
  return { out, doc: parse(out, name) };
};
const errors = (doc: Doc, p = netflix) => check(doc, p).filter((i) => i.severity === 'error');

describe('near-miss timing lines', () => {
  const file = (line: string) =>
    `1\n00:00:01,000 --> 00:00:03,000\nHello there\n\n2\n${line}\nSecond one\n\n3\n00:00:07,000 --> 00:00:09,000\nThird\n`;
  it.each([
    '00:00:04,000 -> 00:00:06,000',
    '00:00:04,000 -- > 00:00:06,000',
    '00:00:04,000 – > 00:00:06,000',
    '00:00:04,000 → 00:00:06,000',
    '00:00:04,000 ==> 00:00:06,000',
    '00:00:04,000 --&gt; 00:00:06,000',
    '00:00:04,000 - 00:00:06,000',
    '00: 00: 04, 000 -> 00: 00: 06, 000',
  ])('repairs %s', (line) => {
    expect(errors(parse(file(line))).map((i) => i.rule)).toEqual(['timestamp']);
    expect(fixed(file(line)).out).toBe(file('00:00:04,000 --> 00:00:06,000'));
  });
  it.each([
    '00:00:04,000 to 00:00:06,000',
    '00:00:O4,000 -> 00:00:06,000',
    '00:00:04,000 ->',
    '00:00:04,000',
    '00:00:04;000 --> 00:00:06;000',
    '00:99:04,000 -> 00:99:06,000',
  ])('keeps and reports %s', (line) => {
    const { out, doc } = fixed(file(line));
    expect(out).toBe(file(line));
    expect(texts(doc)).toEqual(['Hello there', 'Third']);
    expect(errors(doc).map((i) => i.rule)).toContain('bad-timing');
  });
  it('repairs them in WebVTT, but not inside a note', () => {
    const vtt = 'WEBVTT\n\nNOTE\n00:01.000 -> 00:02.000\nsecret\n\n00:01.000 -> 00:03.000\nHi\n';
    expect(fixed(vtt, 'x.vtt').out).toBe(vtt.replace('-> 00:03', '--> 00:03'));
  });
  it('leaves times that people say alone', () => {
    const say = 'The 10:00 and 11:00 trains\ngo from 5.2 -> 6.1';
    expect(texts(parse(file('00:00:04,000 --> 00:00:06,000').replace('Second one', say)))[1]).toBe(
      say,
    );
  });
  it('cannot be typed or rewrapped into existence', () => {
    const doc = parse(
      '1\n00:00:01,000 --> 00:00:06,000\nit ran from the mark 00:00:01,000\n00:00:02,000 end\n',
    );
    const { doc: again } = fixed(serialize(doc));
    expect(cuesOf(again)).toHaveLength(1);
  });
});

describe('doubled line breaks and detached numbers', () => {
  const SRT =
    '1\n00:00:01,000 --> 00:00:03,000\nHello there\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond one\nand more of it\n';
  it.each([
    ['CR CR LF', '\r\r\n', '\r\n'],
    ['LF LF', '\n\n', '\n'],
    ['CRLF CRLF', '\r\n\r\n', '\r\n'],
  ])('%s', (_, doubled, single) => {
    const source = SRT.replaceAll('\n', doubled);
    const doc = parse(source);
    expect(texts(doc)).toEqual(['Hello there', 'Second one\nand more of it']);
    expect(serialize(doc)).toBe(source);
    expect(errors(doc).map((i) => i.rule)).toContain('spacing');
    expect(fixed(source).out).toBe(SRT.replaceAll('\n', single));
  });
  it('does the same for WebVTT', () => {
    const vtt = 'WEBVTT\n\nNOTE secret\n\n00:01.000 --> 00:03.000\nHi\nyou\n';
    const { out } = fixed(vtt.replaceAll('\n', '\r\r\n'), 'x.vtt');
    expect(out).toBe(vtt.replaceAll('\n', '\r\n'));
  });
  it('keeps a number with its caption across a blank line', () => {
    const source = SRT.replace('\n2\n', '\n2\n\n');
    expect(cuesOf(parse(source)).map((c) => c.label)).toEqual(['1', '2']);
    expect(errors(parse(source)).map((i) => i.rule)).toEqual(['timestamp']);
    expect(fixed(source).out).toBe(SRT);
  });
  it('never puts a left-over number on screen', () => {
    const { doc } = fixed(SRT + '\n3\n');
    expect(texts(doc)[1]).toBe('Second one\nand more of it\n\n3');
    expect(errors(doc).map((i) => i.rule)).toEqual(['lines', 'blank-line']);
  });
});

describe('sorting', () => {
  it.each(['\n', ''])(
    'keeps a note a note when a caption moves in front of it (%j at the end)',
    (last) => {
      const { out, doc } = fixed(
        `WEBVTT\n\n00:05.000 --> 00:07.000\nSecond\n\nNOTE check this with Ann\n\n00:01.000 --> 00:03.000\nFirst${last}`,
        'x.vtt',
      );
      expect(texts(doc)).toEqual(['First', 'Second']);
      expect(out).toContain('\n\nNOTE check this with Ann\n\n');
    },
  );
  it('keeps an unreadable SRT block apart', () => {
    const { doc } = fixed(
      '1\n00:00:05,000 --> 00:00:07,000\nSecond\n\n2\n00:99:01,000 --> 00:99:02,000\nLost\n\n3\n00:00:01,000 --> 00:00:03,000\nFirst',
    );
    expect(texts(doc)).toEqual(['First', 'Second']);
    expect(errors(doc).map((i) => i.rule)).toContain('bad-timing');
  });
  it('does not interleave two files joined end to end', () => {
    const part = (word: string) =>
      [1, 4, 7, 10]
        .map(
          (s) =>
            `00:${String(s).padStart(2, '0')}.000 --> 00:${String(s + 2).padStart(2, '0')}.500\n${word} ${s}\n\n`,
        )
        .join('');
    const source = `WEBVTT\n\n${part('one')}${part('two')}`;
    const { out, doc } = fixed(source, 'x.vtt');
    expect(out).toBe(source);
    expect(errors(doc).map((i) => i.rule)).toEqual(['restart']);
    // The advice it gives works: shift from that caption on, in file order.
    const at = cuesOf(doc)[4]!;
    const moved = shift(doc, 13000, at.uid);
    expect(errors(moved)).toEqual([]);
    expect(cuesOf(moved).map((c) => c.start)).toEqual([
      1000, 4000, 7000, 10000, 14000, 17000, 20000, 23000,
    ]);
  });
});

describe('speakers', () => {
  it.each([
    ['x.vtt', '<v Anna>Yes.</v>\n<v Ben>I was thinking we could go</v>'],
    ['x.srt', 'ANNA: Are you coming with us to the big party?\nBEN: No.'],
    ['x.srt', 'Are you coming with us to the big party tonight?\nBen: No.'],
  ])('stay on their own lines (%s, %s)', (name, text) => {
    const head =
      name === 'x.vtt'
        ? 'WEBVTT\n\n00:00.000 --> 00:06.000\n'
        : '1\n00:00:00,000 --> 00:00:06,000\n';
    expect(texts(fixed(head + text + '\n', name).doc)).toEqual([text]);
  });
});

describe('time', () => {
  const srt = (...items: [string, string, string][]) =>
    items.map(([a, b, t], i) => `${i + 1}\n00:00:0${a} --> 00:00:0${b}\n${t}\n\n`).join('');
  it('does not trade a small gap for a reading-speed error', () => {
    const source = srt(['0,000', '2,000', 'x'.repeat(40)], ['2,000', '4,000', 'Next']);
    expect(errors(parse(source))).toEqual([]);
    expect(fixed(source).out).toBe(source);
  });
  it('does not trade a lonely word for a reading-speed error', () => {
    const source = srt(
      ['0,000', '2,000', 'a bc defghijklmnopqrstuvwxyz abcdefghi\nxy'],
      ['2,000', '4,000', 'Next'],
    );
    expect(errors(parse(source))).toEqual([]);
    expect(errors(fixed(source).doc)).toEqual([]);
  });
  it('leaves an overlap to a person when trimming it would break the speed limit', () => {
    const source = srt(['0,000', '2,100', 'x'.repeat(40)], ['1,900', '4,000', 'Next']);
    expect(fixed(source).out).toBe(source);
    expect(errors(parse(source)).map((i) => [i.rule, i.fixable])).toEqual([['overlap', false]]);
  });
  it('says so when a caption that was too fast gets faster', () => {
    const source = srt(['0,000', '2,100', 'x'.repeat(50)], ['1,900', '4,000', 'Next']);
    const { changes } = applyFixes(parse(source), netflix);
    expect(cuesOf(fixed(source).doc)[0]!.end).toBe(1900);
    expect(changes[0]!.faster).toBe('Now 26.3 characters per second, was 23.8; the limit is 20.');
  });
});

describe('text without spaces', () => {
  it.each(['今天天气\n很好我们\n去公园吧', 'It is self-\nexplanatory\nreally', 'สวัสดี\nครับ\nทุกคน'])(
    'gains none: %j',
    (text) => {
      const { doc } = fixed(`1\n00:00:00,000 --> 00:00:06,000\n${text}\n`);
      expect(texts(doc)).toEqual([text]);
      expect(errors(doc).map((i) => i.rule)).toEqual(['lines']);
    },
  );
});

describe('other findings', () => {
  it('accepts a line holding only a space in WebVTT', () => {
    const source = 'WEBVTT\n\n00:01.000 --> 00:03.000\n \nHello there\n';
    expect(check(parse(source), netflix)).toEqual([]);
    expect(fixed(source, 'x.vtt').out).toBe(source);
  });
  it('splits at a word timestamp when the file has one', () => {
    const doc = parse(
      'WEBVTT\n\n00:04.000 --> 00:08.000\n<c>one two three</c><00:00:06.000><c> four five six seven eight</c>\n',
    );
    const out = splitCue(doc, cuesOf(doc)[0]!.uid, netflix, '<c>one two three'.length).doc;
    expect(cuesOf(out).map((c) => [c.start, c.end, c.text])).toEqual([
      [4000, 5916, '<c>one two three</c>'],
      [6000, 8000, '<c>four five six seven eight</c>'],
    ]);
  });
  it('recognises rolling captions', () => {
    const roll = Array.from(
      { length: 6 },
      (_, i) =>
        `00:0${i}.000 --> 00:0${i}.990\nline ${i}\nline ${i + 1}\n\n00:0${i}.990 --> 00:0${i + 1}.000\nline ${i + 1}\n\n`,
    ).join('');
    const issue = check(parse('WEBVTT\n\n' + roll), netflix).find((i) => i.rule === 'rolling');
    expect(issue).toMatchObject({ severity: 'info', fixable: false });
  });
  it.each([
    ['utf-16le', 0],
    ['utf-16be', 1],
  ])('reads %s without a byte order mark', (_, odd) => {
    const text = '1\n00:00:01,000 --> 00:00:03,000\nHé\n';
    const bytes = new Uint8Array(text.length * 2);
    [...text].forEach((ch, i) => (bytes[i * 2 + odd] = ch.charCodeAt(0)));
    expect(decode(bytes)).toMatchObject({ text, notice: expect.stringContaining('UTF-16') });
  });
});

// Each caption has its own word, so fused, lost or invented captions are visible without trusting the
// parser. `secret` marks everything a viewer must never see.
const arrow = fc.constantFrom('-->', '-->', '-->', '->', '-- >', '→', '=>', ' ', 'to');
const filler = fc.constantFrom(
  '',
  ' and',
  ' and then the tide came\nin',
  '\nBen: well',
  ' ' + 'word '.repeat(20).trim(),
);
type Piece =
  | {
      kind: 'cue';
      start: number;
      length: number;
      arrow: string;
      filler: string;
      number: boolean;
      detached: boolean;
      missing: boolean;
    }
  | { kind: 'aside'; text: string };
const piece: fc.Arbitrary<Piece> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('cue' as const),
      start: fc.integer({ min: 0, max: 50000 }),
      length: fc.constantFrom(0, 10, 500, 2000, 9000),
      arrow,
      filler,
      number: fc.boolean(),
      detached: fc.boolean(),
      missing: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('aside' as const),
      text: fc.constantFrom(
        'NOTE secret',
        'NOTE\nsecret\nsecret',
        'STYLE\n::cue(.secret) {}',
        'secret',
        'NOTE\n00:00:01.000 -> 00:00:02.000 secret',
      ),
    }),
  },
);
const breaks = fc.constantFrom('\n', '\n', '\r\n', '\r', '\r\r\n', '\n\n');
const ending = fc.constantFrom('', '\n', '\n\n');
const letters = (n: number) => String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26));

/**
 * Everything in a document: each caption, and between captions the text that is not shown. Deleting a
 * caption can bring two hidden blocks together, or a STYLE block to the top, so types are not compared.
 */
const seen = (d: Doc) => {
  const out: (string | [number, number, string])[] = [''];
  for (const b of d.blocks) {
    if (b.kind === 'cue') out.push([b.start, b.end, b.text], '');
    else out[out.length - 1] += b.text.trim() && `${b.text.replace(/[\r\n]+/g, '\n').trim()}\n`;
  }
  return out;
};

/** A whole file, how many captions it was made from, and whether any had a proper arrow. */
const messy = fc
  .tuple(
    fc.array(piece, { minLength: 1, maxLength: 8 }),
    breaks,
    ending,
    fc.constantFrom('srt', 'vtt'),
    fc.boolean(),
  )
  .map(([pieces, nl, last, format, sorted]) => {
    const vtt = format === 'vtt';
    const stamp = (ms: number) =>
      new Date(ms)
        .toISOString()
        .slice(11, 23)
        .replace('.', vtt ? '.' : ',');
    const list = sorted
      ? pieces.toSorted((a, b) => (a.kind === 'cue' && b.kind === 'cue' ? a.start - b.start : 0))
      : pieces;
    let count = 0;
    let out = '';
    list.forEach((c, i) => {
      if (c.kind === 'aside') {
        // SRT has no notes; what stands between its captions is only hidden before the first one.
        if (vtt || (i === 0 && !/\d/.test(c.text))) out += `${c.text}\n\n`;
        return;
      }
      const word = `cap${letters(count++)}`;
      const label = c.number ? `${count}\n${c.detached && !vtt ? '\n' : ''}` : '';
      const next = list[i + 1];
      // The WebVTT standard makes a number without a blank line above it part of the text.
      const tight = c.missing && nl !== '\n\n' && next?.kind === 'cue' && !next.number;
      out += `${label}${stamp(c.start)} ${c.arrow} ${stamp(c.start + c.length)}\n${word}${c.filler}\n${tight ? '' : '\n'}`;
    });
    return {
      source: ((vtt ? 'WEBVTT\n\n' : '') + out.trimEnd() + last).replaceAll('\n', nl),
      name: `x.${format}`,
      count,
      proper: list.some((c) => c.kind === 'cue' && c.arrow === '-->'),
    };
  });
const numRuns = Number(process.env.FUZZ_RUNS ?? 2000);
const profiles = fc.constantFrom(...PROFILES);

/** Undefined only for a file without a single caption that can be read. */
function read({ source, name, proper }: { source: string; name: string; proper: boolean }) {
  try {
    return parse(source, name);
  } catch (e) {
    if (proper) throw e;
    return undefined;
  }
}

describe('messy files', () => {
  it('are fixed without damage, and nothing unread passes', async () => {
    await fc.assert(
      fc.property(messy, profiles, (file, p) => {
        const doc = read(file);
        if (!doc) return;
        expect(serialize(doc)).toBe(file.source);
        const result = applyFixes(doc, p);
        const saved = serialize(result.doc);
        const again = parse(saved, file.name);

        // Saving and reopening gives back exactly what was on screen, with nothing left to fix.
        expect(seen(again)).toEqual(seen(result.doc));
        expect(applyFixes(again, p).doc).toBe(again);

        const shown = texts(again);
        for (const t of shown) {
          expect(t).not.toMatch(/secret|\d/);
          expect(t.match(/cap[a-z]{2}/g) ?? []).toHaveLength(1);
        }
        for (let i = 0; i < file.count; i++)
          expect(saved.split(`cap${letters(i)}`)).toHaveLength(2);
        // A caption that is not shown must be an error, not a pass.
        if (shown.length < file.count) expect(errors(again, p)).not.toEqual([]);
        const named = (d: Doc) => errors(d, p).map((i) => `${i.rule} ${i.uid}`);
        expect(named(doc)).toEqual(expect.arrayContaining(named(result.doc)));
      }),
      { numRuns },
    );
  }, 60_000);

  const edit = fc.tuple(
    fc.constantFrom(
      'fix',
      'split',
      'merge',
      'insert',
      'delete',
      'shift',
      'replace',
      'clear',
      'type',
    ),
    fc.nat(),
    fc.constantFrom('', 'x', 'a --> b', '00:00:01,000 -> 00:00:02,000\n\n7', 'two\nlines'),
  );
  it('survive any run of edits, a save and a reopening', async () => {
    await fc.assert(
      fc.property(
        messy,
        profiles,
        fc.array(edit, { minLength: 1, maxLength: 6 }),
        (file, p, edits) => {
          let doc = read(file);
          if (!doc) return;
          for (const [kind, n, text] of edits) {
            const cues = cuesOf(doc);
            if (cues.length === 0) break;
            const { uid } = cues[n % cues.length]!;
            try {
              if (kind === 'fix') doc = applyFixes(doc, p, uid).doc;
              else if (kind === 'split') doc = splitCue(doc, uid, p).doc;
              else if (kind === 'merge') doc = mergeNext(doc, uid, p);
              else if (kind === 'insert') doc = insertCue(doc, n % 60000).doc;
              else if (kind === 'delete') doc = deleteCue(doc, uid);
              else if (kind === 'shift') doc = shift(doc, n % 5000, uid);
              else if (kind === 'replace') doc = replaceText(doc, 'and', text).doc;
              else doc = updateCue(doc, uid, { text: kind === 'clear' ? '' : text });
            } catch (e) {
              if (!(e instanceof EditError)) throw e;
            }
          }
          if (cuesOf(doc).length === 0) return;
          expect(seen(parse(serialize(doc), file.name))).toEqual(seen(doc));
        },
      ),
      { numRuns },
    );
  }, 60_000);
});
