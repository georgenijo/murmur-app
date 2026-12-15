import { memo, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { loadStats } from '../../lib/stats';
import { ASSUMED_TYPING_WPM, getActivityInsights } from '../../lib/activityStats';
import { getUsageOverview } from '../../lib/homeDashboard';
import { getInsightsStory } from '../../lib/insightsStory';
import { UsageDashboard } from '../UsageDashboard';
import { DailyGoalCard } from './DailyGoalCard';
import { PersonalBestsCard } from './PersonalBestsCard';
import { DictationHoursCard } from './DictationHoursCard';
import { PaceTrendCard } from './PaceTrendCard';
import { InsightsViewMenu, type InsightsSectionToggle } from './InsightsViewMenu';
import type { HistoryEntry } from '../../lib/history';
import { DashboardStatGroup, WorkspacePageHeader, type DashboardStatItem } from '../ui/DashboardPrimitives';
import '../../styles/insights.css';

interface InsightsViewProps {
  statsVersion: number;
  initialMetric?: 'words' | 'wpm';
  defaultMoreOpen?: boolean;
  /** Opt-in daily word goal (0 = off). Progress shows only while a goal is set;
   *  the goal and the optional sections are chosen from the header's view menu. */
  dailyWordGoal?: number;
  onDailyWordGoalChange?: (goal: number) => void;
  /** Opt-in personal bests (off by default). The menu item needs a change handler. */
  showPersonalBests?: boolean;
  onShowPersonalBestsChange?: (enabled: boolean) => void;
  /** Opt-in time-of-day card (off by default), read from retained History. */
  historyEntries?: readonly HistoryEntry[];
  showDictationHours?: boolean;
  onShowDictationHoursChange?: (enabled: boolean) => void;
  /** Opt-in weekly pace trend (off by default). */
  showPaceTrend?: boolean;
  onShowPaceTrendChange?: (enabled: boolean) => void;
}

const NO_ENTRIES: readonly HistoryEntry[] = [];

export const InsightsView = memo(function InsightsView({ statsVersion, initialMetric = 'words', defaultMoreOpen = false, dailyWordGoal = 0, onDailyWordGoalChange, showPersonalBests = false, onShowPersonalBestsChange, historyEntries = NO_ENTRIES, showDictationHours = false, onShowDictationHoursChange, showPaceTrend = false, onShowPaceTrendChange }: InsightsViewProps) {
  const stats = useMemo(() => loadStats(), [statsVersion]);
  const usage = useMemo(() => getUsageOverview(stats), [stats]);
  const activity = useMemo(() => getActivityInsights(stats), [stats]);
  const story = useMemo(() => getInsightsStory(stats.dailyBuckets), [stats]);
  const minutes = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  const unit = (value: string | number, suffix: string) => <>{value}<span className="insights-stat-unit">{suffix}</span></>;
  const samples = stats.wpmSamples.length;
  const details: DashboardStatItem[] = [];
  if (Math.round(activity.dictationMinutes * 10) > 0) details.push({ id: 'dictation-time', label: 'Time dictating', value: `${minutes(activity.dictationMinutes)} min` });
  if (activity.month.meetings > 0) details.push({ id: 'meetings', label: 'Meetings this month', value: activity.month.meetings.toLocaleString(), detail: `${minutes(activity.month.meetingMinutes)} min` });

  const sections: InsightsSectionToggle[] = [];
  if (onShowPersonalBestsChange) sections.push({ id: 'bests', label: 'Personal bests', checked: showPersonalBests, onCheckedChange: onShowPersonalBestsChange });
  if (onShowDictationHoursChange) sections.push({ id: 'hours', label: 'When you dictate', checked: showDictationHours, onCheckedChange: onShowDictationHoursChange });
  if (onShowPaceTrendChange) sections.push({ id: 'pace', label: 'Pace trend', checked: showPaceTrend, onCheckedChange: onShowPaceTrendChange });

  return (
    <div className="insights-view">
      <WorkspacePageHeader
        title="Insights"
        titleId="insights-view-title"
        trailing={<InsightsViewMenu dailyWordGoal={dailyWordGoal} onDailyWordGoalChange={onDailyWordGoalChange} sections={sections} />}
      />
      {story && (
        <p className="insights-story" data-insights-story>
          <span className="insights-story-lead">{story.lead}</span>
          {story.support && <> <span className="insights-story-support">{story.support}</span></>}
        </p>
      )}
      <DailyGoalCard stats={stats} goal={dailyWordGoal} />
      <DashboardStatGroup
        kind="headline"
        ariaLabel="Headline usage statistics"
        items={[
          { id: 'words', label: 'Total words', value: usage.totalWords.toLocaleString() },
          { id: 'wpm', label: 'Average pace', value: samples ? unit(usage.averageWpm, 'wpm') : '–', detail: samples === 0 ? usage.totalRecordings > 0 ? 'No speed samples yet' : 'No dictations yet' : undefined, title: samples ? `Average of your last ${samples === 1 ? 'dictation' : `${samples} dictations`}` : undefined },
          { id: 'recordings', label: 'Dictations', value: usage.totalRecordings.toLocaleString() },
          { id: 'typing-time', label: 'Time saved', value: usage.totalRecordings ? unit(Math.round(activity.typingMinutesSaved).toLocaleString(), 'min') : '–', title: `Estimated against typing at ${ASSUMED_TYPING_WPM} wpm` },
        ]}
      />
      <UsageDashboard statsVersion={statsVersion} displayMode="page" initialMetric={initialMetric} />
      {showPersonalBests && <PersonalBestsCard stats={stats} enabled />}
      {showDictationHours && <DictationHoursCard entries={historyEntries} enabled />}
      {showPaceTrend && <PaceTrendCard stats={stats} enabled />}
      {details.length > 0 && (
        <details className="insights-more-statistics" open={defaultMoreOpen || undefined}>
          <summary><ChevronRight aria-hidden="true" />More statistics</summary>
          <DashboardStatGroup kind="details" ariaLabel="More usage statistics" items={details} />
        </details>
      )}
    </div>
  );
});
