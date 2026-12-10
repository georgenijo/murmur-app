import type { ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Check, ChevronRight, Ellipsis } from 'lucide-react';
import { sanitizeDailyWordGoal } from '../../lib/dailyGoal';
import { goalOptions } from './DailyGoalCard';

export interface InsightsSectionToggle {
  id: string;
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

interface InsightsViewMenuProps {
  dailyWordGoal: number;
  onDailyWordGoalChange?: (goal: number) => void;
  sections: readonly InsightsSectionToggle[];
}

function Popup({ children, submenu = false }: { children: ReactNode; submenu?: boolean }) {
  return <Menu.Portal><Menu.Positioner side={submenu ? 'right' : 'bottom'} align={submenu ? 'start' : 'end'} sideOffset={6} className="z-50">
    <Menu.Popup className="ui-menu-popup insights-view-menu">{children}</Menu.Popup>
  </Menu.Positioner></Menu.Portal>;
}

/** Leading checkmark slot, as in a Mac View menu: items line up whether checked or not. */
function Mark({ children }: { children?: ReactNode }) {
  return <span className="insights-view-menu-mark" aria-hidden="true">{children}</span>;
}

/**
 * The one quiet `…` in the Insights header, like the View menu of Health or
 * Fitness. It holds the page's preferences so the page itself stays
 * information: the daily goal and which optional sections appear.
 */
export function InsightsViewMenu({ dailyWordGoal, onDailyWordGoalChange, sections }: InsightsViewMenuProps) {
  const goal = sanitizeDailyWordGoal(dailyWordGoal);
  const options = goalOptions(goal);
  const current = options.find((option) => option.value === String(goal))?.label ?? 'Off';
  if (!onDailyWordGoalChange && sections.length === 0) return null;

  return (
    <Menu.Root>
      <Menu.Trigger className="ui-icon-button insights-view-menu-trigger" aria-label="Insights view options" title="View options">
        <Ellipsis aria-hidden="true" strokeWidth={1.8} />
      </Menu.Trigger>
      <Popup>
        {onDailyWordGoalChange && (
          <Menu.SubmenuRoot>
            <Menu.SubmenuTrigger className="ui-menu-item" data-insights-menu="goal">
              <Mark />
              Daily goal
              <span className="ui-menu-shortcut">{current}</span>
              <ChevronRight aria-hidden="true" className="insights-view-menu-chevron" />
            </Menu.SubmenuTrigger>
            <Popup submenu>
              <Menu.RadioGroup value={String(goal)} onValueChange={(value) => onDailyWordGoalChange(sanitizeDailyWordGoal(Number(value)))}>
                {options.map((option) => (
                  <Menu.RadioItem key={option.value} value={option.value} closeOnClick className="ui-menu-item">
                    <Mark><Menu.RadioItemIndicator keepMounted={false}><Check strokeWidth={2.2} /></Menu.RadioItemIndicator></Mark>
                    {option.label}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Popup>
          </Menu.SubmenuRoot>
        )}
        {onDailyWordGoalChange && sections.length > 0 && <Menu.Separator className="ui-menu-separator" />}
        {sections.length > 0 && (
          <Menu.Group>
            <Menu.GroupLabel className="ui-menu-label">Show</Menu.GroupLabel>
            {sections.map((section) => (
              <Menu.CheckboxItem
                key={section.id}
                data-insights-menu={section.id}
                className="ui-menu-item"
                checked={section.checked}
                onCheckedChange={(checked) => section.onCheckedChange(checked)}
                closeOnClick
              >
                <Mark><Menu.CheckboxItemIndicator keepMounted={false}><Check strokeWidth={2.2} /></Menu.CheckboxItemIndicator></Mark>
                {section.label}
              </Menu.CheckboxItem>
            ))}
          </Menu.Group>
        )}
      </Popup>
    </Menu.Root>
  );
}
