import { expectNoTextAssist } from '../test-utils/textAssist';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CommandPalette } from './CommandPalette';
import type { PaletteCommand } from '../lib/commandPalette';
import { settingsPaletteCommands } from '../lib/paletteSettings';

describe('CommandPalette', () => {
  let container: HTMLDivElement;
  let root: Root;
  let onClose: Mock<() => void>;
  let runs: Record<string, Mock<() => void>>;
  let commands: PaletteCommand[];

  const rows = () => Array.from(container.querySelectorAll('[role="option"]'));
  const selectedRow = () => container.querySelector('[aria-selected="true"]');
  const input = () => container.querySelector('input') as HTMLInputElement;

  async function render(isOpen = true, extraResults?: (query: string) => PaletteCommand[]) {
    await act(async () => {
      root.render(<CommandPalette isOpen={isOpen} onClose={onClose} commands={commands} extraResults={extraResults} />);
    });
  }

  async function type(value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input(), value);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function press(key: string) {
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onClose = vi.fn();
    runs = {
      record: vi.fn(),
      logs: vi.fn(),
      delivery: vi.fn(),
    };
    commands = [
      { id: 'record', title: 'Start recording', section: 'Recording', run: runs.record },
      { id: 'logs', title: 'Open performance diagnostics', section: 'Diagnostics', keywords: ['events', 'log'], run: runs.logs },
      { id: 'delivery', title: 'Settings: Delivery', section: 'Settings', run: runs.delivery },
    ];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('selects a setting whose label the query starts over a command matched only by scattered letters', async () => {
    const transcribe = vi.fn();
    const openSetting = vi.fn();
    commands.push({ id: 'transcribe-file', title: 'Transcribe audio or video file…', section: 'Recording', run: transcribe });
    await render(true, (query) => settingsPaletteCommands(query, true, openSetting));
    await type('save audio to file');
    expect(rows()[0].id).toBe('command-setting-delivery-save-audio');
    expect(rows().map((row) => row.id)).toContain('command-transcribe-file');
    await press('Enter');
    expect(openSetting).toHaveBeenCalledWith({ page: 'delivery', target: 'save-audio' });
    expect(transcribe).not.toHaveBeenCalled();

    // A command the query names directly still comes first.
    await render(true, (query) => settingsPaletteCommands(query, true, openSetting));
    await type('transcribe audio');
    expect(rows()[0].id).toBe('command-transcribe-file');
  });

  it('renders nothing while closed', async () => {
    await render(false);
    expect(container.innerHTML).toBe('');
  });

  it('only mentions transcripts when transcript rows can appear', async () => {
    await act(async () => {
      root.render(<CommandPalette isOpen onClose={onClose} commands={commands} extraResults={() => []} searchesTranscripts={false} />);
    });
    expect(input().placeholder).toBe('Type a command…');
    await type('zzzz');
    expect(container.textContent).toContain('No matching command');
    expect(container.textContent).not.toContain('transcript');
  });

  it('turns macOS autocorrect and capitalization off in the search field', async () => {
    await render();
    expectNoTextAssist(input());
  });

  it('lists every command and selects the first row', async () => {
    await render();
    expect(rows()).toHaveLength(3);
    expect(selectedRow()?.textContent).toContain('Start recording');
    expect(document.activeElement).toBe(input());
  });


  it('shows contiguous default groups and executes the visible keyboard selection', async () => {
    const meeting = vi.fn();
    const disable = vi.fn();
    commands.splice(1, 0,
      { id: 'meeting', title: 'Stop meeting capture', section: 'Meeting', run: meeting },
      { id: 'disable', title: 'Disable Murmur', section: 'Recording', run: disable },
    );
    await render();
    const headings = [...container.querySelectorAll('.dialog-eyebrow')].map((heading) => heading.textContent);
    expect(headings).toEqual(['Recording', 'Meeting', 'Diagnostics', 'Settings']);
    expect(rows().map((row) => row.id)).toEqual(['command-record', 'command-disable', 'command-meeting', 'command-logs', 'command-delivery']);
    await press('ArrowDown');
    expect(input().getAttribute('aria-activedescendant')).toBe('command-disable');
    await press('Enter');
    expect(disable).toHaveBeenCalledOnce();
    expect(meeting).not.toHaveBeenCalled();
    await type('meeting');
    expect(rows().map((row) => row.id)).toEqual(['command-meeting']);
    await press('Enter');
    expect(meeting).toHaveBeenCalledOnce();
  });

  it('filters as you type', async () => {
    await render();
    await type('log');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Open performance diagnostics');
  });

  it('finds a command by keyword', async () => {
    await render();
    await type('events');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Open performance diagnostics');
  });

  it('shows an empty state when nothing matches', async () => {
    await render();
    await type('zzzz');
    expect(rows()).toHaveLength(0);
    expect(container.textContent).toContain('No matching command');
  });

  it('moves the selection with the arrow keys and wraps', async () => {
    await render();
    await press('ArrowDown');
    expect(selectedRow()?.textContent).toContain('Open performance diagnostics');
    await press('ArrowUp');
    await press('ArrowUp');
    expect(selectedRow()?.textContent).toContain('Settings: Delivery');
  });

  it('runs the selected command on Enter and closes', async () => {
    await render();
    await press('ArrowDown');
    await press('Enter');
    expect(runs.logs).toHaveBeenCalledOnce();
    expect(runs.record).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does nothing on Enter with no results', async () => {
    await render();
    await type('zzzz');
    await press('Enter');
    expect(onClose).not.toHaveBeenCalled();
    expect(Object.values(runs).every((run) => run.mock.calls.length === 0)).toBe(true);
  });

  it('keeps focus inside the dialog on Tab', async () => {
    await render();
    await press('Tab');
    expect(document.activeElement).toBe(input());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape without running anything', async () => {
    await render();
    await press('Escape');
    expect(onClose).toHaveBeenCalledOnce();
    expect(Object.values(runs).every((run) => run.mock.calls.length === 0)).toBe(true);
  });

  it('runs a command on click', async () => {
    await render();
    await act(async () => {
      (rows()[2] as HTMLButtonElement).click();
    });
    expect(runs.delivery).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes when the backdrop is clicked but not the dialog', async () => {
    await render();
    const dialog = container.querySelector('[role="dialog"]') as HTMLElement;
    await act(async () => {
      dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    const backdrop = container.firstElementChild as HTMLElement;
    await act(async () => {
      backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('resets the query and selection each time it opens', async () => {
    await render();
    await type('log');
    await render(false);
    await render(true);
    expect(input().value).toBe('');
    expect(rows()).toHaveLength(3);
  });

  it('restores focus to the invoking control when dismissed', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    await render();
    expect(document.activeElement).toBe(input());
    await render(false);
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('does not steal focus back after a command moves it', async () => {
    const trigger = document.createElement('button');
    const destination = document.createElement('button');
    document.body.append(trigger, destination);
    trigger.focus();
    runs.record.mockImplementation(() => destination.focus());
    await render();
    await press('Enter');
    await render(false);
    expect(document.activeElement).toBe(destination);
    trigger.remove();
    destination.remove();
  });

  it('restores focus after a command that does not move it', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    await render();
    await press('Enter');
    await render(false);
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
  it('keeps the interaction verb outside the configured shortcut keycap', async () => {
    commands[0] = { ...commands[0], title: 'Start dictation', hintPrefix: 'Hold', hint: '⇧ Left Shift' };
    await render();
    const row = rows()[0];
    expect(row.textContent).toContain('Start dictation');
    expect(row.querySelector('kbd')?.textContent).toBe('⇧ Left Shift');
    expect(row.querySelector('.palette-binding > span')?.textContent).toBe('Hold');
    await press('Enter');
    expect(runs.record).toHaveBeenCalledOnce();
  });

  describe('extra results (opt-in transcript search)', () => {
    let copy: Mock<(text: string) => void>;
    const extra = (query: string): PaletteCommand[] => (
      query.length < 2 ? [] : [{
        id: 'transcript-a',
        title: 'Ship the delivery notes today',
        section: 'Transcripts',
        meta: 'Today · 3:26 PM',
        actionVerb: 'copy',
        run: () => copy('Ship the delivery notes today, full text'),
      }]
    );

    beforeEach(() => { copy = vi.fn(); });

    it('lists extra rows after the matching commands under their own heading', async () => {
      await render(true, extra);
      await type('delivery');
      expect(rows().map((row) => row.id)).toEqual(['command-delivery', 'command-transcript-a']);
      expect(container.textContent).toContain('Transcripts');
      expect(rows()[1].querySelector('.palette-meta')?.textContent).toBe('Today · 3:26 PM');
      // A meta label is plain text, not a keycap.
      expect(rows()[1].querySelector('kbd')).toBeNull();
    });

    it('shows the row verb in the footer and runs the selected extra row', async () => {
      await render(true, extra);
      await type('delivery');
      const footer = () => container.querySelector('.palette-footer')?.textContent ?? '';
      expect(footer()).toContain('run');
      await press('ArrowDown');
      expect(selectedRow()?.id).toBe('command-transcript-a');
      expect(footer()).toContain('copy');
      expect(input().getAttribute('aria-activedescendant')).toBe('command-transcript-a');
      await press('Enter');
      expect(copy).toHaveBeenCalledWith('Ship the delivery notes today, full text');
      expect(runs.delivery).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledOnce();
    });

    it('names transcripts in the placeholder and empty state only when enabled', async () => {
      await render();
      expect(input().placeholder).toBe('Type a command…');
      await type('zzzz');
      expect(container.textContent).toContain('No matching command');
      expect(container.textContent).not.toContain('transcript');

      await render(true, () => []);
      expect(input().placeholder).toBe('Type a command or search transcripts…');
      expect(container.textContent).toContain('No matching command or transcript');
    });

    it('highlights the query in a row that asks for it, and only there', async () => {
      const highlighted = (query: string): PaletteCommand[] => extra(query).map((row) => ({ ...row, highlightMatches: true }));
      await render(true, highlighted);
      await type('delivery');
      const marks = (index: number) => Array.from(rows()[index].querySelectorAll('mark')).map((mark) => mark.textContent);
      expect(marks(1)).toEqual(['delivery']);
      expect(rows()[1].querySelector('span.truncate')?.textContent).toBe('Ship the delivery notes today');
      expect(marks(0)).toEqual([]);
    });

    it('an empty query lists commands only', async () => {
      await render(true, extra);
      expect(rows().map((row) => row.id)).toEqual(['command-record', 'command-logs', 'command-delivery']);
    });
  });
});
