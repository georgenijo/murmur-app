import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { reportHotkeysArmed } from '../dictationOwner';
import type { DictationKey } from '../settings';
import type { DictationStatus } from '../types';

interface UseDoubleTapToggleProps {
  enabled: boolean;
  initialized: boolean;
  accessibilityGranted: boolean | null;
  doubleTapKey: DictationKey;
  status: DictationStatus;
  onToggle: (gestureToken?: string) => void;
}

export function useDoubleTapToggle({ enabled, initialized, accessibilityGranted, doubleTapKey, status, onToggle }: UseDoubleTapToggleProps) {
  const onToggleRef = useRef(onToggle);
  useEffect(() => { onToggleRef.current = onToggle; }, [onToggle]);

  // Keep the backend in sync with recording state
  useEffect(() => {
    if (!enabled) return;
    invoke('set_keyboard_recording', {
      recording: status === 'recording' || status === 'starting',
    }).catch(() => {});
  }, [enabled, status]);

  useEffect(() => {
    if (!enabled || !initialized || !accessibilityGranted) return;

    let unlisten: (() => void) | null = null;
    let unlistenError: (() => void) | null = null;
    let cancelled = false;

    const setup = async () => {
      // Listen for double-tap events from the Rust backend
      unlisten = await listen<{ gestureToken?: string | null } | null>('double-tap-toggle', (event) => {
        onToggleRef.current(event?.payload?.gestureToken ?? undefined);
      });

      if (cancelled) {
        unlisten();
        return;
      }

      // If the rdev thread dies, wait briefly then attempt to restart it.
      unlistenError = await listen<string>('keyboard-listener-error', async () => {
        if (cancelled) return;
        await new Promise<void>((r) => setTimeout(r, 2000));
        if (!cancelled) {
          try {
            await invoke('start_keyboard_listener', { hotkey: doubleTapKey, mode: 'double_tap' });
          } catch (err) {
            console.error('Failed to restart double-tap listener after error:', err);
          }
        }
      });

      if (cancelled) {
        unlisten();
        unlistenError();
        return;
      }

      // Start the rdev listener
      try {
        await invoke('start_keyboard_listener', { hotkey: doubleTapKey, mode: 'double_tap' });
        if (cancelled) {
          invoke('stop_keyboard_listener').catch(() => {});
        } else {
          reportHotkeysArmed();
        }
      } catch (err) {
        console.error('Failed to start double-tap listener:', err);
      }
    };

    setup();

    return () => {
      cancelled = true;
      unlisten?.();
      unlistenError?.();
      invoke('stop_keyboard_listener').catch((err) => {
        console.warn('Failed to stop double-tap listener on cleanup:', err);
      });
    };
  }, [enabled, initialized, accessibilityGranted, doubleTapKey]);
}
