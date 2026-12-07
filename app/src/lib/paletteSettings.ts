import type { PaletteCommand } from './commandPalette';
import {
  searchPageLabel,
  searchSettingsItems,
  settingsLabelStartsWith,
  type SettingsPageRequest,
} from '../components/settings/settingsPages';

const MAX_SETTING_ROWS = 8;

/**
 * Palette rows for individual settings, matched like the Settings search box.
 * Whole pages already have their own "Settings: …" commands, so entries that
 * only restate a page are left out. Empty until the user types.
 */
export function settingsPaletteCommands(
  query: string,
  macOSPlatform: boolean,
  open: (request: Omit<SettingsPageRequest, 'token'>) => void,
  notchPillInstalled = false,
): PaletteCommand[] {
  return searchSettingsItems(query, macOSPlatform, notchPillInstalled)
    .filter((item) => item.target !== item.page)
    .slice(0, MAX_SETTING_ROWS)
    .map((item) => ({
      id: `setting-${item.page}-${item.target}`,
      title: item.title,
      section: 'Settings',
      meta: searchPageLabel(item.page),
      actionVerb: 'open',
      highlightMatches: true,
      strongMatch: settingsLabelStartsWith(item, query),
      run: () => open({
        page: item.page,
        target: item.target,
        ...('editorTab' in item ? { editorTab: item.editorTab } : {}),
      }),
    }));
}
