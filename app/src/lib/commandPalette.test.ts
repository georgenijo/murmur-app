import { describe, it, expect, vi } from 'vitest';
import {
  filterCommands,
  isSubsequence,
  moveSelection,
  paletteResults,
  scoreCommand,
  type PaletteCommand,
} from './commandPalette';

function command(id: string, title: string, section = 'General', keywords?: string[]): PaletteCommand {
  return { id, title, section, keywords, run: vi.fn() };
}

const COMMANDS: PaletteCommand[] = [
  command('record', 'Start recording', 'Recording', ['dictate', 'mic']),
  command('stop', 'Stop recording', 'Recording'),
  command('settings-delivery', 'Settings: Delivery', 'Settings', ['paste', 'clipboard']),
  command('settings-recording', 'Settings: Recording', 'Settings'),
  command('logs', 'Open performance diagnostics', 'Diagnostics', ['events', 'debug', 'log']),
  command('search', 'Search transcripts', 'History'),
];

describe('isSubsequence', () => {
  it('accepts in-order character runs', () => {
    expect(isSubsequence('slg', 'start log')).toBe(true);
    expect(isSubsequence('', 'anything')).toBe(true);
  });
});

describe('scoreCommand', () => {
  it('scores every command equally for an empty query', () => {
    expect(scoreCommand(COMMANDS[0], '')).toBe(0);
    expect(scoreCommand(COMMANDS[3], '   ')).toBe(0);
  });

  it('ranks prefix above substring above subsequence', () => {
    const prefix = scoreCommand(command('a', 'Delivery settings'), 'del')!;
    const substring = scoreCommand(command('b', 'Zzz delivery'), 'del')!;
    const subsequence = scoreCommand(command('c', 'Dump event log'), 'del')!;
    expect(prefix).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(subsequence);
  });

  it('matches keywords and sections below the title', () => {
    const byTitle = scoreCommand(COMMANDS[0], 'record')!;
    const byKeyword = scoreCommand(COMMANDS[0], 'dictate')!;
    expect(byTitle).toBeGreaterThan(byKeyword);
    expect(scoreCommand(COMMANDS[4], 'diagnostics')).toBeGreaterThan(0);
  });
});

describe('filterCommands', () => {
  it('groups the default list by first-seen section without changing within-section priority', () => {
    const interleaved = [
      command('record', 'Start recording', 'Recording'),
      command('meeting', 'Start meeting capture', 'Meeting'),
      command('disable', 'Disable Murmur', 'Recording'),
      command('file', 'Transcribe audio file', 'Recording'),
      command('stop-meeting', 'Stop meeting capture', 'Meeting'),
    ];
    const before = [...interleaved];
    expect(filterCommands(interleaved, '   ').map((entry) => entry.id))
      .toEqual(['record', 'disable', 'file', 'meeting', 'stop-meeting']);
    expect(interleaved).toEqual(before);
    // A search is still ranked by relevance, not grouped by category.
    expect(filterCommands(interleaved, 'start').map((entry) => entry.id))
      .toEqual(['record', 'meeting']);
    expect(filterCommands(interleaved, 'stop').map((entry) => entry.id))
      .toEqual(['stop-meeting']);
  });
});

describe('moveSelection', () => {
  it('wraps in both directions', () => {
    expect(moveSelection(0, -1, 3)).toBe(2);
    expect(moveSelection(2, 1, 3)).toBe(0);
    expect(moveSelection(1, 1, 3)).toBe(2);
  });
  it('is safe on an empty list', () => {
    expect(moveSelection(0, 1, 0)).toBe(0);
  });
});

describe('paletteResults', () => {
  const row = (id: string, title: string, extra: Partial<PaletteCommand> = {}): PaletteCommand =>
    ({ id, title, section: 'Test', run: () => {}, ...extra });

  it('lifts a strong extra row above commands that need subsequence fuzz, and only those', () => {
    const commands = [
      row('fuzzy', 'Transcribe audio or video file…'),
      row('firm', 'Save audio to file now'),
    ];
    const extras = [
      row('weak-setting', 'Audio files'),
      row('strong-setting', 'Save audio to file', { strongMatch: true }),
    ];
    expect(paletteResults(commands, 'save audio to file', extras).map((result) => result.id))
      .toEqual(['firm', 'strong-setting', 'fuzzy', 'weak-setting']);
  });

  it('keeps extra rows after every command when none is a strong match', () => {
    const commands = [row('fuzzy', 'Transcribe audio or video file…')];
    const extras = [row('setting', 'Save audio to file')];
    expect(paletteResults(commands, 'save audio to file', extras).map((result) => result.id))
      .toEqual(['fuzzy', 'setting']);
  });
});
