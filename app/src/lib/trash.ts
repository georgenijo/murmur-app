import { clearDurableBlob, HISTORY_TRASH_STORE, saveDurableBlob } from './durableUserData';
import { migrateHistoryEntry, type HistoryEntry } from './history';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const TRASH_DAYS = 30;
export const TRASH_LIFETIME_MS = TRASH_DAYS * DAY_MS;

export interface TrashedDictation {
  id: string;
  deletedAtMs: number;
  entry: HistoryEntry;
}

export function isTrashExpired(deletedAtMs: number, now: number) {
  return now - deletedAtMs >= TRASH_LIFETIME_MS;
}

export function loadDictationTrash(): TrashedDictation[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HISTORY_TRASH_STORE.storageKey) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
      if (!item || typeof item.id !== 'string' || !Number.isFinite(item.deletedAtMs)
        || !item.entry || typeof item.entry.text !== 'string' || !Number.isFinite(item.entry.timestamp)) return [];
      return [{ id: item.id, deletedAtMs: item.deletedAtMs, entry: migrateHistoryEntry(item.entry) }];
    });
  } catch {
    return [];
  }
}

export function saveDictationTrash(items: TrashedDictation[], onError?: () => void) {
  if (items.length) saveDurableBlob(HISTORY_TRASH_STORE, JSON.stringify(items), onError);
  else clearDurableBlob(HISTORY_TRASH_STORE, onError);
}
