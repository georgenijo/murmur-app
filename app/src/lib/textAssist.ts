/**
 * Props for search and filter fields. macOS otherwise offers autocorrect and
 * capitalization bubbles on them, and clicking away accepts the suggestion,
 * silently rewriting a query (`filler` becomes `Filler`).
 */
export const NO_TEXT_ASSIST = {
  spellCheck: false,
  autoCorrect: 'off',
  autoCapitalize: 'off',
  autoComplete: 'off',
} as const;
