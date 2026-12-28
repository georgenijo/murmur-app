import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { initDictation, configure, buildConfigureOptions } from '../dictation';
import { ownerStart } from '../dictationOwner';
import { Settings } from '../settings';

// Startup configures the last native-confirmed settings: an optimistic edit
// queued behind it must not be read (and rejected) before its own rollback.
export function useInitialization(
  getConfirmedSettings: () => Settings,
  getCurrentSettings: () => Settings,
) {
  // A page that replaced a released one adopts the running native state. Writing
  // it again could undo a menu bar change or disturb a recording in progress.
  const { resumed } = ownerStart();
  const [initialized, setInitialized] = useState(resumed);
  const [error, setError] = useState('');

  useEffect(() => {
    if (resumed) return;
    let cancelled = false;
    initDictation()
      .then(() => {
        if (cancelled) return;
        return configure(() => buildConfigureOptions(getConfirmedSettings()));
      })
      .then(() => {
        if (cancelled) return;
        return invoke('set_app_disabled', { disabled: getCurrentSettings().disabled }).catch(() => {});
      })
      .then(() => { if (!cancelled) setInitialized(true); })
      .catch((err) => { if (!cancelled) setError(String(err)); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run once on mount; read the latest settings when initialization finishes

  return { initialized, error };
}
