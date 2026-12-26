import { describe, expect, it } from 'vitest';
import { pageWritesSettled, trackPageWrite } from './pageWork';

describe('pageWritesSettled', () => {
  it('resolves at once with nothing pending', async () => {
    await pageWritesSettled();
  });

  it('waits for failed writes and for writes queued while it waits', async () => {
    const log: string[] = [];
    let failFirst!: (error: Error) => void;
    let finishSecond!: () => void;
    const first = trackPageWrite(new Promise<void>((_, reject) => { failFirst = reject; }));
    first.catch(() => {
      void trackPageWrite(new Promise<void>((resolve) => { finishSecond = resolve; }));
    });
    const settled = pageWritesSettled().then(() => log.push('settled'));
    failFirst(new Error('disk'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log).toEqual([]);
    finishSecond();
    await settled;
    expect(log).toEqual(['settled']);
  });
});
