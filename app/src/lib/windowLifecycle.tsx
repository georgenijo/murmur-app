import { useEffect, type PropsWithChildren } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow, type Window as TauriWindow } from '@tauri-apps/api/window';
import './windowLifecycle.css';

export interface WindowAppearance {
  background: string;
  headerHeight: number;
  zoom: number;
}

// Resolve lengths through layout: the header token can be rem, px or calc().
// Rust never duplicates the CSS header height.
export function measureWindowAppearance(zoom = 1): WindowAppearance {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:var(--ui-window-header-height);width:0';
  document.body.append(probe);
  const headerHeight = probe.getBoundingClientRect().height;
  probe.remove();
  return {
    background: getComputedStyle(document.documentElement).getPropertyValue('--murmur-background').trim(),
    headerHeight,
    zoom,
  };
}

/** Longest wait for a first frame before the page counts as ready. */
export const UNPAINTED_READY_MS = 100;

type Send = (appearance: WindowAppearance, ready: boolean) => Promise<unknown>;

/** Two animation frames place readiness after a browser paint. Theme writes
 * are observed at their source, including System and imported-theme changes.
 * Calls are serialized so an older color cannot win an IPC race. */
export function startWindowLifecycle(send: Send, showAfterPaint: boolean): () => void {
  let disposed = false;
  let ready = false;
  let zoom = 1;
  let frame = 0;
  let paintFrame = 0;
  let previous = '';
  let pending = Promise.resolve<unknown>(undefined);
  const style = document.documentElement.style;
  const zoomProperty = '--ui-window-page-zoom';
  const previousZoom = style.getPropertyValue(zoomProperty);
  const previousPriority = style.getPropertyPriority(zoomProperty);
  const sync = () => {
    if (disposed) return;
    // Native controls keep their point size and x inset as page content zooms.
    // Publish only the zoom: CSS still owns the reserved control inset.
    if (style.getPropertyValue(zoomProperty) !== String(zoom)) {
      style.setProperty(zoomProperty, String(zoom));
    }
    const appearance = measureWindowAppearance(zoom);
    const key = JSON.stringify([appearance, ready]);
    if (key === previous) return;
    previous = key;
    pending = pending.catch(() => {}).then(() => {
      if (disposed) return;
      return send(appearance, ready).catch(() => { previous = ''; });
    });
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(sync);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-appearance'] });
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', schedule);
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  const onKey = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || !['=', '+', '-', '0'].includes(event.key)) return;
    event.preventDefault();
    zoom = event.key === '0' ? 1 : Math.min(2, Math.max(0.5, Math.round((zoom + (event.key === '-' ? -0.1 : 0.1)) * 10) / 10));
    sync();
  };
  window.addEventListener('keydown', onKey);
  sync();
  // The caller starts this from a committed React effect, or waits for the
  // diagnostics root to mount. One rAF alone runs before the first paint.
  const markReady = () => {
    clearTimeout(unpainted);
    if (disposed || ready) return;
    ready = showAfterPaint;
    sync();
  };
  // WebKit runs no animation frames for a window that was never shown, and this
  // report is what shows it. The page is laid out by now, so the first frame
  // follows as soon as the window is on screen.
  const unpainted = setTimeout(markReady, UNPAINTED_READY_MS);
  paintFrame = requestAnimationFrame(() => {
    paintFrame = requestAnimationFrame(markReady);
  });
  return () => {
    disposed = true;
    cancelAnimationFrame(frame);
    cancelAnimationFrame(paintFrame);
    clearTimeout(unpainted);
    observer.disconnect();
    media.removeEventListener('change', schedule);
    window.removeEventListener('resize', schedule);
    window.visualViewport?.removeEventListener('resize', schedule);
    window.removeEventListener('keydown', onKey);
    if (previousZoom) style.setProperty(zoomProperty, previousZoom, previousPriority);
    else style.removeProperty(zoomProperty);
  };
}

/** Each webview owns its fullscreen attribute and native resize subscription.
 * Ignore stale IPC replies, including replies from a StrictMode unmount. */
export function startWindowFullscreen(
  window: Pick<TauriWindow, 'isFullscreen' | 'onResized'>,
  element: HTMLElement = document.documentElement,
): () => void {
  let disposed = false;
  let sequence = 0;
  let unlisten: (() => void) | undefined;
  const previous = element.getAttribute('data-fullscreen');
  const sync = async () => {
    const request = ++sequence;
    try {
      const fullscreen = await window.isFullscreen();
      if (!disposed && request === sequence) element.dataset.fullscreen = String(fullscreen);
    } catch {
      // Keep the last known layout if the window is closing or IPC fails.
    }
  };
  void window.onResized(sync).then(stop => {
    if (disposed) stop();
    else {
      unlisten = stop;
      // Cover a transition between the initial read and listener registration.
      void sync();
    }
  }).catch(() => {});
  void sync();
  return () => {
    disposed = true;
    unlisten?.();
    if (previous === null) element.removeAttribute('data-fullscreen');
    else element.setAttribute('data-fullscreen', previous);
  };
}

export function startNativeWindowLifecycle(showAfterPaint: boolean): () => void {
  if (!isTauri()) return () => {};
  const stopFullscreen = startWindowFullscreen(getCurrentWindow());
  const stopAppearance = startWindowLifecycle((appearance, ready) => invoke('sync_window_chrome', { ...appearance, ready }), showAfterPaint);
  return () => {
    stopFullscreen();
    stopAppearance();
  };
}

export function NativeWindowLifecycle({ children, showAfterPaint = true }: PropsWithChildren<{ showAfterPaint?: boolean }>) {
  useEffect(() => startNativeWindowLifecycle(showAfterPaint), [showAfterPaint]);
  return children;
}
