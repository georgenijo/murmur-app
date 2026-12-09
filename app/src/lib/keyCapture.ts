import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { KeyCaptureKind, KeyRefusal } from './keys';

export type KeyCaptureResult =
  | { outcome: 'key'; id: string }
  | { outcome: 'refused'; reason: KeyRefusal }
  | { outcome: 'cancelled' };

interface NativeCaptureEvent {
  token: number;
  outcome: KeyCaptureResult['outcome'];
  id?: string;
  reason?: KeyRefusal;
}

interface NativeProgressEvent {
  token: number;
  partial: string;
}

export interface KeyCaptureSession {
  cancel: () => void;
}

interface Handlers {
  onProgress: (partial: string) => void;
  onResult: (result: KeyCaptureResult) => void;
}

const REFUSALS: ReadonlySet<string> = new Set(['types_text', 'unsupported', 'combination', 'needs_modifier', 'reserved']);

function toResult(event: NativeCaptureEvent): KeyCaptureResult | null {
  if (event.outcome === 'key' && typeof event.id === 'string') return { outcome: 'key', id: event.id };
  if (event.outcome === 'refused' && typeof event.reason === 'string' && REFUSALS.has(event.reason)) {
    return { outcome: 'refused', reason: event.reason };
  }
  if (event.outcome === 'cancelled') return { outcome: 'cancelled' };
  return null;
}

/** True inside the app; false in a browser or when the bridge is unavailable. */
export function inNativeApp(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

/**
 * Ask the native key listener to record the next key. Only the listener sees
 * 🌐 and tells left from right reliably, and what it records is exactly what
 * it will match later. Resolves to null when native capture is unavailable
 * (not in the app, or Accessibility is not granted); the caller then records
 * from the webview's own keyboard events instead.
 */
export async function startNativeKeyCapture(
  kind: KeyCaptureKind,
  handlers: Handlers,
): Promise<KeyCaptureSession | null> {
  if (!inNativeApp()) return null;
  let token: number | null = null;
  let finished = false;
  const early: Array<() => void> = [];
  const unlisteners: Array<() => void> = [];
  const stopListening = () => {
    for (const stop of unlisteners.splice(0)) stop();
  };
  const finish = (result: KeyCaptureResult) => {
    if (finished) return;
    finished = true;
    stopListening();
    handlers.onResult(result);
  };

  try {
    unlisteners.push(await listen<NativeCaptureEvent>('key-capture', (event) => {
      const handle = () => {
        if (event.payload.token !== token) return;
        const result = toResult(event.payload);
        if (result) finish(result);
      };
      if (token === null) early.push(handle); else handle();
    }));
    unlisteners.push(await listen<NativeProgressEvent>('key-capture-progress', (event) => {
      const handle = () => {
        if (event.payload.token === token && !finished) handlers.onProgress(event.payload.partial ?? '');
      };
      if (token === null) early.push(handle); else handle();
    }));
    const started = await invoke<unknown>('begin_key_capture', { kind });
    if (typeof started !== 'number') throw new Error('Native key capture is unavailable.');
    token = started;
  } catch {
    stopListening();
    return null;
  }
  for (const handle of early.splice(0)) handle();

  return {
    cancel: () => {
      if (finished) return;
      finished = true;
      stopListening();
      invoke('cancel_key_capture', { token }).catch(() => {});
    },
  };
}
