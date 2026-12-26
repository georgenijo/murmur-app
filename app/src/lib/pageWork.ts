import { useSyncExternalStore } from 'react';

/**
 * Work that lives in this page and would be lost with it. A closed main window
 * is released to save memory, so it first has to know it has nothing running:
 * long jobs keep the page, and disk writes are awaited before it goes.
 */
const jobs = new Set<Promise<unknown>>();
const writes = new Set<Promise<unknown>>();
const subscribers = new Set<() => void>();

function track<T>(set: Set<Promise<unknown>>, promise: Promise<T>): Promise<T> {
  set.add(promise);
  subscribers.forEach((notify) => notify());
  const done = () => {
    set.delete(promise);
    subscribers.forEach((notify) => notify());
  };
  promise.then(done, done);
  return promise;
}

/** Keep the page alive until `promise` settles: a download or a benchmark. */
export function trackPageJob<T>(promise: Promise<T>): Promise<T> {
  return track(jobs, promise);
}

/** A disk write another page must be able to read back. */
export function trackPageWrite<T>(promise: Promise<T>): Promise<T> {
  return track(writes, promise);
}

/** Resolves once no disk write is pending, including writes queued meanwhile. */
export async function pageWritesSettled(): Promise<void> {
  while (writes.size > 0) await Promise.allSettled([...writes]);
}

export function usePageJobRunning(): boolean {
  return useSyncExternalStore(
    (notify) => {
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    () => jobs.size > 0,
  );
}
