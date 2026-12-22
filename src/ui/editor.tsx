import { useState } from 'preact/hooks';
import { insertCue, mergeNext, splitCue, deleteCue, updateCue } from '../core/edit.ts';
import { cuesOf, formatTime, parseClock, safePayload, type Cue, type Doc } from '../core/parse.ts';
import { cueMetrics, RULES, type Issue } from '../core/rules.ts';
import type { Profile } from '../core/profiles.ts';
import { graphemes, tokenize } from '../core/text.ts';
import * as clock from './clock.ts';
import { attempt, commit, fix, say, selectedCue, state } from './store.ts';
import { load01, speedLabel } from './speed.tsx';

export const split = () => {
  const { doc, selected, profile } = state;
  if (!doc || selected === null) return;
  const box = document.querySelector<HTMLTextAreaElement>('#caption-text');
  // Split at the text cursor when it is inside the text; otherwise at the most natural break.
  const caret = box && document.activeElement === box ? box.selectionStart : 0;
  const text = selectedCue()?.text;
  const inside = box && box.value === text && caret > 0 && caret < text.length;
  attempt(() => {
    const out = splitCue(doc, selected, profile, inside ? caret : undefined);
    commit(out.doc);
    say(
      out.exact
        ? 'Split in two at the word timestamp in the file.'
        : 'Split in two. The cut time is estimated from text length, so check it against the audio.',
    );
  });
};
export const merge = () => {
  const { doc, selected, profile } = state;
  if (doc && selected !== null) attempt(() => commit(mergeNext(doc, selected, profile)));
};
export const add = () => {
  const { doc } = state;
  if (!doc) return;
  const out = insertCue(doc, clock.time());
  commit(out.doc, { selected: out.uid });
  queueMicrotask(() => document.querySelector<HTMLElement>('#caption-text')?.focus());
};
export const remove = () => {
  const { doc, selected } = state;
  if (!doc || selected === null) return;
  const cues = cuesOf(doc);
  const i = cues.findIndex((c) => c.uid === selected);
  const next = cues[i + 1] ?? cues[i - 1];
  commit(deleteCue(doc, selected), { selected: next?.uid ?? null });
  say('Deleted. Undo with Ctrl+Z.');
};

/** What a person can do about a problem that no safe fix covers. */
function advice(
  issue: Issue,
  cue: Cue,
  p: Profile,
): { text: string; action?: 'split' | 'trim' } | null {
  if (issue.fixable || issue.severity === 'info') return null;
  switch (issue.rule) {
    case 'speed':
      return {
        text: 'There is no free time after it. Shorten the text, or merge it with a neighbour.',
      };
    case 'min-duration':
      return { text: 'The next caption starts too soon. Merge the two, or move the next one.' };
    case 'end-before-start':
      return { text: 'There is no room for it here. Type the times it should have.' };
    case 'gap':
      return { text: 'Trimming it would leave too little time to read it.' };
    case 'overlap':
      return {
        text: 'Trimming would leave this one too short to read. Merge them, or adjust both by hand.',
      };
    case 'line-length':
    case 'lines':
      return { text: 'It cannot be rewrapped to fit without other harm.', action: 'split' };
    case 'max-duration':
      return cueMetrics(cue, state.doc!.format).words > 6 && p.maxDuration
        ? { text: 'Split it, or trim it if the speech ends sooner.', action: 'split' }
        : { text: 'Trim it if the speech or sound ends sooner.', action: 'trim' };
    case 'empty':
      return { text: 'Type its text, or delete it.' };
    default:
      return null;
  }
}

export function Editor({
  doc,
  cue,
  issues,
  profile,
  index,
  total,
}: {
  doc: Doc;
  cue: Cue;
  issues: Issue[];
  profile: Profile;
  index: number;
  total: number;
}) {
  const { format } = doc;
  const frame = Math.round(1000 / profile.fps);
  const edit = (patch: Partial<Pick<Cue, 'start' | 'end' | 'text'>>, key: string) =>
    commit(updateCue(doc, cue.uid, patch), { key: `${key}-${cue.uid}` });
  const fixable = issues.filter((i) => i.fixable).length;
  const load = load01(cue, format, profile);

  return (
    <div class="editor">
      <div class="editor-head">
        <h2>
          Caption {index + 1} <span class="dim">of {total}</span>
        </h2>
        {fixable > 0 && (
          <button
            class="strong"
            onClick={() => fix(cue.uid)}
            title="Apply the safe fixes to this caption (F)"
          >
            Fix this caption
          </button>
        )}
        <div class="tools">
          <button onClick={add} title="Add a caption at the playhead (N)">
            Add
          </button>
          <button onClick={split} title="Split at the cursor, or at a natural break (S)">
            Split
          </button>
          <button
            onClick={merge}
            disabled={index + 1 >= total}
            title="Merge with the next caption (M)"
          >
            Merge
          </button>
          <button onClick={remove} title="Delete this caption (Delete)">
            Delete
          </button>
        </div>
      </div>

      <TextBox
        key={cue.uid}
        cue={cue}
        format={format}
        limit={profile.maxLineChars}
        onText={(text) => edit({ text }, 'text')}
      />

      <div class="times">
        <TimeField
          label="In"
          value={cue.start}
          step={frame}
          show={(v) => formatTime(v, format)}
          onChange={(start) => edit({ start }, 'start')}
        />
        <TimeField
          label="Out"
          value={cue.end}
          step={frame}
          show={(v) => formatTime(v, format)}
          onChange={(end) => edit({ end }, 'end')}
        />
        <TimeField
          label="Duration"
          value={cue.end - cue.start}
          step={frame}
          show={(v) => (v / 1000).toFixed(3)}
          onChange={(d) => edit({ end: cue.start + d }, 'end')}
        />
        <div class="speed">
          <span class="label">Reading speed</span>
          <strong class={load > 1 ? 'over' : ''}>{speedLabel(cue, format, profile)}</strong>
          <span class="dim">limit {profile.maxCps ?? profile.maxWpm ?? 'off'}</span>
        </div>
      </div>

      {issues.length > 0 ? (
        <ul class="issues" aria-label="Problems with this caption">
          {issues.map((i) => {
            const tip = advice(i, cue, profile);
            return (
              <li key={i.rule + i.message} class={i.severity}>
                <span class="issue-name">{RULES[i.rule]}</span>
                <span>
                  {i.message} {tip && <span class="tip">{tip.text}</span>}
                </span>
                {tip?.action === 'split' && <button onClick={split}>Split it</button>}
                {tip?.action === 'trim' && (
                  <button
                    onClick={() =>
                      edit({ end: cue.start + Math.floor(profile.maxDuration!) }, 'end')
                    }
                  >
                    Trim it
                  </button>
                )}
                {i.fixable && <span class="tag">safe fix</span>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p class="clear">No problems with this caption.</p>
      )}
    </div>
  );
}

function TextBox({
  cue,
  format,
  limit,
  onText,
}: {
  cue: Cue;
  format: Doc['format'];
  limit: number | null;
  onText(text: string): void;
}) {
  const [draft, setDraft] = useState(cue.text);
  // Keep what is being typed (such as a trailing line break) unless the caption changed elsewhere.
  const value = safePayload(draft, format) === cue.text ? draft : cue.text;
  const lines = value.split('\n');
  const { lengths } = cueMetrics(cue, format);
  const huge = value.length > 10_000;
  const widest = lines.reduce((n, l) => Math.max(n, l.length), limit ?? 0) + 2;
  return (
    <div class="text">
      <label for="caption-text">Text</label>
      <div class="text-scroll">
        <div class="text-inner" style={{ minWidth: `calc(${Math.min(widest, 2000)}ch + 1.5rem)` }}>
          {limit !== null && (
            <span class="ruler" aria-hidden="true" style={{ left: `calc(${limit}ch + 0.75rem)` }}>
              <small>{limit}</small>
            </span>
          )}
          <div class="under" aria-hidden="true">
            {(huge ? [] : lines).map((l, i) => (
              <div key={i} dir="auto">
                <Marked line={l} format={format} limit={limit} />
              </div>
            ))}
          </div>
          <textarea
            id="caption-text"
            dir="auto"
            rows={huge ? 50 : Math.max(3, lines.length)}
            spellcheck
            wrap="off"
            aria-describedby="line-lengths"
            value={value}
            onInput={(e) => {
              setDraft(e.currentTarget.value);
              onText(e.currentTarget.value);
            }}
          />
        </div>
      </div>
      <p id="line-lengths" class="lengths">
        {lengths.slice(0, 50).map((n, i) => (
          <span key={i} class={limit !== null && n > limit ? 'over' : ''}>
            line {i + 1}: {n}
            {limit !== null && n > limit ? ` (${n - limit} over)` : ''}
          </span>
        ))}
      </p>
    </div>
  );
}

/** The typed line again, behind the text box, with tags dimmed and characters past the limit marked. */
function Marked({
  line,
  format,
  limit,
}: {
  line: string;
  format: Doc['format'];
  limit: number | null;
}) {
  let n = 0;
  return (
    <>
      {tokenize(line, format).map((t, i) => {
        if (t.kind === 'tag')
          return (
            <span key={i} class="markup">
              {t.raw}
            </span>
          );
        const before = n;
        n += graphemes(t.visible);
        if (limit === null || n <= limit) return t.raw;
        // Entities and wide characters are marked whole; plain text is cut at the limit.
        const cut = t.raw === t.visible ? Math.max(0, limit - before) : 0;
        return [t.raw.slice(0, cut), <mark key={i}>{t.raw.slice(cut)}</mark>];
      })}
      {'\u200B'}
    </>
  );
}

export function TimeField({
  label,
  value,
  step,
  show,
  onChange,
}: {
  label: string;
  value: number;
  step: number;
  show(ms: number): string;
  onChange(ms: number): void;
}) {
  // What is being typed only counts while the value it started from is still current.
  const [typed, setTyped] = useState<{ text: string; from: number } | null>(null);
  const draft = typed?.from === value ? typed.text : null;
  const setDraft = (text: string | null) => setTyped(text === null ? null : { text, from: value });
  const bad = draft !== null && parseClock(draft) === null;
  const done = () => {
    if (draft === null) return;
    const ms = parseClock(draft);
    if (ms === null) return;
    setDraft(null);
    if (ms !== value) onChange(ms);
  };
  return (
    <label class="field">
      <span class="label">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        autocomplete="off"
        value={draft ?? show(value)}
        aria-label={label}
        aria-invalid={bad}
        title={`Arrow keys move by one frame (${step} ms), with Shift by ten`}
        onInput={(e) => setDraft(e.currentTarget.value)}
        onBlur={() => {
          done();
          setDraft(null);
        }}
        onKeyDown={(e) => {
          const key = e.key.toLowerCase();
          const mod = e.ctrlKey || e.metaKey;
          if (e.key === 'Enter') done();
          // The page saves on Ctrl+S after this handler, so the typed time must be in place by then.
          if (mod && key === 's') {
            if (bad) {
              e.preventDefault();
              e.stopPropagation();
              say('Not saved: finish the time you are typing first.', true);
            } else done();
          }
          if (mod && key === 'z' && draft !== null) {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
          }
          if (e.key === 'Escape' && draft !== null) {
            e.stopPropagation();
            setDraft(null);
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            onChange(
              Math.max(0, value + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)),
            );
          }
        }}
      />
      {bad && (
        <span class="bad" role="alert">
          Write a time such as 1:02.500
        </span>
      )}
    </label>
  );
}
