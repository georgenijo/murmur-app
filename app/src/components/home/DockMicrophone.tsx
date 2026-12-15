import { Menu } from '@base-ui/react/menu';
import { ChevronDown, Mic } from 'lucide-react';
import { useEffect, useState } from 'react';
import { audioDeviceSelectOptions, FOLLOW_SYSTEM_DEFAULT_LABEL } from '../../lib/audioDevices';
import { useAudioInputInventory } from '../../lib/hooks/useAudioInputInventory';
import type { Settings } from '../../lib/settings';
import {
  AnimatedDropdown, AnimatedDropdownContent, AnimatedDropdownItem, AnimatedDropdownSeparator,
} from '../ui/animated-dropdown/animated-dropdown';

export interface DockInputProps {
  settings: Pick<Settings, 'microphone' | 'smartAutoMicrophoneEnabled' | 'smartAutoApprovedDeviceIds'>;
  onSelect: (deviceId: string | null) => void;
  onSettings: () => void;
}

export function DockMicrophone({ input, disabled }: { input: DockInputProps; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const { inventory, error } = useAudioInputInventory(open && !disabled);
  const { settings, onSelect, onSettings } = input;
  const smart = settings.smartAutoMicrophoneEnabled;
  const selected = smart ? 'smart' : 'device:' + settings.microphone;
  const available = inventory?.status === 'available';
  const devices = inventory?.devices.filter(device => device.connected && device.hasInput) ?? [];
  const options = audioDeviceSelectOptions(devices);
  const systemInput = options.find(device => device.value === inventory?.defaultInputId);
  const missing = !smart && settings.microphone !== 'system_default'
    && !options.some(device => device.value === settings.microphone);

  return (
    <AnimatedDropdown open={open && !disabled} onOpenChange={setOpen} disabled={disabled}>
      <Menu.Trigger className="dock-microphone" aria-label="Choose microphone" title="Choose microphone">
        <Mic aria-hidden="true" />
        <ChevronDown aria-hidden="true" />
      </Menu.Trigger>
      <AnimatedDropdownContent side="top" align="start" className="min-w-56 max-w-80">
        <p className="ui-menu-label">Dictation microphone</p>
        {!available ? (
          <p role="status" className="px-2 py-1 text-on-surface-variant">{error ?? 'Loading microphones…'}</p>
        ) : (
          <Menu.RadioGroup aria-label="Dictation microphone" value={selected} onValueChange={value => {
            if (disabled || value === selected) return;
            if (value === 'smart') onSelect(null);
            else if (value === 'device:system_default') onSelect('system_default');
            else {
              const device = options.find(option => 'device:' + option.value === value);
              if (device) onSelect(device.value);
            }
          }}>
            {(smart || settings.smartAutoApprovedDeviceIds.length > 0) && (
              <Menu.RadioItem closeOnClick value="smart" className="ui-menu-item history-filter-option">
                <span className="history-filter-radio" aria-hidden="true" />Smart Auto
              </Menu.RadioItem>
            )}
            <Menu.RadioItem closeOnClick value="device:system_default" className="ui-menu-item history-filter-option">
              <span className="history-filter-radio" aria-hidden="true" />
              <span className="min-w-0">
                {FOLLOW_SYSTEM_DEFAULT_LABEL}
                {systemInput && <span className="block truncate text-[length:var(--ui-font-caption)] text-on-surface-variant" title={systemInput.label}>
                  {systemInput.label}
                </span>}
              </span>
            </Menu.RadioItem>
            {options.map(({ value, label }) => (
              <Menu.RadioItem closeOnClick key={value} value={'device:' + value} className="ui-menu-item history-filter-option">
                <span className="history-filter-radio" aria-hidden="true" />
                <span className="truncate" title={label}>{label}</span>
              </Menu.RadioItem>
            ))}
            {missing && <Menu.RadioItem disabled value={selected} className="ui-menu-item history-filter-option">
              <span className="history-filter-radio" aria-hidden="true" />Microphone unavailable
            </Menu.RadioItem>}
          </Menu.RadioGroup>
        )}
        <AnimatedDropdownSeparator />
        <AnimatedDropdownItem onClick={onSettings}>Microphone settings…</AnimatedDropdownItem>
      </AnimatedDropdownContent>
    </AnimatedDropdown>
  );
}
