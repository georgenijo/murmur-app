import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MeetingExportNotice } from './MeetingExports';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('keeps Finder available if opening an export fails, then dismisses on success', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const path = '/tmp/Example file.md';
  const dismiss = vi.fn();
  vi.mocked(invoke).mockRejectedValueOnce(new Error('No handler')).mockResolvedValueOnce(undefined);
  try {
    await act(async () => root.render(<MeetingExportNotice saved={{ path, message: 'Saved' }} onDismiss={dismiss} />));
    const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!;
    await act(async () => button('.almanac-filename').click());
    expect(invoke).toHaveBeenCalledWith('open_meeting_export', { path, reveal: false });
    expect(container.textContent).toContain('Could not open');
    expect(dismiss).not.toHaveBeenCalled();
    await act(async () => button('.ui-text-button').click());
    expect(invoke).toHaveBeenLastCalledWith('open_meeting_export', { path, reveal: true });
    expect(dismiss).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});
