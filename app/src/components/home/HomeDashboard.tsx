import type { MicPermissionStatus } from '../../lib/dictation';
import { defaultButtonKeyDown } from '../../lib/defaultButton';
import { useMemo } from 'react';
import type { useMeetings } from '../../lib/hooks/useMeetings';
import type { HistoryEntry } from '../../lib/history';
import type { Settings } from '../../lib/settings';
import type { DictationStatus } from '../../lib/types';
import type { SmartDestinationStatus } from '../../lib/smartDestination';
import { loadStats } from '../../lib/stats';
import { HistoryPanel } from '../history/HistoryPanel';
import { HomeRecordingBar } from './HomeRecordingBar';
import { HomeInsightsRail } from './HomeInsightsRail';

interface HomeDashboardProps {
  historyEntries: HistoryEntry[];
  onClearHistory: () => void;
  onDeleteHistoryEntries: (entries: readonly HistoryEntry[]) => void;
  trashCount?: number;
  dictationTrashCount?: number;
  onOpenTrash?: () => void;
  onToggleHistoryPinned: (entry: HistoryEntry) => void;
  focusSearchToken?: number;
  onTranscribeFile: () => void;
  status: DictationStatus;
  microphonePermission?: MicPermissionStatus;
  initialized: boolean;
  recordingDuration: number;
  audioLevel: number;
  smartDestinationStatus?: SmartDestinationStatus | null;
  smartDestinationAppName?: string | null;
  settings: Settings;
  /** The key that starts recording right now (lid-aware); defaults to the setting. */
  triggerKey?: string;
  meetings: ReturnType<typeof useMeetings>;
  statsVersion: number;
  onRecord: () => void;
  onStop: () => void;
  onOpenInsights: () => void;
}

export function HomeDashboard({
  historyEntries,
  onClearHistory,
  onDeleteHistoryEntries,
  trashCount,
  dictationTrashCount,
  onOpenTrash,
  onToggleHistoryPinned,
  focusSearchToken,
  onTranscribeFile,
  status,
  initialized,
  microphonePermission,
  recordingDuration,
  audioLevel,
  smartDestinationStatus = null,
  smartDestinationAppName = null,
  settings,
  triggerKey = settings.doubleTapKey,
  meetings,
  statsVersion,
  onRecord,
  onStop,
  onOpenInsights,
}: HomeDashboardProps) {
  const stats = useMemo(() => loadStats(), [statsVersion]);
  // Pinned rows can lead the list, so find the newest by time.
  const latestDictationId = useMemo(() => historyEntries.reduce<HistoryEntry | null>(
    (latest, entry) => (latest === null || entry.timestamp > latest.timestamp ? entry : latest), null)?.id ?? null,
  [historyEntries]);

  return (
    <div onKeyDown={defaultButtonKeyDown} className="home-dashboard">
      <div className="home-dashboard-main">
        <div className="home-dashboard-top">
          <HomeRecordingBar
            status={status}
            initialized={initialized}
            microphonePermission={microphonePermission}
            recordingDuration={recordingDuration}
            audioLevel={audioLevel}
            smartDestinationStatus={smartDestinationStatus}
            smartDestinationAppName={smartDestinationAppName}
            triggerKey={triggerKey}
            recordingMode={settings.recordingMode}
            meetingPhase={meetings.status.phase}
            onRecord={onRecord}
            onStop={onStop}
            latestDictationId={latestDictationId}
            footer={historyEntries.length > 0 ? <HomeInsightsRail stats={stats} onOpenInsights={onOpenInsights} /> : undefined}
          />
        </div>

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
            onTogglePinned={onToggleHistoryPinned}
            pinnedCount={historyEntries.filter((entry) => entry.pinned === true).length}
            focusSearchToken={focusSearchToken}
            onTranscribeFile={onTranscribeFile}
            showRecognition={settings.historyShowRecognition}
            showProfile={settings.historyShowProfile}
          />
        </section>
      </div>
    </div>
  );
}
