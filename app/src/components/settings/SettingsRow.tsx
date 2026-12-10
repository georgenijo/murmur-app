import { createContext, useId, type ReactNode, type ComponentPropsWithoutRef } from 'react';
import { SelectLabelContext } from '../ui/Select';
import { Undo2, TriangleAlert } from 'lucide-react';
import { Tooltip } from '@base-ui/react/tooltip';

/** A title always reserves reset space so editing never moves its text. */
export function SettingReset({ onReset, disabled, titleId }: { onReset?: () => void; disabled?: boolean; titleId: string }) {
  const resetId = useId();
  return (
    <span className="settings-reset-slot">
      {onReset && (
        <Tooltip.Provider>
          <Tooltip.Root>
            <Tooltip.Trigger render={
              <button id={resetId} type="button" className="settings-reset" aria-label="Reset to default"
                aria-labelledby={`${resetId} ${titleId}`} disabled={disabled} onClick={onReset}>
                <Undo2 aria-hidden="true" />
              </button>
            } />
            <Tooltip.Portal>
              <Tooltip.Positioner sideOffset={6}>
                <Tooltip.Popup role="tooltip" className="ui-tooltip">Reset to default</Tooltip.Popup>
              </Tooltip.Positioner>
            </Tooltip.Portal>
          </Tooltip.Root>
        </Tooltip.Provider>
      )}
    </span>
  );
}

/** The id of a row's hint, so a row's own control can be described by it. */
export const SettingsRowHintContext = createContext<string | undefined>(undefined);

/** The title shows its hint on hover; the hint stays in the accessibility tree. */
function RowTitle({ titleId, title, hint }: { titleId: string; title: ReactNode; hint?: string }) {
  if (!hint) return <span id={titleId}>{title}</span>;
  return (
    <Tooltip.Provider delay={500}>
      <Tooltip.Root>
        <Tooltip.Trigger render={<span id={titleId} className="settings-row-hinted">{title}</span>} />
        <Tooltip.Portal>
          <Tooltip.Positioner side="top" align="start" sideOffset={6}>
            <Tooltip.Popup className="ui-tooltip" aria-hidden="true">{hint}</Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}

export function SettingsRow({ title, badge, description, hint, control, children, onReset, disabled = false, targetId, align, compact = false, className = '', ...props }: Omit<ComponentPropsWithoutRef<'div'>, 'title'> & {
  title: ReactNode;
  /** Status beside the title, kept out of the name it gives the reset button and controls. */
  badge?: ReactNode;
  description?: ReactNode;
  /** Secondary explanation for a self-evident setting: shown on hover, read by assistive tech. */
  hint?: string;
  control?: ReactNode;
  onReset?: () => void;
  disabled?: boolean;
  targetId?: string;
  /** `start` top-aligns the title with a tall or growing control column. */
  align?: 'start';
  /** A label-only row follows the shared single-line density. */
  compact?: boolean;
}) {
  const titleId = useId();
  const hintId = useId();
  return (
    <div {...props} data-setting-target={targetId} data-disabled={disabled || undefined} data-compact={compact || undefined} className={`settings-setting-row ${className}`}>
      <div className="settings-row-layout" data-align={align}>
        <div className="settings-title-description">
          <div className="settings-row-title">
            <RowTitle titleId={titleId} title={title} hint={hint} />
            {badge}
            <SettingReset onReset={onReset} disabled={disabled} titleId={titleId} />
          </div>
          {hint && <span id={hintId} className="sr-only">{hint}</span>}
          {description && <p className="settings-row-description">{description}</p>}
          {children}
        </div>
        {control && <SelectLabelContext.Provider value={titleId}><SettingsRowHintContext.Provider value={hint ? hintId : undefined}>
          <div className="settings-row-controls">{control}</div>
        </SettingsRowHintContext.Provider></SelectLabelContext.Provider>}
      </div>
    </div>
  );
}

export function SettingsCard({ children, variant = 'grouped', className = '', ...props }: ComponentPropsWithoutRef<'div'> & { variant?: 'grouped' | 'plain' }) {
  return (
    <div {...props} className={`${variant === 'plain' ? 'settings-group-plain' : 'settings-card settings-card-body settings-rows'} ${className}`}>
      {children}
    </div>
  );
}

export function SettingsUnavailableGroup({ message, children }: { message: ReactNode; children: ReactNode }) {
  return (
    <div className="settings-unavailable">
      <div className="settings-unavailable-notice"><TriangleAlert aria-hidden="true" /><p>{message}</p></div>
      <div className="settings-unavailable-rows">{children}</div>
    </div>
  );
}
