/**
 * Command registry and matching for the ⌘K palette.
 *
 * Ranking is deliberately explicit rather than a generic fuzzy library: with a
 * fixed, small command set, predictable tiers ("prefix beats substring beats
 * subsequence") make the first result feel obvious, and they are easy to pin
 * down in tests.
 */

export interface PaletteCommand {
  id: string;
  /** What the row reads as. Matched against with the highest weight. */
  title: string;
  /** Section heading the row is listed under. */
  section: string;
  /** Row icon name from `PaletteIcon`; the section's icon when unset. */
  icon?: string;
  /** Extra spoken/typed synonyms that should find this command. */
  keywords?: string[];
  /** Keyboard shortcut shown as a keycap on the right of the row. */
  hint?: string;
  /** Interaction verb outside the shortcut keycap (for example Hold). */
  hintPrefix?: string;
  /** Muted right-hand text that is not a keycap, e.g. when a transcript was saved. */
  meta?: string;
  /** Footer verb for Enter while this row is selected; defaults to "Run". */
  actionVerb?: string;
  /** Highlight the query's words in the title, as History search does. */
  highlightMatches?: boolean;
  /** An extra row whose name is the query or starts with it. It is listed
   *  above commands that match only through subsequence fuzz. */
  strongMatch?: boolean;
  run: () => void | Promise<void>;
}

/** Score tiers, highest first. Sums across query tokens. */
const EXACT_TITLE = 1000;
const TITLE_PREFIX = 800;
const TITLE_WORD_PREFIX = 700;
const TITLE_SUBSTRING = 600;
const ALIAS_SUBSTRING = 400;
const TITLE_SUBSEQUENCE = 200;

export function paletteTokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** True when every character of `needle` appears in `haystack` in order. */
export function isSubsequence(needle: string, haystack: string): boolean {
  if (needle.length === 0) return true;
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index++;
    if (index === needle.length) return true;
  }
  return false;
}

function tokenScore(command: PaletteCommand, token: string): number | null {
  const title = command.title.toLowerCase();
  if (title === token) return EXACT_TITLE;
  if (title.startsWith(token)) return TITLE_PREFIX;
  if (title.split(/\s+/).some((word) => word.startsWith(token))) return TITLE_WORD_PREFIX;
  if (title.includes(token)) return TITLE_SUBSTRING;
  const aliases = [command.section, ...(command.keywords ?? [])].map((alias) => alias.toLowerCase());
  if (aliases.some((alias) => alias.includes(token))) return ALIAS_SUBSTRING;
  if (isSubsequence(token, title)) return TITLE_SUBSEQUENCE;
  return null;
}

/**
 * Total score for a command against a query, or `null` when any token fails to
 * match (tokens are ANDed, so "set del" narrows rather than widens).
 */
export function scoreCommand(command: PaletteCommand, query: string): number | null {
  const tokens = paletteTokens(query);
  if (tokens.length === 0) return 0;
  let total = 0;
  for (const token of tokens) {
    const score = tokenScore(command, token);
    if (score === null) return null;
    total += score;
  }
  // Shorter titles win ties: "Recording" should outrank "Recording mode".
  return total - Math.min(command.title.length, 99) / 100;
}

/** Matching commands, best first; declaration order breaks ties within a search.
 * The default list groups sections in first-seen order, retaining priority within each.
 */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  if (paletteTokens(query).length === 0) {
    const sections = new Map<string, PaletteCommand[]>();
    for (const command of commands) {
      const section = sections.get(command.section);
      if (section) section.push(command);
      else sections.set(command.section, [command]);
    }
    return [...sections.values()].flat();
  }
  return commands
    .map((command, index) => ({ command, index, score: scoreCommand(command, query) }))
    .filter((candidate): candidate is { command: PaletteCommand; index: number; score: number } =>
      candidate.score !== null)
    .sort((a, b) => (b.score - a.score) || (a.index - b.index))
    .map(({ command }) => command);
}

/** True when some query word matches the title only as scattered letters. */
export function needsSubsequenceMatch(command: PaletteCommand, query: string): boolean {
  return paletteTokens(query).some((token) => tokenScore(command, token) === TITLE_SUBSEQUENCE);
}

/**
 * Matching commands, then extra rows (settings, transcripts) in their own
 * order. A `strongMatch` extra row moves above commands that needed
 * subsequence fuzz, so typing a setting's label selects that setting rather
 * than a command that only happens to contain its letters.
 */
export function paletteResults(commands: PaletteCommand[], query: string, extras: PaletteCommand[]): PaletteCommand[] {
  const matched = filterCommands(commands, query);
  if (extras.length === 0 || paletteTokens(query).length === 0) return [...matched, ...extras];
  const strong: PaletteCommand[] = [];
  const otherExtras: PaletteCommand[] = [];
  for (let i = 0; i < extras.length; i += 1) {
    const row = extras[i];
    if (row.strongMatch) strong.push(row);
    else otherExtras.push(row);
  }
  if (strong.length === 0) return [...matched, ...extras];
  const nonFuzzy: PaletteCommand[] = [];
  const fuzzy: PaletteCommand[] = [];
  for (let i = 0; i < matched.length; i += 1) {
    const command = matched[i];
    if (needsSubsequenceMatch(command, query)) fuzzy.push(command);
    else nonFuzzy.push(command);
  }
  return [...nonFuzzy, ...strong, ...fuzzy, ...otherExtras];
}

/** Move the highlighted row, wrapping at both ends. */
export function moveSelection(current: number, delta: number, length: number): number {
  if (length === 0) return 0;
  return ((current + delta) % length + length) % length;
}
