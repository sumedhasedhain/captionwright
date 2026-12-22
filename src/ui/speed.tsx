import type { Cue, Format } from '../core/parse.ts';
import type { Profile } from '../core/profiles.ts';
import { cps, wpm } from '../core/rules.ts';

/** Reading speed as a share of the limit: 1 is exactly on it. */
export function load01(cue: Cue, format: Format, p: Profile): number {
  return Math.max(
    p.maxCps ? cps(cue, format) / p.maxCps : 0,
    p.maxWpm ? wpm(cue, format) / p.maxWpm : 0,
  );
}

/** The unit follows the guideline: words per minute only where that is what it limits. */
export const inWords = (p: Profile) => p.maxCps === null && p.maxWpm !== null;

export function speedLabel(cue: Cue, format: Format, p: Profile): string {
  const v = inWords(p) ? wpm(cue, format) : cps(cue, format);
  if (!Number.isFinite(v)) return 'no time';
  return inWords(p) ? `${Math.round(v)} wpm` : `${v.toFixed(1)} cps`;
}
