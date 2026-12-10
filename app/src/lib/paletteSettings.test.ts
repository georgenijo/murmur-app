import { describe, expect, it, vi } from 'vitest';
import { settingsPageIcon, settingsPaletteCommands } from './paletteSettings';
import { paletteIconFor } from '../components/PaletteIcon';

describe('settingsPaletteCommands', () => {
  it('finds an individual setting by a word in its description or keywords', () => {
    const open = vi.fn();
    const rows = settingsPaletteCommands('silence', true, open);
    expect(rows.map((row) => row.title)).toContain('Stop on silence');
    rows.find((row) => row.title === 'Stop on silence')!.run();
    expect(open).toHaveBeenCalledWith({ page: 'recording', target: 'stop-on-silence' });
  });

  it('reaches the Insights daily goal from the palette', () => {
    const open = vi.fn();
    const row = settingsPaletteCommands('daily goal', true, open)[0];
    expect(row.title).toBe('Daily goal');
    expect(row.meta).toBe('General');
    row.run();
    expect(open).toHaveBeenCalledWith({ page: 'general', target: 'daily-goal' });
  });

  it('opens the editor tab a setting lives in', () => {
    const open = vi.fn();
    settingsPaletteCommands('bundle id', true, open).find((row) => row.title === 'App bundle ID')!.run();
    expect(open).toHaveBeenCalledWith({ page: 'delivery', target: 'app-overrides-manual', editorTab: 'app-overrides' });
  });

  it('adds nothing for an empty query, and nothing that only restates a page', () => {
    expect(settingsPaletteCommands('  ', true, vi.fn())).toEqual([]);
    expect(settingsPaletteCommands('appearance', true, vi.fn()).map((row) => row.id)).not.toContain('setting-appearance-appearance');
  });

  it('hides macOS-only settings elsewhere and bounds the list', () => {
    expect(settingsPaletteCommands('smart destination', false, vi.fn())).toEqual([]);
    expect(settingsPaletteCommands('smart destination', true, vi.fn())).toHaveLength(1);
    expect(settingsPaletteCommands('a', true, vi.fn()).length).toBeLessThanOrEqual(8);
  });

  it('gives each setting row the icon of the Settings page it lives on', () => {
    expect(settingsPaletteCommands('silence', true, vi.fn()).find((row) => row.title === 'Stop on silence')?.icon).toBe('recording');
    expect(paletteIconFor(settingsPageIcon('recording'), 'Settings')).toBe('mic');
    expect(paletteIconFor(settingsPageIcon('shortcuts'), 'Settings')).toBe('keyboard');
    expect(paletteIconFor(settingsPageIcon('ai-transcription'), 'Settings')).toBe('ai');
    expect(paletteIconFor(settingsPageIcon('diagnostics'), 'Settings')).toBe('diagnostics');
    expect(paletteIconFor(undefined, 'Transcripts')).toBe('transcript');
    expect(paletteIconFor('unknown', 'Nowhere')).toBe('general');
  });
});
