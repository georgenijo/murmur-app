import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { defaultButtonKeyDown } from '../../lib/defaultButton';
import type { HistoryEntry } from '../../lib/history';
import { NO_TEXT_ASSIST } from '../../lib/textAssist';
import { suggestSpelling, type SaveTranscriptEdit, type Spelling } from '../../lib/transcriptEdit';
import { Button, Input } from '../ui/FormControls';

export function EditTranscriptDialog({ entry, correctionEnabled, onSave, onClose, returnTo }: {
  entry: HistoryEntry;
  correctionEnabled: boolean;
  onSave: SaveTranscriptEdit;
  onClose: () => void;
  returnTo: HTMLElement | null;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(entry.text);
  const [remember, setRemember] = useState(false);
  const [pair, setPair] = useState<Spelling | null>(null);
  const [error, setError] = useState<string | null>(null);
  const spelling = pair ?? (remember ? suggestSpelling(entry, text) : null) ?? { heard: '', written: '' };
  const canSave = text.trim() !== '' && text !== entry.text;

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      node.close();
      returnTo?.focus({ preventScroll: true });
    };
  }, [returnTo]);

  const save = () => {
    if (!canSave) return;
    const problem = onSave(entry, text, remember ? spelling : undefined);
    if (problem) setError(problem);
    else onClose();
  };

  return createPortal(
    <dialog ref={dialog} aria-labelledby={titleId} aria-modal="true" role="dialog"
      className="dialog-popover transcript-editor m-auto w-full max-w-lg overflow-y-auto p-5 text-on-surface"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.metaKey && event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          save();
        } else defaultButtonKeyDown(event);
      }}
      onChange={() => setError(null)}>
      <h2 id={titleId} className="text-[length:var(--ui-font-title)] font-semibold">Edit transcript</h2>
      <textarea {...NO_TEXT_ASSIST} aria-label="Transcript" value={text} rows={5}
        className="ui-form-input mt-3 block w-full resize-y py-2"
        onChange={event => setText(event.target.value)} />
      <label className="mt-4 flex items-center gap-2">
        <input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />
        Remember this spelling
      </label>
      {remember && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3 text-[length:var(--ui-font-body)]">
            <label>{entry.rawText === undefined ? 'Spoken variant' : 'Heard'}
              <Input {...NO_TEXT_ASSIST} className="mt-1 w-full" value={spelling.heard}
                onChange={event => setPair({ ...spelling, heard: event.target.value })} />
            </label>
            <label>Preferred spelling
              <Input {...NO_TEXT_ASSIST} className="mt-1 w-full" value={spelling.written}
                onChange={event => setPair({ ...spelling, written: event.target.value })} />
            </label>
          </div>
          <p className="mt-2 text-[length:var(--ui-font-caption)] text-on-surface-variant">
            {correctionEnabled ? 'Saves a spelling for future dictations across apps. Manage it in Text & vocabulary → Aliases.'
              : 'Saves to Aliases. Turn on Apply preferred spellings in Text & vocabulary to use it.'}
          </p>
        </>
      )}
      {error && <p className="mt-2 text-[length:var(--ui-font-body)] text-error" role="alert">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button data-default-button variant="primary" disabled={!canSave} onClick={save}>
          {remember ? 'Save and remember' : 'Save'}
        </Button>
      </div>
    </dialog>, document.body,
  );
}
