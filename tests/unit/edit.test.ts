import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cuesOf, parse, serialize, type Doc } from '../../src/core/parse.ts';
import {
  correctDrift,
  deleteCue,
  findCues,
  insertCue,
  mergeNext,
  replaceText,
  shift,
  splitCue,
  updateCue,
} from '../../src/core/edit.ts';
import { PROFILES } from '../../src/core/profiles.ts';

const netflix = PROFILES[0]!;
const SRT =
  '1\n00:00:01,000 --> 00:00:03,000\nOne fish\ntwo fish\n\n2\n00:00:04,000 --> 00:00:06,000\nRed fish. Blue fish.\n\n3\n00:00:08,000 --> 00:00:09,000\nEnd\n';
const VTT =
  'WEBVTT\n\nNOTE keep me\n\na\n00:01.000 --> 00:05.000 line:0\n<v Ana>one <00:02.000>two & three\n';
const list = (doc: Doc) => cuesOf(doc).map((c) => [c.label, c.start, c.end, c.text]);
const uid = (doc: Doc, i: number) => cuesOf(doc)[i]!.uid;

describe('structure', () => {
  it('deletes and renumbers', () => {
    const doc = parse(SRT);
    expect(list(deleteCue(doc, uid(doc, 0))).map((c) => c[0])).toEqual(['1', '2']);
  });
  it('inserts in time order, also at the end of a file with no final newline', () => {
    const doc = parse(SRT.trimEnd());
    const mid = insertCue(doc, 6500);
    expect(list(mid.doc)[2]).toEqual(['3', 6500, 8000, '']);
    const end = insertCue(doc, 20000);
    const out = serialize(updateCue(end.doc, end.uid, { text: 'Bye' }));
    expect(list(parse(out))[3]).toEqual(['4', 20000, 22000, 'Bye']);
    expect(out).toContain('End\n\n4\n');
  });
  it('splits at a sentence, sharing time by text length', () => {
    const doc = parse(SRT);
    const out = splitCue(doc, uid(doc, 1), netflix);
    expect(list(out.doc).slice(1, 3)).toEqual([
      ['2', 4000, 4908, 'Red fish.'],
      ['3', 4992, 6000, 'Blue fish.'],
    ]);
    expect(list(parse(serialize(out.doc)))).toEqual(list(out.doc));
  });
  it('splits at the cursor and refuses an empty half', () => {
    const doc = parse(SRT);
    expect(list(splitCue(doc, uid(doc, 1), netflix, 3).doc)[1]![3]).toBe('Red');
    expect(() => splitCue(doc, uid(doc, 1), netflix, 0)).toThrow(/both sides/);
    expect(() => splitCue(doc, uid(doc, 2), netflix)).toThrow(/both sides/);
  });
  it('merges with the next caption', () => {
    const doc = parse(SRT);
    expect(list(mergeNext(doc, uid(doc, 1), netflix))[1]).toEqual([
      '2',
      4000,
      9000,
      'Red fish. Blue fish. End',
    ]);
    expect(() => mergeNext(doc, uid(doc, 2), netflix)).toThrow(/no caption after/);
  });
});

describe('retiming', () => {
  it('shifts everything, or everything from one caption on', () => {
    const doc = parse(SRT);
    expect(cuesOf(shift(doc, 1500)).map((c) => c.start)).toEqual([2500, 5500, 9500]);
    expect(cuesOf(shift(doc, -500, cuesOf(doc)[1]!.uid)).map((c) => c.start)).toEqual([
      1000, 3500, 7500,
    ]);
    expect(() => shift(doc, -1001)).toThrow(/0.001 s before the start/);
  });
  it('moves karaoke timestamps with their cue and keeps settings and notes', () => {
    expect(serialize(shift(parse(VTT), 1000))).toBe(
      VTT.replace('00:01.000 --> 00:05.000', '00:02.000 --> 00:06.000').replace(
        '<00:02.000>',
        '<00:00:03.000>',
      ),
    );
  });
  it('corrects drift between two known points', () => {
    const doc = correctDrift(parse(SRT), 1000, 2000, 8000, 9700);
    expect(cuesOf(doc).map((c) => c.start)).toEqual([2000, 5300, 9700]);
    expect(() => correctDrift(doc, 5, 5, 5, 9)).toThrow(/after the first/);
    expect(() => correctDrift(doc, 0, 0, 1000, 9000)).toThrow(/factor of 9.00/);
  });
  it('shift there and back restores every time', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e7 }), (by) => {
        const doc = parse(SRT);
        expect(list(shift(shift(doc, by), -by))).toEqual(list(doc));
      }),
      { numRuns: 100 },
    );
  });
});

describe('find and replace', () => {
  it('matches across a line break and keeps the break', () => {
    const doc = parse(SRT);
    expect(findCues(doc, 'fish two').size).toBe(1);
    expect(list(replaceText(doc, 'fish two', 'cats ten').doc)[0]![3]).toBe('One cats\nten fish');
  });
  it('honours case and whole words, and counts', () => {
    const doc = parse(SRT);
    expect(replaceText(doc, 'FISH', 'cat').count).toBe(4);
    expect(replaceText(doc, 'FISH', 'cat', { matchCase: true }).count).toBe(0);
    expect(replaceText(doc, 'fis', 'cat', { wholeWord: true }).count).toBe(0);
    expect(replaceText(doc, 'fish', 'cat', {}, uid(doc, 1)).count).toBe(2);
    expect(replaceText(doc, '  ', 'x').count).toBe(0);
  });
  it('never touches tags, and treats special characters literally', () => {
    const doc = parse(VTT);
    expect(replaceText(doc, 'Ana', 'Bo').count).toBe(0);
    expect(list(replaceText(doc, 'three', '<b>$&').doc)[0]![3]).toBe(
      '<v Ana>one <00:02.000>two &amp; &lt;b&gt;$&amp;',
    );
    expect(replaceText(parse(SRT), '.', '!').count).toBe(2);
  });
  it('deletes text without leaving a blank line that would end the cue', () => {
    const doc = parse(SRT);
    expect(list(replaceText(doc, 'One fish', '').doc)[0]![3]).toBe('two fish');
  });
});
