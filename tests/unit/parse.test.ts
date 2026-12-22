import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CaptionFileError,
  cuesOf,
  decode,
  formatTime,
  parse,
  parseClock,
  safePayload,
  serialize,
} from '../../src/core/parse.ts';
import { updateCue } from '../../src/core/edit.ts';

const SRT = '1\n00:00:01,000 --> 00:00:03,000\nHello\n\n2\n00:00:04,000 --> 00:00:05,500\nWorld\n';
const VTT = `WEBVTT - Lecture 3
Kind: captions

STYLE
::cue(.loud) { color: yellow }

REGION
id:left
width:40%

NOTE reviewed by nobody yet

intro
00:01.000 --> 00:03.000 line:0 position:20% align:start
<v Ana>Hello &amp; <i>welcome</i>

NOTE
a longer
note

00:04.000 --> 00:05.500
World
`;

describe('reading', () => {
  it('reads SRT cues', () => {
    expect(
      cuesOf(parse(SRT)).map(({ label, start, end, text }) => [label, start, end, text]),
    ).toEqual([
      ['1', 1000, 3000, 'Hello'],
      ['2', 4000, 5500, 'World'],
    ]);
  });

  it('reads WebVTT and classifies everything that is not a cue', () => {
    const doc = parse(VTT);
    expect(doc.blocks.map((b) => (b.kind === 'cue' ? 'cue' : b.type))).toEqual([
      'header',
      'style',
      'region',
      'note',
      'cue',
      'note',
      'cue',
    ]);
    const [a] = cuesOf(doc);
    expect(a).toMatchObject({
      label: 'intro',
      settings: ' line:0 position:20% align:start',
      text: '<v Ana>Hello &amp; <i>welcome</i>',
    });
  });

  it('starts a new WebVTT cue at a timing line even without a blank line, as the standard does', () => {
    const doc = parse('WEBVTT\n00:01.000 --> 00:02.000\none\n00:03.000 --> 00:04.000\ntwo\n');
    expect(cuesOf(doc).map((c) => c.text)).toEqual(['one', 'two']);
  });

  it('keeps text after a blank line inside an SRT caption', () => {
    const doc = parse(
      '1\n00:00:01,000 --> 00:00:02,000\nfirst\n\nsecond\n\n2\n00:00:03,000 --> 00:00:04,000\nx\n',
    );
    expect(cuesOf(doc)[0]!.text).toBe('first\n\nsecond');
  });

  it('separates SRT cues that have no blank line between them', () => {
    const doc = parse('1\n00:00:01,000 --> 00:00:02,000\na\n2\n00:00:03,000 --> 00:00:04,000\nb');
    expect(cuesOf(doc).map((c) => c.text)).toEqual(['a', 'b']);
  });

  it.each([
    ['00:00:01.500 --> 00:00:02.000', 1500, true],
    ['0:00:01,500 --> 0:00:02,000', 1500, true],
    ['00:00:01,5 --> 00:00:02,000', 1500, true],
    ['00:00:01,500-->00:00:02,000', 1500, true],
    ['00:00:01,500 --> 00:00:02,000 X1:10 X2:20', 1500, false],
  ])('reads "%s", flagging what is not standard', (line, start, malformed) => {
    const [cue] = cuesOf(parse(`1\n${line}\nHi\n`));
    expect(cue!.start).toBe(start);
    expect(Boolean(cue!.malformed)).toBe(malformed);
  });

  it('keeps an unreadable timing line as its own block', () => {
    const source = `${SRT}\n3\n00:99:01,000 --> 00:99:03,000\nLost?\n\n4\n00:00:08,000 --> 00:00:09,000\nEnd\n`;
    const doc = parse(source);
    expect(cuesOf(doc).map((c) => c.text)).toEqual(['Hello', 'World', 'End']);
    expect(doc.blocks.find((b) => b.kind === 'raw')).toMatchObject({ type: 'bad-timing', line: 9 });
    expect(serialize(doc)).toBe(source);
  });

  it('does not mistake an arrow in speech for a timing line', () => {
    const doc = parse('1\n00:00:01,000 --> 00:00:02,000\ngo 5 --> 6\nok\n');
    expect(cuesOf(doc)[0]!.text).toBe('go 5 --> 6\nok');
  });

  it('refuses a file with no captions, and accepts an empty WebVTT file', () => {
    expect(() => parse('just some prose')).toThrow(CaptionFileError);
    expect(() => parse('')).toThrow(CaptionFileError);
    expect(cuesOf(parse('WEBVTT\n'))).toEqual([]);
  });
});

describe('decoding', () => {
  const bytes = (...n: number[]) => new Uint8Array(n);
  it('keeps a UTF-8 byte order mark', () => {
    const doc = parse(decode(new TextEncoder().encode('\uFEFF' + SRT)).text);
    expect(doc.bom).toBe(true);
    expect(serialize(doc)).toBe('\uFEFF' + SRT);
  });
  it('falls back to Windows-1252 with a notice', () => {
    expect(decode(bytes(0x63, 0x61, 0x66, 0xe9))).toMatchObject({ text: 'café' });
    expect(decode(bytes(0x63, 0xe9)).notice).toMatch(/Windows-1252/);
  });
  it('reads UTF-16', () => {
    expect(decode(bytes(0xff, 0xfe, 0x48, 0, 0x69, 0)).text).toBe('\uFEFFHi');
  });
  it('rejects binary and oversized files', () => {
    expect(() => decode(bytes(0, 0xff, 0x80))).toThrow(/binary/);
    expect(() => decode(new Uint8Array(10 * 1024 * 1024 + 1))).toThrow(/10 MB/);
  });
});

describe('writing', () => {
  it('changes only the edited cue', () => {
    for (const source of [SRT, VTT, VTT.replaceAll('\n', '\r\n')]) {
      const doc = parse(source);
      const uid = cuesOf(doc)[1]!.uid;
      expect(serialize(updateCue(doc, uid, { text: 'Everyone' }))).toBe(
        source.replace('World', 'Everyone'),
      );
    }
  });
  it('keeps settings, label and short timestamps when a cue is retimed', () => {
    const doc = parse(VTT);
    const out = serialize(updateCue(doc, cuesOf(doc)[0]!.uid, { end: 3250 }));
    expect(out).toBe(VTT.replace('--> 00:03.000', '--> 00:03.250'));
  });
  it('never lets edited text break the file', () => {
    expect(safePayload('a\n\n \n00:01.000 --> 00:02.000\n', 'vtt')).toBe(
      'a\n00:01.000 --&gt; 00:02.000',
    );
    const doc = parse(SRT);
    const evil = 'x\n\n9\n00:00:09,000 --> 00:00:10,000\ninjected';
    const out = parse(serialize(updateCue(doc, cuesOf(doc)[0]!.uid, { text: evil })));
    expect(cuesOf(out)).toHaveLength(2);
  });
  it('reads clock times as people type them', () => {
    expect(['12.5', '1:02.250', '0:01:02,250', '90', 'soon', '1:75'].map(parseClock)).toEqual([
      12500,
      62250,
      62250,
      90000,
      null,
      null,
    ]);
    expect(formatTime(3723004, 'srt')).toBe('01:02:03,004');
    expect(formatTime(62250, 'vtt', true)).toBe('01:02.250');
  });
});

// Files assembled from fragments that are awkward on purpose.
const fragment = fc.oneof(
  fc.constantFrom(
    'WEBVTT',
    'NOTE',
    'NOTE x',
    'STYLE',
    'REGION',
    '1',
    '2',
    ' 3 ',
    '',
    ' ',
    '\t',
    '-->',
    '\uFEFF',
    '\0',
    '00:00:01,000 --> 00:00:02,000',
    '00:01.000 --> 00:02.000 line:0',
    '00:00:01.0 --> 9:00:02',
    '00:00:03,000-->00:00:02,000',
    '99:99:99,999 --> 00:00:01,000',
    '<v Bob>hi',
    '{\\an8}<i>up</i>',
    'a & b',
    '日本語 👩‍👩‍👧',
  ),
  fc.string({ maxLength: 12 }),
);
const eol = fc.constantFrom('\n', '\r\n', '\r');
const file = fc
  .tuple(
    fc.constantFrom('', '\uFEFF', 'WEBVTT\n\n', '\uFEFFWEBVTT\r\n'),
    fc.array(fc.tuple(fragment, eol), { maxLength: 40 }),
  )
  .map(([head, parts]) => head + parts.flat().join(''));

const time = fc.integer({ min: 0, max: 359_999_999 });
const payload = fc
  .array(fc.string({ minLength: 1, maxLength: 20, unit: 'grapheme' }), {
    minLength: 1,
    maxLength: 3,
  })
  .map((l) => l.join('\n'));

describe('round trips (properties)', () => {
  it('writes any file it can open back byte for byte', async () => {
    let opened = 0;
    await fc.assert(
      fc.property(file, fc.constantFrom('a.srt', 'a.vtt'), (source, name) => {
        let doc;
        try {
          doc = parse(source, name);
        } catch (e) {
          expect(e).toBeInstanceOf(CaptionFileError);
          return;
        }
        opened++;
        expect(serialize(doc)).toBe(source);
      }),
      { numRuns: 3000 },
    );
    expect(opened).toBeGreaterThan(1000);
  });

  it.each(['srt', 'vtt'] as const)(
    'keeps times and text of every edited cue: %s',
    async (format) => {
      await fc.assert(
        fc.property(
          fc.array(fc.tuple(time, time, payload), { minLength: 1, maxLength: 12 }),
          eol,
          (items, nl) => {
            const seed =
              (format === 'vtt' ? `WEBVTT${nl}${nl}` : '') +
              items
                .map(
                  (_, i) =>
                    `${i + 1}${nl}${formatTime(i, format)} --> ${formatTime(i + 1, format)}${nl}x${nl}${nl}`,
                )
                .join('');
            let doc = parse(seed);
            const uids = cuesOf(doc).map((c) => c.uid);
            items.forEach(
              ([start, end, text], i) => (doc = updateCue(doc, uids[i]!, { start, end, text })),
            );
            const seen = (d: typeof doc) => cuesOf(d).map((c) => [c.label, c.start, c.end, c.text]);
            expect(seen(parse(serialize(doc)))).toEqual(seen(doc));
          },
        ),
        { numRuns: 500 },
      );
    },
  );
});
