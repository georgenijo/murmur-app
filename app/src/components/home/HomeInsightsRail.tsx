import type { DictationStats } from '../../lib/stats';
import { getUsageOverview } from '../../lib/homeDashboard';
import { DashboardAction } from '../ui/DashboardPrimitives';

interface HomeInsightsRailProps {
  stats: DictationStats;
  onOpenInsights: () => void;
}

/** Month summary in the recording composer's footer; the numbers themselves open Insights. */
export function HomeInsightsRail({ stats, onOpenInsights }: HomeInsightsRailProps) {
  const usage = getUsageOverview(stats);
  const words = usage.wordsThisMonth.toLocaleString();
  const dictations = usage.recordingsThisMonth.toLocaleString();
  const noun = usage.recordingsThisMonth === 1 ? 'dictation' : 'dictations';

  return (
    <aside className="home-month-stat" aria-label="Usage summary">
      <DashboardAction
        variant="quiet"
        icon="forward"
        testId="home-month-insights"
        ariaLabel={`${words} words · ${dictations} ${noun} this month. View insights`}
        onActivate={onOpenInsights}
      >
        <span className="home-month-stat-value">
          <strong>{words}</strong> words · <strong>{dictations}</strong> {noun}
          <span className="home-month-stat-label"> this month</span>
        </span>
      </DashboardAction>
    </aside>
  );
}
