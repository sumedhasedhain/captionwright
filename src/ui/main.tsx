import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import sample from '../../examples/lecture-auto.srt?raw';
import { findCues, replaceText, updateCue } from '../core/edit.ts';
import { CaptionFileError, decode, parse } from '../core/parse.ts';
import { PROFILES } from '../core/profiles.ts';
import { RULES, type RuleId } from '../core/rules.ts';
import { Changes } from './changes.tsx';
import * as clock from './clock.ts';
import { KeysDialog, LimitsDialog, TimingDialog } from './dialogs.tsx';
import { add, Editor, merge, remove, split } from './editor.tsx';
import { CueList, type Filter } from './list.tsx';
import { Preview } from './preview.tsx';
import {
  attempt,
  commit,
  fix,
  load,
  redo,
  save,
  say,
  selectedCue,
  set,
  state,
  undo,
  useAnalysis,
  useStore,
} from './store.ts';
import { nudgeCue, Timeline } from './timeline.tsx';
import './style.css';

const CAPTIONS = /\.(srt|vtt|txt)$/i;

function select(uid: number) {
  if (uid === state.selected) return;
  set({ selected: uid });
  const cue = selectedCue();
  if (cue) clock.seek(cue.start);
}

// Called in a microtask after a state change, focus lands after the re-render but before the next key.
const focus = (id: string) => document.getElementById(id)?.focus();

function playCue() {
  const cue = selectedCue();
  if (!cue) return;
  clock.seek(cue.start);
  clock.play(cue.end);
}

function App() {
  const s = useStore();
  const [video, setVideo] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const pickCaptions = useRef<HTMLInputElement>(null);
  const pickVideo = useRef<HTMLInputElement>(null);

  const openVideo = (file: File) => {
    if (video?.startsWith('blob:')) URL.revokeObjectURL(video);
    setVideo(URL.createObjectURL(file));
  };
  const openCaptions = async (file: File) => {
    if (state.doc !== state.saved && !confirm('Open another file and lose the unsaved changes?'))
      return;
    try {
      const { text, notice } = decode(new Uint8Array(await file.arrayBuffer()));
      load(parse(text, file.name), file.name, notice);
      clock.seek(selectedCue()?.start ?? 0);
      queueMicrotask(() => focus('cues'));
    } catch (e) {
      if (!(e instanceof CaptionFileError)) throw e;
      say(`${file.name}: ${e.message}`, true);
    }
  };
  const openAny = async (files: Iterable<File>) => {
    for (const f of files) {
      if (CAPTIONS.test(f.name)) await openCaptions(f);
      else if (f.type.startsWith('video/') || f.type.startsWith('audio/')) openVideo(f);
      else
        say(
          `${f.name} is not a caption or video file. Open an .srt or .vtt file, or a video.`,
          true,
        );
    }
  };
  const openSample = () => {
    load(
      parse(sample),
      'lecture-auto.srt',
      'Synthetic sample: the kind of captions speech recognition produces.',
    );
    setVideo('./sample-lecture.webm');
    clock.seek(selectedCue()?.start ?? 0);
    queueMicrotask(() => focus('cues'));
  };

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (state.doc !== state.saved) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  return (
    <div
      class={`app ${s.doc ? '' : 'blank'}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDropping(false);
        void openAny(e.dataTransfer?.files ?? []);
      }}
    >
      <input
        ref={pickCaptions}
        id="open-captions"
        type="file"
        hidden
        accept=".srt,.vtt,.txt"
        aria-label="Caption file"
        onChange={(e) => {
          void openAny(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
        }}
      />
      <input
        ref={pickVideo}
        id="open-video"
        type="file"
        hidden
        accept="video/*,audio/*"
        aria-label="Video file"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          if (f) openVideo(f);
          e.currentTarget.value = '';
        }}
      />
      {s.doc ? (
        <Workspace
          video={video}
          onCaptions={() => pickCaptions.current!.click()}
          onVideo={() => pickVideo.current!.click()}
        />
      ) : (
        <main class="open">
          <h1>captionwright</h1>
          <div class="open-slab">
            <p>Drop an .srt or .vtt file here</p>
            <p>to check it and repair it.</p>
          </div>
          <div class="row">
            <button class="strong" onClick={() => pickCaptions.current!.click()}>
              Open captions
            </button>
            <button onClick={openSample}>Open the sample lecture</button>
          </div>
          <p>Captions and video are read by this page only. Nothing is uploaded.</p>
          <Message />
        </main>
      )}
      {dropping && <div class="drop">Drop to open</div>}
    </div>
  );
}

function Message() {
  const { message } = useStore();
  return (
    <p class={`message ${message?.bad ? 'bad' : ''}`} role="status">
      {message && (
        <>
          <span>{message.text}</span>
          <button class="link" onClick={() => set({ message: null })} aria-label="Dismiss message">
            Dismiss
          </button>
        </>
      )}
    </p>
  );
}

function Workspace({
  video,
  onCaptions,
  onVideo,
}: {
  video: string | null;
  onCaptions(): void;
  onVideo(): void;
}) {
  const s = useStore();
  const doc = s.doc!;
  const { cues, byCue, file, issues, fixable } = useAnalysis(doc, s.profile);
  const [filter, setFilter] = useState<Filter>('all');
  const [dialog, setDialog] = useState<'timing' | 'limits' | 'keys' | null>(null);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const options = { matchCase, wholeWord };
  const hits = useMemo(
    () => (finding && query.trim() ? findCues(doc, query, options) : null),
    [doc, finding, query, matchCase, wholeWord],
  );

  const index = cues.findIndex((c) => c.uid === s.selected);
  const cue = cues[index];
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const counts = new Map<RuleId, number>();
  for (const i of issues)
    if (i.uid !== undefined) counts.set(i.rule, (counts.get(i.rule) ?? 0) + 1);

  const jump = (dir: 1 | -1, wanted: (uid: number) => boolean) => {
    for (let n = 1; n <= cues.length; n++) {
      const c = cues[(index + dir * n + cues.length * 2) % cues.length]!;
      if (wanted(c.uid)) return select(c.uid);
    }
  };
  const nextProblem = (dir: 1 | -1) =>
    jump(dir, (uid) => !!byCue.get(uid)?.some((i) => i.severity !== 'info'));

  // Single-key shortcuts only work while the list or timeline has focus (WCAG 2.1.4).
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = (patch: 'start' | 'end') => () => {
      if (!cue) return;
      const t = Math.round(clock.time());
      if (patch === 'start' ? t >= cue.end : t <= cue.start)
        return say(
          `The playhead is ${patch === 'start' ? 'after the out' : 'before the in'} time of this caption.`,
          true,
        );
      commit(updateCue(doc, cue.uid, { [patch]: t }));
    };
    const nudge = (part: 'start' | 'end', by: number) => () =>
      cue && nudgeCue(doc, cue, part, by, s.profile);
    const action: Record<string, () => unknown> = {
      Enter: () => focus('caption-text'),
      ' ': clock.toggle,
      p: playCue,
      '[': at('start'),
      ']': at('end'),
      ',': nudge('start', -1),
      '.': nudge('start', 1),
      '<': nudge('end', -1),
      '>': nudge('end', 1),
      f: () => cue && fix(cue.uid),
      n: add,
      s: split,
      m: merge,
      Delete: remove,
      '?': () => setDialog('keys'),
    };
    const run = action[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!run) return;
    e.preventDefault();
    run();
  };

  useLayoutEffect(() => {
    const onGlobal = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      // The search boxes keep the browser's own undo.
      if (mod && (key === 'z' || key === 'y') && (e.target as Element).closest('.find')) return;
      const run =
        mod && key === 'z'
          ? e.shiftKey
            ? redo
            : undo
          : mod && key === 'y'
            ? redo
            : mod && key === 's'
              ? save
              : mod && key === 'f'
                ? () => {
                    setFinding(true);
                    queueMicrotask(() => focus('find'));
                  }
                : e.key === 'F8'
                  ? () => nextProblem(e.shiftKey ? -1 : 1)
                  : e.key === 'F9'
                    ? playCue
                    : mod && e.key === 'Enter' && document.activeElement?.id === 'caption-text'
                      ? () => {
                          const next = cues[index + 1];
                          if (next) {
                            select(next.uid);
                            queueMicrotask(() => focus('caption-text'));
                          }
                        }
                      : e.key === 'Escape' && document.activeElement?.closest('.editor')
                        ? () => focus('cues')
                        : null;
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onGlobal);
    return () => window.removeEventListener('keydown', onGlobal);
  });

  const replace = (all: boolean) =>
    attempt(() => {
      const uid = all ? undefined : (s.selected ?? undefined);
      if (!all && (uid === undefined || !hits?.has(uid))) return jump(1, (u) => !!hits?.has(u));
      const out = replaceText(doc, query, replacement, options, uid);
      commit(out.doc);
      say(`Replaced ${out.count} ${out.count === 1 ? 'match' : 'matches'}.`);
    });

  return (
    <>
      <header class="bar">
        <h1>captionwright</h1>
        <div class="file">
          <span class="file-name">{s.name}</span>
          <span class="dim">{doc === s.saved ? `${cues.length} captions` : 'Unsaved changes'}</span>
        </div>
        <div class="group">
          <button onClick={onCaptions}>Open captions</button>
          <button onClick={onVideo}>Open video</button>
        </div>
        <div class="group">
          <button onClick={undo} disabled={!s.past.length} title="Ctrl+Z">
            Undo
          </button>
          <button onClick={redo} disabled={!s.future.length} title="Ctrl+Shift+Z">
            Redo
          </button>
        </div>
        <div class="group end">
          <button onClick={() => setDialog('keys')}>Keyboard</button>
          <button onClick={save} title="Ctrl+S">
            Save file
          </button>
        </div>
      </header>

      <section class="verdict" aria-label="Result">
        <p>
          <strong class={errors ? 'over' : ''}>
            {errors} {errors === 1 ? 'error' : 'errors'}
          </strong>
          , {warnings} {warnings === 1 ? 'warning' : 'warnings'}
        </p>
        <label class="inline">
          <span>against</span>
          <select
            aria-label="Guideline"
            value={s.profile.id}
            onChange={(e) =>
              set({ profile: PROFILES.find((p) => p.id === e.currentTarget.value)! })
            }
          >
            {PROFILES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === s.profile.id ? s.profile.name : p.name}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => setDialog('limits')}>Limits</button>
        <button onClick={() => setDialog('timing')} disabled={!cues.length}>
          Shift or fix drift
        </button>
        <Message />
        <button class="strong fix-all" onClick={() => fix()} disabled={!fixable}>
          {fixable
            ? `Fix ${fixable} safe ${fixable === 1 ? 'problem' : 'problems'}`
            : 'No safe fixes left'}
        </button>
      </section>

      <main class="work">
        <section class="left" aria-label="Caption list">
          <div class="list-head">
            <label class="inline">
              <span>Show</span>
              <select value={filter} onChange={(e) => setFilter(e.currentTarget.value as Filter)}>
                <option value="all">All captions ({cues.length})</option>
                <option value="problems">
                  With problems (
                  {cues.filter((c) => byCue.get(c.uid)?.some((i) => i.severity !== 'info')).length})
                </option>
                {filter !== 'all' && filter !== 'problems' && !counts.has(filter) && (
                  <option value={filter}>{RULES[filter]} (0)</option>
                )}
                {[...counts]
                  .sort((a, b) => b[1] - a[1])
                  .map(([r, n]) => (
                    <option key={r} value={r}>
                      {RULES[r]} ({n})
                    </option>
                  ))}
              </select>
            </label>
            <button onClick={() => nextProblem(1)} disabled={!errors && !warnings} title="F8">
              Next problem
            </button>
            <button
              aria-expanded={finding}
              onClick={() => {
                setFinding(!finding);
                if (!finding) queueMicrotask(() => focus('find'));
              }}
              title="Ctrl+F"
            >
              Find and replace
            </button>
          </div>
          {finding && (
            <form
              class="find"
              onSubmit={(e) => {
                e.preventDefault();
                jump(1, (u) => !!hits?.has(u));
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                setFinding(false);
                focus('cues');
              }}
            >
              <input
                id="find"
                type="text"
                placeholder="Find"
                aria-label="Find"
                value={query}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
              <input
                type="text"
                placeholder="Replace with"
                aria-label="Replace with"
                value={replacement}
                onInput={(e) => setReplacement(e.currentTarget.value)}
              />
              <button disabled={!hits?.size}>Next</button>
              <button type="button" disabled={!hits?.size} onClick={() => replace(false)}>
                Replace
              </button>
              <button type="button" disabled={!hits?.size} onClick={() => replace(true)}>
                Replace all
              </button>
              <label class="inline">
                <input
                  type="checkbox"
                  checked={matchCase}
                  onChange={(e) => setMatchCase(e.currentTarget.checked)}
                />
                <span>Match case</span>
              </label>
              <label class="inline">
                <input
                  type="checkbox"
                  checked={wholeWord}
                  onChange={(e) => setWholeWord(e.currentTarget.checked)}
                />
                <span>Whole words</span>
              </label>
              <output class="dim">{query.trim() ? `${hits?.size ?? 0} captions match` : ''}</output>
            </form>
          )}
          {file.length > 0 && (
            <details class="file-issues" open={file.some((i) => i.severity === 'error')}>
              <summary>
                {file.length} {file.length === 1 ? 'note' : 'notes'} about the whole file
              </summary>
              <ul>
                {file.map((i) => (
                  <li key={i.message} class={i.severity}>
                    <strong>{RULES[i.rule]}.</strong> {i.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <CueList
            cues={cues}
            byCue={byCue}
            format={doc.format}
            profile={s.profile}
            selected={s.selected}
            filter={filter}
            hits={hits}
            onSelect={select}
            onKey={onKey}
          />
        </section>

        <div class="right">
          <Preview cues={cues} format={doc.format} video={video} cue={cue} onVideo={onVideo} />
          <div class="tabs" role="tablist" aria-label="Details">
            {(['caption', 'changes'] as const).map((t) => (
              <button
                key={t}
                role="tab"
                id={`tab-${t}`}
                aria-selected={s.tab === t}
                aria-controls="panel"
                tabIndex={s.tab === t ? 0 : -1}
                onClick={() => set({ tab: t })}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                  const other = t === 'caption' ? 'changes' : 'caption';
                  set({ tab: other });
                  focus(`tab-${other}`);
                }}
              >
                {t === 'caption'
                  ? 'Selected caption'
                  : `Before and after${s.log ? ` (${s.log.changes.length})` : ''}`}
              </button>
            ))}
          </div>
          <div
            id="panel"
            role="tabpanel"
            aria-labelledby={`tab-${s.tab}`}
            tabIndex={0}
            class="panel"
          >
            {s.tab === 'changes' ? (
              <Changes
                doc={doc}
                cues={cues}
                log={s.log}
                onSelect={(uid) => {
                  select(uid);
                  set({ tab: 'caption' });
                }}
              />
            ) : cue ? (
              <Editor
                doc={doc}
                cue={cue}
                issues={byCue.get(cue.uid) ?? []}
                profile={s.profile}
                index={index}
                total={cues.length}
              />
            ) : (
              <div class="clear">
                <p>No caption is selected.</p>
                <button onClick={add}>Add a caption at the playhead</button>
              </div>
            )}
          </div>
        </div>
      </main>

      <Timeline
        doc={doc}
        cues={cues}
        byCue={byCue}
        profile={s.profile}
        selected={s.selected}
        onSelect={select}
        onKey={onKey}
      />

      {dialog === 'timing' && (
        <TimingDialog doc={doc} cues={cues} cue={cue} onClose={() => setDialog(null)} />
      )}
      {dialog === 'limits' && <LimitsDialog profile={s.profile} onClose={() => setDialog(null)} />}
      {dialog === 'keys' && <KeysDialog onClose={() => setDialog(null)} />}
    </>
  );
}

render(<App />, document.getElementById('app')!);
