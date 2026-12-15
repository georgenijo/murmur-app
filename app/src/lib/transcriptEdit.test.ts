import { describe, expect, it } from 'vitest';
import type { VocabularyEntry } from './settings';
import { addSpelling, suggestSpelling } from './transcriptEdit';

describe('spelling from a saved transcript', () => {
  const term: VocabularyEntry = {
    id: 'term', scope: { kind: 'global' }, enabled: true, written: 'Tauri', aliases: ['Torry'],
  };
  it('suggests just a single replacement without sentence punctuation', () => {
    expect(suggestSpelling({ text: 'Built with Tori.' }, 'Built with Tauri.')).toEqual({ heard: 'Tori', written: 'Tauri' });
    expect(suggestSpelling({ text: 'Change this and that' }, 'Change one and two')).toBeNull();
    expect(suggestSpelling({ text: 'We heard noise at noon' }, 'We heard at noon outside')).toBeNull();
    expect(suggestSpelling({ text: 'Try Tori  today' }, 'Try  Tauri today')).toEqual({ heard: 'Tori', written: 'Tauri' });
    expect(suggestSpelling({ text: 'We heard noise\nat noon' }, 'We heard\nat noon outside')).toBeNull();
    for (const separator of ['\r', '\n', '\v', '\f', '\u0085', '\u2028', '\u2029']) {
      expect(suggestSpelling({ text: 'Try Tori again' + separator + 'today' }, 'Try' + separator + 'Tauri again today')).toBeNull();
      expect(suggestSpelling({ text: 'Try Tori' + separator + 'today' }, 'Try' + separator + 'Tauri today')).toBeNull();
    }
    expect(suggestSpelling({ text: 'First line.\nTry Tori.' }, 'First line.\nTry Tauri.')).toEqual({ heard: 'Tori', written: 'Tauri' });
    expect(suggestSpelling({ text: 'An addition' }, 'An extra addition')).toBeNull();
    expect(suggestSpelling({ text: 'Hello.' }, 'Hello!')).toBeNull();
  });

  it('prefers the original recognition over automatic cleanup and leaves ambiguous pairs blank', () => {
    const entry = { rawText: 'Use the blue bird.', text: 'Use the Bluebird.' };
    expect(suggestSpelling(entry, 'Use the BlueBirds.')).toEqual({ heard: 'blue bird', written: 'BlueBirds' });
    expect(suggestSpelling({ ...entry, rawText: 'um use the blue bird.' }, 'Use the BlueBirds.')).toBeNull();
  });

  it('merges global aliases without mutating an existing spelling or duplicating a variant', () => {
    const entries = [term];
    expect(addSpelling(entries, { heard: 'tOrRy', written: 'Tauri' })).toBe(entries);
    expect(addSpelling(entries, { heard: ' Tori ', written: 'Tauri' }))
      .toEqual([{ ...term, aliases: ['Torry', 'Tori'] }]);
    expect(term.aliases).toEqual(['Torry']);
  });

  it('rejects case-only hints, conflicting aliases and commands', () => {
    expect(addSpelling([], { heard: 'tauri', written: 'Tauri' })).toMatch(/capitalization/);
    expect(addSpelling([term], { heard: 'Torry', written: 'Other' })).toMatch(/ambiguous/);
    expect(addSpelling([], { heard: 'new line', written: 'Other' })).toMatch(/built-in/);
    expect(addSpelling([], { heard: '', written: 'Other' })).toMatch(/both/);
    expect(addSpelling([{ ...term, scope: { kind: 'app', bundleId: 'example' } }],
      { heard: 'Tori', written: 'Tauri' })).toMatch(/conflicts/);
  });
});
