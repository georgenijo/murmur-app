import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { LidState } from '../settings';

function asLidState(value: unknown): LidState {
  return value === 'open' || value === 'closed' ? value : 'unknown';
}

/**
 * Whether the MacBook lid is open, as macOS reports it. `unknown` on a Mac
 * without a built-in display or before the first answer. The native side
 * re-reads the lid after every display change and emits only real changes.
 */
export function useLidState(enabled = true): LidState {
  const [lid, setLid] = useState<LidState>('unknown');
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    // Subscribe first so a change during the initial read is never lost; an
    // event always wins over a slower initial answer.
    let heard = false;
    void listen<unknown>('lid-state-changed', (event) => {
      heard = true;
      if (!cancelled) setLid(asLidState(event.payload));
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => {});
    invoke<unknown>('get_lid_state')
      .then((value) => {
        if (!cancelled && !heard) setLid(asLidState(value));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [enabled]);
  return enabled ? lid : 'unknown';
}
