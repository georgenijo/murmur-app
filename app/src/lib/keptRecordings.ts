import { invoke } from '@tauri-apps/api/core';

export interface KeptRecordingsSummary {
  count: number;
  bytes: number;
}

export function getKeptRecordingsSummary(): Promise<KeptRecordingsSummary> {
  return invoke<KeptRecordingsSummary>('get_kept_recordings_summary');
}

export function deleteKeptRecordings(): Promise<void> {
  return invoke<void>('delete_kept_recordings');
}
