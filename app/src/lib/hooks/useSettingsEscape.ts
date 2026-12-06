import { useEffect } from 'react';

/** Anything that owns Escape while it is open: dialogs, menus, listboxes and
 *  the triggers of dropdowns and popovers. */
const OPEN_LAYER = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[aria-haspopup][aria-expanded="true"]',
  '[data-popup-open]',
].join(', ');

/**
 * Whether this Escape should close the Settings page. It must not steal the
 * key from an open dropdown, popover or dialog, from text being composed, or
 * from a text field the user is editing. The Settings search box is the one
 * field that qualifies once it is empty, because it clears itself first.
 */
export function shouldCloseSettingsOnEscape(event: KeyboardEvent, root: ParentNode = document): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (root.querySelector(OPEN_LAYER)) return false;
  const target = event.target instanceof Element ? event.target : null;
  const field = target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  if (!field) return true;
  return field instanceof HTMLInputElement && field.type === 'search' && field.value === '';
}

/** Escape closes Settings while it is open. Runs in the capture phase so it
 *  sees which layers are open before any of them handles the same key. */
export function useSettingsEscape(enabled: boolean, onClose: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldCloseSettingsOnEscape(event)) onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enabled, onClose]);
}
