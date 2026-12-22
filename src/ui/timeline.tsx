import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { updateCue } from '../core/edit.ts';
import { formatTime, type Cue, type Doc } from '../core/parse.ts';
import type { Profile } from '../core/profiles.ts';
import type { Issue } from '../core/rules.ts';
import { visibleText } from '../core/text.ts';
import { clip } from './caption.tsx';
import * as clock from './clock.ts';
import { commit, state } from './store.ts';
import { load01 } from './speed.tsx';

const MIN_ZOOM = 4;
const MAX_ZOOM = 400;
const SNAP_PX = 7;
const STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];

type Part = 'start' | 'end' | 'move';

interface Props {
  doc: Doc;
  cues: Cue[];
  byCue: Map<number, Issue[]>;
  profile: Profile;
  selected: number | null;
  onSelect(uid: number): void;
  onKey(e: KeyboardEvent): void;
}

export function Timeline(p: Props) {
  const { doc, cues, profile, selected } = p;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [zoom, setZoom] = useState(90); // pixels per second
  const [left, setLeft] = useState(0); // seconds at the left edge
  const { now, playing } = clock.useClock();

  const last = cues.reduce((m, c) => Math.max(m, c.end), 0);
  const total = Math.max(10, last / 1000 + 5);
  const span = width / zoom;
  const clampLeft = (s: number) => Math.max(0, Math.min(s, Math.max(0, total - span)));
  const cue = cues.find((c) => c.uid === selected);

  useLayoutEffect(() => {
    clock.setLength(last);
  }, [last]);
  useEffect(() => {
    const seen = new ResizeObserver(() => setWidth(box.current?.clientWidth || 1000));
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);

  // Bring a newly selected caption into view; do not move the view while its edges are dragged.
  useLayoutEffect(() => {
    if (!cue) return;
    const [a, b] = [cue.start / 1000, cue.end / 1000];
    if (a < left || b > left + span) setLeft(clampLeft(a - Math.max(0.5, (span - (b - a)) / 3)));
  }, [selected, width]);
  // Turn the page while playing.
  useEffect(() => {
    const t = now / 1000;
    if (playing && (t > left + span * 0.95 || t < left)) setLeft(clampLeft(t - span * 0.05));
  }, [now, playing]);

  const zoomBy = (factor: number, anchor = span / 2) => {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * factor));
    setZoom(z);
    setLeft(Math.max(0, left + anchor - (anchor * zoom) / z));
  };
  const at = (clientX: number) =>
    left + (clientX - box.current!.getBoundingClientRect().left) / zoom;

  useEffect(() => {
    const el = box.current!;
    // Registered by hand because wheel handlers must opt out of passive mode to stop the page.
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, at(e.clientX) - left);
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        setLeft(clampLeft(left + (e.deltaX || e.deltaY) / zoom));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const drag = (e: PointerEvent, target: Cue, part: Part) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    p.onSelect(target.uid);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const key = `drag-${target.uid}-${e.timeStamp}`;
    const others = cues.filter((c) => c.uid !== target.uid);
    const gap = Math.ceil((profile.minGapFrames * 1000) / profile.fps);
    const ends = [...others.map((c) => c.start - gap), clock.time()];
    const starts = [...others.map((c) => c.end + gap), clock.time()];
    const snap = (ms: number, points: number[]) => {
      const reach = (SNAP_PX / zoom) * 1000;
      let best = ms;
      let near = reach;
      for (const q of points) if (Math.abs(q - ms) < near) [near, best] = [Math.abs(q - ms), q];
      return best;
    };
    let moved = false;
    const onMove = (m: PointerEvent) => {
      const dx = m.clientX - x0;
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      const by = (dx / zoom) * 1000;
      const free = m.altKey;
      let { start, end } = target;
      const shortest = Math.round(1000 / profile.fps);
      if (part === 'start') {
        start = Math.min(free ? start + by : snap(start + by, starts), end - shortest);
      } else if (part === 'end') {
        end = Math.max(free ? end + by : snap(end + by, ends), start + shortest);
      } else {
        const length = end - start;
        const s = snap(start + by, starts);
        const f = snap(end + by, ends);
        start = free ? start + by : s !== start + by ? s : f - length;
        start = Math.max(0, start);
        end = start + length;
      }
      if (state.doc) commit(updateCue(state.doc, target.uid, { start, end }), { key });
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  const nudge = (part: 'start' | 'end') => (e: KeyboardEvent) => {
    const dir = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!cue || !dir) return;
    e.preventDefault();
    e.stopPropagation();
    nudgeCue(doc, cue, part, dir * (e.shiftKey ? 10 : 1), profile);
  };

  const step = STEPS.find((s) => s * zoom >= 70) ?? 60;
  const ticks: number[] = [];
  for (let t = Math.ceil(left / step) * step; t < left + span; t += step) ticks.push(t);
  const visible = cues.filter((c) => c.end / 1000 >= left && c.start / 1000 <= left + span);
  const x = (ms: number) => (ms / 1000 - left) * zoom;

  return (
    <section class="timeline" aria-label="Timeline">
      <Overview
        {...p}
        total={total}
        left={left}
        span={span}
        now={now}
        onJump={(s) => {
          clock.seek(s * 1000);
          setLeft(clampLeft(s - span / 2));
        }}
      />
      <div
        class="track"
        ref={box}
        tabIndex={0}
        role="group"
        aria-label="Timeline, selected caption"
        onKeyDown={p.onKey}
        onPointerDown={(e) => {
          if (e.button === 0) clock.seek(at(e.clientX) * 1000);
        }}
      >
        {ticks.map((t) => (
          <span key={t} class="tick" style={{ left: `${(t - left) * zoom}px` }}>
            {tickLabel(t, step)}
          </span>
        ))}
        {visible.map((c) => {
          const issues = p.byCue.get(c.uid);
          const bad = issues?.some((i) => i.severity === 'error');
          const on = c.uid === selected;
          const text = visibleText(clip(c.text), doc.format).replace(/\n/g, ' ');
          return (
            <div
              key={c.uid}
              class={`block ${on ? 'on' : ''} ${bad ? 'bad' : ''}`}
              style={{
                left: `${x(c.start)}px`,
                width: `${Math.max(3, ((c.end - c.start) / 1000) * zoom)}px`,
              }}
              onPointerDown={(e) => drag(e, c, 'move')}
            >
              <span class="block-text" dir="auto">
                {text}
              </span>
              {(['start', 'end'] as const).map((part) => (
                <span
                  key={part}
                  class={`handle ${part}`}
                  onPointerDown={(e) => drag(e, c, part)}
                  {...(on && {
                    role: 'slider',
                    tabIndex: 0,
                    'aria-label': part === 'start' ? 'In time' : 'Out time',
                    'aria-valuemin': 0,
                    'aria-valuemax': Math.round(total * 1000),
                    'aria-valuenow': c[part],
                    'aria-valuetext': formatTime(c[part], doc.format),
                    onKeyDown: nudge(part),
                  })}
                />
              ))}
            </div>
          );
        })}
        {now / 1000 >= left && now / 1000 <= left + span && (
          <span class="playhead" style={{ left: `${x(now)}px` }} />
        )}
      </div>
      <div class="zoom">
        <button onClick={() => zoomBy(1 / 1.5)} aria-label="Zoom out">
          −
        </button>
        <button onClick={() => zoomBy(1.5)} aria-label="Zoom in">
          +
        </button>
      </div>
    </section>
  );
}

export function nudgeCue(doc: Doc, cue: Cue, part: 'start' | 'end', frames: number, p: Profile) {
  const by = Math.round((frames * 1000) / p.fps);
  const shortest = Math.round(1000 / p.fps);
  const value =
    part === 'start'
      ? Math.min(cue.start + by, cue.end - shortest)
      : Math.max(cue.end + by, cue.start + shortest);
  commit(updateCue(doc, cue.uid, { [part]: value }), { key: `nudge-${part}-${cue.uid}` });
}

function tickLabel(s: number, step: number): string {
  const m = Math.floor(s / 60);
  const rest = (s - m * 60).toFixed(step < 1 ? (step === 0.25 ? 2 : 1) : 0);
  return `${m}:${rest.padStart(step < 1 ? (step === 0.25 ? 5 : 4) : 2, '0')}`;
}

/** The whole file at a glance: one bar per caption, as tall as its reading speed. */
function Overview({
  doc,
  cues,
  profile,
  total,
  left,
  span,
  now,
  onJump,
}: Props & {
  total: number;
  left: number;
  span: number;
  now: number;
  onJump(seconds: number): void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState([1000, 46]);
  const [over, setOver] = useState(0);

  useEffect(() => {
    const el = canvas.current!;
    const seen = new ResizeObserver(() => setSize([el.clientWidth || 1000, el.clientHeight || 46]));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  useEffect(() => {
    const el = canvas.current!;
    const [w, h] = size as [number, number];
    const scale = window.devicePixelRatio || 1;
    el.width = Math.round(w * scale);
    el.height = Math.round(h * scale);
    const g = el.getContext('2d')!;
    const css = getComputedStyle(el);
    const colour = (name: string) => css.getPropertyValue(name).trim();
    g.scale(scale, scale);
    let fast = 0;
    for (const c of cues) {
      const load = load01(c, doc.format, profile);
      if (load > 1) fast++;
      const tall = Math.max(2, Math.min(load / 2, 1) * h);
      g.fillStyle = load > 1 ? colour('--error') : colour('--quiet');
      const x = (c.start / 1000 / total) * w;
      g.fillRect(x, h - tall, Math.max(1, ((c.end - c.start) / 1000 / total) * w - 0.5), tall);
    }
    g.fillStyle = colour('--ink');
    for (let x = 0; x < w; x += 6) g.fillRect(x, Math.round(h / 2), 3, 1);
    setOver(fast);
  }, [cues, profile, size, total, doc.format]);

  const jump = (e: PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    onJump(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * total);
  };
  return (
    <div
      class="overview"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        jump(e);
      }}
      onPointerMove={(e) => e.buttons === 1 && jump(e)}
    >
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Reading speed across the file: ${over} of ${cues.length} captions are over the limit`}
      />
      <span
        class="window"
        style={{ left: `${(left / total) * 100}%`, width: `${Math.min(1, span / total) * 100}%` }}
      />
      <span class="playhead" style={{ left: `${Math.min(1, now / 1000 / total) * 100}%` }} />
      <span class="limit-label" aria-hidden="true">
        reading speed limit
      </span>
    </div>
  );
}
