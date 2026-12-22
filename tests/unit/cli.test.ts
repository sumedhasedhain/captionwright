import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cli = join(import.meta.dirname, '../../src/cli.ts');
const sample = readFileSync(join(import.meta.dirname, '../../examples/lecture-auto.srt'), 'utf8');
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'captionwright-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
};
const put = (name: string, text: string | Uint8Array) => writeFileSync(join(dir, name), text);
const get = (name: string) => readFileSync(join(dir, name), 'utf8');
const CLEAN = '1\n00:00:01,000 --> 00:00:03,000\nFine\n';
const GAPPY = '1\n00:00:01,000 --> 00:00:03,000\nOne\n\n2\n00:00:03,000 --> 00:00:05,000\nTwo\n';

describe('check', () => {
  it('exits 0 for clean files and 1 for errors, counting warnings only when asked', () => {
    put('clean.srt', CLEAN);
    put('gappy.srt', GAPPY);
    put('bad.srt', sample);
    expect(run('check', 'clean.srt')).toMatchObject({ status: 0, stderr: '' });
    expect(run('check', 'gappy.srt').status).toBe(0);
    expect(run('check', 'gappy.srt', '--fail-on', 'warning').status).toBe(1);
    const bad = run('check', 'clean.srt', 'bad.srt');
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('23 captions, 26 errors, 21 warnings, 3 hints');
  });
  it('honours presets and overrides', () => {
    put('clean.srt', CLEAN);
    expect(run('check', 'clean.srt', '-s', 'maxCps=1').status).toBe(1);
    expect(run('check', 'clean.srt', '-p', 'dcmp-lower', '--json').stdout).toContain(
      '"captions": 1',
    );
    expect(run('presets').stdout).toContain('dcmp-lower');
  });
  it('emits JSON that names the caption and the problem', () => {
    put('gappy.srt', GAPPY);
    const [report] = JSON.parse(run('check', 'gappy.srt', '--json').stdout);
    expect(report.issues).toEqual([
      expect.objectContaining({
        rule: 'gap',
        severity: 'warning',
        caption: 1,
        end: 3000,
        fixable: true,
      }),
    ]);
  });
  it('strips terminal control characters from caption text', () => {
    put('esc.srt', 'x\u001b[2J\n' + CLEAN);
    const { stdout } = run('check', 'esc.srt');
    expect(stdout).toContain('outside any caption');
    expect(stdout).not.toContain('\u001b');
  });
});

describe('fix', () => {
  it('previews by default and writes nothing', () => {
    put('talk.srt', sample);
    const r = run('fix', 'talk.srt');
    expect(r.stdout).toContain('Nothing written');
    expect(r.stdout).toContain('After:  13 errors, 4 warnings, 3 hints');
    expect(r.status).toBe(1);
    expect(get('talk.srt')).toBe(sample);
  });
  it('writes a new file, never over an existing one, and is idempotent', () => {
    put('talk.srt', sample);
    expect(run('fix', 'talk.srt', '-o', 'out.srt').stdout).toContain('Wrote out.srt');
    const again = run('fix', 'talk.srt', '-o', 'out.srt');
    expect(again).toMatchObject({ status: 2 });
    expect(again.stderr).toContain('already exists');
    const before = get('out.srt');
    expect(run('fix', 'out.srt', '--in-place').stdout).toContain('Nothing to change');
    expect(get('out.srt')).toBe(before);
  });
  it('replaces the file in place and leaves no temporary file', () => {
    put('gappy.srt', '\uFEFF' + GAPPY.replaceAll('\n', '\r\n'));
    const r = run('fix', 'gappy.srt', '--in-place', '--json');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ written: 'gappy.srt', remaining: [] });
    expect(get('gappy.srt')).toBe(
      '\uFEFF' + GAPPY.replace('03,000\n', '02,916\n').replaceAll('\n', '\r\n'),
    );
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});

describe('mistakes exit 2 and say what to do', () => {
  it.each<[string[], RegExp]>([
    [[], /check or fix/],
    [['lint', 'a.srt'], /Unknown command/],
    [['check'], /Name a caption file/],
    [['check', 'missing.srt'], /No such file/],
    [['check', '.'], /folder/],
    [['check', 'prose.txt'], /No captions found/],
    [['check', 'a.srt', '--preset', 'hbo'], /Unknown preset/],
    [['check', 'a.srt', '--set', 'maxCps'], /limit=value/],
    [['check', 'a.srt', '--set', 'maxCps=0'], /from 1 to 100/],
    [['check', 'a.srt', '--fail-on', 'never'], /error, warning or info/],
    [['check', 'a.srt', '-o', 'b.srt'], /never writes/],
    [['fix', 'a.srt', 'b.srt'], /one file/],
    [['fix', 'a.srt', '-o', 'b.srt', '--in-place'], /either/],
    [['check', 'a.srt', '--nope'], /--nope/],
  ])('%j', (args, message) => {
    put('prose.txt', 'no captions here');
    put('a.srt', CLEAN);
    const r = run(...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(message);
    expect(r.stderr).not.toMatch(/\n\s+at /);
  });
});

it('expands a pattern that the shell left alone', () => {
  // PowerShell passes *.srt on unchanged.
  put('pattern-1.srt', '1\n00:00:01,000 --> 00:00:03,000\nOne\n');
  put('pattern-2.srt', '1\n00:00:01,000 --> 00:00:03,000\nTwo\n');
  const all = run('check', 'pattern-*.srt', '--json');
  expect(JSON.parse(all.stdout).map((r: { file: string }) => r.file)).toEqual([
    'pattern-1.srt',
    'pattern-2.srt',
  ]);
  const none = run('check', '*.nothing');
  expect([none.status, none.stderr]).toEqual([2, expect.stringContaining('No file matches')]);
});
