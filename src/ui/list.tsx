import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatTime, type Cue, type Format } from '../core/parse.ts';
import { cueMetrics, RULES, type Issue, type RuleId } from '../core/rules.ts';
import type { Profile } from '../core/profiles.ts';
import { Caption } from './caption.tsx';
import { load01, speedLabel } from './speed.tsx';

const ROW = 62;
const OVERSCAN = 6;

export type Filter = 'all' | 'problems' | RuleId;

interface Props {
  cues: Cue[];
  byCue: Map<number, Issue[]>;
  format: Format;
  profile: Profile;
  selected: number | null;
  filter: Filter;
  hits: Set<number> | null;
  onSelect(uid: number): void;
  onKey(e: KeyboardEvent): void;
}

export function CueList(p: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(600);

  const rows = useMemo(
    () =>
      p.cues
        .map((cue, index) => ({ cue, index }))
        .filter(({ cue }) => {
          // The selected caption stays listed after a fix, so it does not vanish mid-edit.
          if (cue.uid === p.selected) return true;
          if (p.hits && !p.hits.has(cue.uid)) return false;
          const issues = p.byCue.get(cue.uid);
          return (
            p.filter === 'all' ||
            (p.filter === 'problems'
              ? issues?.some((i) => i.severity !== 'info')
              : issues?.some((i) => i.rule === p.filter))
          );
        }),
    [p.cues, p.byCue, p.filter, p.hits, p.selected],
  );
  const at = rows.findIndex((r) => r.cue.uid === p.selected);

  useEffect(() => {
    const seen = new ResizeObserver(() => setHeight(box.current?.clientHeight ?? 600));
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = box.current!;
    if (at < 0) return;
    if (at * ROW < el.scrollTop) el.scrollTop = at * ROW;
    else if ((at + 1) * ROW > el.scrollTop + el.clientHeight)
      el.scrollTop = (at + 1) * ROW - el.clientHeight;
  }, [at, p.selected]);

  const go = (i: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (row) p.onSelect(row.cue.uid);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const page = Math.max(1, Math.floor(height / ROW) - 1);
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + page,
      PageUp: at - page,
      Home: 0,
      End: rows.length - 1,
    }[e.key];
    if (to === undefined || e.ctrlKey || e.metaKey || e.altKey) return p.onKey(e);
    e.preventDefault();
    go(to);
  };

  const from = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN);
  const shown = rows.slice(from, Math.ceil((scroll + height) / ROW) + OVERSCAN);

  return (
    <div
      id="cues"
      class="cues"
      ref={box}
      role="listbox"
      tabIndex={0}
      aria-label="Captions"
      aria-activedescendant={at >= 0 ? `cue-${p.selected}` : undefined}
      onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div class="cues-space" style={{ height: `${rows.length * ROW}px` }}>
        {shown.map(({ cue, index }, i) => (
          <Row
            key={cue.uid}
            {...p}
            cue={cue}
            index={index}
            top={(from + i) * ROW}
            position={from + i + 1}
            total={rows.length}
          />
        ))}
      </div>
      {rows.length === 0 && (
        <p class="cues-none">
          {p.cues.length === 0
            ? 'This file has no captions yet. Use Add to create the first one.'
            : p.hits
              ? 'No caption matches your search.'
              : 'No captions here have this problem.'}
        </p>
      )}
    </div>
  );
}

type RowProps = Props & {
  cue: Cue;
  index: number;
  top: number;
  position: number;
  total: number;
};

function Row({ cue, index, top, position, total, ...p }: RowProps) {
  const issues = p.byCue.get(cue.uid) ?? [];
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const level = errors ? 'error' : warnings ? 'warning' : 'ok';
  const { lines, chars } = cueMetrics(cue, p.format);
  const dense = lines.length > 2 || chars > 90;
  const load = load01(cue, p.format, p.profile);
  return (
    <div
      id={`cue-${cue.uid}`}
      class={`cue ${level}`}
      role="option"
      aria-selected={cue.uid === p.selected}
      aria-setsize={total}
      aria-posinset={position}
      style={{ top: `${top}px`, height: `${ROW}px` }}
      onClick={() => p.onSelect(cue.uid)}
    >
      <span class="cue-no">{index + 1}</span>
      <span class="cue-time">
        <span>{formatTime(cue.start, p.format)}</span>
        <span class="dim">{((cue.end - cue.start) / 1000).toFixed(2)} s</span>
      </span>
      <span class={`cue-text ${dense ? 'dense' : ''}`}>
        <span class="slab" dir="auto">
          {cue.text.trim() ? <Caption text={cue.text} format={p.format} /> : <i>empty</i>}
        </span>
      </span>
      <span class="cue-speed">
        <span class={load > 1 ? 'over' : ''}>{speedLabel(cue, p.format, p.profile)}</span>
        <span class="meter" aria-hidden="true">
          <span
            class={load > 1 ? 'over' : ''}
            style={{ width: `${Math.min(load / 2, 1) * 100}%` }}
          />
        </span>
      </span>
      <span class="cue-issues">
        {errors > 0 && <span class="count error">{errors}</span>}
        {warnings > 0 && <span class="count warning">{warnings}</span>}
        <span class="sr">
          {issues.length ? issues.map((i) => RULES[i.rule]).join(', ') : 'No problems'}
        </span>
      </span>
    </div>
  );
}
