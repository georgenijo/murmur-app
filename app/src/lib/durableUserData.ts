import { invoke, isTauri } from '@tauri-apps/api/core';

export interface DurableBlobStore {
  label: string;
  storageKey: string;
  loadCommand: string;
  saveCommand: string;
  clearCommand: string;
}

export const HISTORY_STORE: DurableBlobStore = {
  label: 'history',
  storageKey: 'dictation-history',
  loadCommand: 'load_history_blob',
  saveCommand: 'save_history_blob',
  clearCommand: 'clear_history_blob',
};

export const HISTORY_TRASH_STORE: DurableBlobStore = {
  label: 'dictation Trash',
  storageKey: 'dictation-history-trash',
  loadCommand: 'load_history_trash_blob',
  saveCommand: 'save_history_trash_blob',
  clearCommand: 'clear_history_trash_blob',
};

export const STATS_STORE: DurableBlobStore = {
  label: 'statistics',
  storageKey: 'dictation-stats',
  loadCommand: 'load_stats_blob',
  saveCommand: 'save_stats_blob',
  clearCommand: 'clear_stats_blob',
};

export const THEME_LIBRARY_STORE: DurableBlobStore = {
  label: 'theme library',
  storageKey: 'murmur-theme-library',
  loadCommand: 'load_theme_library_blob',
  saveCommand: 'save_theme_library_blob',
  clearCommand: 'clear_theme_library_blob',
};

function tauriAvailable(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

let pendingStatsMutation: Promise<unknown> | null = null;

function persistStats(command: string, blob?: string): void {
  const write = () => blob === undefined ? invoke(command) : invoke(command, { blob });
  const pending = (pendingStatsMutation ? pendingStatsMutation.then(write) : write())
    .catch(() => { console.error('Failed to persist statistics'); });
  pendingStatsMutation = pending;
  void pending.then(() => {
    if (pendingStatsMutation === pending) pendingStatsMutation = null;
  });
}

// Serialize writes across both files so a fast move/restore or privacy clear
// cannot be overtaken by an earlier save.
let pendingHistoryMutation: Promise<unknown> | null = null;
let unsavedHistoryPair: { history: string; trash: string } | null = null;

function isHistoryStore(store: DurableBlobStore) {
  return store === HISTORY_STORE || store === HISTORY_TRASH_STORE;
}

function queueHistoryWrite(write: () => Promise<unknown>, onError?: () => void): void {
  const pending = (pendingHistoryMutation ?? Promise.resolve()).then(write)
    .catch(() => {
      console.error('Failed to persist dictation history or Trash');
      onError?.();
    });
  pendingHistoryMutation = pending;
  void pending.then(() => {
    if (pendingHistoryMutation === pending) pendingHistoryMutation = null;
  });
}

async function writeHistoryPair(pair: { history: string; trash: string }) {
  unsavedHistoryPair = pair;
  await invoke('commit_history', pair);
  unsavedHistoryPair = null;
}

function persistHistory(store: DurableBlobStore, command: string, blob?: string, onError?: () => void): void {
  queueHistoryWrite(() => {
    if (unsavedHistoryPair) {
      // Do not publish a later one-sided mutation over an incomplete move.
      const field = store === HISTORY_STORE ? 'history' : 'trash';
      return writeHistoryPair({ ...unsavedHistoryPair, [field]: blob ?? '[]' });
    }
    return blob === undefined ? invoke(command) : invoke(command, { blob });
  }, onError);
}

/** Stage a move (or a full history wipe) as one recoverable disk mutation. */
export function commitHistoryBlobs(history: string, trash: string, onError?: () => void): void {
  for (const [store, blob] of [[HISTORY_STORE, history], [HISTORY_TRASH_STORE, trash]] as const) {
    try {
      if (blob === '[]') localStorage.removeItem(store.storageKey);
      else localStorage.setItem(store.storageKey, blob);
    } catch {
      // Large histories can exceed the WebView cache quota. Disk is canonical.
    }
  }
  if (tauriAvailable()) queueHistoryWrite(() => writeHistoryPair({ history, trash }), onError);
}

function reportStorageError(store: DurableBlobStore, message: string, error: unknown): void {
  if (store.storageKey === STATS_STORE.storageKey) console.error(message);
  else console.error(message, error);
}

/**
 * Keep localStorage as the synchronous frontend cache while mirroring the exact
 * serialized blob to the Rust-owned durable file. Plain-browser builds and
 * tests continue to work without a Tauri bridge.
 */
export function mirrorDurableBlob(store: DurableBlobStore, blob: string, onError?: () => void): void {
  try {
    if (!tauriAvailable()) return;
    if (store.storageKey === STATS_STORE.storageKey) {
      persistStats(store.saveCommand, blob);
      return;
    }
    if (isHistoryStore(store)) {
      persistHistory(store, store.saveCommand, blob, onError);
      return;
    }
    void invoke(store.saveCommand, { blob }).catch((error) => {
      reportStorageError(store, `Failed to persist ${store.label} to disk:`, error);
    });
  } catch (error) {
    reportStorageError(store, `Failed to persist ${store.label} to disk:`, error);
  }
}

export function saveDurableBlob(store: DurableBlobStore, blob: string, onError?: () => void): void {
  try {
    localStorage.setItem(store.storageKey, blob);
  } catch (error) {
    reportStorageError(store, `Failed to cache ${store.label}:`, error);
  }
  // The cache is an optimization, not a prerequisite for the durable write.
  mirrorDurableBlob(store, blob, onError);
}

export function clearDurableBlob(store: DurableBlobStore, onError?: () => void): void {
  try {
    localStorage.removeItem(store.storageKey);
  } catch (error) {
    reportStorageError(store, `Failed to clear cached ${store.label}:`, error);
  }
  try {
    if (!tauriAvailable()) return;
    if (store.storageKey === STATS_STORE.storageKey) {
      persistStats(store.clearCommand);
      return;
    }
    if (isHistoryStore(store)) {
      persistHistory(store, store.clearCommand, undefined, onError);
      return;
    }
    void invoke(store.clearCommand).catch((error) => {
      reportStorageError(store, `Failed to clear durable ${store.label}:`, error);
    });
  } catch (error) {
    reportStorageError(store, `Failed to clear durable ${store.label}:`, error);
  }
}

export async function hydrateDurableStore(store: DurableBlobStore): Promise<void> {
  try {
    if (!tauriAvailable()) return;
    const blob = await invoke<string | null>(store.loadCommand);
    if (typeof blob === 'string') {
      // The owning loader applies its full schema validation after startup.
      localStorage.setItem(store.storageKey, blob);
      return;
    }

    // One-time migration for clients whose only copy predates the durable
    // store. The Rust side re-checks the bounded JSON container.
    const cached = localStorage.getItem(store.storageKey);
    if (cached !== null) {
      await invoke(store.saveCommand, { blob: cached });
    }
  } catch (error) {
    // A storage problem must not block startup. Keep the localStorage cache as
    // the session fallback, matching the durable settings contract.
    reportStorageError(store, `Failed to hydrate ${store.label} from disk:`, error);
  }
}

/** Seed history and usage-stat caches before the main React tree renders. */
export async function hydrateUserDataFromDisk(): Promise<void> {
  await Promise.all([
    hydrateDurableStore(HISTORY_STORE),
    hydrateDurableStore(HISTORY_TRASH_STORE),
    hydrateDurableStore(STATS_STORE),
  ]);
}

/** Hydrate the main-window-only installed theme library before its provider mounts. */
export async function hydrateThemeLibraryFromDisk(): Promise<void> {
  await hydrateDurableStore(THEME_LIBRARY_STORE);
}
