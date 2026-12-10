import type { ReactNode } from 'react';

/**
 * Line icons for command palette rows: 24-unit grid, 1.7 stroke, drawn to
 * match the Settings sidebar and Home navigation icons so a command reads as
 * the place it opens. Settings category names reuse those icons' shapes.
 */
const PATHS = {
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" /></>,
  meeting: <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M8 3v4M16 3v4M4 10h16M8 14h3M8 17h6" /></>,
  power: <><path d="M12 3v8" /><path d="M7.5 6.2a7 7 0 1 0 9 0" /></>,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 14l2 2 4-4" /></>,
  paste: <><rect x="6" y="5" width="12" height="16" rx="2" /><path d="M9 3h6v4H9zM9 12h6M9 16h4" /></>,
  search: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.35-4.35" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  export: <><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" /><path d="M5 19h14" /></>,
  insights: <path d="M5 19V9M10 19V5M15 19v-7M20 19V3" />,
  home: <><path d="M4 10.5 12 4l8 6.5V20H5V10.5Z" /><path d="M9 20v-6h6v6" /></>,
  keyboard: <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10" /></>,
  general: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z" /></>,
  delivery: <><rect x="5" y="4" width="14" height="16" rx="2" /><path d="m9 12 2 2 4-5" /></>,
  text: <path d="M5 5h14M8 5v14M5 19h6M15 10h4M15 14h4" />,
  ai: <><circle cx="12" cy="12" r="3" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3" /></>,
  appearance: <><path d="M12 3a9 9 0 1 0 9 9c0-1.1-.9-2-2-2h-1.5A2.5 2.5 0 0 1 15 7.5V5c0-1.1-.9-2-2-2Z" /><circle cx="8" cy="12" r="1" /><circle cx="10" cy="7" r="1" /></>,
  performance: <path d="M4 18V9M10 18V5M16 18v-7M22 18V3" />,
  diagnostics: <path d="M4 4h16v16H4zM8 9h8M8 13h5M8 17h3" />,
  update: <><path d="M20 11a8 8 0 0 0-14.6-4.5L4 8" /><path d="M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5L20 16" /><path d="M20 20v-4h-4" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  setup: <><circle cx="12" cy="12" r="9" /><path d="m10 8.5 5 3.5-5 3.5Z" /></>,
  transcript: <path d="M5 6h14M5 10h14M5 14h9M5 18h6" />,
} satisfies Record<string, ReactNode>;

export type PaletteIconName = keyof typeof PATHS;

/** Icon for rows that do not name one, by palette section. */
const SECTION_ICONS: Record<string, PaletteIconName> = {
  Recording: 'mic',
  Dictation: 'mic',
  Meeting: 'meeting',
  History: 'home',
  Navigation: 'home',
  Navigate: 'home',
  Settings: 'general',
  Tools: 'performance',
  App: 'info',
  Transcripts: 'transcript',
};

/** Settings sidebar icon names that differ from this set's. */
const ALIASES: Record<string, PaletteIconName> = { recording: 'mic', meetings: 'meeting' };

export function paletteIconFor(icon: string | undefined, section: string): PaletteIconName {
  if (icon && icon in PATHS) return icon as PaletteIconName;
  if (icon && icon in ALIASES) return ALIASES[icon];
  return SECTION_ICONS[section] ?? 'general';
}

export function PaletteIcon({ name }: { name: PaletteIconName }) {
  return (
    <svg
      className="palette-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
