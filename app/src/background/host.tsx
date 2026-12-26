import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createRoot, type Root } from 'react-dom/client';
import { claimDictationOwner, onOwnerYield, startOverlayOwner } from '../lib/dictationOwner';
import { hydrateUserDataFromDisk } from '../lib/durableUserData';
import { hydrateSettingsFromDisk } from '../lib/settings';

/** Requests the overlay sends to a main page that may be gone. */
const MAIN_REQUESTS = ['open-settings', 'accept-meeting-suggestion', 'check-for-updates-requested'] as const;

let root: Root | null = null;
let taking = false;
// Bumped by every yield, so a takeover still loading data gives way.
let yields = 0;

function stop() {
  yields += 1;
  root?.unmount();
  root = null;
}

async function takeOver() {
  if (root || taking) return;
  taking = true;
  try {
    // Load the code before claiming: nobody listens between the two.
    const { BackgroundDictation } = await import('./BackgroundDictation');
    const turn = yields;
    startOverlayOwner(await claimDictationOwner());
    await Promise.all([hydrateSettingsFromDisk(), hydrateUserDataFromDisk()]);
    if (turn !== yields) return;
    root = createRoot(document.createElement('div'));
    root.render(<BackgroundDictation />);
  } catch {
    // The main window was reopened or is busy. It still owns dictation.
  } finally {
    taking = false;
  }
}

/** Let the overlay page run dictation while the main window is released. */
export function startBackgroundHost(): void {
  void listen('dictation-owner-start', () => { void takeOver(); }).catch(() => {});
  onOwnerYield('overlay', stop);
  // This page may have been reloaded while it owned dictation.
  void invoke<boolean>('overlay_owns_dictation').then((owns) => { if (owns === true) void takeOver(); }).catch(() => {});
  for (const event of MAIN_REQUESTS) {
    void listen<unknown>(event, ({ payload }) => {
      void invoke('forward_to_main', { event, payload: payload ?? null }).catch(() => {});
    }).catch(() => {});
  }
}
