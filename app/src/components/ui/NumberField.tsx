import { useEffect, useState } from 'react';
import type { Input as BaseInput } from '@base-ui/react/input';
import { Input } from './FormControls';

type NumberFieldProps = Omit<BaseInput.Props, 'value' | 'defaultValue' | 'onChange' | 'type' | 'min' | 'max'> & {
  value: number;
  min: number;
  max: number;
  /** Called once per edit with a whole number in `[min, max]` that differs from `value`. */
  onCommit: (value: number) => void;
};

/**
 * A whole-number setting typed as text. Keystrokes only edit a local draft;
 * the value is clamped to `max` and committed on blur or Enter. An empty,
 * non-numeric, or below-`min` draft reverts to the saved value, so clearing
 * the field to retype, or typing 0 for "no limit", never saves a smaller
 * number the user didn't type. Escape discards the draft.
 */
export function NumberField({ value, min, max, onCommit, onBlur, onKeyDown, ...props }: NumberFieldProps) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const trimmed = draft.trim();
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(parsed) || Math.trunc(parsed) < min) {
      setDraft(String(value));
      return;
    }
    const next = Math.min(max, Math.trunc(parsed));
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <Input
      {...props}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => {
        commit();
        onBlur?.(event);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        else if (event.key === 'Escape' && draft !== String(value)) {
          event.stopPropagation();
          setDraft(String(value));
        }
        onKeyDown?.(event);
      }}
    />
  );
}
