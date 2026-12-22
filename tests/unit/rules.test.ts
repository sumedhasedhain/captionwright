import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cuesOf, formatTime, parse, serialize, type Doc } from '../../src/core/parse.ts';
import { PROFILES, withLimit, type Profile } from '../../src/core/profiles.ts';
import {
  applyFixes,
  check,
  cps,
  cueMetrics,
  timeParts,
  wpm,
  type RuleId,
} from '../../src/core/rules.ts';
import { cutText, graphemes, rewrap, splitPoint, visibleText } from '../../src/core/text.ts';

const profile = (id: string) => PROFILES.find((p) => p.id === id)!;
const netflix = profile('netflix');
const bbc = profile('bbc');
const dcmp = profile('dcmp-lower');

type Item = [start: number, end: number, text: string];
const srt = (...items: Item[]) =>
  parse(
    items
      .map(
        ([s, e, t], i) => `${i + 1}\n${formatTime(s, 'srt')} --> ${formatTime(e, 'srt')}\n${t}\n\n`,
      )
      .join(''),
  );
const rules = (doc: Doc, p: Profile = netflix) => check(doc, p).map((i) => i.rule);
const times = (doc: Doc) => cuesOf(doc).map((c) => [c.start, c.end]);

describe('published limits', () => {
  it('measures reading speed with spaces and without markup or line breaks', () => {
    const doc = srt([0, 1000, '<i>abcd efghi</i>\nabcde fghi']);
    const cue = cuesOf(doc)[0]!;
    expect(cps(cue, 'srt')).toBe(20);
    expect(wpm(cue, 'srt')).toBe(240);
    expect(rules(doc)).not.toContain('speed');
    expect(rules(doc, profile('netflix-children'))).toContain('speed');
  });

  // [preset, value just inside, value just outside]
  it.each<[string, RuleId, Item, Item]>([
    ['netflix', 'speed', [0, 2000, 'x'.repeat(40)], [0, 1999, 'x'.repeat(40)]],
    ['netflix', 'min-duration', [0, 833, 'Hi'], [0, 832, 'Hi']],
    ['netflix', 'max-duration', [0, 7000, 'Hi'], [0, 7001, 'Hi']],
    ['netflix', 'line-length', [0, 5000, 'x'.repeat(42)], [0, 5000, 'x'.repeat(43)]],
    ['netflix', 'lines', [0, 5000, 'aaa bbb\nccc ddd'], [0, 5000, 'aaa\nbbb\nccc']],
    ['netflix-children', 'speed', [0, 2000, 'x'.repeat(34)], [0, 1999, 'x'.repeat(34)]],
    ['bbc', 'lines', [0, 5000, 'aaa bbb\nccc ddd'], [0, 5000, 'aaa\nbbb\nccc']],
    ['dcmp-upper', 'lines', [0, 5000, 'aaa bbb\nccc ddd'], [0, 5000, 'aaa\nbbb\nccc']],
    ['bbc', 'speed', [0, 1000, 'one two three'], [0, 999, 'one two three']],
    ['bbc', 'line-length', [0, 5000, 'x'.repeat(37)], [0, 5000, 'x'.repeat(38)]],
    ['dcmp-lower', 'speed', [0, 6000, 'w '.repeat(13)], [0, 5999, 'w '.repeat(13)]],
    ['dcmp-middle', 'speed', [0, 6000, 'w '.repeat(14)], [0, 5999, 'w '.repeat(14)]],
    ['dcmp-upper', 'speed', [0, 6000, 'w '.repeat(16)], [0, 5999, 'w '.repeat(16)]],
    ['dcmp-lower', 'min-duration', [0, 1333, 'Hi'], [0, 1332, 'Hi']],
    ['dcmp-lower', 'max-duration', [0, 6000, 'Hi'], [0, 6001, 'Hi']],
  ])('%s: %s sits exactly on the limit', (id, rule, inside, outside) => {
    expect(rules(srt(inside), profile(id))).not.toContain(rule);
    expect(rules(srt(outside), profile(id))).toContain(rule);
  });

  it('wants two frames between captions at 24 fps, and small gaps closed', () => {
    const at = (gap: number) => rules(srt([0, 2000, 'One'], [2000 + gap, 5000, 'Two']));
    expect(at(82)).toContain('gap');
    expect(at(83)).toEqual([]);
    expect(at(84)).toEqual([]);
    expect(at(85)).toContain('close-gap');
    expect(at(499)).toContain('close-gap');
    expect(at(500)).toEqual([]);
  });

  it('reports wording that is advice as a warning', () => {
    const doc = srt([0, 500, 'one two three four']);
    expect(check(doc, bbc).find((i) => i.rule === 'speed')!.severity).toBe('warning');
    expect(check(doc, dcmp).find((i) => i.rule === 'speed')!.severity).toBe('error');
  });

  it('lets a caption with its own position share the screen', () => {
    const doc = parse(
      'WEBVTT\n\n00:01.000 --> 00:04.000 line:0\nTop\n\n00:02.000 --> 00:05.000\nBottom\n',
    );
    const overlap = check(doc, netflix).find((i) => i.rule === 'overlap')!;
    expect(overlap).toMatchObject({ severity: 'info', fixable: false });
    expect(times(applyFixes(doc, netflix).doc)).toEqual(times(doc));
  });

  it('validates overrides', () => {
    expect(withLimit(netflix, 'maxCps', '15').maxCps).toBe(15);
    expect(withLimit(netflix, 'maxLineChars', 'off').maxLineChars).toBeNull();
    expect(() => withLimit(netflix, 'maxCps', 'fast')).toThrow(/number from 1 to 100/);
    expect(() => withLimit(netflix, 'maxLines', 1.5)).toThrow(/whole/);
    expect(() => withLimit(netflix, 'maxLines', 'off')).toThrow(/cannot/);
    expect(() => withLimit(netflix, 'minDuration', 9000)).toThrow(/longer/);
    expect(() => withLimit(netflix, 'constructor', 1)).toThrow(/Unknown/);
  });
});

describe('file problems and hints', () => {
  it('reports them', () => {
    const doc = parse(
      'intro\n1\n00:00:01,000 --> 00:00:03,000\nHi\n\n3\n00:00:20,000 --> 00:00:22,000\nThere\n',
    );
    expect(rules(doc)).toEqual(['stray', 'numbering', 'silence']);
    expect(rules(parse('00:01.000 --> 00:03.000\nHi\n', 'x.vtt'))).toEqual(['signature']);
  });
  it('hints at missing speakers and sounds only in longer files, and stops when they exist', () => {
    const many = (n: number, first = 'Hello') =>
      srt(
        ...Array.from({ length: n }, (_, i): Item => [
          i * 3000,
          i * 3000 + 2000,
          i ? 'Hello there' : first,
        ]),
      );
    expect(rules(many(19))).toEqual([]);
    expect(rules(many(20))).toEqual(['no-speakers', 'no-sounds']);
    expect(rules(many(20, 'ANA: Hello [applause]'))).toEqual([]);
  });
});

describe('line breaking', () => {
  it('prefers a break at punctuation, then before a conjunction', () => {
    expect(
      rewrap('We measured it twice yesterday. Then the tide went out again', 'srt', 42, 2),
    ).toBe('We measured it twice yesterday.\nThen the tide went out again');
    expect(
      rewrap('The water rises on the near side and it also rises on the far', 'srt', 42, 2),
    ).toBe('The water rises on the near side\nand it also rises on the far');
  });
  it('keeps markup with its words', () => {
    const out = rewrap(
      'This is <i>quite a long</i> caption with <b>some markup</b> in it',
      'srt',
      30,
      2,
    )!;
    expect(out.replace('\n', ' ')).toBe(
      'This is <i>quite a long</i> caption with <b>some markup</b> in it',
    );
    expect(out.split('\n').every((l) => visibleText(l, 'srt').length <= 30)).toBe(true);
  });
  it('gives up when the text cannot fit, and leaves speaker changes and sound lines alone', () => {
    expect(rewrap('x'.repeat(50), 'srt', 42, 2)).toBeNull();
    expect(rewrap('word '.repeat(30), 'srt', 42, 2)).toBeNull();
    expect(rewrap('- Are you coming?\n- No.', 'srt', 10, 2)).toBeNull();
    expect(rewrap('[door slams]\nHello', 'srt', 42, 2)).toBeNull();
  });
  it('counts what readers see', () => {
    expect(graphemes('👩‍👩‍👧é')).toBe(2);
    expect(visibleText('<c.x>a</c>&lt;3', 'vtt')).toBe('a<3');
    expect(visibleText('<3 {\\an8}<b>x</b><script>', 'srt')).toBe('<3 x<script>');
  });
  it('cuts text without breaking tags', () => {
    const text = '<i>one two</i> three';
    expect(cutText(text, 6, 'srt')).toEqual(['<i>one</i>', '<i>two</i> three']);
    expect(cutText('{\\an8}one two', 9, 'srt')).toEqual(['{\\an8}one', '{\\an8}two']);
    expect(cutText('<v Ana>one two', 10, 'vtt')).toEqual(['<v Ana>one</v>', '<v Ana>two']);
    const raw = 'First sentence here.  Second <b>one</b> follows';
    expect(raw.slice(0, splitPoint(raw, 'srt')!)).toBe('First sentence here.');
  });
});

describe('fixes', () => {
  it('trims overlaps from the out time and never moves an in time', () => {
    const { doc, changes } = applyFixes(srt([0, 3000, 'One'], [2500, 4000, 'Two']), netflix);
    expect(times(doc)).toEqual([
      [0, 2416],
      [2500, 4000],
    ]);
    expect(changes).toMatchObject([
      { rules: ['overlap'], before: { end: 3000 }, after: { end: 2416 } },
    ]);
  });
  it('leaves an overlap for a person when trimming would make the caption too short', () => {
    const doc = srt([0, 3000, 'One'], [500, 4000, 'Two']);
    expect(check(doc, netflix)[0]).toMatchObject({ rule: 'overlap', fixable: false });
    expect(applyFixes(doc, netflix).changes).toEqual([]);
  });
  it('gives fast captions more time, up to the next caption', () => {
    const text = 'x'.repeat(40);
    expect(times(applyFixes(srt([0, 1000, text]), netflix).doc)).toEqual([[0, 2000]]);
    expect(times(applyFixes(srt([0, 1000, text], [1500, 3000, 'Next']), netflix).doc)[0]).toEqual([
      0, 1416,
    ]);
  });
  it('repairs structure: order, numbers, header, timestamps, blank lines', () => {
    const doc = parse(
      '7\n00:00:05.000 --> 00:00:07.000\nB\n\nb\n\n7\n00:00:01,000 --> 00:00:03,000\nA\n',
    );
    const fixed = applyFixes(doc, netflix);
    expect(serialize(fixed.doc)).toBe(
      '1\n00:00:01,000 --> 00:00:03,000\nA\n\n2\n00:00:05,000 --> 00:00:07,000\nB b\n\n'.replace(
        'B b',
        'B\nb',
      ),
    );
    expect(fixed.notes).toHaveLength(2);
    const vtt = applyFixes(parse('00:01,000 --> 00:03,000\nHi\n', 'x.vtt'), netflix).doc;
    expect(serialize(vtt)).toBe('WEBVTT\n\n00:01.000 --> 00:03.000\nHi\n');
  });
  it('returns the same document when nothing needs fixing', () => {
    const doc = srt([0, 2000, 'Fine']);
    expect(applyFixes(doc, netflix).doc).toBe(doc);
  });

  const word = fc.constantFrom(
    'a',
    'the',
    'tide',
    'and',
    'because',
    'gravity,',
    'water.',
    'extraordinarily',
    '<i>x</i>',
    '-',
    '>>',
    '[bang]',
    '日本語',
    'x'.repeat(45),
    '\n',
    '\n\n',
    '&amp;',
    '<',
    '{\\an8}',
  );
  const cue = fc.tuple(
    fc.integer({ min: 0, max: 60000 }),
    fc.integer({ min: -300, max: 9000 }),
    fc.array(word, { minLength: 1, maxLength: 25 }).map((w) => w.join(' ')),
    fc.constantFrom('', '', '', ' line:0', ' align:start'),
  );
  const anyDoc = fc
    .tuple(
      fc.array(cue, { minLength: 1, maxLength: 15 }),
      fc.boolean(),
      fc.constantFrom('srt', 'vtt'),
      fc.boolean(),
    )
    .map(([items, sorted, format, odd]) => {
      const f = format as 'srt' | 'vtt';
      const list = sorted ? items.toSorted((a, b) => a[0] - b[0]) : items;
      return parse(
        (f === 'vtt' ? 'WEBVTT\n\n' : '') +
          list
            .map(([s, d, t, set]) => {
              const stamp = (ms: number) =>
                formatTime(Math.max(0, ms), odd ? (f === 'srt' ? 'vtt' : 'srt') : f);
              return `${stamp(s)} --> ${stamp(s + d)}${f === 'vtt' ? set : ''}\n${t}\n\n`;
            })
            .join(''),
        `x.${f}`,
      );
    });
  const anyProfile = fc.constantFrom(
    ...PROFILES,
    withLimit(withLimit(netflix, 'maxLineChars', 12), 'maxLines', 3),
    withLimit(withLimit(netflix, 'minDuration', 'off'), 'maxDuration', 'off'),
  );
  const overlaps = (doc: Doc) => {
    const pairs = new Set<string>();
    // Where times start again, the parts are not on one timeline yet.
    for (const cues of timeParts(cuesOf(doc)))
      for (const [a, b] of cues.flatMap((a) => cues.map((b) => [a, b] as const)))
        if (a.uid < b.uid && a.start < b.end && b.start < a.end) pairs.add(`${a.uid}/${b.uid}`);
    return pairs;
  };
  const words = (doc: Doc) =>
    cuesOf(doc)
      .toSorted((a, b) => a.uid - b.uid)
      .map((c) => cueMetrics(c, doc.format).lines.join(' ').split(/\s+/).filter(Boolean).join(' '));

  it('are idempotent, add no overlap or new error, and never change a word or an in time', async () => {
    await fc.assert(
      fc.property(anyDoc, anyProfile, (doc, p) => {
        const once = applyFixes(doc, p);
        const twice = applyFixes(once.doc, p);
        expect(twice.doc).toBe(once.doc);
        expect(check(once.doc, p).filter((i) => i.fixable)).toEqual([]);

        const before = overlaps(doc);
        for (const pair of overlaps(once.doc)) expect(before).toContain(pair);
        const errors = (d: Doc) =>
          check(d, p).flatMap((i) => (i.severity === 'error' ? [`${i.rule} ${i.uid}`] : []));
        expect(errors(doc)).toEqual(expect.arrayContaining(errors(once.doc)));

        expect(words(once.doc)).toEqual(words(doc));
        const starts = (d: Doc) =>
          cuesOf(d)
            .map((c) => c.start)
            .sort((a, b) => a - b);
        expect(starts(once.doc)).toEqual(starts(doc));
        // And the result survives being saved and opened again.
        expect(applyFixes(parse(serialize(once.doc), `x.${doc.format}`), p).changes).toEqual([]);
      }),
      { numRuns: Number(process.env.FUZZ_RUNS ?? 1500) },
    );
  });

  it('fixing one caption leaves the others untouched', async () => {
    await fc.assert(
      fc.property(anyDoc, anyProfile, fc.nat(), (doc, p, n) => {
        const cues = cuesOf(doc);
        const uid = cues[n % cues.length]!.uid;
        const out = cuesOf(applyFixes(doc, p, uid).doc);
        out.forEach((c, i) => c.uid !== uid && expect(c).toBe(cues[i]));
      }),
      { numRuns: 300 },
    );
  });
});

it('checks and fixes 5,000 captions quickly', () => {
  const doc = srt(
    ...Array.from({ length: 5000 }, (_, i): Item => [
      i * 2000,
      i * 2000 + 2100,
      `Caption ${i} has a line that is a good deal longer than it should be, really`,
    ]),
  );
  const t0 = performance.now();
  const fixed = applyFixes(doc, netflix);
  check(fixed.doc, netflix);
  // Generous for shared CI machines; the measured figure is in docs/production-readiness.md.
  expect(performance.now() - t0).toBeLessThan(3000);
  expect(fixed.changes).toHaveLength(5000);
});

it.each([
  ['open tags', '<'.repeat(2e6)],
  ['open voice tags', '<v '.repeat(7e5)],
  ['open brackets', '[('.repeat(1e6)],
  ['open overrides', '{\\'.repeat(1e6)],
  ['blank lines', 'a' + '\n'.repeat(2e6) + 'b'],
  ['spaces', 'a' + ' '.repeat(2e6) + 'b'],
  ['digits', '1:1'.repeat(7e5)],
  ['arrows', '--> '.repeat(5e5)],
  ['short lines', 'a\n'.repeat(1e6)],
  ['one long word', 'é'.repeat(2e6)],
])('a hostile file cannot hang or crash it: %s', (_, text) => {
  const t0 = performance.now();
  for (const [name, head] of [
    ['x.srt', '1\n00:00:01,000 --> 00:00:02,000\n'],
    ['x.vtt', 'WEBVTT\n\n00:01.000 --> 00:02.000\n'],
  ] as const) {
    const filler = Array.from(
      { length: 20 },
      (_, i) => `\n\n00:00:1${i % 10}.000 --> 00:01:00.000\nx`,
    );
    const source = head + text + filler.join('');
    const doc = parse(source, name);
    expect(serialize(applyFixes(doc, netflix).doc).length).toBeGreaterThan(100);
    expect(serialize(doc)).toBe(source);
  }
  expect(performance.now() - t0).toBeLessThan(10_000);
});
