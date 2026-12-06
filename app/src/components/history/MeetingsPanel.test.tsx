import { expectNoTextAssist } from '../../test-utils/textAssist';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useMeetings } from '../../lib/hooks/useMeetings';
import type { MeetingAudioController } from '../../lib/hooks/useMeetingAudio';
import type { MeetingDetail } from '../../lib/meetings';

const audioMocks = vi.hoisted(() => ({
  controller: null as MeetingAudioController | null,
}));

vi.mock('../../lib/hooks/useMeetingAudio', () => ({
  useMeetingAudio: () => audioMocks.controller,
}));

import { MeetingsPanel } from './MeetingsPanel';

const detail: MeetingDetail = {
  session: {
    id: 'retained-meeting', title: 'Synthetic retained meeting', titleSource: 'manual', attendees: [],
    startedAtMs: 1, endedAtMs: 4_001, status: 'complete', modelName: 'base.en', language: 'en',
    smartPunctuation: true, retainAudio: true, durationMs: 4_000, segmentCount: 1,
    preview: 'Retained evidence', errorCode: null,
  },
  segments: [{
    id: 11, sessionId: 'retained-meeting', speaker: 'me', remoteSpeakerId: null, sequence: 0,
    startMs: 1_000, endMs: 2_000, status: 'final', text: 'Retained evidence',
    audioAvailable: true, errorCode: null,
  }],
  labels: { me: 'Me', them: 'Them' },
  remoteSpeakers: [], generated: null, review: null, activeDocument: null, activeOrigin: null,
};

function audioController(invalidate: () => void): MeetingAudioController {
  return {
    status: 'ready', unavailableReason: null, error: null, durationMs: 4_000,
    positionMs: 0, channel: 'all', playAll: vi.fn(), playSegment: vi.fn(), play: vi.fn(),
    pause: vi.fn(), seek: vi.fn(), setChannel: vi.fn(), invalidate, retry: vi.fn(),
  };
}

function meetingsController(remove: (id: string) => Promise<boolean>): ReturnType<typeof useMeetings> {
  return {
    status: {
      generation: 0, sessionId: null, phase: 'idle', elapsedMs: 0, microphoneActive: false,
      systemAudioActive: false, echoCancellation: { state: 'off' }, errorCode: null,
    },
    permission: 'granted', access: null,
    page: { sessions: [detail.session], searchMatches: {}, total: 1, offset: 0, limit: 50 },
    detail, appliedQuery: '', liveSegments: [], loading: false, loadingMore: false, hasMore: false, loadMore: vi.fn(), error: null,
    refresh: vi.fn(), select: vi.fn(), start: vi.fn(), stop: vi.fn(), requestPermission: vi.fn(),
    openSystemAudioPreferences: vi.fn(), copy: vi.fn(), copyTranscript: vi.fn(), exportReview: vi.fn(), previewBundle: vi.fn(), exportBundle: vi.fn(), saveReview: vi.fn(),
    saveMetadata: vi.fn(), applyCalendarEvent: vi.fn(),
    renameRemoteSpeaker: vi.fn(), remove, clear: vi.fn(),
  };
}

describe('MeetingsPanel retained audio deletion', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    audioMocks.controller = audioController(vi.fn());
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('shows content-free matching field labels and keeps the result selectable', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.appliedQuery = 'reviewonly';
    meetings.page.searchMatches = { [detail.session.id]: ['decision', 'action_item'] };
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.textContent).toContain('Matches: Decision, Action item');
    const result = container.querySelector<HTMLButtonElement>('button[aria-current="true"]')!;
    await act(async () => result.click());
    expect(meetings.select).toHaveBeenCalledWith(detail.session.id);
  });

  it('distinguishes an empty search from an empty meeting history', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.appliedQuery = 'missing';
    meetings.page = { sessions: [], searchMatches: {}, total: 0, offset: 0, limit: 50 };
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.textContent).toContain('No meetings match this search.');
    expect(container.textContent).not.toContain('No meeting transcripts yet.');
    meetings.appliedQuery = '';
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.textContent).toContain('No meeting transcripts yet.');
  });

  it('shows one first-meeting action without an empty list or detail pane', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.page = { sessions: [], searchMatches: {}, total: 0, offset: 0, limit: 50 };
    meetings.detail = null;
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.textContent).toContain('Record your first meeting');
    expect(container.querySelector('input[type="search"]')).toBeNull();
    expect(container.querySelector('.meetings-split')).toBeNull();
    const starts = [...container.querySelectorAll('button')].filter((button) => button.textContent === 'Start meeting');
    expect(starts).toHaveLength(1);
    await act(async () => starts[0].click());
    expect(meetings.start).toHaveBeenCalledOnce();
    expect(container.querySelector('.meetings-phase-dot')?.getAttribute('data-phase')).toBe('idle');
    expect(container.querySelector('.meetings-phase p')?.textContent).toBe('Meeting capture is idle');
    expect(container.querySelector('.meetings-statusbar')?.textContent).toContain('Microphone');
    expect(container.querySelector('.meetings-statusbar')?.textContent).toContain('System audio');
    expect(container.querySelector('.meetings-statusbar')?.textContent).not.toContain('(Me)');
    expect(container.querySelector('.meetings-statusbar')?.textContent).not.toContain('(Them)');
  });

  it('offers System Settings and an enabled retry when Mac audio access is denied', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.permission = 'denied';
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.textContent).toContain('Screen & System Audio Recording is off.');
    expect(container.querySelector('.meetings-statusbar-detail')).toBeNull();
    const recovery = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Open System Settings…')!;
    expect(recovery.dataset.action).toBe('primary');
    await act(async () => recovery.click());
    expect(meetings.openSystemAudioPreferences).toHaveBeenCalledOnce();
    const retry = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Start meeting')!;
    expect(retry.disabled).toBe(false);
    await act(async () => retry.click());
    expect(meetings.start).toHaveBeenCalledOnce();
  });

  it('checks access only on activation and uses real recording state in all three timers', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.permission = 'unknown';
    meetings.requestPermission = vi.fn().mockResolvedValue('granted');
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(meetings.requestPermission).not.toHaveBeenCalled();
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Check access')!.click());
    expect(meetings.requestPermission).toHaveBeenCalledOnce();
    meetings.status = { ...meetings.status, phase: 'recording', sessionId: detail.session.id, elapsedMs: 272_000, microphoneActive: true, systemAudioActive: true };
    meetings.detail = { ...detail, session: { ...detail.session, title: null, status: 'active' } };
    meetings.page.sessions = [meetings.detail.session];
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.querySelector('.meetings-elapsed')?.textContent).toBe('4:32');
    expect(container.querySelector('.meetings-row-preview')?.textContent).toBe('Recording · 4:32');
    expect(container.querySelector('.meeting-detail-meta p')?.textContent).toBe('Recording · 4:32');
    expect(container.querySelector('.meeting-more')).toBeNull();
    expect(container.querySelector('.meeting-detail-title')?.hasAttribute('disabled')).toBe(true);
    await act(async () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Stop meeting')!.click());
    expect(meetings.stop).toHaveBeenCalledOnce();
  });

  it.each([false, true])('follows capture through recording, stopping, processing and saved state (empty=%s)', async (empty) => {
    const meetings = meetingsController(vi.fn());
    const session = { ...detail.session, status: 'active' as const };
    meetings.detail = { ...detail, session, segments: empty ? [] : detail.segments };
    meetings.page.sessions = [session];
    for (const [phase, summary, footer] of [
      ['recording', 'Recording · 4:32', 'Listening…'],
      ['stopping', 'Stopping… · 4:32', 'Stopping capture…'],
      ['processing', 'Finishing… · 4:32', 'Finishing pending transcript chunks…'],
      ['idle', null, null],
    ] as const) {
      // Keep persisted status active even after idle, as it can lag the runtime receipt.
      meetings.status = { ...meetings.status, phase, sessionId: phase === 'idle' ? null : session.id, elapsedMs: 272_000 };
      await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
      expect(container.querySelector('.meetings-row-preview')?.textContent).toBe(summary ?? session.preview);
      expect(container.querySelector('.meeting-detail-meta p')?.textContent).toBe(summary ?? [new Date(session.startedAtMs).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }), '4 sec', 'Audio kept'].join(' · '));
      const transcript = container.querySelector('.meeting-transcript')!;
      if (footer) expect(transcript.textContent).toContain(footer);
      else {
        expect(transcript.textContent).not.toContain('Listening…');
        expect(transcript.textContent).not.toContain('Stopping capture…');
        expect(transcript.textContent).not.toContain('Finishing pending');
        expect(container.querySelector('.meetings-row-duration')).not.toBeNull();
        if (empty) expect(transcript.textContent).toContain('No speech segments were saved.');
      }
      if (phase !== 'recording') expect(transcript.textContent).not.toContain('Listening…');
    }
  });

  it('shows Connecting only for the starting runtime session in the list and detail header', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.detail = { ...detail, session: { ...detail.session, status: 'active' } };
    meetings.page.sessions = [meetings.detail.session];
    meetings.status = { ...meetings.status, phase: 'starting', sessionId: detail.session.id, elapsedMs: 0 };
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.querySelector('.meetings-row-preview')?.textContent).toBe('Connecting… · 0:00');
    expect(container.querySelector('.meeting-detail-meta p')?.textContent).toBe('Connecting… · 0:00');
    expect(container.querySelector('.meeting-transcript')?.textContent).toContain('Connecting both channels…');
    expect(container.querySelector('.meeting-transcript')?.textContent).not.toContain('Listening…');
  });

  it('points a slow start at the macOS System Audio prompt', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.status = { ...meetings.status, phase: 'starting', sessionId: detail.session.id, elapsedMs: 0 };
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.querySelector('.meetings-phase p')?.textContent).toBe('Connecting both channels…');
    meetings.status = { ...meetings.status, elapsedMs: 3_000 };
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.querySelector('.meetings-phase p')?.textContent).toBe('Waiting for macOS. If it asks to record system audio, choose Allow.');
  });

  it('returns to saved list/header facts on failure even when persisted status is still active', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.detail = { ...detail, session: { ...detail.session, status: 'active' } };
    meetings.page.sessions = [meetings.detail.session];
    meetings.status = { ...meetings.status, phase: 'failed', sessionId: detail.session.id, elapsedMs: 272_000, errorCode: 'worker_failed' };
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.querySelector('.meetings-row-preview')?.textContent).toBe(detail.session.preview);
    expect(container.querySelector('.meetings-row-duration')?.textContent).toBe('4 sec');
    expect(container.querySelector('.meeting-detail-meta p')?.textContent).toBe([
      new Date(detail.session.startedAtMs).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }), '4 sec', 'Audio kept',
    ].join(' · '));
    expect(container.querySelector('.meetings-phase p')?.textContent).toBe('Meeting stopped');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector('.meeting-listening')).toBeNull();
  });

  it('does not present another persisted active session as recording', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.detail = { ...detail, session: { ...detail.session, status: 'active' } };
    meetings.page.sessions = [meetings.detail.session];
    meetings.status = { ...meetings.status, phase: 'recording', sessionId: 'another-meeting', elapsedMs: 999_000 };
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(container.querySelector('.meetings-row-preview')?.textContent).toBe(detail.session.preview);
    expect(container.querySelector('.meeting-detail-meta p')?.textContent).not.toContain('Recording');
    expect(container.querySelector('.meeting-detail-meta p')?.textContent).not.toContain('16:39');
    expect(container.querySelector('.meeting-transcript')?.textContent).not.toContain('Listening…');
  });

  it('exposes a named load-more button with loading and search-pending states', async () => {
    const meetings = meetingsController(vi.fn());
    Object.assign(meetings, { hasMore: true, loadingMore: false, loadMore: vi.fn() });
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    const more = () => container.querySelector<HTMLButtonElement>('button[aria-label="Load more meetings"]');
    expect(more()).not.toBeNull();
    await act(async () => more()!.click());
    expect(meetings.loadMore).toHaveBeenCalledOnce();
    Object.assign(meetings, { loadingMore: true });
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    expect(more()!.disabled).toBe(true);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Loading more meetings');
    Object.assign(meetings, { loadingMore: false });
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expectNoTextAssist(search);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'pending');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(more()!.disabled).toBe(true);
  });

  it('restores the applied search and submits Enter without a second debounced request', async () => {
    vi.useFakeTimers();
    try {
      const meetings = meetingsController(vi.fn());
      meetings.appliedQuery = 'existing';
      await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
      const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
      expect(search.value).toBe('existing');
      await act(async () => vi.advanceTimersByTime(250));
      expect(meetings.refresh).not.toHaveBeenCalled();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'next');
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      await act(async () => vi.advanceTimersByTime(250));
      expect(meetings.refresh).toHaveBeenCalledExactlyOnceWith('next');
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts title truncation on its own span, beside the interrupted badge', async () => {
    const meetings = meetingsController(vi.fn());
    meetings.page.sessions = [{ ...detail.session, title: 'A very long synthetic meeting title', status: 'interrupted' }];
    await act(async () => root.render(<MeetingsPanel meetings={meetings} playbackBusy={false} />));
    const title = container.querySelector('.meetings-row-title-text');
    expect(title?.textContent).toBe('A very long synthetic meeting title');
    expect(title?.nextElementSibling?.className).toBe('meetings-row-status');
    expect(title?.nextElementSibling?.textContent).toBe('interrupted');
  });

  it('confirms deletion with separate plain Space or Enter presses', async () => {
    const press = async (item: HTMLElement, key: ' ' | 'Enter') => {
      const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      const up = new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true });
      await act(async () => {
        item.dispatchEvent(down);
        item.dispatchEvent(up);
      });
      expect(down.defaultPrevented).toBe(true);
      return down;
    };

    for (const key of [' ', 'Enter'] as const) {
      const remove = vi.fn().mockResolvedValue(true);
      await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
      await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
      await press([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === 'Delete meeting…')!, key);
      expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === 'Confirm delete…')).toBeDefined();
      await press([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === 'Confirm delete…')!, key);
      expect(remove).toHaveBeenCalledExactlyOnceWith(detail.session.id);
      await act(async () => root.render(<div />));
    }
  });

  it('blocks held, composing and modified keyboard activation before the destructive menu item can click', async () => {
    const remove = vi.fn();
    await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === 'Delete meeting…')!;
    for (const options of [
      { key: 'Enter', repeat: true }, { key: 'Enter', isComposing: true },
      { key: ' ', isComposing: true }, { key: ' ', repeat: true }, { key: ' ', shiftKey: true },
    ]) {
      const event = new KeyboardEvent('keydown', { ...options, bubbles: true, cancelable: true });
      await act(async () => item.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      expect(item.textContent).toBe('Delete meeting…');
      expect(remove).not.toHaveBeenCalled();
    }
    // Arm deliberately; a held Return must also be inert while armed.
    await act(async () => item.click());
    expect(item.textContent).toBe('Confirm delete…');
    await act(async () => item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true })));
    expect(remove).not.toHaveBeenCalled();
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 501)); });
    await act(async () => item.click());
    expect(remove).toHaveBeenCalledExactlyOnceWith(detail.session.id);
  });

  it('disarms synchronously before a departure, re-entry and click in the same batch', async () => {
    const remove = vi.fn().mockResolvedValue(true);
    await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
    await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === 'Delete meeting…')!;
    await act(async () => item.click());
    expect(item.textContent).toBe('Confirm delete…');

    await act(async () => {
      // Do not yield or flush React between these events: the click still has
      // the prior render's handler when the pointer-departure update is queued.
      item.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
      item.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body }));
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      expect(remove).not.toHaveBeenCalled();
    });

    expect(remove).not.toHaveBeenCalled();
    expect(item.textContent).toBe('Confirm delete…');
  });

  it('disarms the destructive confirmation after four seconds', async () => {
    vi.useFakeTimers();
    try {
      const remove = vi.fn().mockResolvedValue(true);
      await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
      await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent === 'Delete meeting…')!;
      await act(async () => item.click());
      expect(item.textContent).toBe('Confirm delete…');
      await act(async () => vi.advanceTimersByTime(4_000));
      expect(item.textContent).toBe('Delete meeting…');
      expect(remove).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires a fresh pointer confirmation after the macOS double-click window', async () => {
    vi.useFakeTimers();
    try {
      const remove = vi.fn().mockResolvedValue(true);
      await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
      await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
      const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => /(?:Delete meeting|Confirm delete)…/.test(element.textContent ?? ''))!;
      const pointerClick = async (detail: number) => {
        await act(async () => item().dispatchEvent(new Event('pointerdown', { bubbles: true })));
        await act(async () => item().dispatchEvent(new MouseEvent('click', { bubbles: true, detail })));
      };
      await pointerClick(1);
      expect(item().textContent).toBe('Confirm delete…');
      await pointerClick(2);
      await pointerClick(3);
      expect(item().textContent).toBe('Confirm delete…');
      expect(remove).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(501));
      await pointerClick(3);
      expect(remove).toHaveBeenCalledExactlyOnceWith(detail.session.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses monotonic time for the pointer confirmation window despite wall-clock changes', async () => {
    vi.useFakeTimers();
    try {
      const remove = vi.fn().mockResolvedValue(true);
      const start = new Date('2026-11-10T12:00:00Z');
      vi.setSystemTime(start);
      await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
      await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
      const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => /(?:Delete meeting|Confirm delete)…/.test(element.textContent ?? ''))!;
      const pointerClick = async (detail: number) => {
        await act(async () => item().dispatchEvent(new Event('pointerdown', { bubbles: true })));
        await act(async () => item().dispatchEvent(new MouseEvent('click', { bubbles: true, detail })));
      };

      await pointerClick(1);
      expect(item().textContent).toBe('Confirm delete…');
      vi.setSystemTime(new Date(start.getTime() + 60_000));
      await pointerClick(2);
      vi.setSystemTime(new Date(start.getTime() - 60_000));
      await pointerClick(3);
      expect(item().textContent).toBe('Confirm delete…');
      expect(remove).not.toHaveBeenCalled();

      await act(async () => vi.advanceTimersByTime(501));
      await pointerClick(4);
      expect(remove).toHaveBeenCalledExactlyOnceWith(detail.session.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-arms after the four-second timeout instead of deleting', async () => {
    vi.useFakeTimers();
    try {
      const remove = vi.fn().mockResolvedValue(true);
      await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
      await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
      const item = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => /(?:Delete meeting|Confirm delete)…/.test(element.textContent ?? ''))!;
      await act(async () => item().click());
      await act(async () => vi.advanceTimersByTime(4_000));
      expect(item().textContent).toBe('Delete meeting…');
      await act(async () => item().click());
      expect(item().textContent).toBe('Confirm delete…');
      expect(remove).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('invalidates local playback before deleting the selected meeting', async () => {
    const order: string[] = [];
    const remove = vi.fn(async () => {
      order.push('remove');
      return true;
    });
    audioMocks.controller = audioController(() => { order.push('invalidate'); });
    await act(async () => root.render(
      <MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />,
    ));

    const click = async (label: string) => {
      const button = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
        (candidate) => candidate.textContent?.trim() === label,
      );
      if (!button) throw new Error(`Missing ${label} button`);
      await act(async () => button.click());
    };
    await act(async () => container.querySelector<HTMLButtonElement>('.meeting-more')!.click());
    await click('Delete meeting…');
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 501)); });
    await click('Confirm delete…');

    expect(order).toEqual(['invalidate', 'remove']);
    expect(remove).toHaveBeenCalledWith('retained-meeting');
  });

  it('disarms destructive confirmation when the menu closes via Escape, trigger toggle, or another action', async () => {
    const remove = vi.fn().mockResolvedValue(true);
    await act(async () => root.render(<MeetingsPanel meetings={meetingsController(remove)} playbackBusy={false} />));
    const more = () => container.querySelector<HTMLButtonElement>('.meeting-more')!;
    const item = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.trim() === label);

    for (const dismiss of ['escape', 'toggle', 'other'] as const) {
      await act(async () => more().click());
      await act(async () => item('Delete meeting…')!.click());
      expect(item('Confirm delete…')).toBeTruthy();
      if (dismiss === 'escape') {
        await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      } else if (dismiss === 'toggle') {
        await act(async () => more().click());
      } else {
        await act(async () => item('Edit speakers…')!.click());
      }
      await act(async () => more().click());
      expect(item('Delete meeting…')).toBeTruthy();
      expect(item('Confirm delete…')).toBeUndefined();
      await act(async () => more().click());
    }
    expect(remove).not.toHaveBeenCalled();
  });
});
