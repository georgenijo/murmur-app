import { ConfirmActionButton } from '../ui/ConfirmActionButton';
import { useEffect, useRef, useState } from 'react';
import type { VocabularyEntry } from '../../lib/settings';
import { previewVocabularyAliases } from '../../lib/dictation';
import { validateVocabularyEntries } from '../../lib/vocabulary';
import { VocabularyFileActions } from './VocabularyFileActions';
import { VocabularySuggestions } from './VocabularySuggestions';
import { Button, Input } from '../ui/FormControls';
import AnimatedSwitch from '../ui/animated-switch/animated-switch';

function newEntryId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `vocabulary-${Date.now()}-${Math.random()}`;
}

export function VocabularyAliasesEditor({
  entries,
  onChange,
  suggestionsEnabled = false,
  onSuggestionsEnabledChange,
}: {
  entries: VocabularyEntry[];
  onChange: (entries: VocabularyEntry[]) => void;
  suggestionsEnabled?: boolean;
  /** Shows the opt-in history suggestions card when provided. */
  onSuggestionsEnabledChange?: (enabled: boolean) => void;
}) {
  const [draft, setDraft] = useState(entries);
  // A failed Test or a validation error the user has already seen.
  const [error, setError] = useState<string | null>(null);
  // A validation error from typing, held until focus leaves the row so a
  // half-filled new row is not flagged on its first keystroke. Not rendered.
  const pendingErrorRef = useRef<string | null>(null);
  // A pointer press that moves focus out of a row must finish its click
  // before the error line appears and shifts the controls below it.
  const pointerHeldRef = useRef(false);
  const revealOnReleaseRef = useRef(false);
  const [previewInput, setPreviewInput] = useState('npm run Tori dev');
  const [previewOutput, setPreviewOutput] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [includeCli, setIncludeCli] = useState(true);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setDraft(entries); }, [entries]);

  const update = (next: VocabularyEntry[], { revealError = true } = {}) => {
    setDraft(next);
    setPreviewOutput('');
    const validationError = validateVocabularyEntries(next);
    // Once an error is on screen, keep it current rather than hiding it mid-fix.
    if (revealError || error !== null || !validationError) {
      setError(validationError);
      pendingErrorRef.current = null;
    } else {
      setError(null);
      pendingErrorRef.current = validationError;
    }
    if (!validationError) onChange(next);
  };

  const patchEntry = (index: number, patch: Partial<VocabularyEntry>, options?: { revealError?: boolean }) => {
    update(draft.map((entry, entryIndex) => entryIndex === index ? { ...entry, ...patch } : entry), options);
  };

  const revealPendingError = () => {
    const pending = pendingErrorRef.current;
    if (!pending) return;
    if (pointerHeldRef.current) {
      revealOnReleaseRef.current = true;
      return;
    }
    pendingErrorRef.current = null;
    setError(pending);
  };

  const trackPointer = () => {
    pointerHeldRef.current = true;
    const release = () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      pointerHeldRef.current = false;
      if (!revealOnReleaseRef.current) return;
      revealOnReleaseRef.current = false;
      // After the click this release completes has been dispatched.
      window.setTimeout(revealPendingError, 0);
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
  };

  const addEntry = () => {
    setError(null);
    pendingErrorRef.current = null;
    setPreviewOutput('');
    setDraft((current) => [...current, {
      id: newEntryId(),
      written: '',
      aliases: [],
      enabled: true,
      scope: { kind: 'global' },
    }]);
    requestAnimationFrame(() => {
      const list = listRef.current;
      list?.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
    });
  };

  const addSuggestedTerm = (written: string) => {
    update([...draft, { id: newEntryId(), written, aliases: [], enabled: true, scope: { kind: 'global' } }]);
  };

  const runPreview = async () => {
    const validationError = validateVocabularyEntries(draft);
    if (validationError) { setError(validationError); pendingErrorRef.current = null; return; }
    setPreviewing(true);
    setError(null);
    try {
      setPreviewOutput(await previewVocabularyAliases(draft, previewInput, includeCli));
    } catch (previewError) {
      setError(String(previewError));
    } finally {
      setPreviewing(false);
    }
  };

  return (
    <div onPointerDownCapture={trackPointer}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-on-surface">
            {draft.length === 0 ? 'No saved spellings' : `${draft.length} saved ${draft.length === 1 ? 'spelling' : 'spellings'}`}
          </p>
          <p className="mt-0.5 text-[11px] text-on-surface-variant">
            For reliable replacement, enter the words Murmur actually hears on the left. Separate variants with commas.
          </p>
        </div>
        <Button
          type="button"
          onClick={addEntry}
          variant="primary"
          size="sm"
          className="shrink-0"
        >
          + Add spelling
        </Button>
      </div>

      <VocabularyFileActions
        settings={{ vocabularyEntries: draft }}
        onChange={({ vocabularyEntries }) => update(vocabularyEntries)}
      />

      {draft.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-outline-variant/40 bg-surface-container-lowest px-4 py-5 text-center">
          <p className="text-xs font-medium text-on-surface">Everything spelled correctly?</p>
          <p className="mt-1 text-[11px] text-on-surface-variant">
            Add a name or unusual word when Murmur gets it wrong.
          </p>
        </div>
      ) : (
        <div className="settings-card mt-3 overflow-hidden">
          <div className="settings-vocabulary-alias-grid grid items-center gap-2 border-b border-outline-variant/30 bg-surface-container-low px-3 py-2 text-[length:var(--ui-font-micro)] font-medium text-on-surface-variant">
            <span>Murmur hears <span className="font-normal">(optional)</span></span>
            <span aria-hidden="true" />
            <span>Murmur types</span>
            <span className="sr-only">Actions</span>
          </div>
          <div
            ref={listRef}
            aria-label="Saved spellings"
            className="max-h-[286px] divide-y divide-outline-variant/20 overflow-y-auto overscroll-contain"
          >
            {draft.map((entry, index) => (
              <div
                key={entry.id}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) revealPendingError();
                }}
                className={`settings-vocabulary-alias-grid grid items-center gap-2 px-3 py-2 ${entry.enabled ? '' : 'bg-surface-container-low opacity-60'}`}
              >
                <Input
                  aria-label={`Spoken aliases for ${entry.written || `term ${index + 1}`}`}
                  value={entry.aliases.join(', ')}
                  onChange={(event) => patchEntry(index, {
                    aliases: event.target.value.trim()
                      ? event.target.value.split(',').map((alias) => alias.trim())
                      : [],
                  }, { revealError: false })}
                  placeholder="e.g. Tori, Tory"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="min-w-0"
                />
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  className="h-4 w-4 justify-self-center text-on-surface-variant"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M3 10h13m-4-4 4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <Input
                  aria-label={`Written form ${index + 1}`}
                  value={entry.written}
                  onChange={(event) => patchEntry(index, { written: event.target.value }, { revealError: false })}
                  placeholder="e.g. Tauri"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="min-w-0 font-medium"
                />
                <div className="flex items-center justify-end gap-2">
                  <AnimatedSwitch
                    aria-label={`${entry.enabled ? 'Disable' : 'Enable'} ${entry.written || `term ${index + 1}`}`}
                    title={entry.enabled ? 'Turn off' : 'Turn on'}
                    checked={entry.enabled}
                    onCheckedChange={() => patchEntry(index, { enabled: !entry.enabled })}
                    size="sm"
                  />
                  <ConfirmActionButton key={entry.id} label="Delete" confirmLabel="Confirm" aria-label={`Delete ${entry.written || `term ${index + 1}`}`} onConfirm={() => update(draft.filter((_, entryIndex) => entryIndex !== index))} className="rounded p-1 text-xs text-error hover:bg-error/10" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-error/10 px-3 py-2 text-xs text-error">
          {error}
        </p>
      )}

      {onSuggestionsEnabledChange && (
        <VocabularySuggestions
          enabled={suggestionsEnabled}
          onEnabledChange={onSuggestionsEnabledChange}
          vocabulary={draft}
          onAdd={addSuggestedTerm}
        />
      )}

      <div className="settings-card mt-3">
        <button
          type="button"
          aria-expanded={previewExpanded}
          onClick={() => setPreviewExpanded((expanded) => !expanded)}
          className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left"
        >
          <div>
            <p className="text-xs font-medium text-on-surface">Test a phrase</p>
            <p className="mt-0.5 text-[11px] text-on-surface-variant">See the result without recording anything</p>
          </div>
          <svg aria-hidden="true" viewBox="0 0 20 20" className={`h-4 w-4 shrink-0 text-on-surface-variant transition-transform ${previewExpanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="m5 7.5 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {previewExpanded && (
          <div className="border-t border-outline-variant/20 px-3 pb-3 pt-2">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] text-on-surface-variant">Runs locally in memory. Nothing is copied or logged.</p>
              <label className="flex shrink-0 items-center gap-2 text-[11px] text-on-surface-variant">
                <AnimatedSwitch aria-label="Include CLI formatting" checked={includeCli} onCheckedChange={setIncludeCli} size="sm" />
                Include CLI formatting
              </label>
            </div>
            <div className="mt-2 flex gap-2">
              <Input
                aria-label="Alias preview input"
                value={previewInput}
                onChange={(event) => { setPreviewInput(event.target.value); setPreviewOutput(''); }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className="min-w-0 flex-1"
              />
              <Button
                type="button"
                disabled={previewing || !previewInput.trim()}
                onClick={() => void runPreview()}
                size="sm"
              >
                {previewing ? 'Testing…' : 'Test'}
              </Button>
            </div>
            {previewOutput && (
              <output aria-label="Alias preview output" className="mt-2 block rounded-lg bg-surface-container px-3 py-2 font-mono text-xs text-on-surface">
                {previewOutput}
              </output>
            )}
          </div>
        )}
      </div>

      <p className="mt-2 text-[11px] text-on-surface-variant">
        A written form alone is a recognition hint, so it may not fix a mishearing. Spoken aliases replace exact matches with Smart Correction on; Verbatim skips correction. Terminal command formatting may change the result afterward.
      </p>
    </div>
  );
}
