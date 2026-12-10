import type { PaletteCommand } from './commandPalette';
import {
  SETTINGS_CATEGORIES,
  SETTINGS_TOOLS,
  searchPageLabel,
  searchSettingsItems,
  settingsLabelStartsWith,
  type SettingsPageRequest,
} from '../components/settings/settingsPages';

const MAX_SETTING_ROWS = 8;

/** The palette icon for a settings page: its sidebar icon, or its parent's for a detail page. */
export function settingsPageIcon(page: string): string {
  if (page === 'shortcuts') return 'keyboard';
  if (page.startsWith('ai-')) return 'ai';
  return [...SETTINGS_CATEGORIES, ...SETTINGS_TOOLS].find((entry) => entry.id === page)?.icon ?? 'general';
}

/**
 * Palette rows for individual settings, matched like the Settings search box.
 * Whole pages already have their own commands, so entries that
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
      icon: settingsPageIcon(item.page),
      meta: searchPageLabel(item.page),
      actionVerb: 'Open',
      highlightMatches: true,
      strongMatch: settingsLabelStartsWith(item, query),
      run: () => open({
        page: item.page,
        target: item.target,
        ...('editorTab' in item ? { editorTab: item.editorTab } : {}),
      }),
    }));
}
