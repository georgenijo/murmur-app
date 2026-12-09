import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, X } from 'lucide-react';
import {
  comboLabel,
  comboRefusal,
  domHeldPrefix,
  domKeyId,
  formatCombo,
  isModifierKeyId,
  keyLabel,
  keyRefusalMessage,
  partialCaptureLabel,
  triggerKeyRefusal,
  type KeyCaptureKind,
} from '../../lib/keys';
import { inNativeApp, startNativeKeyCapture, type KeyCaptureResult, type KeyCaptureSession } from '../../lib/keyCapture';

type Phase = 'idle' | 'listening' | 'saved';

/** How long the saved tick shows before the field returns to rest. */
const SAVED_MS = 1100;
/** A forgotten field stops listening on its own. */
const LISTEN_TIMEOUT_MS = 20_000;
/** A key's own release arrives within this long after its press was recorded. */
const SETTLE_MS = 500;

/** Swallow the release of the key that was just recorded, so Space can't reopen the field. */
function swallowNextKeyUp(): void {
  const swallow = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('keyup', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('keyup', swallow, true), SETTLE_MS);
}

export interface KeyRecorderProps {
  /** `trigger`: one key (modifiers alone allowed). `shortcut`: ⌘/⌥/⌃ plus a key. */
  kind: KeyCaptureKind;
  value: string | null;
  onChange: (id: string | null) => void | Promise<void>;
  'aria-label': string;
  disabled?: boolean;
  /** Shown when `value` is null, e.g. "Off". */
  emptyLabel?: string;
  /** Adds a clear button with this accessible name. */
  clearLabel?: string;
  /** Refuse an otherwise valid key with this sentence. */
  validate?: (id: string) => string | null;
  /** A failure owned by the caller, e.g. a shortcut that could not register. */
  error?: string | null;
  size?: 'default' | 'large';
}

/**
 * A key field: click it, press a key, and that key is saved. The native
 * listener records the key whenever it can (🌐 and left/right modifiers);
 * otherwise the webview's keyboard events are mapped onto the same ids.
 */
export function KeyRecorder({
  kind,
  value,
  onChange,
  'aria-label': ariaLabel,
  disabled = false,
  emptyLabel = 'Not set',
  clearLabel,
  validate,
  error: externalError = null,
  size = 'default',
}: KeyRecorderProps) {
  const messageId = useId();
  const hintId = useId();
  const [phase, setPhase] = useState<Phase>('idle');
  const [partial, setPartial] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [domFallback, setDomFallback] = useState(false);
  const sessionRef = useRef<KeyCaptureSession | null>(null);
  const generationRef = useRef(0);
  const modeRef = useRef<'pending' | 'native' | 'dom'>('pending');
  const domRef = useRef<{ pending: string | null; combination: boolean }>({ pending: null, combination: false });
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  const validateRef = useRef(validate);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { validateRef.current = validate; }, [validate]);

  const stopSession = useCallback(() => {
    generationRef.current += 1;
    sessionRef.current?.cancel();
    sessionRef.current = null;
    modeRef.current = 'pending';
    domRef.current = { pending: null, combination: false };
  }, []);

  const finish = useCallback((result: KeyCaptureResult, onKeyDown = false) => {
    stopSession();
    if (onKeyDown) swallowNextKeyUp();
    setPartial('');
    setDomFallback(false);
    if (result.outcome === 'cancelled') {
      setPhase('idle');
      return;
    }
    if (result.outcome === 'refused') {
      setError(keyRefusalMessage(result.reason, kind));
      setPhase('idle');
      return;
    }
    const refusal = validateRef.current?.(result.id) ?? null;
    if (refusal) {
      setError(refusal);
      setPhase('idle');
      return;
    }
    setPhase('saved');
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => {
      savedTimerRef.current = null;
      setPhase((current) => (current === 'saved' ? 'idle' : current));
    }, SAVED_MS);
    void Promise.resolve(onChangeRef.current(result.id)).catch((failure: unknown) => {
      setError(String(failure));
      setPhase('idle');
    });
  }, [kind, stopSession]);

  const start = useCallback(() => {
    stopSession();
    const generation = generationRef.current;
    setError(null);
    setPartial('');
    setDomFallback(false);
    setPhase('listening');
    void startNativeKeyCapture(kind, {
      onProgress: (next) => {
        if (generationRef.current === generation) setPartial(next);
      },
      onResult: (result) => {
        // A native result follows a key press whose release is still to come.
        if (generationRef.current === generation) finish(result, true);
      },
    }).then((session) => {
      if (generationRef.current !== generation) {
        session?.cancel();
        return;
      }
      sessionRef.current = session;
      modeRef.current = session ? 'native' : 'dom';
      setDomFallback(!session);
    });
  }, [finish, kind, stopSession]);

  useEffect(() => () => {
    stopSession();
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
  }, [stopSession]);

  useEffect(() => {
    if (disabled && phase === 'listening') finish({ outcome: 'cancelled' });
  }, [disabled, finish, phase]);

  // While listening, every key belongs to this field: nothing else in the
  // window may react to it. In the webview fallback the field also reads it.
  useEffect(() => {
    if (phase !== 'listening') return;
    const timeout = setTimeout(() => finish({ outcome: 'cancelled' }), LISTEN_TIMEOUT_MS);
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (modeRef.current !== 'dom' || event.repeat) return;
      if (event.code === 'Escape') {
        finish({ outcome: 'cancelled' }, true);
        return;
      }
      const id = domKeyId(event);
      const dom = domRef.current;
      if (kind === 'trigger') {
        if (id && isModifierKeyId(id)) {
          if (dom.pending === null) {
            dom.pending = id;
            setPartial(id);
          } else if (id !== dom.pending) {
            dom.combination = true;
          }
          return;
        }
        if (dom.pending !== null) {
          finish({ outcome: 'refused', reason: 'combination' }, true);
          return;
        }
        if (!id) {
          finish({ outcome: 'refused', reason: 'unsupported' }, true);
          return;
        }
        const refusal = triggerKeyRefusal(id);
        finish(refusal ? { outcome: 'refused', reason: refusal } : { outcome: 'key', id }, true);
        return;
      }
      if ((id && isModifierKeyId(id)) || event.code === 'CapsLock') {
        setPartial(domHeldPrefix(event));
        return;
      }
      if (!id) {
        finish({ outcome: 'refused', reason: 'unsupported' }, true);
        return;
      }
      const combo = { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, cmd: event.metaKey, key: id };
      const refusal = comboRefusal(combo);
      finish(refusal ? { outcome: 'refused', reason: refusal } : { outcome: 'key', id: formatCombo(combo) }, true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (modeRef.current !== 'dom') return;
      const dom = domRef.current;
      if (kind === 'shortcut') {
        setPartial(domHeldPrefix(event));
        return;
      }
      const id = domKeyId(event);
      if (id === null || id !== dom.pending) return;
      finish(dom.combination
        ? { outcome: 'refused', reason: 'combination' }
        : { outcome: 'key', id });
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [finish, kind, phase]);

  const onClick = () => {
    if (phase === 'listening') finish({ outcome: 'cancelled' });
    else start();
  };

  const onFieldKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (phase !== 'listening' && (event.key === 'Backspace' || event.key === 'Delete') && clearLabel && value !== null) {
      event.preventDefault();
      setError(null);
      void Promise.resolve(onChange(null)).catch((failure: unknown) => setError(String(failure)));
    }
  };

  const valueLabel = value === null ? null : kind === 'shortcut' ? comboLabel(value) : keyLabel(value);
  const message = error ?? externalError;
  const state = phase === 'listening' ? 'listening' : phase === 'saved' ? 'saved' : message ? 'error' : value === null ? 'empty' : 'set';
  const partialLabel = partial ? partialCaptureLabel(kind, partial) : '';
  const prompt = kind === 'shortcut' ? 'Type a shortcut…' : 'Press a key…';
  // The name comes from the content, so it always contains the visible key
  // (WCAG 2.5.3); hidden text adds the field's label in front. What pressing
  // does is the description, which also replaces the visual hints.
  const instruction = phase === 'listening'
    ? 'Listening. Escape cancels.'
    : `Press to record a new ${kind === 'shortcut' ? 'shortcut' : 'key'}.`;

  return (
    <div className="key-recorder" data-size={size}>
      <div className="key-recorder-line">
        <button
          type="button"
          className="key-recorder-field"
          data-state={state}
          aria-describedby={message && phase !== 'listening' ? `${hintId} ${messageId}` : hintId}
          disabled={disabled}
          onClick={onClick}
          onKeyDown={onFieldKeyDown}
          onBlur={() => { if (phase === 'listening') finish({ outcome: 'cancelled' }); }}
        >
          <span className="sr-only">{ariaLabel}: </span>
          {phase === 'listening' ? (
            <>
              <span className="key-recorder-pulse" aria-hidden="true" />
              {partialLabel
                ? <kbd className="key-recorder-cap">{partialLabel}{kind === 'shortcut' ? '…' : ''}</kbd>
                : <span className="key-recorder-prompt">{prompt}</span>}
              <span className="key-recorder-hint" aria-hidden="true">esc to cancel</span>
            </>
          ) : valueLabel !== null ? (
            <>
              <kbd className="key-recorder-cap">{valueLabel}</kbd>
              {phase === 'saved'
                ? <Check className="key-recorder-saved" aria-hidden="true" />
                : <span className="key-recorder-hint key-recorder-change" aria-hidden="true">Change</span>}
            </>
          ) : (
            <>
              <span className="key-recorder-prompt">{emptyLabel}</span>
              <span className="key-recorder-hint key-recorder-change" aria-hidden="true">Record</span>
            </>
          )}
        </button>
        <span id={hintId} hidden>{instruction}</span>
        {clearLabel && value !== null && phase !== 'listening' && (
          <button
            type="button"
            className="key-recorder-clear"
            aria-label={clearLabel}
            disabled={disabled}
            onClick={() => {
              setError(null);
              void Promise.resolve(onChange(null)).catch((failure: unknown) => setError(String(failure)));
            }}
          >
            <X aria-hidden="true" />
          </button>
        )}
      </div>
      {message && phase !== 'listening' && (
        <p id={messageId} role="alert" className="key-recorder-message">{message}</p>
      )}
      {phase === 'listening' && domFallback && kind === 'trigger' && inNativeApp() && (
        <p className="key-recorder-note">To use 🌐, allow Murmur in System Settings › Privacy & Security › Accessibility.</p>
      )}
    </div>
  );
}
