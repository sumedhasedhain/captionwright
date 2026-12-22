/** Playback time. Runs from the local video when there is one, and from a timer when there is not. */
import { useLayoutEffect, useState } from 'preact/hooks';

let video: HTMLVideoElement | null = null;
let now = 0;
let playing = false;
let stopAt = Infinity;
let last = 0;
let length = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function frame(t: number) {
  if (!playing) return;
  // A paused video that is still seeking reports the old time, so only trust it while it moves.
  if (video && !video.seeking) now = video.currentTime * 1000;
  else if (!video) now += t - last;
  last = t;
  if (now >= stopAt || (video?.ended ?? now >= length)) {
    now = Math.min(now, stopAt);
    pause();
  } else requestAnimationFrame(frame);
  emit();
}

export const time = () => now;

export function attach(v: HTMLVideoElement | null) {
  pause();
  video = v;
  if (v) v.currentTime = now / 1000;
}

/** Where playback ends when there is no video. */
export const setLength = (ms: number) => (length = ms);

export function seek(ms: number) {
  now = Math.max(0, ms);
  stopAt = Infinity;
  if (video) video.currentTime = now / 1000;
  emit();
}

export function pause() {
  playing = false;
  video?.pause();
  emit();
}

export function play(until = Infinity) {
  if (!video && now >= length) now = 0;
  stopAt = until;
  if (playing) return;
  playing = true;
  last = performance.now();
  // Playback can be refused, for example when the codec is unsupported.
  video?.play().catch(() => pause());
  requestAnimationFrame(frame);
  emit();
}

export const toggle = () => (playing ? pause() : play());

export function useClock(): { now: number; playing: boolean } {
  const [value, setValue] = useState({ now, playing });
  useLayoutEffect(() => {
    const l = () => setValue({ now, playing });
    listeners.add(l);
    l();
    return () => void listeners.delete(l);
  }, []);
  return value;
}
