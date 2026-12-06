import { expect } from 'vitest';

/** The field must not offer macOS spelling, autocorrect or capitalization. */
export function expectNoTextAssist(field: HTMLInputElement | null) {
  expect(field).not.toBeNull();
  expect(field!.getAttribute('spellcheck')).toBe('false');
  expect(field!.getAttribute('autocorrect')).toBe('off');
  expect(field!.getAttribute('autocapitalize')).toBe('off');
  expect(field!.getAttribute('autocomplete')).toBe('off');
}
