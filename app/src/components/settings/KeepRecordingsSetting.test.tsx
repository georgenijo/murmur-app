import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { KeepRecordingsSetting } from './KeepRecordingsSetting';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  invoke.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function mount(checked: boolean) {
  const onChange = vi.fn();
  await act(async () => root.render(
    <KeepRecordingsSetting checked={checked} defaultChecked={false} onChange={onChange} />,
  ));
  return onChange;
}

async function press(name: RegExp) {
  const button = [...container.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''))!;
  await act(async () => button.click());
}

it('says where recordings stay, and for how long, before it is turned on', async () => {
  invoke.mockResolvedValue({ count: 0, bytes: 0 });
  const onChange = await mount(false);
  expect(container.textContent).toContain('stay on this Mac for 30 days');
  expect(container.textContent).not.toContain('Delete recordings');
  await act(async () => container.querySelector<HTMLElement>('[role="switch"]')!.click());
  expect(onChange).toHaveBeenCalledOnce();
});

it('offers deletion while paused, and deletes only after a second press', async () => {
  invoke.mockImplementation(async (command: string) => (
    command === 'get_kept_recordings_summary' ? { count: 3, bytes: 4_200_000 } : undefined
  ));
  await mount(false);
  expect(container.textContent).toContain('3 recordings kept, 4 MB');
  await press(/Delete recordings/);
  expect(invoke).not.toHaveBeenCalledWith('delete_kept_recordings');
  await press(/Confirm delete/);
  expect(invoke).toHaveBeenCalledWith('delete_kept_recordings');
  expect(container.textContent).not.toContain('kept,');
});

it('keeps the count and reports a failed deletion', async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === 'delete_kept_recordings') throw new Error('busy');
    return { count: 1, bytes: 10 };
  });
  await mount(true);
  await press(/Delete recordings/);
  await press(/Confirm delete/);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('could not be deleted');
  expect(container.textContent).toContain('1 recording kept, under 1 MB');
});
