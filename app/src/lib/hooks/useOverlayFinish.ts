import { useEffect, useRef, useState } from 'react';
import type { DictationStatus } from '../types';
import type { FinishedDelivery } from './useOverlayRuntime';

/** How a dictation ended, as the idle pill says it. A copied-only delivery has
 * no finish: its own manual-paste cue owns the pill. */
export type OverlayFinish = 'done' | 'nothing' | 'notPasted' | 'unconfirmed';

/** Success keeps the short centre-out finish; any other ending holds long enough to read. */
export const FINISH_DONE_MS = 400;
export const FINISH_NOTICE_MS = 1500;

/** Only a posted paste is "Done". No delivery at all (no speech, too short, a
 * failed transcription) is "Nothing"; a delivery that did not land warns. */
export function finishFor(delivery: FinishedDelivery): OverlayFinish | null {
  switch (delivery) {
    case 'autoPastePosted': return 'done';
    case 'clipboardOnly': return null;
    case 'clipboardWriteFailed': return 'notPasted';
    case 'unconfirmed': return 'unconfirmed';
    // The outcome listener is down: claim neither success nor failure.
    case 'unknown': return null;
    case null: return 'nothing';
  }
}

/**
 * The finish cue for a processing → idle transition, chosen from the latest
 * recording's delivery outcome (Rust emits it before `idle`). A cancel ends it
 * (its own cue says "Cancelled"), and a restart drops it at once.
 */
export function useOverlayFinish(
  status: DictationStatus,
  delivery: FinishedDelivery,
  cancelled: boolean,
): OverlayFinish | null {
  const previous = useRef(status);
  const deliveryRef = useRef(delivery);
  const [holding, setHolding] = useState(false);
  const completing = status === 'idle' && previous.current === 'processing';
  // Declared before the status effect so a same-commit outcome is seen there.
  useEffect(() => { deliveryRef.current = delivery; }, [delivery]);
  useEffect(() => {
    const completed = previous.current === 'processing' && status === 'idle';
    previous.current = status;
    setHolding(completed);
    if (!completed) return;
    const hold = finishFor(deliveryRef.current) === 'done' ? FINISH_DONE_MS : FINISH_NOTICE_MS;
    const timer = setTimeout(() => setHolding(false), hold);
    return () => clearTimeout(timer);
  }, [status]);
  useEffect(() => { if (cancelled) setHolding(false); }, [cancelled]);
  if (status !== 'idle' || cancelled || !(holding || completing)) return null;
  return finishFor(delivery);
}
