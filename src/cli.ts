#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  globSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  CaptionFileError,
  cuesOf,
  decode,
  formatTime,
  MAX_BYTES,
  parse,
  serialize,
  type Cue,
  type Doc,
} from './core/parse.ts';
import { LIMITS, PROFILES, withLimit, type Profile } from './core/profiles.ts';
import { applyFixes, check, RULES, type Issue, type Severity } from './core/rules.ts';

const HELP = `captionwright: check and repair SRT and WebVTT captions

Usage
  captionwright check <file...> [options]
  captionwright fix <file> [-o <file> | --in-place] [options]
  captionwright presets

Options
  -p, --preset <id>        ${PROFILES.map((p) => p.id).join(', ')} (default: netflix)
  -s, --set <limit=value>  change one limit, repeatable: ${Object.keys(LIMITS).join(', ')}
      --fail-on <level>    error, warning or info (default: error)
      --json               machine-readable output
  -o, --output <file>      fix: write the result here; refuses to replace an existing file
      --in-place           fix: replace the original file
  -h, --help

Without -o or --in-place, fix only shows what it would change.

Exit codes
  0  nothing at or above the --fail-on level (after fixing, for fix)
  1  problems found, or problems that need a person remain
  2  wrong usage, or a file could not be read or written
`;

class UsageError extends Error {}

const RANK: Record<Severity, number> = { info: 0, warning: 1, error: 2 };

/** Caption text must not be able to move the cursor or recolour the terminal. */
const clean = (s: string) =>
  s.replace(/\n/g, ' / ').replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, '\uFFFD');

const print = (s = '') => process.stdout.write(s + '\n');

function open(path: string): { doc: Doc; notice?: string } {
  if (statSync(path).size > MAX_BYTES)
    throw new CaptionFileError('The file is over the 10 MB limit.');
  const { text, notice } = decode(readFileSync(path));
  return { doc: parse(text, path), notice };
}

const range = (c: Cue, d: Doc) =>
  `${formatTime(c.start, d.format)} --> ${formatTime(c.end, d.format)}`;

function tally(issues: Issue[]): string {
  const n = (s: Severity) => issues.filter((i) => i.severity === s).length;
  const [e, w, i] = [n('error'), n('warning'), n('info')];
  return `${e} error${e === 1 ? '' : 's'}, ${w} warning${w === 1 ? '' : 's'}, ${i} hint${i === 1 ? '' : 's'}`;
}

function describe(issues: Issue[], doc: Doc) {
  const cues = new Map(cuesOf(doc).map((c, i) => [c.uid, { ...c, index: i + 1 }]));
  return issues.map(({ uid, ...issue }) => {
    const cue = uid === undefined ? undefined : cues.get(uid);
    return {
      ...issue,
      ...(cue && { caption: cue.index, start: cue.start, end: cue.end, text: cue.text }),
    };
  });
}

function runCheck(files: string[], profile: Profile, failOn: Severity, json: boolean): number {
  let code = 0;
  const report: unknown[] = [];
  for (const file of files) {
    try {
      const { doc, notice } = open(file);
      const issues = check(doc, profile);
      if (issues.some((i) => RANK[i.severity] >= RANK[failOn])) code = Math.max(code, 1);
      const rows = describe(issues, doc);
      report.push({ file, captions: cuesOf(doc).length, notice, issues: rows });
      if (json) continue;
      print(`${clean(file)}: ${cuesOf(doc).length} captions, ${tally(issues)} (${profile.name})`);
      if (notice) print(`  note: ${notice}`);
      for (const r of rows) {
        const where = r.caption ? `#${r.caption} ${formatTime(r.start!, doc.format)}` : 'file';
        print(
          `  ${r.severity.padEnd(7)} ${where.padEnd(19)} ${RULES[r.rule]}: ${clean(r.message)}${r.fixable ? ' [fixable]' : ''}`,
        );
      }
    } catch (e) {
      code = 2;
      report.push({ file, error: message(e) });
      process.stderr.write(`${clean(file)}: ${message(e)}\n`);
    }
  }
  if (json) print(JSON.stringify(report, null, 2));
  return code;
}

/** Write beside the target, then rename, so an interruption cannot leave half a file. */
function writeInPlace(path: string, data: string) {
  const temp = join(dirname(resolve(path)), `.captionwright-${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeNew(temp, data, statSync(path).mode);
    renameSync(temp, path);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

function writeNew(path: string, data: string, mode?: number) {
  const fd = openSync(path, 'wx', mode);
  try {
    const bytes = Buffer.from(data);
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
  } finally {
    closeSync(fd);
  }
}

function runFix(
  file: string,
  profile: Profile,
  failOn: Severity,
  json: boolean,
  output: string | undefined,
  inPlace: boolean,
): number {
  const { doc, notice } = open(file);
  const before = check(doc, profile);
  const result = applyFixes(doc, profile);
  const after = check(result.doc, profile);
  if (output !== undefined) writeNew(output, serialize(result.doc));
  else if (inPlace && result.doc !== doc) writeInPlace(file, serialize(result.doc));

  const index = new Map(cuesOf(result.doc).map((c, i) => [c.uid, i + 1]));
  if (json) {
    const side = ({ start, end, text }: Cue) => ({ start, end, text });
    print(
      JSON.stringify(
        {
          file,
          notice,
          written: output ?? (inPlace && result.doc !== doc ? file : null),
          notes: result.notes,
          changes: result.changes.map((c) => ({
            caption: index.get(c.uid),
            rules: c.rules,
            before: side(c.before),
            after: side(c.after),
            faster: c.faster,
          })),
          remaining: describe(after, result.doc),
        },
        null,
        2,
      ),
    );
  } else {
    if (notice) print(`note: ${notice}`);
    for (const n of result.notes) print(`file  ${n}`);
    for (const c of result.changes) {
      print(`#${index.get(c.uid)}  ${c.rules.map((r) => RULES[r]).join(', ')}`);
      for (const [mark, cue] of [
        ['-', c.before],
        ['+', c.after],
      ] as const) {
        print(`  ${mark} ${range(cue, doc)}  ${clean(cue.text)}`);
      }
      if (c.faster) print(`    ${c.faster}`);
    }
    print(`Before: ${tally(before)}`);
    print(`After:  ${tally(after)}`);
    if (output !== undefined) print(`Wrote ${clean(output)}`);
    else if (inPlace) print(result.doc === doc ? 'Nothing to change.' : `Updated ${clean(file)}`);
    else if (result.doc !== doc) print('Nothing written. Add -o <file> or --in-place to save.');
  }
  return after.some((i) => RANK[i.severity] >= RANK[failOn]) ? 1 : 0;
}

function message(e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOENT') return 'No such file or folder.';
  if (code === 'EISDIR') return 'This is a folder, not a caption file.';
  if (code === 'EEXIST')
    return 'The output file already exists. Choose another name, or use --in-place.';
  if (code === 'EACCES' || code === 'EPERM') return 'Permission denied.';
  return e instanceof Error ? e.message : String(e);
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      preset: { type: 'string', short: 'p', default: 'netflix' },
      set: { type: 'string', short: 's', multiple: true, default: [] },
      'fail-on': { type: 'string', default: 'error' },
      json: { type: 'boolean', default: false },
      output: { type: 'string', short: 'o' },
      'in-place': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...named] = positionals;
  if (values.help) {
    print(HELP);
    return 0;
  }
  if (command === 'presets') {
    for (const p of PROFILES) {
      print(`${p.id}: ${p.name}\n  ${p.source}${p.note ? `\n  ${p.note}` : ''}`);
      for (const k of Object.keys(LIMITS) as (keyof typeof LIMITS)[])
        print(`  ${k.padEnd(15)} ${p[k] === null ? 'off' : Math.round(p[k] * 1000) / 1000}`);
    }
    return 0;
  }
  if (command !== 'check' && command !== 'fix')
    throw new UsageError(
      command ? `Unknown command "${command}".` : 'Say what to do: check or fix.',
    );
  // PowerShell and cmd hand patterns such as *.vtt over unexpanded.
  const files = named.flatMap((f) => {
    if (!/[*?]/.test(f) || existsSync(f)) return [f];
    const found = globSync(f).sort();
    if (found.length === 0) throw new Error(`No file matches ${clean(f)}`);
    return found;
  });
  if (files.length === 0) throw new UsageError(`Name a caption file to ${command}.`);

  let profile = PROFILES.find((p) => p.id === values.preset);
  if (!profile)
    throw new UsageError(
      `Unknown preset "${values.preset}". Use one of: ${PROFILES.map((p) => p.id).join(', ')}.`,
    );
  for (const pair of values.set) {
    const eq = pair.indexOf('=');
    if (eq < 0)
      throw new UsageError(`--set needs limit=value, for example maxCps=17. Got "${pair}".`);
    profile = withLimit(profile, pair.slice(0, eq), pair.slice(eq + 1));
  }
  const failOn = values['fail-on'] as Severity;
  if (!Object.hasOwn(RANK, failOn))
    throw new UsageError('--fail-on must be error, warning or info.');

  if (command === 'check') {
    if (values.output !== undefined || values['in-place'])
      throw new UsageError('check never writes files. Use fix with -o or --in-place.');
    return runCheck(files, profile, failOn, values.json);
  }
  if (files.length > 1) throw new UsageError('fix takes one file at a time.');
  if (values.output !== undefined && values['in-place'])
    throw new UsageError('Choose either -o or --in-place.');
  return runFix(files[0]!, profile, failOn, values.json, values.output, values['in-place']);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`captionwright: ${message(e)}\n`);
  const code = (e as NodeJS.ErrnoException).code ?? '';
  if (e instanceof UsageError || e instanceof RangeError || code.startsWith('ERR_PARSE_ARGS'))
    process.stderr.write('Run captionwright --help for usage.\n');
  process.exitCode = 2;
}
