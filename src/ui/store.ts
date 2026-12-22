import { useLayoutEffect, useMemo, useReducer } from 'preact/hooks';
import { EditError } from '../core/edit.ts';
import { cuesOf, serialize, type Cue, type Doc } from '../core/parse.ts';
import { PROFILES, type Profile } from '../core/profiles.ts';
import { applyFixes, check, type Change, type Issue } from '../core/rules.ts';

interface Snapshot {
  doc: Doc;
  selected: number | null;
}

export interface State {
  doc: Doc | null;
  name: string;
  profile: Profile;
  selected: number | null;
  /** The document as last opened or saved, to know whether there is unsaved work. */
  saved: Doc | null;
  past: Snapshot[];
  future: Snapshot[];
  log: { changes: Change[]; notes: string[] } | null;
  tab: 'caption' | 'changes';
  message: { text: string; bad: boolean } | null;
}

export let state: State = {
  doc: null,
  name: '',
  profile: PROFILES[0]!,
  selected: null,
  saved: null,
  past: [],
  future: [],
  log: null,
  tab: 'caption',
  message: null,
};

const HISTORY = 500;
const listeners = new Set<() => void>();
let burst = { key: '', at: 0 };

export function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function useStore(): State {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  // Subscribe before the browser can deliver another event, or a change in between would be missed.
  useLayoutEffect(() => {
    listeners.add(bump as () => void);
    return () => void listeners.delete(bump as () => void);
  }, []);
  return state;
}

/** Derived data, recomputed only when the document or the limits change. */
export function useAnalysis(doc: Doc, profile: Profile) {
  return useMemo(() => {
    const cues = cuesOf(doc);
    const issues = check(doc, profile);
    const byCue = new Map<number, Issue[]>();
    const file: Issue[] = [];
    for (const i of issues) {
      if (i.uid === undefined) file.push(i);
      else if (byCue.has(i.uid)) byCue.get(i.uid)!.push(i);
      else byCue.set(i.uid, [i]);
    }
    return { cues, issues, byCue, file, fixable: issues.filter((i) => i.fixable).length };
  }, [doc, profile]);
}

export const say = (text: string, bad = false) => set({ message: { text, bad } });

export function load(doc: Doc, name: string, notice?: string) {
  burst = { key: '', at: 0 };
  const first = cuesOf(doc)[0];
  set({
    doc,
    name,
    saved: doc,
    selected: first?.uid ?? null,
    past: [],
    future: [],
    log: null,
    tab: 'caption',
    message: notice ? { text: notice, bad: false } : null,
  });
}

/**
 * Make an edit undoable. Edits that share a `key` and follow each other within a second (typing,
 * nudging) become a single undo step, and so does one whole drag.
 */
export function commit(doc: Doc, o: { key?: string; selected?: number | null } = {}) {
  const { past, selected } = state;
  if (!state.doc || doc === state.doc) return;
  const now = performance.now();
  const joined =
    o.key !== undefined &&
    o.key === burst.key &&
    (o.key.startsWith('drag') || now - burst.at < 1000);
  burst = { key: o.key ?? '', at: now };
  set({
    doc,
    selected: o.selected === undefined ? selected : o.selected,
    past: joined && past.length ? past : [...past, { doc: state.doc, selected }].slice(-HISTORY),
    future: [],
    message: null,
  });
}

function travel(from: 'past' | 'future') {
  const step = state[from].at(-1);
  if (!step || !state.doc) return;
  burst = { key: '', at: 0 };
  const to = from === 'past' ? 'future' : 'past';
  set({
    ...step,
    [from]: state[from].slice(0, -1),
    [to]: [...state[to], { doc: state.doc, selected: state.selected }],
    message: null,
  } as Partial<State>);
}
export const undo = () => travel('past');
export const redo = () => travel('future');

/** Run an editing operation, turning a refusal into a message. */
export function attempt(fn: () => void) {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof EditError || e instanceof RangeError)) throw e;
    say(e.message, true);
  }
}

export function fix(uid?: number) {
  const { doc, profile } = state;
  if (!doc) return;
  const { doc: next, changes, notes } = applyFixes(doc, profile, uid);
  if (next === doc) return say('No safe automatic fix applies here.');
  commit(next);
  const n = changes.length;
  if (uid === undefined) set({ log: { changes, notes }, tab: 'changes' });
  say(
    [n ? `Changed ${n} caption${n === 1 ? '' : 's'}.` : '', ...notes, 'Undo with Ctrl+Z.']
      .filter(Boolean)
      .join(' '),
  );
}

export function save() {
  const { doc, name } = state;
  if (!doc) return;
  const url = URL.createObjectURL(new Blob([serialize(doc)], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name.replace(/\.[^.]*$/, '') + '.' + doc.format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  set({ saved: doc });
  say(`Saved ${a.download} to your downloads.`);
}

export const selectedCue = (): Cue | undefined =>
  state.doc ? cuesOf(state.doc).find((c) => c.uid === state.selected) : undefined;
