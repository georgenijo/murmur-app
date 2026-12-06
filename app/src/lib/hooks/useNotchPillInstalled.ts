import { useEffect, useState, type RefObject } from 'react';
import { isNotchPillInstalled } from '../dictation';

/**
 * Whether NotchPill is installed, rechecked when the window regains focus.
 * `enabled: false` skips the check (and reports false), so a surface that is
 * closed costs nothing. An inactive `activeRef` skips focus rechecks.
 */
export function useNotchPillInstalled(enabled = true, activeRef?: RefObject<boolean>): boolean {
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const refresh = () => {
      isNotchPillInstalled()
        .then((value) => {
          if (!cancelled) setInstalled(value);
        })
        .catch(() => {
          if (!cancelled) setInstalled(false);
        });
    };
    refresh();
    const onFocus = () => {
      if (activeRef && !activeRef.current) return;
      refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled, activeRef]);
  return enabled && installed;
}
