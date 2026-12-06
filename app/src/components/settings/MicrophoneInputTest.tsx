import { SettingsRow } from './SettingsRow';
import { SettingsChevron } from './SettingsChevron';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { listen } from '@tauri-apps/api/event';
import type { AudioDeviceDescriptor, AudioInputLidState } from '../../lib/audioDevices';
import {
  audioDeviceSelectOptions,
  followSystemDefaultOptionLabel,
  previewSmartAutoSelection,
} from '../../lib/audioDevices';
import type { Settings } from '../../lib/settings';
import {
  retrySmartAutoProbe,
  smartAutoProbePhaseLabel,
} from '../../lib/smartAutoMicrophone';
import { useSmartAutoMicrophoneStatus } from '../../lib/hooks/useSmartAutoMicrophoneStatus';
import {
  cancelMicrophonePreview,
  getMicrophonePreviewStatus,
  IDLE_MICROPHONE_PREVIEW,
  microphoneClassificationLabel,
  microphoneLevelPercent,
  microphonePeakPercent,
  smoothMicrophoneMeterValue,
  startMicrophonePreview,
  stopMicrophonePreview,
  updateMicrophonePreviewVadSensitivity,
  type MicrophonePreviewLevel,
  type MicrophonePreviewStatus,
  type MicrophonePreviewVad,
  type MicrophoneSignalClassification,
} from '../../lib/microphonePreview';
import { Select } from '../ui/Select';
import { useSettingsSurfaceActive } from './SettingsSurfaceContext';
import { SettingsBranch } from './SettingsBranch';
import AnimatedSwitch from '../ui/animated-switch/animated-switch';
import { Button } from '../ui/FormControls';

// The start command currently returns this plain string for dictation contention.
const DICTATION_BUSY_ERROR = 'Finish the current dictation before testing the microphone';

type SuspensionReason = 'dictation' | 'other' | null;

interface MicrophoneInputTestProps {
  microphone: string;
  devices: AudioDeviceDescriptor[];
  defaultInputId: string | null;
  active: boolean;
  ready: boolean;
  vadSensitivity: number;
  dictationBusy: boolean;
  missingDevice: boolean;
  inventoryAvailable?: boolean;
  inventoryLoading?: boolean;
  onChange: (microphone: string) => void;
  smartAuto?: Pick<Settings,
    'smartAutoMicrophoneEnabled'
    | 'smartAutoProbeEnabled'
    | 'smartAutoApprovedDeviceIds'
    | 'smartAutoPreferredDeviceIds'
    | 'smartAutoAllowContinuity'>;
  lidState?: AudioInputLidState;
  onSmartAutoChange?: (updates: Partial<Settings>) => void;
}

function levelColor(classification: MicrophoneSignalClassification): string {
  if (classification === 'clipping') return 'bg-error';
  if (classification === 'signal_detected') return 'bg-success';
  if (classification === 'too_quiet') return 'bg-warning';
  return 'bg-on-surface-variant/35';
}

interface MicrophonePickerProps {
  microphone: string;
  devices: AudioDeviceDescriptor[];
  defaultInputId: string | null;
  disabled: boolean;
  smartAuto: NonNullable<MicrophoneInputTestProps['smartAuto']>;
  smartAutoSelection: ReturnType<typeof previewSmartAutoSelection>;
  lidState: AudioInputLidState;
  onSelectManual: (deviceId: string) => void;
  onSmartAutoChange: NonNullable<MicrophoneInputTestProps['onSmartAutoChange']>;
  describedBy?: string;
  /** The inclusion list and its disclosure render full-width below the row;
   *  choosing Smart Auto here only opens it for setup. */
  onSmartAutoControlsOpenChange: (open: boolean) => void;
}

function smartAutoIncludedSummary(count: number): string {
  return count === 0 ? 'None included' : `${count} included`;
}

function microphoneAvailabilityReason(device: AudioDeviceDescriptor, defaultInputId: string | null, lidState: AudioInputLidState, allowContinuity: boolean): string {
  if (!device.hasInput) return 'Not an input device';
  if (!device.connected) return 'Not connected';
  if (device.kind === 'continuity' && !allowContinuity) return 'Allow iPhone microphones below to use it';
  if (device.kind === 'builtIn' && lidState === 'closed') return 'Unavailable while the MacBook lid is closed';
  if (device.kind === 'builtIn' && lidState === 'unknown') return 'Waiting for MacBook lid status';
  if (device.id === defaultInputId) return 'macOS default';
  if (device.kind === 'continuity') return 'iPhone Continuity Camera';
  if (device.kind === 'external') return 'External microphone';
  if (device.kind === 'builtIn') return 'Available when preferred or set as the macOS default';
  return 'Available';
}

function MicrophonePicker({ microphone, devices, defaultInputId, disabled, smartAuto, smartAutoSelection, onSelectManual, onSmartAutoChange, describedBy, onSmartAutoControlsOpenChange }: MicrophonePickerProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const triggerId = useId();
  const valueId = useId();
  const popupRef = useRef<HTMLDivElement>(null);
  const selectedRadioRef = useRef<HTMLInputElement>(null);
  const restoreFocusWhenEnabledRef = useRef(false);
  const smartAutoActive = smartAuto.smartAutoMicrophoneEnabled;
  const manualDevices = devices.filter((device) => device.hasInput);
  const manualOptions = audioDeviceSelectOptions(manualDevices);
  const deviceLabel = (device: AudioDeviceDescriptor) => (
    manualOptions.find((option) => option.value === device.id)?.label ?? device.name
  );
  const selectedLabel = smartAutoActive
    ? smartAutoSelection ? `Smart Auto · Available: ${smartAutoSelection.device.name}` : 'Smart Auto · No available microphone'
    : microphone === 'system_default'
      ? followSystemDefaultOptionLabel(manualDevices, defaultInputId)
      : manualOptions.find((device) => device.value === microphone)?.label ?? 'Microphone unavailable';

  useEffect(() => {
    if (disabled) {
      setOpen(false);
      return;
    }
    if (restoreFocusWhenEnabledRef.current) {
      restoreFocusWhenEnabledRef.current = false;
      if (document.activeElement === document.body) triggerRef.current?.focus();
    }
  }, [disabled]);

  const selectManual = (deviceId: string) => {
    if (popupRef.current?.contains(document.activeElement)) {
      restoreFocusWhenEnabledRef.current = true;
    }
    setOpen(false);
    if (!smartAutoActive && microphone === deviceId) return;
    onSelectManual(deviceId);
  };
  const selectSmartAuto = () => {
    if (popupRef.current?.contains(document.activeElement)) {
      restoreFocusWhenEnabledRef.current = true;
    }
    setOpen(false);
    if (!smartAutoActive) {
      onSmartAutoControlsOpenChange(true);
      onSmartAutoChange({ smartAutoMicrophoneEnabled: true });
    }
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen && !disabled && restoreFocusWhenEnabledRef.current) {
          restoreFocusWhenEnabledRef.current = false;
          triggerRef.current?.focus();
        }
      }}
    >
      <Popover.Trigger ref={triggerRef} id={triggerId} aria-label="Microphone input" aria-labelledby={`${triggerId} ${valueId}`} aria-describedby={describedBy} disabled={disabled} className="ui-select-trigger group flex h-8 w-full items-center justify-between rounded-(--ui-radius-control) border border-(--ui-hairline) bg-(--ui-tint-raised) px-3 text-left text-sm text-on-surface shadow-(--ui-shadow-1) transition-colors focus-visible:border-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50">
        <span id={valueId} className="truncate">{selectedLabel}</span>
        <svg className="ml-2 h-4 w-4 shrink-0 text-on-surface-variant transition-transform group-data-[popup-open]:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={4} collisionPadding={8} className="z-50 w-(--anchor-width)">
          <Popover.Popup
            ref={popupRef}
            aria-label="Choose microphone mode"
            initialFocus={selectedRadioRef}
            className="ui-popover max-h-[min(26rem,var(--available-height))] w-(--anchor-width) p-2 motion-reduce:duration-0"
          >
            <fieldset>
              <legend className="px-2 py-1 text-[length:var(--ui-font-micro)] font-medium text-on-surface-variant">Input mode</legend>
              <label className="settings-microphone-choice">
                <input ref={smartAutoActive ? selectedRadioRef : undefined} type="radio" name="microphone-mode" checked={smartAutoActive} disabled={disabled} readOnly onClick={selectSmartAuto} />
                <span><span className="block font-medium">Smart Auto</span><span className="block text-xs text-on-surface-variant">Choose from microphones you allow</span></span>
              </label>
              <label className="settings-microphone-choice">
                <input ref={!smartAutoActive && microphone === 'system_default' ? selectedRadioRef : undefined} type="radio" name="microphone-mode" checked={!smartAutoActive && microphone === 'system_default'} disabled={disabled} readOnly onClick={() => selectManual('system_default')} />
                <span><span className="block font-medium">Follow macOS default</span><span className="block text-xs text-on-surface-variant">{manualDevices.find((device) => device.id === defaultInputId)?.name ?? 'No default reported'}</span></span>
              </label>
              {manualDevices.map((device) => (
                <label key={`manual-${device.id}`} className="settings-microphone-choice">
                  <input ref={!smartAutoActive && microphone === device.id ? selectedRadioRef : undefined} type="radio" name="microphone-mode" checked={!smartAutoActive && microphone === device.id} disabled={disabled} readOnly onClick={() => selectManual(device.id)} />
                  <span className="block font-medium">{deviceLabel(device)}</span>
                </label>
              ))}
            </fieldset>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SmartAutoMicrophoneList({ devices, defaultInputId, disabled, smartAuto, smartAutoSelection, lidState, onSmartAutoChange }: Pick<MicrophonePickerProps, 'devices' | 'defaultInputId' | 'disabled' | 'smartAuto' | 'smartAutoSelection' | 'lidState' | 'onSmartAutoChange'>) {
  const manualDevices = devices.filter((device) => device.hasInput);
  const manualOptions = audioDeviceSelectOptions(manualDevices);
  const deviceLabel = (device: AudioDeviceDescriptor) => (
    manualOptions.find((option) => option.value === device.id)?.label ?? device.name
  );
  const approvalDevices = manualDevices.filter((device) => device.kind !== 'unknown');
  const knownIds = new Set(approvalDevices.map((device) => device.id));
  const unavailableApprovedIds = smartAuto.smartAutoApprovedDeviceIds.filter((id) => !knownIds.has(id));
  const setApproved = (deviceId: string, approved: boolean) => {
    const approvedIds = approved
      ? Array.from(new Set([...smartAuto.smartAutoApprovedDeviceIds, deviceId]))
      : smartAuto.smartAutoApprovedDeviceIds.filter((id) => id !== deviceId);
    onSmartAutoChange({
      smartAutoApprovedDeviceIds: approvedIds,
      smartAutoPreferredDeviceIds: smartAuto.smartAutoPreferredDeviceIds.filter((id) => approvedIds.includes(id)),
    });
  };
  const setPreferred = (deviceId: string) => {
    onSmartAutoChange({
      smartAutoPreferredDeviceIds: [
        deviceId,
        ...smartAuto.smartAutoPreferredDeviceIds.filter((id) => id !== deviceId && smartAuto.smartAutoApprovedDeviceIds.includes(id)),
      ],
    });
  };
  return (
    <fieldset aria-label="Smart Auto microphone inclusion" className="settings-microphone-panel">
      {approvalDevices.map((device) => {
        const approved = smartAuto.smartAutoApprovedDeviceIds.includes(device.id);
        const previewCandidate = smartAutoSelection?.device.id === device.id;
        const preferred = smartAuto.smartAutoPreferredDeviceIds[0] === device.id;
        return (
          <div key={`approved-${device.id}`} className="settings-microphone-choice">
            <label className="settings-microphone-choice-main">
              <input type="checkbox" checked={approved} disabled={disabled} onChange={(event) => setApproved(device.id, event.target.checked)} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-medium">{deviceLabel(device)}</span>
                  <span className={`settings-microphone-inclusion-state ${approved ? 'settings-microphone-inclusion-state-on' : ''}`}>{approved ? 'Included' : 'Excluded'}</span>
                  {previewCandidate && <span className="settings-microphone-active-badge">Candidate</span>}
                </span>
                <span className="settings-microphone-detail">{microphoneAvailabilityReason(device, defaultInputId, lidState, smartAuto.smartAutoAllowContinuity)}</span>
              </span>
            </label>
            <button type="button" disabled={disabled || !approved} aria-label={`Prefer ${deviceLabel(device)} for Smart Auto`} aria-pressed={preferred} onClick={() => setPreferred(device.id)} className="settings-microphone-preference">
              {preferred ? 'Preferred' : 'Prefer'}
            </button>
          </div>
        );
      })}
      {unavailableApprovedIds.map((id, index) => (
        <label key={id} className="settings-microphone-choice">
          <input type="checkbox" checked disabled={disabled} onChange={() => setApproved(id, false)} />
          <span>
            <span className="flex items-center gap-2"><span className="font-medium">Disconnected microphone {index + 1}</span><span className="settings-microphone-inclusion-state settings-microphone-inclusion-state-on">Included</span></span>
            <span className="settings-microphone-detail">Its saved preference is kept. Uncheck to forget it.</span>
          </span>
        </label>
      ))}
      {smartAuto.smartAutoApprovedDeviceIds.length === 0 ? (
        <p className="settings-microphone-warning" role="status">No microphones are included. Include at least one available input for Smart Auto.</p>
      ) : smartAutoSelection === null ? (
        <p className="settings-microphone-warning" role="status">None of the included microphones are available right now. Smart Auto will wait instead of choosing another input.</p>
      ) : null}
      <label className="settings-microphone-choice mt-1 border-t border-outline-variant/15 pt-2">
        <AnimatedSwitch size="sm" aria-label="Allow approved iPhone Continuity Camera microphones" checked={smartAuto.smartAutoAllowContinuity} disabled={disabled} onCheckedChange={(checked) => onSmartAutoChange({ smartAutoAllowContinuity: checked })} />
        <span><span className="block font-medium">Allow iPhone microphones</span><span className="settings-microphone-detail">Only approved Continuity Camera inputs</span></span>
      </label>
      <label className="settings-microphone-choice">
        <AnimatedSwitch size="sm" aria-label="Check included microphones in the background" checked={smartAuto.smartAutoProbeEnabled} disabled={disabled} onCheckedChange={(checked) => onSmartAutoChange({ smartAutoProbeEnabled: checked })} />
        <span>
          <span className="block font-medium">Background signal checks</span>
          <span className="settings-microphone-detail">Pick the best mic ahead of time. Never transcribed or saved.</span>
        </span>
      </label>
    </fieldset>
  );
}

export function MicrophoneInputTest({
  microphone,
  devices,
  defaultInputId,
  active,
  ready,
  vadSensitivity,
  dictationBusy,
  missingDevice,
  inventoryAvailable = true,
  inventoryLoading = false,
  onChange,
  smartAuto,
  lidState = 'unknown',
  onSmartAutoChange,
}: MicrophoneInputTestProps) {
  const surfaceActive = useSettingsSurfaceActive();
  const selectorHelperId = useId();
  const smartAutoControlsId = useId();
  const [smartAutoControlsOpen, setSmartAutoControlsOpen] = useState(false);
  const smartAutoDisclosureRef = useRef<HTMLButtonElement>(null);
  const monitoringActive = active && surfaceActive;
  const [status, setStatus] = useState<MicrophonePreviewStatus>(IDLE_MICROPHONE_PREVIEW);
  const [operation, setOperation] = useState<'idle' | 'starting' | 'switching'>('idle');
  const [previewDevice, setPreviewDevice] = useState<string | null>(null);
  const [suspensionReason, setSuspensionReasonState] = useState<SuspensionReason>(null);
  const suspensionReasonRef = useRef<SuspensionReason>(null);
  const setSuspensionReason = useCallback((reason: SuspensionReason) => {
    suspensionReasonRef.current = reason;
    setSuspensionReasonState(reason);
  }, []);
  const dictationFinishedEpochRef = useRef(0);
  const retriedDictationEpochRef = useRef<number | null>(null);
  const [lateRetry, setLateRetry] = useState(0);
  const lateRetryPendingRef = useRef(false);
  const [subscriptionsReady, setSubscriptionsReady] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [vadError, setVadError] = useState<string | null>(null);
  const [probeRetryError, setProbeRetryError] = useState<string | null>(null);
  const statusRef = useRef(status);
  const mountedRef = useRef(true);
  const operationRef = useRef<Promise<void> | null>(null);
  const vadUpdateRef = useRef<Promise<void>>(Promise.resolve());
  const eventVersionRef = useRef(0);
  const refreshSmartAutoStatusRef = useRef<() => Promise<void>>(async () => {});
  const latestLevelRef = useRef<MicrophonePreviewLevel | null>(null);
  const vadSensitivityRef = useRef(vadSensitivity);
  vadSensitivityRef.current = vadSensitivity;
  const meterRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const peakRef = useRef<HTMLDivElement>(null);
  const displayedLevelRef = useRef(0);
  const displayedPeakRef = useRef(0);
  const lastPaintAtRef = useRef<number | null>(null);
  const lastAccessiblePaintAtRef = useRef<number | null>(null);

  const applyStatus = useCallback((next: MicrophonePreviewStatus) => {
    if (!mountedRef.current) return;
    const currentId = statusRef.current.previewId;
    if (currentId !== null && next.previewId !== null && next.previewId < currentId) return;
    if (next.previewId !== currentId || next.state !== 'active') setVadError(null);
    statusRef.current = next;
    setStatus(next);
    if (next.state === 'error') {
      setSuspensionReason('other');
      setActionError(next.message ?? 'Microphone preview stopped.');
    }
    if (next.previewId === null) setPreviewDevice(null);
  }, [setSuspensionReason]);

  const syncVadSensitivity = useCallback((previewId: number, sensitivity: number) => {
    const update = async () => {
      if (
        !mountedRef.current
        || statusRef.current.previewId !== previewId
        || vadSensitivityRef.current !== sensitivity
      ) {
        return;
      }
      try {
        await updateMicrophonePreviewVadSensitivity(previewId, sensitivity);
      } catch {
        if (
          mountedRef.current
          && statusRef.current.previewId === previewId
          && vadSensitivityRef.current === sensitivity
        ) {
          setVadError('Voice detection is unavailable.');
        }
      }
    };
    vadUpdateRef.current = vadUpdateRef.current.then(update, update);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let disposed = false;
    let unlistenStatus: (() => void) | null = null;
    let unlistenLevel: (() => void) | null = null;
    let unlistenVad: (() => void) | null = null;

    void (async () => {
      unlistenStatus = await listen<MicrophonePreviewStatus>(
        'microphone-preview-status',
        (event) => {
          if (disposed) return;
          eventVersionRef.current += 1;
          applyStatus(event.payload);
          void refreshSmartAutoStatusRef.current();
        },
      );
      unlistenLevel = await listen<MicrophonePreviewLevel>(
        'microphone-preview-level',
        (event) => {
          if (!disposed && event.payload.previewId === statusRef.current.previewId) {
            latestLevelRef.current = event.payload;
          }
        },
      );
      unlistenVad = await listen<MicrophonePreviewVad>(
        'microphone-preview-vad',
        (event) => {
          if (disposed || event.payload.previewId !== statusRef.current.previewId) return;
          if (event.payload.sensitivity !== vadSensitivityRef.current) {
            // A rapid drag can race IPC command delivery. Reassert the latest
            // value so a stale backend decision cannot strand the UI.
            syncVadSensitivity(event.payload.previewId, vadSensitivityRef.current);
            return;
          }
          if (event.payload.decision === 'unavailable') {
            setVadError('Voice detection is unavailable.');
          } else {
            setVadError(null);
          }
        },
      );
      const versionBeforeSnapshot = eventVersionRef.current;
      try {
        const snapshot = await getMicrophonePreviewStatus();
        if (!disposed && eventVersionRef.current === versionBeforeSnapshot) applyStatus(snapshot);
      } catch (error) {
        if (!disposed) {
          setSuspensionReason('other');
          setActionError(String(error));
        }
      } finally {
        if (!disposed) setSubscriptionsReady(true);
      }
    })();

    return () => {
      disposed = true;
      mountedRef.current = false;
      unlistenStatus?.();
      unlistenLevel?.();
      unlistenVad?.();
      const previewId = statusRef.current.previewId;
      if (previewId !== null) void cancelMicrophonePreview(previewId).catch(() => {});
    };
  }, [applyStatus, setSuspensionReason, syncVadSensitivity]);

  useEffect(() => {
    let frame = 0;
    const paint = (now: number) => {
      const level = latestLevelRef.current;
      if (level && level.previewId === statusRef.current.previewId) {
        const elapsedMs = lastPaintAtRef.current === null
          ? 1000 / 60
          : now - lastPaintAtRef.current;
        lastPaintAtRef.current = now;
        displayedLevelRef.current = smoothMicrophoneMeterValue(
          displayedLevelRef.current,
          microphoneLevelPercent(level.rms),
          elapsedMs,
        );
        displayedPeakRef.current = smoothMicrophoneMeterValue(
          displayedPeakRef.current,
          microphonePeakPercent(level.peak),
          elapsedMs,
          45,
          450,
        );
        const levelPercent = displayedLevelRef.current;
        const peakPercent = displayedPeakRef.current;
        if (fillRef.current) {
          fillRef.current.style.width = `${levelPercent.toFixed(1)}%`;
          fillRef.current.className = `h-full rounded-full transition-colors ${levelColor(level.classification)}`;
        }
        if (peakRef.current) peakRef.current.style.left = `calc(${peakPercent.toFixed(1)}% - 1px)`;
        if (
          lastAccessiblePaintAtRef.current === null
          || now - lastAccessiblePaintAtRef.current >= 200
        ) {
          lastAccessiblePaintAtRef.current = now;
          const accessibleLevel = Math.round(levelPercent);
          const accessiblePeak = Math.round(peakPercent);
          meterRef.current?.setAttribute('aria-valuenow', String(accessibleLevel));
          meterRef.current?.setAttribute(
            'aria-valuetext',
            `${microphoneClassificationLabel(level.classification)}, level ${accessibleLevel} percent, peak ${accessiblePeak} percent`,
          );
        }
      }
      frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (status.previewId !== null) syncVadSensitivity(status.previewId, vadSensitivity);
  }, [status.previewId, syncVadSensitivity, vadSensitivity]);

  useEffect(() => {
    setVadError(null);
  }, [vadSensitivity]);

  useEffect(() => {
    if (status.previewId !== null) return;
    latestLevelRef.current = null;
    displayedLevelRef.current = 0;
    displayedPeakRef.current = 0;
    lastPaintAtRef.current = null;
    lastAccessiblePaintAtRef.current = null;
    if (fillRef.current) fillRef.current.style.width = '0%';
    if (peakRef.current) peakRef.current.style.left = '0%';
    meterRef.current?.setAttribute('aria-valuenow', '0');
    meterRef.current?.setAttribute('aria-valuetext', 'Microphone test inactive');
  }, [status.previewId]);

  const runExclusive = useCallback(async (task: () => Promise<void>) => {
    if (operationRef.current) return operationRef.current;
    const promise = task().finally(() => {
      operationRef.current = null;
      if (mountedRef.current) {
        setOperation('idle');
        if (lateRetryPendingRef.current) {
          lateRetryPendingRef.current = false;
          setLateRetry((retry) => retry + 1);
        }
      }
    });
    operationRef.current = promise;
    return promise;
  }, []);

  const smartAutoActive = smartAuto?.smartAutoMicrophoneEnabled === true;
  const smartAutoSelection = smartAutoActive && smartAuto
    ? previewSmartAutoSelection({
      approvedDeviceIds: smartAuto.smartAutoApprovedDeviceIds,
      preferredDeviceIds: smartAuto.smartAutoPreferredDeviceIds,
      allowContinuity: smartAuto.smartAutoAllowContinuity,
    }, devices, defaultInputId, lidState)
    : null;
  const smartAutoRequest = useMemo(() => smartAutoActive && smartAuto ? {
    approvedDeviceIds: smartAuto.smartAutoApprovedDeviceIds,
    preferredDeviceIds: smartAuto.smartAutoPreferredDeviceIds,
    allowContinuity: smartAuto.smartAutoAllowContinuity,
    requireRecentSignal: smartAuto.smartAutoProbeEnabled,
  } : null, [
    smartAutoActive,
    smartAuto?.smartAutoAllowContinuity,
    smartAuto?.smartAutoApprovedDeviceIds,
    smartAuto?.smartAutoPreferredDeviceIds,
    smartAuto?.smartAutoProbeEnabled,
  ]);
  const { view: smartAutoStatus, refresh: refreshSmartAutoStatus } = useSmartAutoMicrophoneStatus(
    smartAutoRequest,
    monitoringActive,
  );
  refreshSmartAutoStatusRef.current = refreshSmartAutoStatus;
  const previewMicrophone = smartAutoSelection?.device.id ?? microphone;
  const smartAutoUnavailable = smartAutoActive && smartAutoSelection === null;
  const start = useCallback(() => runExclusive(async () => {
    const startEpoch = dictationFinishedEpochRef.current;
    setOperation('starting');
    setActionError(null);
    setPreviewDevice(previewMicrophone);
    try {
      const next = await startMicrophonePreview(
        previewMicrophone,
        vadSensitivity,
        smartAutoRequest,
      );
      if (!mountedRef.current) {
        if (next.previewId !== null) void cancelMicrophonePreview(next.previewId).catch(() => {});
        return;
      }
      applyStatus(next);
    } catch (error) {
      if (mountedRef.current) {
        setPreviewDevice(null);
        const isDictationError = String(error) === DICTATION_BUSY_ERROR;
        const finishedEpoch = dictationFinishedEpochRef.current;
        const retryLateRejection = isDictationError
          && finishedEpoch !== startEpoch
          && retriedDictationEpochRef.current !== finishedEpoch
          && suspensionReasonRef.current !== 'other';
        if (retryLateRejection) {
          retriedDictationEpochRef.current = finishedEpoch;
          lateRetryPendingRef.current = true;
          setSuspensionReason(null);
          setActionError(null);
        } else if (isDictationError) {
          // A dictation took the microphone first (for example a Fn/Globe
          // press while this page is open). That is an expected pause, not a
          // failure: no alert, and the preview resumes when dictation ends.
          if (suspensionReasonRef.current !== 'other') {
            setSuspensionReason('dictation');
            setActionError(null);
          }
        } else if (suspensionReasonRef.current !== 'other') {
          setSuspensionReason('other');
          setActionError(String(error));
        }
      }
    }
  }), [applyStatus, previewMicrophone, runExclusive, setSuspensionReason, smartAutoRequest, vadSensitivity]);

  const previewConfigurationKey = useMemo(() => JSON.stringify({
    defaultInputId,
    microphone,
    previewMicrophone,
    smartAuto: smartAutoRequest,
  }), [defaultInputId, microphone, previewMicrophone, smartAutoRequest]);
  const previousPreviewConfigurationRef = useRef(previewConfigurationKey);
  const previousMonitoringActiveRef = useRef(monitoringActive);
  const previousDictationBusyRef = useRef(dictationBusy);

  useEffect(() => {
    const configurationChanged = previousPreviewConfigurationRef.current !== previewConfigurationKey;
    const monitoringReentered = monitoringActive && !previousMonitoringActiveRef.current;
    const dictationFinished = previousDictationBusyRef.current && !dictationBusy;
    previousDictationBusyRef.current = dictationBusy;
    previousPreviewConfigurationRef.current = previewConfigurationKey;
    previousMonitoringActiveRef.current = monitoringActive;
    if (dictationFinished) dictationFinishedEpochRef.current += 1;
    if (configurationChanged || monitoringReentered || (dictationFinished && suspensionReasonRef.current === 'dictation')) {
      setSuspensionReason(null);
      setActionError(null);
    }
  }, [dictationBusy, monitoringActive, previewConfigurationKey, setSuspensionReason]);

  useEffect(() => {
    if (!subscriptionsReady) return;
    if (!monitoringActive || !ready || dictationBusy || missingDevice || smartAutoUnavailable || !inventoryAvailable) {
      const previewId = statusRef.current.previewId;
      if (previewId !== null) void cancelMicrophonePreview(previewId).catch(() => {});
      return;
    }
    const previewId = statusRef.current.previewId;
    if (previewId === null) {
      if (suspensionReason === null) void start();
      return;
    }
    if (previewDevice !== null && previewDevice !== previewMicrophone) {
      void runExclusive(async () => {
        setOperation('switching');
        setActionError(null);
        try {
          applyStatus(await stopMicrophonePreview(previewId));
        } catch (error) {
          if (mountedRef.current) {
            setSuspensionReason('other');
            setActionError(String(error));
          }
        }
      });
    }
  }, [
    applyStatus,
    suspensionReason,
    lateRetry,
    dictationBusy,
    inventoryAvailable,
    microphone,
    missingDevice,
    monitoringActive,
    previewDevice,
    previewMicrophone,
    ready,
    runExclusive,
    smartAutoUnavailable,
    setSuspensionReason,
    start,
    status.previewId,
    subscriptionsReady,
  ]);

  const switchDevice = useCallback((nextMicrophone: string) => {
    void runExclusive(async () => {
      const previewId = statusRef.current.previewId;
      if (previewId === null) {
        onChange(nextMicrophone);
        return;
      }
      setOperation('switching');
      setActionError(null);
      try {
        const stopped = await stopMicrophonePreview(previewId);
        if (!mountedRef.current) return;
        applyStatus(stopped);
      } catch (error) {
        // Keep the user's selection, but never open another device until the
        // previous worker has confirmed teardown.
        onChange(nextMicrophone);
        if (mountedRef.current) {
          setSuspensionReason('other');
          setActionError(String(error));
        }
        return;
      }
      onChange(nextMicrophone);
    });
  }, [applyStatus, onChange, runExclusive, setSuspensionReason]);

  const ownsPreview = status.previewId !== null;
  const busy = operation !== 'idle';
  const retryPreview = () => {
    if (statusRef.current.previewId !== null) return;
    setActionError(null);
    setVadError(null);
    applyStatus(IDLE_MICROPHONE_PREVIEW);
    setSuspensionReason(null);
  };
  const helperText = actionError ?? vadError ?? status.message ?? (
    dictationBusy || suspensionReason === 'dictation'
      ? 'Level monitoring pauses while Murmur records and resumes automatically.'
      : !ready
        ? 'Preparing microphone monitoring…'
      : !monitoringActive
        ? 'Level monitoring starts automatically when this page is open.'
        : status.state === 'connecting'
      ? status.stillConnecting ? 'Still connecting. Check macOS microphone access if this continues.' : 'Connecting to the selected microphone…'
        : status.state === 'stopping'
          ? 'Waiting for the microphone worker to close…'
        : ownsPreview
          ? smartAutoActive && smartAutoSelection
            ? `Live input from ${smartAutoSelection.device.name}. Speak normally and watch the level.`
            : 'Speak normally and watch the live level.'
          : 'Preview stays on this Mac and is never transcribed or saved.'
  );
  const selectorHelperText = !inventoryAvailable
    ? inventoryLoading
      ? 'Loading available microphones…'
      : 'Microphone choices are temporarily unavailable.'
    : missingDevice
      ? 'Selected device not found — choose an available microphone or Follow macOS default.'
      : null;
  const defaultDevice = devices.find((device) => device.id === defaultInputId) ?? null;
  const deviceOptions = audioDeviceSelectOptions(devices);
  const probingStatus = smartAutoStatus.kind === 'resolved' && smartAutoStatus.status.state === 'probing'
    ? smartAutoStatus.status
    : null;
  const probingDeviceLabel = probingStatus
    ? deviceOptions.find((device) => device.value === probingStatus.deviceId)?.label
      ?? 'included microphone'
    : null;
  const showSmartAutoFeedback = smartAutoStatus.kind !== 'resolved' || smartAutoStatus.status.state !== 'ready';
  const automaticHelperText = smartAutoActive
    ? null
    : microphone === 'system_default' && inventoryAvailable
    ? defaultDevice
      ? `Following macOS: ${defaultDevice.name}. Docking, undocking, or changing the system input applies automatically to the next recording.`
      : 'macOS does not currently report a default microphone. Murmur will follow one when it becomes available.'
    : null;
  const describedBy = selectorHelperText || automaticHelperText || smartAutoActive
    ? selectorHelperId
    : undefined;

  return (
    <div className="settings-microphone-input">
      <SettingsRow title="Microphone" align="start" control={<div className="settings-picker">{smartAuto && onSmartAutoChange ? (
        <MicrophonePicker
          microphone={microphone}
          devices={devices}
          defaultInputId={defaultInputId}
          disabled={busy || !inventoryAvailable}
          smartAuto={smartAuto}
          smartAutoSelection={smartAutoSelection}
          lidState={lidState}
          describedBy={describedBy}
          onSmartAutoControlsOpenChange={setSmartAutoControlsOpen}
          onSmartAutoChange={onSmartAutoChange}
          onSelectManual={(next) => {
            if (smartAutoActive) onSmartAutoChange({ smartAutoMicrophoneEnabled: false });
            switchDevice(next);
          }}
        />
      ) : (
        <Select
          value={microphone}
          onChange={switchDevice}
          disabled={busy || !inventoryAvailable}
          aria-label="Microphone input"
          aria-describedby={describedBy}
          items={[
            { value: 'system_default', label: followSystemDefaultOptionLabel(devices, defaultInputId) },
            ...audioDeviceSelectOptions(devices.filter((device) => device.hasInput)),
          ]}
        />
      )}</div>}>
      {selectorHelperText && missingDevice && inventoryAvailable ? (
        <p
          id={selectorHelperId}
          className="mt-0.5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-[length:var(--ui-font-caption)] text-on-surface"
        >
          {selectorHelperText}
        </p>
      ) : smartAutoActive && showSmartAutoFeedback ? (
        <div id={selectorHelperId} className="mt-0.5 rounded-lg border border-outline-variant/25 bg-surface-container-low px-3 py-2 text-[length:var(--ui-font-caption)] text-on-surface-variant" aria-live="polite">
          {smartAutoStatus.kind === 'loading' ? (
            <p>Checking which included microphone is ready…</p>
          ) : probingStatus ? (
            <p className="text-primary">
              <span className="font-medium">Checking {probingDeviceLabel}: </span>
              {smartAutoProbePhaseLabel(probingStatus.phase)}. Audio is not transcribed or saved.
            </p>
          ) : smartAutoStatus.kind === 'resolved' && smartAutoStatus.status.state === 'blocked' ? (
            <>
              <p className="text-warning">
                <span className="font-medium">Smart Auto is not ready. </span>
                {smartAuto?.smartAutoApprovedDeviceIds.length === 0
                  ? 'Include at least one microphone before Smart Auto can record.'
                    : smartAutoSelection === null
                      ? 'None of the included microphones are available right now.'
                      : smartAutoStatus.status.message}
              </p>
              {smartAutoStatus.status.retryAfterMs !== null && (
                <p className="mt-1">Another check can start in about {Math.max(1, Math.ceil(smartAutoStatus.status.retryAfterMs / 1000))} seconds while Murmur is idle.</p>
              )}
              {smartAuto?.smartAutoProbeEnabled && smartAutoSelection !== null && (
                <button
                  type="button"
                  className="mt-2 rounded-lg border border-outline-variant px-2 py-1 text-on-surface"
                  onClick={() => {
                    setProbeRetryError(null);
                    void retrySmartAutoProbe()
                      .then(() => refreshSmartAutoStatusRef.current())
                      .catch(() => setProbeRetryError('Could not request another background check. Try again after the current cooldown.'));
                  }}
                >
                  Retry background checks
                </button>
              )}
              {probeRetryError && <p className="mt-1 text-error" role="alert">{probeRetryError}</p>}
            </>
          ) : smartAutoStatus.kind === 'unavailable' ? (
            <p className="text-warning">Murmur could not confirm an included microphone. Smart Auto will wait instead of recording from another input.</p>
          ) : null}
        </div>
      ) : selectorHelperText || automaticHelperText ? (
        <p id={selectorHelperId} className="mt-0.5 text-[length:var(--ui-font-caption)] text-on-surface-variant">
          {selectorHelperText ?? automaticHelperText}
        </p>
      ) : (
        null
      )}
      </SettingsRow>
      {smartAuto && onSmartAutoChange && smartAutoActive && (
        <button
          ref={smartAutoDisclosureRef}
          type="button"
          aria-expanded={smartAutoControlsOpen}
          aria-controls={smartAutoControlsId}
          onClick={() => setSmartAutoControlsOpen(!smartAutoControlsOpen)}
          className="settings-microphone-disclosure"
        >
          <span>Smart Auto microphones</span>
          <span className="settings-microphone-disclosure-summary">{smartAutoIncludedSummary(smartAuto.smartAutoApprovedDeviceIds.length)}</span>
          <SettingsChevron direction="down" className="settings-advanced-chevron" />
        </button>
      )}
      {smartAuto && onSmartAutoChange && (
        <SettingsBranch
          id={smartAutoControlsId}
          open={smartAutoActive && smartAutoControlsOpen}
          className="settings-branch-stack"
          restoreFocus={() => smartAutoDisclosureRef.current}
        >
          <SmartAutoMicrophoneList
            devices={devices}
            defaultInputId={defaultInputId}
            disabled={busy || !inventoryAvailable}
            smartAuto={smartAuto}
            smartAutoSelection={smartAutoSelection}
            lidState={lidState}
            onSmartAutoChange={onSmartAutoChange}
          />
        </SettingsBranch>
      )}
      <SettingsRow
        className="settings-live-input-level-row"
        title="Live input level"
        description={actionError || vadError || status.message ? undefined : helperText}
        control={<div className="settings-live-input-level-control flex items-center gap-3">
          <div
            ref={meterRef}
            role="meter"
            aria-label="Live microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={0}
            aria-valuetext="Microphone test inactive"
            className="settings-meter-track relative h-2.5 min-w-0 flex-1 overflow-hidden rounded-full"
          >
            <div ref={fillRef} className="h-full w-0 rounded-full bg-on-surface-variant/35 transition-colors" />
            <div ref={peakRef} className="absolute inset-y-0 left-0 w-0.5 bg-on-surface" aria-hidden="true" />
          </div>
        </div>}
      >
        {(actionError || vadError || status.message) && <p role="alert" className="text-error">{helperText}</p>}
        {suspensionReason !== null && status.previewId === null && monitoringActive && (
          <Button
            type="button"
            size="sm"
            className="mt-2"
            disabled={busy || dictationBusy || !ready || !inventoryAvailable}
            onClick={retryPreview}
          >
            Retry microphone preview
          </Button>
        )}
      </SettingsRow>
    </div>
  );
}
