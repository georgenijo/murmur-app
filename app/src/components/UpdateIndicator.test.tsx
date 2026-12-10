import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateIndicator } from './UpdateIndicator';

describe('UpdateIndicator', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('keeps an available update actionable after passive discovery', async () => {
    const onOpen = vi.fn();
    const onDownload = vi.fn();
    await act(async () => {
      root.render(
        <UpdateIndicator
          status={{ phase: 'available', version: 'v0.23.0', notes: '', isForced: false }}
          onOpen={onOpen}
          onDownload={onDownload}
          onRestart={vi.fn()}
          onRetryCheck={vi.fn()}
        />,
      );
    });

    const button = container.querySelector('button');
    expect(button?.getAttribute('aria-label')).toBe('View update. Murmur v0.23.0 is available');
    expect(button?.textContent).toBe('');
    await act(async () => button?.click());
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onDownload).not.toHaveBeenCalled();
  });

  it('reports manual check progress and success without creating a dead button', async () => {
    await act(async () => {
      root.render(
        <UpdateIndicator
          status={{ phase: 'checking' }}
          onOpen={vi.fn()}
          onDownload={vi.fn()}
          onRestart={vi.fn()}
          onRetryCheck={vi.fn()}
        />,
      );
    });
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Checking for updates…');
    expect(container.querySelector('button')?.getAttribute('aria-disabled')).toBe('true');

    await act(async () => {
      root.render(
        <UpdateIndicator
          status={{ phase: 'up-to-date' }}
          onOpen={vi.fn()}
          onDownload={vi.fn()}
          onRestart={vi.fn()}
          onRetryCheck={vi.fn()}
        />,
      );
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('up to date');
    expect(container.querySelector('button')?.disabled).toBe(false);
    expect(container.querySelector('button')?.title).toContain('You’re up to date.');
  });

  it('lets a failed check retry the check itself', async () => {
    const onRetryCheck = vi.fn();
    await act(async () => {
      root.render(
        <UpdateIndicator
          status={{ phase: 'error', stage: 'check', message: 'offline', isForced: false }}
          onOpen={vi.fn()}
          onDownload={vi.fn()}
          onRestart={vi.fn()}
          onRetryCheck={onRetryCheck}
        />,
      );
    });

    await act(async () => container.querySelector('button')?.click());
    expect(onRetryCheck).toHaveBeenCalledOnce();
  });

  it('reopens installation guidance instead of retrying update discovery', async () => {
    const onOpen = vi.fn();
    const onRetryCheck = vi.fn();
    await act(async () => {
      root.render(
        <UpdateIndicator
          status={{
            phase: 'error',
            stage: 'install',
            message: 'Move Murmur to Applications',
            isForced: false,
            recovery: 'reinstall',
          }}
          onOpen={onOpen}
          onDownload={vi.fn()}
          onRestart={vi.fn()}
          onRetryCheck={onRetryCheck}
        />,
      );
    });

    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Update needs attention. Open the update dialog to continue.');
    await act(async () => container.querySelector('button')?.click());
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onRetryCheck).not.toHaveBeenCalled();
  });

  it('stays out of the toolbar while idle; Settings still offers the check', async () => {
    const onRetryCheck = vi.fn();
    const render = (variant: 'compact' | 'settings') => root.render(
      <UpdateIndicator
        status={{ phase: 'idle' }}
        variant={variant}
        onOpen={vi.fn()}
        onDownload={vi.fn()}
        onRestart={vi.fn()}
        onRetryCheck={onRetryCheck}
      />,
    );
    await act(async () => render('compact'));
    expect(container.querySelector('[data-testid="update-indicator"]')).toBeNull();
    await act(async () => render('settings'));
    expect(container.querySelector('button')?.textContent).toBe('Check for updates');
    await act(async () => container.querySelector('button')?.click());
    expect(onRetryCheck).toHaveBeenCalledOnce();
  });
});
