import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { loadStats } from '../../lib/stats';
import { getActivityInsights } from '../../lib/activityStats';
import { getUsageOverview } from '../../lib/homeDashboard';
import { UsageDashboard } from '../UsageDashboard';
import { DailyGoalCard } from './DailyGoalCard';
import { PersonalBestsCard } from './PersonalBestsCard';
import { TypingSpeedCard } from './TypingSpeedCard';
import { effectiveTypingWpm, sanitizeTypingSpeedWpm, TYPING_SPEED_OFF } from '../../lib/typingSpeed';
import { DictationHoursCard } from './DictationHoursCard';
import { PaceTrendCard } from './PaceTrendCard';
import type { HistoryEntry } from '../../lib/history';
import { DashboardStatGroup, WorkspacePageHeader, type DashboardStatItem } from '../ui/DashboardPrimitives';
import '../../styles/insights.css';

interface InsightsViewProps {
  statsVersion: number;
  initialMetric?: 'words' | 'wpm';
  defaultMoreOpen?: boolean;
  /** Opt-in daily word goal (0 = off). The card renders only with a change handler. */
  dailyWordGoal?: number;
  onDailyWordGoalChange?: (goal: number) => void;
  /** Opt-in personal bests (off by default). The card renders only with a change handler. */
  showPersonalBests?: boolean;
  onShowPersonalBestsChange?: (enabled: boolean) => void;
  /** Opt-in time-of-day card (off by default), read from retained History. */
  historyEntries?: readonly HistoryEntry[];
  showDictationHours?: boolean;
  onShowDictationHoursChange?: (enabled: boolean) => void;
  /** Opt-in weekly pace trend (off by default). The card renders only with a change handler. */
  showPaceTrend?: boolean;
  onShowPaceTrendChange?: (enabled: boolean) => void;
  /** Opt-in measured typing speed (0 = not measured). The card renders only with a change handler. */
  typingSpeedWpm?: number;
  onTypingSpeedWpmChange?: (wpm: number) => void;
  onBackToHome: () => void;
}

const NO_ENTRIES: readonly HistoryEntry[] = [];

export function InsightsView({ statsVersion, onBackToHome, initialMetric = 'words', defaultMoreOpen = false, dailyWordGoal = 0, onDailyWordGoalChange, showPersonalBests = false, onShowPersonalBestsChange, historyEntries = NO_ENTRIES, showDictationHours = false, onShowDictationHoursChange, showPaceTrend = false, onShowPaceTrendChange, typingSpeedWpm = 0, onTypingSpeedWpmChange }: InsightsViewProps) {
  const stats = useMemo(() => loadStats(), [statsVersion]);
  const usage = useMemo(() => getUsageOverview(stats), [stats]);
  const measuredTypingWpm = sanitizeTypingSpeedWpm(typingSpeedWpm);
  const typingWpm = effectiveTypingWpm(measuredTypingWpm);
  const activity = useMemo(() => getActivityInsights(stats, new Date(), typingWpm), [stats, typingWpm]);
  const minutes = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  const unit = (value: string | number, suffix: string) => <>{value}<span className="insights-stat-unit">{suffix}</span></>;
  const samples = stats.wpmSamples.length;
  const details: DashboardStatItem[] = [];
  if (Math.round(activity.dictationMinutes * 10) > 0) details.push({ id: 'dictation-time', label: 'Total dictation time', value: `${minutes(activity.dictationMinutes)} min`, detail: '· All time' });
  if (activity.month.meetings > 0) details.push({ id: 'meetings', label: 'Meetings this month', value: activity.month.meetings.toLocaleString(), detail: `· ${minutes(activity.month.meetingMinutes)} minutes` });

  return (
    <div className="insights-view">
      <WorkspacePageHeader
        title="Insights"
        titleId="insights-view-title"
        description="Your usage patterns, computed on this Mac and never uploaded"
        back={{ label: 'Back to Home', onActivate: onBackToHome }}
      />
      <DashboardStatGroup
        kind="headline"
        ariaLabel="Headline usage statistics"
        items={[
          { id: 'words', label: 'Total words', value: usage.totalWords.toLocaleString(), detail: 'All time' },
          { id: 'wpm', label: 'Average speed', value: samples ? unit(usage.averageWpm, 'wpm') : '–', detail: samples === 0 ? usage.totalRecordings > 0 ? 'No speed samples yet' : 'No dictations yet' : samples === 1 ? 'Last dictation' : `Last ${samples} dictations` },
          { id: 'recordings', label: 'Dictations', value: usage.totalRecordings.toLocaleString(), detail: 'All time' },
          { id: 'typing-time', label: 'Estimated typing time saved', value: usage.totalRecordings ? unit(Math.round(activity.typingMinutesSaved).toLocaleString(), 'min') : '–', detail: `All time · vs ${measuredTypingWpm === TYPING_SPEED_OFF ? 'typing' : 'your typing'} at ${typingWpm} wpm` },
        ]}
      />
      {onDailyWordGoalChange && <DailyGoalCard stats={stats} goal={dailyWordGoal} onGoalChange={onDailyWordGoalChange} />}
      <UsageDashboard statsVersion={statsVersion} displayMode="page" initialMetric={initialMetric} />
      {onShowPersonalBestsChange && <PersonalBestsCard stats={stats} enabled={showPersonalBests} onEnabledChange={onShowPersonalBestsChange} />}
      {onShowDictationHoursChange && <DictationHoursCard entries={historyEntries} enabled={showDictationHours} onEnabledChange={onShowDictationHoursChange} />}
      {onShowPaceTrendChange && <PaceTrendCard stats={stats} enabled={showPaceTrend} onEnabledChange={onShowPaceTrendChange} />}
      {onTypingSpeedWpmChange && <TypingSpeedCard typingWpm={measuredTypingWpm} dictationWpm={samples ? usage.averageWpm : 0} onTypingWpmChange={onTypingSpeedWpmChange} />}
      {details.length > 0 && (
        <details className="insights-more-statistics" open={defaultMoreOpen || undefined}>
          <summary><ChevronRight aria-hidden="true" />More statistics</summary>
          <DashboardStatGroup kind="details" ariaLabel="More usage statistics" items={details} />
        </details>
      )}
    </div>
  );
}
