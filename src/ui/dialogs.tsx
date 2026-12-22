import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { correctDrift, EditError, shift } from '../core/edit.ts';
import { formatTime, parseClock, type Cue, type Doc } from '../core/parse.ts';
import { LIMITS, PROFILES, withLimit, type LimitKey, type Profile } from '../core/profiles.ts';
import * as clock from './clock.ts';
import { commit, say, set } from './store.ts';

function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose(): void;
  children: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
    >
      <div class="dialog-body">
        <header>
          <h2>{title}</h2>
          <button onClick={() => ref.current?.close()}>Close</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

/** Show the refusal inside the dialog, where the values that caused it are. */
function useAttempt(onClose: () => void) {
  const [error, setError] = useState('');
  const run = (fn: () => string) => (e: Event) => {
    e.preventDefault();
    try {
      const done = fn();
      onClose();
      say(done);
    } catch (x) {
      if (!(x instanceof EditError || x instanceof RangeError)) throw x;
      setError(x.message);
    }
  };
  return {
    error: error && (
      <p class="bad" role="alert">
        {error}
      </p>
    ),
    run,
  };
}

export function TimingDialog({
  doc,
  cues,
  cue,
  onClose,
}: {
  doc: Doc;
  cues: Cue[];
  cue: Cue | undefined;
  onClose(): void;
}) {
  const [by, setBy] = useState('');
  const [scope, setScope] = useState<'all' | 'from'>('all');
  const [a, setA] = useState({ no: 1, to: '' });
  const [b, setB] = useState({ no: cues.length, to: '' });
  const shiftForm = useAttempt(onClose);
  const driftForm = useAttempt(onClose);
  const point = (p: { no: number; to: string }): [number, number] => {
    const c = cues[p.no - 1];
    if (!c) throw new EditError(`Caption numbers go from 1 to ${cues.length}.`);
    const to = parseClock(p.to);
    if (to === null)
      throw new EditError(`Write the correct start time of caption ${p.no}, such as 1:02.500.`);
    return [c.start, to];
  };

  return (
    <Dialog title="Adjust timing" onClose={onClose}>
      <form
        class="stack"
        onSubmit={shiftForm.run(() => {
          const s = by.trim().replace(',', '.').replace('−', '-');
          const ms = s === '' ? NaN : Math.round(Number(s) * 1000);
          if (!Number.isFinite(ms) || ms === 0)
            throw new EditError('Write a number of seconds, such as 1.5 or -0.4.');
          commit(shift(doc, ms, scope === 'from' ? cue?.start : undefined));
          return `Shifted ${scope === 'from' ? 'the later captions' : 'every caption'} by ${ms / 1000} s.`;
        })}
      >
        <h3>Shift</h3>
        <p>Use this when captions are early or late by the same amount throughout.</p>
        <div class="row">
          <label class="field">
            <span class="label">Seconds, negative for earlier</span>
            <input
              type="text"
              inputMode="text"
              value={by}
              onInput={(e) => setBy(e.currentTarget.value)}
            />
          </label>
          <label class="field">
            <span class="label">Which captions</span>
            <select
              value={scope}
              onChange={(e) => setScope(e.currentTarget.value as 'all' | 'from')}
            >
              <option value="all">All of them</option>
              <option value="from" disabled={!cue}>
                The selected one and everything after
              </option>
            </select>
          </label>
          <button class="strong">Shift</button>
        </div>
        {shiftForm.error}
      </form>

      <form
        class="stack"
        onSubmit={driftForm.run(() => {
          const [a1, a2] = point(a);
          const [b1, b2] = point(b);
          commit(correctDrift(doc, a1, a2, b1, b2));
          return `Corrected drift: times stretched by a factor of ${((b2 - a2) / (b1 - a1)).toFixed(4)}.`;
        })}
      >
        <h3>Correct drift</h3>
        <p>
          Use this when captions start in time but slip further out. Say when two captions should
          really start; the rest are stretched to match.
        </p>
        {(
          [
            [a, setA, 'First'],
            [b, setB, 'Second'],
          ] as const
        ).map(([p, setP, name]) => (
          <div class="point" key={name}>
            <label class="field">
              <span class="label">{name} caption number</span>
              <input
                type="number"
                min={1}
                max={cues.length}
                value={p.no}
                onInput={(e) => setP({ ...p, no: Number(e.currentTarget.value) })}
              />
            </label>
            <span class="field">
              <span class="label">Starts now at</span>
              <span class="value">
                {cues[p.no - 1] ? formatTime(cues[p.no - 1]!.start, doc.format) : 'no such caption'}
              </span>
            </span>
            <label class="field">
              <span class="label">{name}: should start at</span>
              <input
                type="text"
                value={p.to}
                placeholder="1:02.500"
                onInput={(e) => setP({ ...p, to: e.currentTarget.value })}
              />
            </label>
            <button
              type="button"
              onClick={() => setP({ ...p, to: formatTime(Math.round(clock.time()), doc.format) })}
            >
              Use playhead
            </button>
          </div>
        ))}
        <div class="row">
          <button class="strong">Correct drift</button>
        </div>
        {driftForm.error}
      </form>
    </Dialog>
  );
}

const LABELS: Record<LimitKey, string> = {
  maxCps: 'Characters per second, at most',
  maxWpm: 'Words per minute, at most',
  maxLineChars: 'Characters per line, at most',
  maxLines: 'Lines, at most',
  minDuration: 'Time on screen, at least (ms)',
  maxDuration: 'Time on screen, at most (ms)',
  minGapFrames: 'Gap between captions, at least (frames)',
  closeGapsUnder: 'Close gaps shorter than (ms)',
  fps: 'Frames per second of the video',
};

export function LimitsDialog({ profile, onClose }: { profile: Profile; onClose(): void }) {
  const keys = Object.keys(LIMITS) as LimitKey[];
  const shown = (v: number | null) => (v === null ? '' : String(Math.round(v * 100) / 100));
  const [values, setValues] = useState(() =>
    Object.fromEntries(keys.map((k) => [k, shown(profile[k])])),
  );
  const { error, run } = useAttempt(onClose);
  const base = PROFILES.find((p) => p.id === profile.id)!;
  return (
    <Dialog title="Limits" onClose={onClose}>
      <form
        class="stack"
        onSubmit={run(() => {
          // Start from no duration limits so that raising both together is not refused half way.
          let next: Profile = { ...profile, minDuration: null, maxDuration: null };
          for (const k of keys) {
            const typed = values[k]!.trim();
            // An untouched field keeps its exact value, which may be a fraction such as 5/6 s.
            next =
              typed === shown(profile[k])
                ? { ...next, [k]: profile[k] }
                : withLimit(next, k, typed === '' ? null : typed);
          }
          withLimit(next, 'fps', next.fps);
          const custom = keys.some((k) => next[k] !== base[k]);
          set({ profile: custom ? { ...next, name: `${base.name}, adjusted` } : base });
          return 'Limits updated.';
        })}
      >
        <p>
          These start from <strong>{base.name}</strong> (
          <a href={base.source} target="_blank" rel="noreferrer">
            guideline
          </a>
          ). Leave a field empty to switch that check off.
        </p>
        {base.note && <p class="dim">{base.note}</p>}
        <div class="limits">
          {keys.map((k) => (
            <label class="field" key={k}>
              <span class="label">{LABELS[k]}</span>
              <input
                type="text"
                inputMode="decimal"
                value={values[k]}
                onInput={(e) => setValues({ ...values, [k]: e.currentTarget.value })}
              />
            </label>
          ))}
        </div>
        {error}
        <div class="row">
          <button class="strong">Use these limits</button>
          <button
            type="button"
            onClick={() => setValues(Object.fromEntries(keys.map((k) => [k, shown(base[k])])))}
          >
            Back to the guideline
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const KEYS: [string, [string, string][]][] = [
  [
    'Anywhere',
    [
      ['Ctrl+Z, Ctrl+Shift+Z', 'Undo, redo'],
      ['Ctrl+S', 'Save the file'],
      ['Ctrl+F', 'Find and replace'],
      ['F8, Shift+F8', 'Next or previous problem'],
      ['F9', 'Play the selected caption'],
    ],
  ],
  [
    'In the caption list or timeline',
    [
      ['Up, Down, Page Up, Page Down', 'Choose a caption (list)'],
      ['Enter', 'Edit its text'],
      ['Space, P', 'Play or pause, play this caption'],
      ['[  ]', 'Set in or out time at the playhead'],
      [',  .', 'Move the in time one frame'],
      ['<  >', 'Move the out time one frame'],
      ['F', 'Fix this caption'],
      ['N, S, M, Delete', 'Add, split, merge, delete'],
      ['?', 'This list'],
    ],
  ],
  [
    'In the text box',
    [
      ['Ctrl+Enter', 'Go to the next caption'],
      ['Escape', 'Back to the list'],
    ],
  ],
  [
    'On the timeline',
    [
      ['Drag', 'Move a caption or its edges; hold Alt to stop snapping'],
      ['Ctrl+wheel, Shift+wheel', 'Zoom, scroll'],
      ['Arrow keys on an edge', 'Move it one frame, with Shift ten'],
    ],
  ],
];

export function KeysDialog({ onClose }: { onClose(): void }) {
  return (
    <Dialog title="Keyboard" onClose={onClose}>
      <div class="keys">
        {KEYS.map(([where, rows]) => (
          <section key={where}>
            <h3>{where}</h3>
            <dl>
              {rows.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
