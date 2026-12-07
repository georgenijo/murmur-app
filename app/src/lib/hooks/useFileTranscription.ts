import { useState, useEffect, useCallback, useRef } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { transcribeFile } from '../dictation';
import type { HistoryRecordingContext } from '../history';
import {
  QueueItem,
  UNSUPPORTED_MESSAGE,
  buildQueueItems,
  updateItem,
  nextQueued,
  summarize,
  hasAnyTranscribableFile,
} from '../fileQueue';

export type { QueueItem } from '../fileQueue';

interface UseFileTranscriptionProps {
  /** Persist completed transcriptions to shared history (no WPM stats). */
  addEntry: (
    text: string,
    duration: number,
    source?: 'recording' | 'file',
    sourceName?: string,
    interruption?: undefined,
    details?: { rawText: string; recording: HistoryRecordingContext },
  ) => void;
}

/**
 * Manages the multi-file transcription flow: maintains a queue of media files,
 * invokes the Rust `transcribe_file` command for each one **sequentially** (one
 * at a time keeps memory/CPU sane — the backend is shared with live dictation),
 * tracks per-file status, and appends each completed result to shared history.
 *
 * A single file's failure is recorded on its own item and does not abort the
 * remaining queue. Drag-and-drop via the Tauri webview yields real filesystem
 * paths (the plain HTML5 drop event does not, for security reasons); the
 * multi-select file picker in the panel supplies paths the same way.
 */
export function useFileTranscription({ addEntry }: UseFileTranscriptionProps) {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [error, setError] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isRunning, setIsRunning] = useState(false);

  // Refs mirror state so the once-registered drag-drop listener and the async
  // drain loop always see current values without re-subscribing.
  const runningRef = useRef(false);
  runningRef.current = isRunning;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const addEntryRef = useRef(addEntry);
  addEntryRef.current = addEntry;
  const cancelledIdsRef = useRef(new Set<string>());

  const publishQueue = useCallback((next: QueueItem[]) => {
    queueRef.current = next;
    setQueue(next);
  }, []);

  // Sequentially process every still-`queued` item. Re-entrancy is guarded by
  // `runningRef`; the loop re-reads `queueRef` each pass so items enqueued mid-run
  // are picked up. Per-file errors are captured on the item, never thrown.
  const drain = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setIsRunning(true);

    try {
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const item = nextQueued(queueRef.current);
        if (!item) break;

        publishQueue(updateItem(queueRef.current, item.id, { status: 'transcribing' }));

        const res = await transcribeFile(item.path);

        if (cancelledIdsRef.current.delete(item.id)) {
          continue;
        }

        if (res.type === 'error') {
          const message = res.error || 'Transcription failed';
          publishQueue(updateItem(queueRef.current, item.id, { status: 'error', error: message }));
          continue;
        }

        const text = res.text || '';
        publishQueue(updateItem(queueRef.current, item.id, { status: 'done', text }));
        if (text.trim()) {
          // Keep what the model heard and which stages ran, as dictation does,
          // so History can show what Murmur changed.
          const details = typeof res.rawText === 'string' && Array.isArray(res.stages)
            ? {
                rawText: res.rawText,
                recording: { recordingId: res.fileRunId ?? 0, modelId: res.model ?? '', profileId: null, stages: res.stages },
              }
            : undefined;
          addEntryRef.current(text, res.duration ?? 0, 'file', item.name, undefined, details);
        }
      }
    } finally {
      runningRef.current = false;
      setIsRunning(false);
    }
  }, [publishQueue]);

  // Add supported media paths to the queue (deduped) and kick off the drain loop. Reports
  // an unsupported-type error only when *none* of the dropped/picked files are
  // transcribable, so a mixed selection still queues the valid files.
  const enqueue = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    if (!hasAnyTranscribableFile(paths)) {
      setError(UNSUPPORTED_MESSAGE);
      return;
    }
    setError('');
    // Publish the queue ref synchronously before starting the drain. A React
    // state updater may run after this callback returns; starting the drain
    // from outside that updater used to observe the old empty ref and leave a
    // freshly selected file stuck in `queued` forever.
    const current = queueRef.current;
    const added = buildQueueItems(paths, current);
    if (added.length === 0) return;
    const next = [...current, ...added];
    publishQueue(next);
    void drain();
  }, [drain, publishQueue]);

  /** Backwards-compatible single-path entry point (wraps `enqueue`). */
  const transcribe = useCallback((path: string) => {
    enqueue([path]);
  }, [enqueue]);

  const reset = useCallback(() => {
    if (runningRef.current) return;
    publishQueue([]);
    setError('');
  }, [publishQueue]);

  const cancel = useCallback((id: string) => {
    const item = queueRef.current.find((candidate) => candidate.id === id);
    if (!item || (item.status !== 'queued' && item.status !== 'transcribing')) return;
    if (item.status === 'transcribing') cancelledIdsRef.current.add(id);
    publishQueue(updateItem(queueRef.current, id, { status: 'error', error: 'Canceled' }));
  }, [publishQueue]);

  const dismiss = useCallback((id: string) => {
    publishQueue(queueRef.current.filter(
      (item) => item.id !== id || (item.status !== 'done' && item.status !== 'error'),
    ));
  }, [publishQueue]);

  // Drag-and-drop via the Tauri webview — provides absolute file paths. Drag-drop
  // is an optional convenience; if the listener can't be registered the picker
  // button still works, so failures degrade gracefully rather than break the UI.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;

    try {
      getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === 'enter' || payload.type === 'over') {
          setIsDragging(true);
        } else if (payload.type === 'leave') {
          setIsDragging(false);
        } else if (payload.type === 'drop') {
          setIsDragging(false);
          if (payload.paths.length > 0) {
            enqueue(payload.paths);
          }
        }
      }).then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      }).catch(() => {});
    } catch {
      // Drag-and-drop is unavailable; the file picker still works.
    }

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [enqueue]);

  const summary = summarize(queue);

  return {
    queue,
    summary,
    error,
    isDragging,
    isRunning,
    enqueue,
    transcribe,
    cancel,
    dismiss,
    reset,
  };
}
