import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DictationStatus } from '../types';
import type { FinishedDelivery } from './useOverlayRuntime';
import { FINISH_DONE_MS, FINISH_NOTICE_MS, useOverlayFinish } from './useOverlayFinish';

describe('overlay finish ownership', () => {
  let root: Root; let container: HTMLDivElement;
  function Harness({ status, delivery, cancelled }: { status: DictationStatus; delivery: FinishedDelivery; cancelled: boolean }) {
    return <span>{String(useOverlayFinish(status, delivery, cancelled))}</span>;
  }
  const render = async (status: DictationStatus, delivery: FinishedDelivery = 'autoPastePosted', cancelled = false) => {
    await act(async () => root.render(<Harness status={status} delivery={delivery} cancelled={cancelled} />));
  };
  beforeEach(() => { vi.useFakeTimers(); container = document.createElement('div'); root = createRoot(container); });
  afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });

  it('holds Done only for 400ms after a posted paste, never after an ordinary stop', async () => {
    await render('recording'); await render('idle'); expect(container.textContent).toBe('null');
    await render('processing'); await render('idle'); expect(container.textContent).toBe('done');
    await act(async () => vi.advanceTimersByTime(FINISH_DONE_MS - 1)); expect(container.textContent).toBe('done');
    await act(async () => vi.advanceTimersByTime(1)); expect(container.textContent).toBe('null');
  });

  it.each<[FinishedDelivery, string]>([
    // no_speech, too short and failed transcriptions deliver nothing.
    [null, 'nothing'],
    ['clipboardWriteFailed', 'notPasted'],
    ['unconfirmed', 'unconfirmed'],
  ])('never calls a %s ending Done, and holds it long enough to read', async (delivery, finish) => {
    await render('recording', null); await render('processing', null);
    await render('processing', delivery); await render('idle', delivery);
    expect(container.textContent).toBe(finish);
    await act(async () => vi.advanceTimersByTime(FINISH_NOTICE_MS - 1)); expect(container.textContent).toBe(finish);
    await act(async () => vi.advanceTimersByTime(1)); expect(container.textContent).toBe('null');
  });

  it('leaves a copied-only ending to its manual-paste cue, and claims nothing when outcomes are unknown', async () => {
    await render('processing', 'clipboardOnly'); await render('idle', 'clipboardOnly');
    expect(container.textContent).toBe('null');
    await render('processing', 'unknown'); await render('idle', 'unknown');
    expect(container.textContent).toBe('null');
  });

  it('gives way to a cancel and does not return when the Cancelled flash ends', async () => {
    await render('processing', null); await render('idle', null);
    expect(container.textContent).toBe('nothing');
    await render('idle', null, true); expect(container.textContent).toBe('null');
    await act(async () => vi.advanceTimersByTime(800));
    await render('idle', null, false); expect(container.textContent).toBe('null');
  });

  it('cancels a finish timer on immediate restart and cannot clear a newer finish', async () => {
    await render('processing'); await render('idle');
    await act(async () => vi.advanceTimersByTime(200));
    await render('starting'); expect(container.textContent).toBe('null');
    await render('recording'); await render('processing'); await render('idle');
    await act(async () => vi.advanceTimersByTime(200)); expect(container.textContent).toBe('done');
    await act(async () => vi.advanceTimersByTime(200)); expect(container.textContent).toBe('null');
  });
});
