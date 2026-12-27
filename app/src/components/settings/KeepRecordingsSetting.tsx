import { useEffect, useState } from 'react';
import { deleteKeptRecordings, getKeptRecordingsSummary, type KeptRecordingsSummary } from '../../lib/keptRecordings';
import { ConfirmActionButton } from '../ui/ConfirmActionButton';
import { InlineNotice } from '../ui/Notice';
import { SettingsRow } from './SettingsRow';
import { SettingToggle } from './SettingToggle';

function megabytes(bytes: number): string {
  const value = bytes / 1_000_000;
  return value < 1 ? 'under 1 MB' : `${Math.round(value)} MB`;
}

/**
 * Opt-in private store of recent dictations. Turning it off pauses it: what is
 * already kept stays until its 30 days end or the user deletes it here.
 */
export function KeepRecordingsSetting({ checked, defaultChecked, onChange }: {
  checked: boolean;
  defaultChecked: boolean;
  onChange: () => void;
}) {
  const [kept, setKept] = useState<KeptRecordingsSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    getKeptRecordingsSummary()
      .then((summary) => { if (current) setKept(summary); })
      .catch(() => { if (current) setError('Murmur could not read the kept recordings.'); });
    return () => { current = false; };
  }, [checked]);

  const deleteAll = async () => {
    setError(null);
    try {
      await deleteKeptRecordings();
      setKept({ count: 0, bytes: 0 });
    } catch {
      setError('Some recordings could not be deleted. Try again.');
    }
  };

  return (
    <>
      <SettingToggle
        targetId="keep-recordings"
        title="Keep recordings to improve accuracy"
        description="Audio and text of each dictation stay on this Mac for 30 days. Skipped while a password field is active."
        checked={checked}
        defaultChecked={defaultChecked}
        onChange={onChange}
      />
      {kept && kept.count > 0 && (
        <SettingsRow
          title={`${kept.count} ${kept.count === 1 ? 'recording' : 'recordings'} kept, ${megabytes(kept.bytes)}`}
          control={<ConfirmActionButton
            label="Delete recordings"
            confirmLabel="Confirm delete"
            onConfirm={() => void deleteAll()}
            className="ui-form-button text-error"
          />}
        />
      )}
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
    </>
  );
}
