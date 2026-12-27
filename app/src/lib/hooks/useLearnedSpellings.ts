import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { VocabularyEntry } from '../settings';
import { addSpelling, type Spelling } from '../transcriptEdit';

/** Add learned spellings, leaving out any that clash with a saved one. */
export function addLearnedSpellings(entries: VocabularyEntry[], spellings: Spelling[]): VocabularyEntry[] {
  return spellings.reduce((current, spelling) => {
    const next = addSpelling(current, spelling);
    return typeof next === 'string' ? current : next;
  }, entries);
}

/**
 * Saves the spellings the backend learned from edits after a paste. The backend
 * hands each one over once, so they are applied to the settings of that moment.
 */
export function useLearnedSpellings(
  ready: boolean,
  entries: VocabularyEntry[],
  save: (entries: VocabularyEntry[]) => void,
) {
  const latest = useRef({ entries, save });
  latest.current = { entries, save };
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    const take = () => {
      if (cancelled) return;
      invoke<Spelling[]>('take_learned_spellings').then((spellings) => {
        if (!spellings?.length) return;
        const next = addLearnedSpellings(latest.current.entries, spellings);
        if (next !== latest.current.entries) latest.current.save(next);
      }).catch(() => console.error('Learned spellings could not be read.'));
    };
    listen('learned-spellings-ready', take).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => console.error('Learned spellings are unavailable.'));
    take();
    return () => { cancelled = true; unlisten?.(); };
  }, [ready]);
}
