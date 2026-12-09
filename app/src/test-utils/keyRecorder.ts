import { act } from 'react';

/** A KeyRecorder field's accessible name: its text without the aria-hidden hints. */
export function keyFieldName(field: Element): string {
  const copy = field.cloneNode(true) as Element;
  for (const hidden of Array.from(copy.querySelectorAll('[aria-hidden="true"]'))) hidden.remove();
  return copy.textContent ?? '';
}

/** A KeyRecorder field's accessible description. */
export function keyFieldDescription(field: Element): string {
  return (field.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

/** Open a KeyRecorder field and let its native-capture attempt settle. */
export async function startKeyRecording(field: Element): Promise<void> {
  await act(async () => { (field as HTMLElement).click(); });
  // Microtasks only: some suites run on fake timers.
  await act(async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); });
}

/** A key event at the focused element, as a real key press arrives. */
export async function keyboardEvent(type: 'keydown' | 'keyup', init: KeyboardEventInit): Promise<void> {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  });
}

/** Record a trigger key through the webview fallback, e.g. `F12` or `AltLeft`. */
export async function recordTriggerKey(field: Element, code: string): Promise<void> {
  await startKeyRecording(field);
  await keyboardEvent('keydown', { code });
  await keyboardEvent('keyup', { code });
}

/** Record a shortcut through the webview fallback, e.g. `{ code: 'KeyV', metaKey: true, shiftKey: true }`. */
export async function recordShortcut(field: Element, init: KeyboardEventInit): Promise<void> {
  await startKeyRecording(field);
  await keyboardEvent('keydown', init);
  await keyboardEvent('keyup', init);
}
