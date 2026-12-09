import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useHeldWhileBusy } from './useHeldWhileBusy';

describe('useHeldWhileBusy', () => {
  let container: HTMLDivElement;
  let root: Root;
  const seen: string[] = [];

  function Probe({ value, idle }: { value: string; idle: boolean }) {
    seen.push(useHeldWhileBusy(value, idle));
    return null;
  }
  const render = (value: string, idle: boolean) => act(async () => root.render(<Probe value={value} idle={idle} />));
  const current = () => seen[seen.length - 1];

  beforeEach(() => {
    seen.length = 0;
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it('keeps the key that started a recording until the app is idle again', async () => {
    await render('fn', true);
    expect(current()).toBe('fn');
    // Recording starts, then the lid closes: the recording finishes on 🌐.
    await render('fn', false);
    await render('shift_l', false);
    expect(current()).toBe('fn');
    // Back to idle: the lid-closed key takes over.
    await render('shift_l', true);
    expect(current()).toBe('shift_l');
    // A later recording holds the new key.
    await render('fn', false);
    expect(current()).toBe('shift_l');
  });

  it('never shows a stale value once idle, even for one render', async () => {
    await render('fn', true);
    await render('shift_l', false);
    seen.length = 0;
    await render('shift_l', true);
    expect(seen).not.toContain('fn');
  });
});
