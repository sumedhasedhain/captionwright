import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatTime, type Cue, type Format } from '../core/parse.ts';
import { Caption } from './caption.tsx';
import * as clock from './clock.ts';

export function Preview({
  cues,
  format,
  video,
  cue,
  onVideo,
}: {
  cues: Cue[];
  format: Format;
  video: string | null;
  cue: Cue | undefined;
  onVideo(): void;
}) {
  const { now, playing } = clock.useClock();
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  // Before the next event: a late attach would stop playback that has just begun.
  useLayoutEffect(() => {
    setFailed(false);
    clock.attach(ref.current);
    return () => clock.attach(null);
  }, [video]);
  const active = cues.filter((c) => c.start <= now && now < c.end);
  return (
    <section class="preview" aria-label="Preview">
      <div class="screen">
        {video && (
          // Captions are drawn over the video below, from the text being edited.
          <video
            ref={ref}
            src={video}
            playsInline
            preload="auto"
            onError={() => setFailed(true)}
            onClick={clock.toggle}
          />
        )}
        {(!video || failed) && (
          <p class="no-video">
            {failed
              ? 'This browser cannot play that video. Try an MP4 (H.264) or WebM file.'
              : 'No video open. Captions still play in real time.'}{' '}
            <button onClick={onVideo}>Open video</button>
          </p>
        )}
        <div class="overlay">
          {active.map((c) => (
            <p key={c.uid} class="slab" dir="auto">
              <Caption text={c.text} format={format} />
            </p>
          ))}
        </div>
      </div>
      <div class="transport">
        <button onClick={clock.toggle} class="play">
          {playing ? 'Pause' : 'Play'}
        </button>
        <button
          onClick={() => cue && (clock.seek(cue.start), clock.play(cue.end))}
          disabled={!cue}
          title="Play only the selected caption (P, or F9 anywhere)"
        >
          Play caption
        </button>
        <button onClick={() => clock.seek(clock.time() - 2000)} title="Back 2 seconds">
          −2 s
        </button>
        <button onClick={() => clock.seek(clock.time() + 2000)} title="Forward 2 seconds">
          +2 s
        </button>
        <span class="now" role="timer" aria-label="Playhead">
          {formatTime(Math.round(now), format)}
        </span>
      </div>
    </section>
  );
}
