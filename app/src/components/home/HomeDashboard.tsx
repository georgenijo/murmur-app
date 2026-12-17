import type { MicPermissionStatus } from '../../lib/dictation';
import { defaultButtonKeyDown } from '../../lib/defaultButton';
import { useMemo, type MutableRefObject } from 'react';
import type { useMeetings } from '../../lib/hooks/useMeetings';
import type { SaveTranscriptEdit } from '../../lib/transcriptEdit';
import type { HistoryEntry } from '../../lib/history';
import type { Settings } from '../../lib/settings';
import type { DictationStatus } from '../../lib/types';
import type { SmartDestinationStatus } from '../../lib/smartDestination';
import { HistoryPanel } from '../history/HistoryPanel';
import type { DockInputProps } from './DockMicrophone';
import { HomeRecordingBar } from './HomeRecordingBar';

interface HomeDashboardProps {
  historyEntries: HistoryEntry[];
  onClearHistory: () => void;
  onDeleteHistoryEntries: (entries: readonly HistoryEntry[]) => void;
  trashCount?: number;
  dictationTrashCount?: number;
  onOpenTrash?: () => void;
  onSaveEdit?: SaveTranscriptEdit;
  onToggleHistoryPinned: (entry: HistoryEntry) => void;
  historyTools: HTMLDivElement | null;
  focusSearchToken?: number;
  onTranscribeFile: () => void;
  inputSuspended?: boolean;
  onSelectInput: DockInputProps['onSelect'];
  onInputSettings: () => void;
  status: DictationStatus;
  microphonePermission?: MicPermissionStatus;
  initialized: boolean;
  recordingDuration: number;
  audioLevel?: number;
  audioLevelRef?: MutableRefObject<number>;
  smartDestinationStatus?: SmartDestinationStatus | null;
  smartDestinationAppName?: string | null;
  settings: Settings;
  /** The key that starts recording right now (lid-aware); defaults to the setting. */
  triggerKey?: string;
  meetings: ReturnType<typeof useMeetings>;
  onRecord: () => void;
  onStop: () => void;
}

export function HomeDashboard({
  historyEntries,
  onClearHistory,
  onDeleteHistoryEntries,
  trashCount,
  dictationTrashCount,
  onOpenTrash,
  onSaveEdit,
  onToggleHistoryPinned,
  historyTools,
  focusSearchToken,
  onTranscribeFile,
  inputSuspended,
  onSelectInput,
  onInputSettings,
  status,
  initialized,
  microphonePermission,
  recordingDuration,
  audioLevel = 0,
  audioLevelRef,
  smartDestinationStatus = null,
  smartDestinationAppName = null,
  settings,
  triggerKey = settings.doubleTapKey,
  meetings,
  onRecord,
  onStop,
}: HomeDashboardProps) {
  // History can arrive out of order after a restore.
  const latestDictationId = useMemo(() => historyEntries.reduce<HistoryEntry | null>(
    (latest, entry) => (latest === null || entry.timestamp > latest.timestamp ? entry : latest), null)?.id ?? null,
  [historyEntries]);
  const pinnedCount = useMemo(
    () => historyEntries.reduce((count, entry) => count + (entry.pinned === true ? 1 : 0), 0),
    [historyEntries],
  );

  return (
    <div onKeyDown={defaultButtonKeyDown} className="daybook-home">
      {/* Keep recording and import within keyboard reach before a long timeline. */}
      <HomeRecordingBar
        status={status}
        initialized={initialized}
        microphonePermission={microphonePermission}
        recordingDuration={recordingDuration}
        audioLevel={audioLevel}
        audioLevelRef={audioLevelRef}
        smartDestinationStatus={smartDestinationStatus}
        smartDestinationAppName={smartDestinationAppName}
        triggerKey={triggerKey}
        recordingMode={settings.recordingMode}
        meetingPhase={meetings.status.phase}
        onRecord={onRecord}
        onStop={onStop}
        latestDictationId={latestDictationId}
        onTranscribeFile={onTranscribeFile}
        input={{ settings, suspended: inputSuspended, onSelect: onSelectInput, onSettings: onInputSettings }}
      />
      <div className="home-dashboard">
        <section className="home-history" aria-labelledby="recent-dictations-title">
          <HistoryPanel
            title="Your dictations"
            titleId="recent-dictations-title"
            entries={historyEntries}
            onClear={onClearHistory}
            onDeleteEntries={onDeleteHistoryEntries}
            trashCount={trashCount}
            dictationTrashCount={dictationTrashCount}
            onOpenTrash={onOpenTrash}
            onSaveEdit={onSaveEdit}
            correctionEnabled={settings.correctionEnabled}
            onTogglePinned={onToggleHistoryPinned}
            pinnedCount={pinnedCount}
            focusSearchToken={focusSearchToken}
            historyTools={historyTools}
            triggerKey={triggerKey}
            showRecognition={settings.historyShowRecognition}
            showProfile={settings.historyShowProfile}
          />
        </section>
      </div>
    </div>
  );
}
