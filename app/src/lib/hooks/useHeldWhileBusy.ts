import { useState } from 'react';

/**
 * `value` while `idle`; otherwise the value it had when the app was last idle.
 * A change that arrives mid-recording applies as soon as the recording ends.
 */
export function useHeldWhileBusy<T>(value: T, idle: boolean): T {
  const [held, setHeld] = useState(value);
  if (idle && !Object.is(held, value)) setHeld(value);
  return idle ? value : held;
}
