import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { DictationStatus } from '../types';
import { useVoiceBars } from '../voiceMeter';

/** Bars in the notch's right wing. */
export const NOTCH_BAR_COUNT = 7;
/** Bars in the floating pill: few enough to leave the line of words its room. */
export const PILL_BAR_COUNT = 12;
/** Resting bar scale: a short tick rather than an empty slot. */
const REST_SCALE = 0.14;

export interface OverlayWaveform {
  /** Attach to each bar element via `ref={el => { barRefs.current[i] = el; }}`. */
  barRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
}

/**
 * Owns the `overlay-audio-level` listener and the voice meter (see
 * `voiceMeter.ts`). Bars keep a fixed layout box and animate only
 * `transform: scaleY`, written directly to the DOM each frame: no React
 * render, layout, or paint invalidation per frame. The loop runs while
 * recording and until the bars have sprung back to rest.
 */
export function useWaveform(status: DictationStatus, count: number = NOTCH_BAR_COUNT): OverlayWaveform {
  const audioLevelRef = useRef(0);
  const barRefs = useRef<(HTMLDivElement | null)[]>([]);
  const recording = status === 'recording';

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<number>('overlay-audio-level', (event) => {
      audioLevelRef.current = event.payload;
    }).then((fn) => {
      if (cancelled) { fn(); } else { unlisten = fn; }
    }).catch(() => {
      // Non-Tauri previews do not expose the native event bridge.
    });
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  // A late sample from the finished recording must not lift the next one.
  useEffect(() => { if (!recording) audioLevelRef.current = 0; }, [recording]);

  useVoiceBars(barRefs, audioLevelRef, recording, { count, rest: REST_SCALE });

  return { barRefs };
}
