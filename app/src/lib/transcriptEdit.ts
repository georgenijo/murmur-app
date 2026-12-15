import type { HistoryEntry } from './history';
import type { VocabularyEntry } from './settings';
import { diffTranscript } from './transcriptDiff';
import { normalizeVocabularyValue, validateVocabularyEntries } from './vocabulary';

export interface Spelling {
  heard: string;
  written: string;
}

export type SaveTranscriptEdit = (entry: HistoryEntry, text: string, spelling?: Spelling) => string | null;

const lineBreak = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/u;

// Only suggest an unambiguous replacement. A larger rewrite needs a manual pair.
export function suggestSpelling(entry: Pick<HistoryEntry, 'rawText' | 'text'>, after: string): Spelling | null {
  // A delivered word may already have been rewritten by another correction.
  const before = entry.rawText ?? entry.text;
  // Compare one changed line only. The display diff intentionally folds
  // whitespace, which could otherwise join unrelated edits across paragraphs.
  const lines = (text: string) => text.replace(/[\p{Zs}\t]+/gu, ' ').split(lineBreak);
  const original = lines(before);
  const edited = lines(after);
  if (original.length !== edited.length) return null;
  const index = original.findIndex((line, i) => line !== edited[i]);
  if (index < 0 || original.some((line, i) => i !== index && line !== edited[i])) return null;
  const changes = diffTranscript(original[index], edited[index]);
  if (!changes) return null;
  // Strip only the unchanged ends. A deletion and an insertion separated
  // by unchanged words are two edits, not one spelling replacement.
  if (changes[0]?.kind === 'same') changes.shift();
  if (changes[changes.length - 1]?.kind === 'same') changes.pop();
  if (changes.length !== 2 || changes[0].kind !== 'removed' || changes[1].kind !== 'added') return null;
  const term = (value: string) => value.trim().replace(/^[“"‘(]+|[”"’).,!?;:]+$/gu, '');
  const heard = term(changes[0].text);
  const written = term(changes[1].text);
  if (!heard || !written || heard === written || [heard, written].some(value => value.includes(',') || value.split(/\s+/).length > 4)) return null;
  return { heard, written };
}

export function addSpelling(entries: VocabularyEntry[], spelling: Spelling): VocabularyEntry[] | string {
  const heard = spelling.heard.trim();
  const written = spelling.written.trim();
  if (!heard || !written) return 'Enter both spellings.';
  if (heard === written) return 'Enter a different preferred spelling.';
  if (lineBreak.test(spelling.heard + spelling.written) || (heard + written).includes(',')) return 'Enter one spelling at a time, without commas or line breaks.';
  const key = normalizeVocabularyValue(written);
  const existing = entries.find(entry => entry.enabled && entry.scope.kind === 'global'
    && normalizeVocabularyValue(entry.written) === key);
  if (existing && existing.written !== written) {
    return 'This term already has a different capitalization. Change it in Settings → Text & vocabulary → Aliases.';
  }
  const alias = normalizeVocabularyValue(heard);
  // The native matcher ignores case and spacing. A written-only vocabulary
  // hint would not reliably apply this replacement on future dictations.
  if (alias === key) return 'Aliases ignore capitalization and spacing. Uncheck Remember this spelling to save just this edit.';
  if (existing?.aliases.some(value => normalizeVocabularyValue(value) === alias)) return entries;
  const next: VocabularyEntry[] = existing
    ? entries.map(entry => entry === existing ? { ...entry, aliases: [...entry.aliases, heard] } : entry)
    : [...entries, { id: crypto.randomUUID(), enabled: true, scope: { kind: 'global' }, written, aliases: [heard] }];
  return validateVocabularyEntries(next) ?? next;
}
