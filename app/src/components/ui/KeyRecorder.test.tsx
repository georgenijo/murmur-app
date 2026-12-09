import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keyboardEvent, keyFieldDescription, keyFieldName, recordShortcut, recordTriggerKey, startKeyRecording } from '../../test-utils/keyRecorder';
import { KeyRecorder, type KeyRecorderProps } from './KeyRecorder';

const native = vi.hoisted(() => ({
  inApp: false,
  token: 7 as unknown,
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => native.inApp,
  invoke: native.invoke,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    native.listeners.set(name, handler);
    return () => native.listeners.delete(name);
  }),
}));

describe('KeyRecorder', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onChange = vi.fn();

  function Harness(props: Partial<KeyRecorderProps> & { initial?: string | null }) {
    const { initial = 'fn', ...rest } = props;
    const [value, setValue] = useState<string | null>(initial);
    return (
      <KeyRecorder
        kind="trigger"
        aria-label="Hold key"
        value={value}
        onChange={async (next) => {
          await onChange(next);
          setValue(next);
        }}
        {...rest}
      />
    );
  }

  const render = async (props: Partial<KeyRecorderProps> & { initial?: string | null } = {}) => {
    await act(async () => root.render(<Harness {...props} />));
  };
  const field = () => container.querySelector<HTMLButtonElement>('.key-recorder-field')!;
  const alert = () => container.querySelector('[role="alert"]');

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onChange.mockReset();
    native.inApp = false;
    native.token = 7;
    native.listeners.clear();
    native.invoke.mockReset();
    native.invoke.mockImplementation(async (command: string) => (command === 'begin_key_capture' ? native.token : undefined));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  describe('in the webview', () => {
    it('saves a modifier on release, shows the tick, then rests on the new key', async () => {
      vi.useFakeTimers();
      await render();
      expect(keyFieldName(field())).toBe('Hold key: 🌐 Fn / Globe');
      expect(keyFieldDescription(field())).toBe('Press to record a new key.');
      expect(field().dataset.state).toBe('set');

      await startKeyRecording(field());
      expect(field().dataset.state).toBe('listening');
      expect(keyFieldName(field())).toBe('Hold key: Press a key…');
      expect(keyFieldDescription(field())).toBe('Listening. Escape cancels.');
      await keyboardEvent('keydown', { code: 'AltRight' });
      // A held modifier might still become a combination, so it shows but isn't saved yet.
      expect(field().textContent).toContain('⌥ Right Option');
      expect(onChange).not.toHaveBeenCalled();
      await keyboardEvent('keyup', { code: 'AltRight' });
      expect(onChange).toHaveBeenCalledWith('alt_r');
      expect(field().dataset.state).toBe('saved');
      await act(async () => { vi.advanceTimersByTime(1200); });
      expect(field().dataset.state).toBe('set');
      expect(field().textContent).toContain('⌥ Right Option');
    });

    it('saves a function key on press and swallows its release', async () => {
      await render();
      const pageKeyUp = vi.fn();
      document.addEventListener('keyup', pageKeyUp);
      await recordTriggerKey(field(), 'F18');
      document.removeEventListener('keyup', pageKeyUp);
      expect(onChange).toHaveBeenCalledWith('f18');
      expect(pageKeyUp).not.toHaveBeenCalled();
      // The next keyup belongs to the page again.
      document.addEventListener('keyup', pageKeyUp);
      await keyboardEvent('keyup', { code: 'KeyA' });
      document.removeEventListener('keyup', pageKeyUp);
      expect(pageKeyUp).toHaveBeenCalledTimes(1);
    });

    it('keeps every key from the rest of the window while listening', async () => {
      await render();
      const pageKeyDown = vi.fn();
      document.addEventListener('keydown', pageKeyDown);
      await startKeyRecording(field());
      await keyboardEvent('keydown', { code: 'ShiftLeft' });
      document.removeEventListener('keydown', pageKeyDown);
      expect(pageKeyDown).not.toHaveBeenCalled();
    });

    it.each([
      ['a key that types text', [['keydown', 'KeyJ']], 'types text'],
      ['a modifier held with a key', [['keydown', 'ShiftLeft'], ['keydown', 'KeyA']], 'can’t be a combination'],
      ['two modifiers together', [['keydown', 'ShiftLeft'], ['keydown', 'AltLeft'], ['keyup', 'AltLeft'], ['keyup', 'ShiftLeft']], 'can’t be a combination'],
      ['Caps Lock', [['keydown', 'CapsLock']], 'can’t use that key as a trigger'],
      ['an unmapped key', [['keydown', 'Unidentified']], 'can’t use that key as a trigger'],
    ] as const)('refuses %s and keeps the current key', async (_name, events, message) => {
      await render();
      await startKeyRecording(field());
      for (const [type, code] of events) await keyboardEvent(type, { code });
      expect(onChange).not.toHaveBeenCalled();
      expect(alert()?.textContent).toContain(message);
      expect(field().dataset.state).toBe('error');
      expect(keyFieldDescription(field())).toBe(`Press to record a new key. ${alert()?.textContent}`);
      expect(field().textContent).toContain('🌐 Fn / Globe');

      // Recording again clears the refusal.
      await recordTriggerKey(field(), 'F13');
      expect(alert()).toBeNull();
      expect(onChange).toHaveBeenCalledWith('f13');
    });

    it('cancels with Escape, a second click, or losing focus', async () => {
      await render();
      await startKeyRecording(field());
      await keyboardEvent('keydown', { code: 'Escape' });
      expect(field().dataset.state).toBe('set');

      await startKeyRecording(field());
      await act(async () => field().click());
      expect(field().dataset.state).toBe('set');

      await startKeyRecording(field());
      await act(async () => field().dispatchEvent(new FocusEvent('blur')));
      await act(async () => field().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
      expect(field().dataset.state).toBe('set');
      expect(onChange).not.toHaveBeenCalled();
    });

    it('stops listening after 20 seconds', async () => {
      vi.useFakeTimers();
      await render();
      await startKeyRecording(field());
      await act(async () => { vi.advanceTimersByTime(20_000); });
      expect(field().dataset.state).toBe('set');
    });

    it('applies the caller’s own refusal', async () => {
      await render({ validate: (id) => (id === 'f13' ? 'Already used with the lid closed.' : null) });
      await recordTriggerKey(field(), 'F13');
      expect(onChange).not.toHaveBeenCalled();
      expect(alert()?.textContent).toBe('Already used with the lid closed.');
    });

    it('records a shortcut and shows the modifiers held so far', async () => {
      await render({ kind: 'shortcut', initial: null, emptyLabel: 'Off', clearLabel: 'Turn off' });
      expect(field().textContent).toContain('Off');
      expect(field().dataset.state).toBe('empty');
      await startKeyRecording(field());
      await keyboardEvent('keydown', { code: 'MetaLeft', metaKey: true });
      await keyboardEvent('keydown', { code: 'ShiftLeft', metaKey: true, shiftKey: true });
      expect(field().querySelector('kbd')?.textContent).toBe('⇧⌘…');
      await keyboardEvent('keydown', { code: 'KeyV', metaKey: true, shiftKey: true });
      expect(onChange).toHaveBeenCalledWith('shift+cmd+v');
      expect(field().textContent).toContain('⇧⌘V');
    });

    it('refuses a shortcut without ⌘, ⌥ or ⌃, and one macOS already uses', async () => {
      await render({ kind: 'shortcut', initial: null });
      await recordShortcut(field(), { code: 'KeyP', shiftKey: true });
      expect(alert()?.textContent).toContain('Include ⌘, ⌥ or ⌃');
      await recordShortcut(field(), { code: 'KeyC', metaKey: true });
      expect(alert()?.textContent).toContain('already uses that shortcut');
      expect(onChange).not.toHaveBeenCalled();
    });

    it('shows a failed save and keeps the old value', async () => {
      onChange.mockRejectedValueOnce(new Error('Shortcut registration failed'));
      await render({ kind: 'shortcut', initial: 'shift+cmd+v' });
      await recordShortcut(field(), { code: 'KeyP', metaKey: true, altKey: true });
      expect(alert()?.textContent).toContain('Shortcut registration failed');
      expect(field().textContent).toContain('⇧⌘V');
      expect(field().dataset.state).toBe('error');
    });

    it('clears with the clear button or Delete on the field', async () => {
      await render({ kind: 'shortcut', initial: 'alt+cmd+v', clearLabel: 'Turn off' });
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Turn off"]')!.click());
      expect(onChange).toHaveBeenLastCalledWith(null);
      expect(container.querySelector('[aria-label="Turn off"]')).toBeNull();

      await render({ kind: 'shortcut', initial: 'alt+cmd+v', clearLabel: 'Turn off' });
      await act(async () => root.unmount());
      root = createRoot(container);
      await render({ kind: 'shortcut', initial: 'alt+cmd+v', clearLabel: 'Turn off' });
      await act(async () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })));
      expect(onChange).toHaveBeenLastCalledWith(null);
    });

    it('offers no clear for a trigger key and ignores Delete', async () => {
      await render();
      expect(container.querySelector('.key-recorder-clear')).toBeNull();
      await act(async () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })));
      expect(onChange).not.toHaveBeenCalled();
    });

    it('stops listening when it becomes disabled', async () => {
      await render();
      await startKeyRecording(field());
      await render({ disabled: true });
      expect(field().disabled).toBe(true);
      expect(field().dataset.state).toBe('set');
    });
  });

  describe('in the app', () => {
    beforeEach(() => { native.inApp = true; });

    const emit = async (name: string, payload: unknown) => {
      await act(async () => native.listeners.get(name)?.({ payload }));
    };

    it('records what the native listener reports, ignoring other sessions', async () => {
      await render({ initial: 'shift_l' });
      await startKeyRecording(field());
      expect(native.invoke).toHaveBeenCalledWith('begin_key_capture', { kind: 'trigger' });
      // The webview's own events don't count while the native listener owns capture.
      await keyboardEvent('keydown', { code: 'F5' });
      expect(field().dataset.state).toBe('listening');

      await emit('key-capture-progress', { token: 7, partial: 'fn' });
      expect(field().textContent).toContain('🌐 Fn / Globe');
      await emit('key-capture', { token: 6, outcome: 'key', id: 'f1' });
      expect(onChange).not.toHaveBeenCalled();
      await emit('key-capture', { token: 7, outcome: 'key', id: 'fn' });
      expect(onChange).toHaveBeenCalledWith('fn');
      expect(native.listeners.size).toBe(0);
    });

    it('shows a native refusal', async () => {
      await render({ initial: 'shift_l' });
      await startKeyRecording(field());
      await emit('key-capture', { token: 7, outcome: 'refused', reason: 'types_text' });
      expect(alert()?.textContent).toContain('types text');
      expect(onChange).not.toHaveBeenCalled();
    });

    it('cancels the native session when the field gives up', async () => {
      await render({ initial: 'shift_l' });
      await startKeyRecording(field());
      await act(async () => field().click());
      expect(native.invoke).toHaveBeenCalledWith('cancel_key_capture', { token: 7 });
      expect(native.listeners.size).toBe(0);
    });

    it('falls back to webview keys and asks for Accessibility when native capture is unavailable', async () => {
      native.token = null;
      await render({ initial: 'shift_l' });
      await startKeyRecording(field());
      expect(container.textContent).toContain('To use 🌐, allow Murmur in System Settings › Privacy & Security › Accessibility.');
      await keyboardEvent('keydown', { code: 'F5' });
      expect(onChange).toHaveBeenCalledWith('f5');
    });
  });
});
