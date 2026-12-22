/** Limits taken from published guidelines. Sources and gaps are recorded in docs/rules.md. */

export interface Profile {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  /** What a user should know about where these figures come from. */
  readonly note?: string;
  /** Characters per second, spaces included. */
  readonly maxCps: number | null;
  /** Words per minute. */
  readonly maxWpm: number | null;
  readonly maxLineChars: number | null;
  readonly maxLines: number;
  /** Milliseconds; fractions are allowed because guidelines count frames. */
  readonly minDuration: number | null;
  readonly maxDuration: number | null;
  /** Smallest gap between captions, in frames at `fps`. */
  readonly minGapFrames: number;
  /** Gaps shorter than this should be closed to the minimum gap. Milliseconds. */
  readonly closeGapsUnder: number | null;
  readonly fps: number;
  /** Rules the guideline words as a preference; they are reported as warnings. */
  readonly advice: readonly string[];
}

const NETFLIX = {
  source:
    'https://partnerhelp.netflixstudios.com/hc/en-us/articles/217350977-English-USA-Timed-Text-Style-Guide',
  maxCps: 20,
  maxWpm: null,
  maxLineChars: 42,
  maxLines: 2,
  minDuration: 5000 / 6,
  maxDuration: 7000,
  minGapFrames: 2,
  closeGapsUnder: 500,
  fps: 24,
  advice: [],
};

const DCMP = {
  source: 'https://dcmp.org/learn/captioningkey/601',
  note: 'The Captioning Key names no line length, so none is checked.',
  maxCps: null,
  maxLineChars: null,
  maxLines: 2,
  minDuration: 4000 / 3,
  maxDuration: 6000,
  minGapFrames: 0,
  closeGapsUnder: null,
  fps: 30,
  advice: ['lines'],
};

export const PROFILES: readonly Profile[] = [
  { id: 'netflix', name: 'Netflix English, adult', ...NETFLIX },
  { id: 'netflix-children', name: 'Netflix English, children', ...NETFLIX, maxCps: 17 },
  {
    id: 'bbc',
    name: 'BBC (unconfirmed)',
    source: 'https://www.bbc.co.uk/accessibility/forproducts/guides/subtitles/',
    note: 'Taken from published summaries, not from the BBC page itself, which could not be read while this preset was made. Check it before relying on it. The BBC gives online line length as a share of the picture; 37 characters is the broadcast figure.',
    maxCps: null,
    maxWpm: 180,
    maxLineChars: 37,
    maxLines: 2,
    minDuration: null,
    maxDuration: null,
    minGapFrames: 0,
    closeGapsUnder: null,
    fps: 25,
    advice: ['speed', 'line-length', 'lines'],
  },
  { id: 'dcmp-lower', name: 'DCMP, lower-level learners', ...DCMP, maxWpm: 130 },
  { id: 'dcmp-middle', name: 'DCMP, middle-level learners', ...DCMP, maxWpm: 140 },
  { id: 'dcmp-upper', name: 'DCMP, upper-level learners', ...DCMP, maxWpm: 160 },
];

/** Adjustable limits: [lowest, highest, may be switched off]. */
export const LIMITS = {
  maxCps: [1, 100, true],
  maxWpm: [20, 1000, true],
  maxLineChars: [10, 200, true],
  maxLines: [1, 10, false],
  minDuration: [0, 60000, true],
  maxDuration: [500, 600000, true],
  minGapFrames: [0, 100, false],
  closeGapsUnder: [0, 5000, true],
  fps: [1, 240, false],
} as const satisfies Partial<Record<keyof Profile, readonly [number, number, boolean]>>;

export type LimitKey = keyof typeof LIMITS;

/** Apply one override, rejecting anything out of range. `null` or "off" switches a limit off. */
export function withLimit(profile: Profile, key: string, value: string | number | null): Profile {
  if (!Object.hasOwn(LIMITS, key))
    throw new RangeError(`Unknown limit "${key}". Use one of: ${Object.keys(LIMITS).join(', ')}.`);
  const [min, max, optional] = LIMITS[key as LimitKey];
  if (value === null || value === 'off') {
    if (!optional) throw new RangeError(`${key} cannot be switched off.`);
    return { ...profile, [key]: null };
  }
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  const whole = key === 'maxLines' || key === 'minGapFrames' || key === 'maxLineChars';
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n)))
    throw new RangeError(
      `${key} must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}${optional ? ', or off' : ''}.`,
    );
  const next = { ...profile, [key]: n };
  if (next.minDuration !== null && next.maxDuration !== null && next.minDuration > next.maxDuration)
    throw new RangeError('minDuration must not be longer than maxDuration.');
  return next;
}
