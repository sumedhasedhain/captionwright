import { useState } from 'preact/hooks';
import { formatTime, type Cue, type Doc } from '../core/parse.ts';
import { RULES, type Change } from '../core/rules.ts';
import { Caption } from './caption.tsx';
import { commit, type State } from './store.ts';

const PAGE = 100;
const same = (a: Cue, b: Cue) => a.start === b.start && a.end === b.end && a.text === b.text;

export function Changes({
  doc,
  cues,
  log,
  onSelect,
}: {
  doc: Doc;
  cues: Cue[];
  log: State['log'];
  onSelect(uid: number): void;
}) {
  const [limit, setLimit] = useState(PAGE);
  if (!log)
    return (
      <p class="clear">
        Safe fixes are listed here with the caption before and after, so you can check or revert
        each one.
      </p>
    );
  const now = new Map(cues.map((cue, i) => [cue.uid, { cue, no: i + 1 }]));
  return (
    <div class="changes">
      {log.notes.map((n) => (
        <p key={n} class="note">
          {n}
        </p>
      ))}
      <ol>
        {log.changes.slice(0, limit).map((c) => {
          const at = now.get(c.uid);
          return (
            <li key={c.uid}>
              <div class="change-head">
                <button class="link" disabled={!at} onClick={() => onSelect(c.uid)}>
                  {at ? `Caption ${at.no}` : 'Removed'}
                </button>
                <span>{c.rules.map((r) => RULES[r]).join(', ')}</span>
                {at && <Status c={c} cue={at.cue} doc={doc} no={at.no} />}
              </div>
              {c.faster && <p class="note">{c.faster}</p>}
              {same(c.before, c.after) ? (
                <p class="note">Timestamp rewritten in the standard form.</p>
              ) : (
                <>
                  <Side label="Before" cue={c.before} other={c.after} doc={doc} />
                  <Side label="After" cue={c.after} other={c.before} doc={doc} />
                </>
              )}
            </li>
          );
        })}
      </ol>
      {log.changes.length > limit && (
        <button onClick={() => setLimit(limit + PAGE)}>
          Show more ({log.changes.length - limit} left)
        </button>
      )}
    </div>
  );
}

function Status({ c, cue, doc, no }: { c: Change; cue: Cue; doc: Doc; no: number }) {
  if (same(c.before, c.after)) return null;
  if (same(cue, c.before)) return <span class="tag">reverted</span>;
  if (!same(cue, c.after)) return <span class="tag">edited since</span>;
  // Put the original cue back whole, so it is also written back byte for byte.
  const original = { ...c.before, label: cue.label };
  return (
    <button
      aria-label={`Revert caption ${no}`}
      onClick={() => commit({ ...doc, blocks: doc.blocks.map((b) => (b === cue ? original : b)) })}
    >
      Revert
    </button>
  );
}

function Side({ label, cue, other, doc }: { label: string; cue: Cue; other: Cue; doc: Doc }) {
  return (
    <div class={`side ${label.toLowerCase()}`}>
      <span class="label">{label}</span>
      <span class="side-body">
        <span
          class={`side-time ${cue.end === other.end && cue.start === other.start ? 'dim' : ''}`}
        >
          {formatTime(cue.start, doc.format)} → {formatTime(cue.end, doc.format)}
        </span>
        <span class={`slab ${cue.text === other.text ? 'same' : ''}`} dir="auto">
          <Caption text={cue.text} format={doc.format} />
        </span>
      </span>
    </div>
  );
}
