import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VocabularyEntry } from '../settings';
import type { Spelling } from '../transcriptEdit';

const mocks = vi.hoisted(() => ({
  ready: null as null | (() => void),
  queue: [] as Spelling[][],
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((_event: string, handler: () => void) => {
    mocks.ready = handler;
    return Promise.resolve(() => { mocks.ready = null; });
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import { addLearnedSpellings, useLearnedSpellings } from './useLearnedSpellings';

const saved: VocabularyEntry[] = [
  { id: '1', written: 'Murmur', aliases: ['Murmer'], enabled: true, scope: { kind: 'global' } },
];

function Harness({ ready, entries, save }: { ready: boolean; entries: VocabularyEntry[]; save: (entries: VocabularyEntry[]) => void }) {
  useLearnedSpellings(ready, entries, save);
  return null;
}

describe('useLearnedSpellings', () => {
  let root: Root;
  beforeEach(() => {
    mocks.queue = [];
    mocks.invoke.mockReset().mockImplementation(async () => mocks.queue.shift() ?? []);
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => { await act(async () => root.unmount()); });

  it('adds what was learned to the newest settings, at launch and on the event', async () => {
    const save = vi.fn();
    await act(async () => root.render(<Harness ready={false} entries={[]} save={save} />));
    expect(mocks.invoke).not.toHaveBeenCalled();

    mocks.queue = [[{ heard: 'Marc', written: 'Mark' }], [{ heard: 'Murmor', written: 'Murmur' }]];
    await act(async () => root.render(<Harness ready entries={[]} save={save} />));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject([{ written: 'Mark', aliases: ['Marc'] }]);

    await act(async () => root.render(<Harness ready entries={saved} save={save} />));
    await act(async () => mocks.ready?.());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toMatchObject([{ written: 'Murmur', aliases: ['Murmer', 'Murmor'] }]);

    await act(async () => mocks.ready?.());
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('skips a spelling that clashes with a saved one and keeps the rest', () => {
    const next = addLearnedSpellings(saved, [
      { heard: 'mumur', written: 'MURMUR' },
      { heard: 'kubernetis', written: 'kubernetes' },
    ]);
    expect(next).toHaveLength(2);
    expect(next[0]).toBe(saved[0]);
    expect(addLearnedSpellings(saved, [{ heard: 'mumur', written: 'MURMUR' }])).toBe(saved);
  });
});
