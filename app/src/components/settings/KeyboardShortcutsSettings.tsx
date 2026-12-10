import { MAIN_WINDOW_SHORTCUTS } from '../../lib/keyboardShortcuts';
import {
  dictationKeyLabel,
  lidClosedKeysActive,
  pasteLastShortcutLabel,
  recordingShortcutGesture,
  type LidState,
  type Settings,
} from '../../lib/settings';
import { SettingsChevron } from './SettingsChevron';
import { SettingsSection } from './SettingsSection';

export type GlobalShortcutId =
  | 'recording'
  | 'paste-last'
  | 'correction';

export type ShortcutOwnerDestination =
  | { shortcutId: 'recording'; page: 'recording'; target: 'trigger-key' }
  | { shortcutId: 'paste-last'; page: 'delivery'; target: 'paste-last-shortcut' }

interface KeyboardShortcutsSettingsProps {
  settings: Settings;
  activePage: string;
  onOpenOwner: (destination: ShortcutOwnerDestination) => void;
  lidState?: LidState;
}

/** A binding per lid state, when lid-closed keys are on. */
interface LidBindings {
  open: string | null;
  closed: string | null;
  /** The state whose binding works right now; null when the lid is unknown. */
  live: 'open' | 'closed' | null;
}

interface GlobalShortcutRow {
  destination: ShortcutOwnerDestination;
  label: string;
  /** What the shortcut does, shown on hover when the label is short. */
  hint?: string;
  /** Gesture words drawn beside the keycap, e.g. "Hold or double-tap". */
  gesture?: string;
  binding:
    | { kind: 'on'; label: string }
    | { kind: 'paused'; label: string }
    | { kind: 'off'; label: string | null };
  ownerLabel: string;
  modes?: LidBindings;
}

function configuredBinding(label: string, paused: boolean): GlobalShortcutRow['binding'] {
  return paused ? { kind: 'paused', label } : { kind: 'on', label };
}

function globalShortcutRows(settings: Settings, lid: LidState): readonly GlobalShortcutRow[] {
  const pasteLast = pasteLastShortcutLabel(settings.pasteLastShortcut);
  const live = lid === 'unknown' ? null : lidClosedKeysActive(settings, lid) ? 'closed' : 'open';
  const modes = settings.lidClosedKeyEnabled;

  return [
    {
      destination: { shortcutId: 'recording', page: 'recording', target: 'trigger-key' },
      label: 'Recording trigger',
      gesture: recordingShortcutGesture(settings.recordingMode),
      binding: configuredBinding(dictationKeyLabel(settings.doubleTapKey), settings.disabled),
      ownerLabel: 'Recording',
      modes: modes
        ? { open: dictationKeyLabel(settings.doubleTapKey), closed: dictationKeyLabel(settings.lidClosedKey), live }
        : undefined,
    },
    {
      destination: { shortcutId: 'paste-last', page: 'delivery', target: 'paste-last-shortcut' },
      label: 'Paste last',
      hint: 'Paste your last dictation again, or retry one that failed to deliver',
      binding: pasteLast === undefined
        ? { kind: 'off', label: null }
        : configuredBinding(pasteLast, false),
      ownerLabel: 'Delivery',
      modes: modes
        ? {
          open: pasteLast ?? null,
          closed: pasteLastShortcutLabel(settings.pasteLastShortcutLidClosed) ?? pasteLast ?? null,
          live,
        }
        : undefined,
    },
  ];
}

function LidModeBindings({ modes, paused }: { modes: LidBindings; paused: boolean }) {
  return <span className="settings-shortcut-binding settings-shortcut-modes">
    {paused && <span className="settings-shortcut-state">Paused</span>}
    {(['open', 'closed'] as const).map((slot) => (
      <span key={slot} className="settings-shortcut-mode" data-live={modes.live === null ? undefined : modes.live === slot}>
        <span className="settings-shortcut-mode-name">{slot === 'open' ? 'Lid open' : 'Lid closed'}</span>
        {modes[slot]
          ? <kbd className="settings-shortcut-key">{modes[slot]}</kbd>
          : <span className="settings-shortcut-state">Off</span>}
      </span>
    ))}
  </span>;
}

function ShortcutBinding({ label, gesture, state = 'on' }: { label: string | null; gesture?: string; state?: GlobalShortcutRow['binding']['kind'] }) {
  return <span className="settings-shortcut-binding">
    {state !== 'on' && <span className="settings-shortcut-state">{state === 'paused' ? 'Paused' : 'Off'}</span>}
    {label && gesture && <span className="settings-shortcut-gesture">{gesture}</span>}
    {label && <kbd className="settings-shortcut-key">{label}</kbd>}
  </span>;
}

export function KeyboardShortcutsSettings({
  settings,
  activePage,
  onOpenOwner,
  lidState = 'unknown',
}: KeyboardShortcutsSettingsProps) {
  const globalRows = globalShortcutRows(settings, lidState);

  return (
    <SettingsSection hideHeading
      card={false}
      pageId="shortcuts"
      activePage={activePage}
      title="Keyboard shortcuts"

    >
      <div data-setting-target="shortcuts" className="settings-stack">
        {settings.disabled && (
          <p role="status" className="settings-callout text-[length:var(--ui-font-caption)] leading-relaxed text-on-surface" data-tone="accent">
            Murmur is off, so the recording trigger is paused. Paste last still works.
          </p>
        )}
        <section aria-labelledby="global-shortcuts-title">
          <h2 id="global-shortcuts-title" className="settings-group-heading">Anywhere</h2>
          <ul className="settings-card overflow-hidden" aria-labelledby="global-shortcuts-title">
            {globalRows.map((row) => (
              <li
                key={row.destination.shortcutId}
                data-shortcut-id={row.destination.shortcutId}
                className="settings-shortcut-row"
              >
                <span className="settings-shortcut-label" title={row.hint}>
                  {row.label}
                  {row.modes && row.gesture && <span className="settings-shortcut-gesture settings-shortcut-label-gesture">{row.gesture}</span>}
                </span>
                {row.modes
                  ? <LidModeBindings modes={row.modes} paused={row.binding.kind === 'paused'} />
                  : <ShortcutBinding label={row.binding.label} gesture={row.gesture} state={row.binding.kind} />}
                <button
                  type="button"
                  aria-label={`Configure in ${row.ownerLabel}`}
                  title={`Change in ${row.ownerLabel}`}
                  onClick={() => onOpenOwner(row.destination)}
                  className="settings-shortcut-configure"
                >
                  <SettingsChevron direction="right" />
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="window-shortcuts-title">
          <h2 id="window-shortcuts-title" className="settings-group-heading">In Murmur</h2>
          <ul className="settings-card overflow-hidden" aria-labelledby="window-shortcuts-title">
            {MAIN_WINDOW_SHORTCUTS.map((shortcut) => (
              <li
                key={shortcut.action}
                className="settings-shortcut-row"
              >
                <span className="settings-shortcut-label">{shortcut.label}</span>
                <ShortcutBinding label={shortcut.binding} />
              </li>
            ))}
          </ul>
          <p className="settings-shortcuts-footnote">
            Control works in place of Command outside text fields.
          </p>
        </section>
      </div>
    </SettingsSection>
  );
}
