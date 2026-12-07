import { describe, expect, it, vi } from 'vitest';
import { settingsPaletteCommands } from './paletteSettings';

describe('settingsPaletteCommands', () => {
  it('finds an individual setting by a word in its description or keywords', () => {
    const open = vi.fn();
    const rows = settingsPaletteCommands('silence', true, open);
    expect(rows.map((row) => row.title)).toContain('Stop on silence');
    rows.find((row) => row.title === 'Stop on silence')!.run();
    expect(open).toHaveBeenCalledWith({ page: 'recording', target: 'stop-on-silence' });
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
});
