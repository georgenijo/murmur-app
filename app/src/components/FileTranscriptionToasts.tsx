import { useEffect } from 'react';
import { Check, CircleAlert, Clock, LoaderCircle } from 'lucide-react';
import type { QueueItem } from '../lib/fileQueue';
import { NoticeDismiss, NoticeGlyph } from './ui/Notice';

interface FileTranscriptionToastsProps {
  queue: QueueItem[];
  error: string;
  onCancel: (id: string) => void;
  onDismiss: (id: string) => void;
}

function statusText(item: QueueItem): string {
  if (item.status === 'transcribing') return 'Transcribing…';
  if (item.status === 'done') return 'Transcribed';
  if (item.status === 'error') return item.error || 'Couldn’t transcribe';
  return 'Queued';
}

function StatusGlyph({ status }: { status: QueueItem['status'] }) {
  if (status === 'transcribing') return <LoaderCircle strokeWidth={2} className="motion-safe:animate-spin" />;
  if (status === 'done') return <Check strokeWidth={2} />;
  if (status === 'error') return <CircleAlert strokeWidth={2} />;
  return <Clock strokeWidth={1.8} />;
}

export function FileTranscriptionToasts({
  queue,
  error,
  onCancel,
  onDismiss,
}: FileTranscriptionToastsProps) {
  const visible = queue.slice(-3).reverse();

  useEffect(() => {
    const doneIds = queue.filter((item) => item.status === 'done').map((item) => item.id);
    if (doneIds.length === 0) return;
    const timer = setTimeout(() => doneIds.forEach((id) => onDismiss(id)), 3000);
    return () => clearTimeout(timer);
  }, [queue, onDismiss]);

  if (visible.length === 0 && !error) return null;

  return (
    <div data-testid="file-toasts" className="ui-notice-stack" aria-live="polite">
      {error && (
        <div className="ui-notice" data-tone="error">
          <NoticeGlyph><CircleAlert strokeWidth={2} /></NoticeGlyph>
          <p className="ui-notice-text" data-wrap="">{error}</p>
        </div>
      )}
      {visible.map((item) => {
        const failed = item.status === 'error';
        return (
          <div key={item.id} className="ui-notice" data-tone={failed ? 'error' : 'neutral'} data-status={item.status}>
            <NoticeGlyph><StatusGlyph status={item.status} /></NoticeGlyph>
            {/* The name truncates; the state stays whole beside it. A failure wraps to show its reason. */}
            <p className={`ui-notice-text ${failed ? '' : 'flex items-baseline gap-2'}`} data-wrap={failed ? '' : undefined}>
              <span className={failed ? 'ui-notice-title' : 'ui-notice-title min-w-0 truncate'} title={item.name}>{item.name}</span>
              {failed ? ' ' : null}
              <span className={failed ? 'ui-notice-detail' : 'ui-notice-detail shrink-0'}>{statusText(item)}</span>
            </p>
            {item.status === 'transcribing' && (
              <button type="button" onClick={() => onCancel(item.id)} className="ui-notice-action">Cancel</button>
            )}
            {(item.status === 'done' || failed) && (
              <NoticeDismiss label={`Dismiss ${item.name}`} onClick={() => onDismiss(item.id)} />
            )}
          </div>
        );
      })}
    </div>
  );
}
