import type { ComponentChildren, VNode } from 'preact';
import type { Format } from '../core/parse.ts';
import { tokenize } from '../core/text.ts';

const STYLED: Record<string, 'i' | 'b' | 'u'> = { i: 'i', b: 'b', u: 'u' };

/** More than fits on any screen. Laying out megabytes of text would freeze the page. */
const CLIP = 1000;
export const clip = (text: string) => (text.length > CLIP ? text.slice(0, CLIP) + '…' : text);

/** Caption text as viewers see it. Untrusted input only ever becomes text nodes and i, b, u elements. */
export function Caption({ text, format }: { text: string; format: Format }) {
  const root: ComponentChildren[] = [];
  const stack: { tag: string; children: ComponentChildren[] }[] = [{ tag: '', children: root }];
  const close = () => {
    const done = stack.pop()!;
    const Tag = STYLED[done.tag]!;
    stack.at(-1)!.children.push((<Tag>{done.children}</Tag>) as VNode);
  };
  for (const t of tokenize(clip(text), format)) {
    if (t.kind === 'text') {
      stack.at(-1)!.children.push(t.visible);
      continue;
    }
    const m = /^<(\/?)([a-z]+)/i.exec(t.raw);
    const tag = m?.[2]?.toLowerCase() ?? '';
    if (!STYLED[tag]) continue;
    if (!m![1]) stack.push({ tag, children: [] });
    else if (stack.length > 1 && stack.at(-1)!.tag === tag) close();
  }
  while (stack.length > 1) close();
  return <>{root}</>;
}
