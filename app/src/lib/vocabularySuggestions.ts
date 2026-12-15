import type { HistoryEntry } from './history';
import type { VocabularyEntry } from './settings';
import { normalizeVocabularyValue } from './vocabulary';

/**
 * Suggested vocabulary terms, computed locally and in memory from saved
 * transcript history. Nothing here changes delivered text: a suggestion only
 * becomes a vocabulary entry when the user explicitly adds it.
 */
export interface VocabularySuggestion {
  /** The most frequent spelling seen in history. */
  term: string;
  /** Distinct transcripts that contain the term. */
  transcripts: number;
  /** Total occurrences across those transcripts. */
  occurrences: number;
}

export const MAX_VOCABULARY_SUGGESTIONS = 12;
export const MIN_SUGGESTION_TRANSCRIPTS = 2;
/** Only this much of each transcript is scanned, so a huge entry stays cheap. */
export const MAX_SCANNED_CHARS_PER_ENTRY = 20_000;
const MAX_TERM_CHARS = 48;

/**
 * Capitalized words that are ordinary English rather than personal vocabulary.
 * Weekdays and months are proper nouns every recognizer already spells.
 */
const COMMON_CAPITALIZED = new Set([
  'i', "i'm", "i'll", "i've", "i'd", 'ok', 'okay', 'am', 'pm', 'mr', 'mrs', 'ms', 'dr',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december',
]);

type Shape = 'identifier' | 'capitalized' | 'lowercase' | 'other';

/** Words, with internal apostrophes, dots, hyphens and underscores kept. */
const TOKEN = /[\p{L}\p{N}](?:[\p{L}\p{N}_'’.-]*[\p{L}\p{N}])?/gu;

function shapeOf(token: string): Shape {
  // Fast ASCII path covers >99% of tokens without allocating or running 5 Unicode regexes.
  let isAscii = true;
  for (let i = 0; i < token.length; i += 1) {
    if (token.charCodeAt(i) >= 128) {
      isAscii = false;
      break;
    }
  }
  if (isAscii) {
    let letterCount = 0;
    let upperCount = 0;
    let lowerCount = 0;
    let hasDigit = false;
    let firstLetterUpper = false;
    let prevLower = false;
    let prevLetter = false;
    let seenUnderscoreAfterLetter = false;
    for (let i = 0; i < token.length; i += 1) {
      const code = token.charCodeAt(i);
      const isUpper = code >= 65 && code <= 90;
      const isLower = code >= 97 && code <= 122;
      const isDigit = code >= 48 && code <= 57;
      if (isUpper || isLower) {
        if (prevLower && isUpper) return 'identifier';
        if (seenUnderscoreAfterLetter) return 'identifier';
        if (letterCount === 0) firstLetterUpper = isUpper;
        letterCount += 1;
        if (isUpper) upperCount += 1;
        else lowerCount += 1;
        prevLower = isLower;
        prevLetter = true;
        seenUnderscoreAfterLetter = false;
      } else if (isDigit) {
        if (seenUnderscoreAfterLetter) return 'identifier';
        hasDigit = true;
        prevLower = false;
        prevLetter = false;
        seenUnderscoreAfterLetter = false;
      } else if (code === 95) { // '_'
        seenUnderscoreAfterLetter = prevLetter;
        prevLower = false;
        prevLetter = false;
      } else {
        prevLower = false;
        prevLetter = false;
        seenUnderscoreAfterLetter = false;
      }
    }
    if (letterCount === 0) return 'other';
    if (hasDigit) return 'identifier';
    if (letterCount >= 2 && upperCount === letterCount) return 'identifier';
    if (lowerCount === letterCount) return 'lowercase';
    if (firstLetterUpper) return 'capitalized';
    return 'other';
  }

  const letters = token.replace(/[^\p{L}]/gu, '');
  if (!letters) return 'other';
  // camelCase / PascalCase with an inner capital (GitHub, macOS), snake_case,
  // letter+digit mixes (gpt5), and acronyms of two or more capitals (CPA).
  if (/\p{Ll}\p{Lu}/u.test(token) || /[\p{L}]_[\p{L}\p{N}]/u.test(token)) return 'identifier';
  if (/\p{L}/u.test(token) && /\p{N}/u.test(token)) return 'identifier';
  if (letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) {
    return 'identifier';
  }
  if (letters === letters.toLowerCase()) return 'lowercase';
  if (/^\p{Lu}/u.test(letters)) return 'capitalized';
  return 'other';
}

/** Strip a trailing English possessive so `Tauri's` counts as `Tauri`. */
function stripPossessive(token: string): string {
  const len = token.length;
  if (len >= 2 && token.charCodeAt(len - 1) === 115) {
    const prev = token.charCodeAt(len - 2);
    if (prev === 39 || prev === 0x2019) return token.slice(0, len - 2);
  }
  return token;
}

interface TermStats {
  spellings: Map<string, number>;
  transcripts: Set<number>;
  occurrences: number;
  identifier: boolean;
  midSentenceCapitalized: boolean;
  lowercaseSeen: boolean;
}

interface CandidateEntry {
  key: string;
  suggestion: VocabularySuggestion;
}

/**
 * WeakMap cache keyed by the `history` array reference: editing vocabulary or
 * dismissing a suggestion never re-scans transcripts when `history` is unchanged.
 */
const historyCandidatesCache = new WeakMap<readonly HistoryEntry[], readonly CandidateEntry[]>();

function extractCandidates(history: readonly HistoryEntry[]): readonly CandidateEntry[] {
  const cached = historyCandidatesCache.get(history);
  if (cached) return cached;

  const stats = new Map<string, TermStats>();
  for (let index = 0; index < history.length; index += 1) {
    const entry = history[index];
    if (typeof entry.text !== 'string' || !entry.text) continue;
    const text = entry.text.length > MAX_SCANNED_CHARS_PER_ENTRY
      ? entry.text.slice(0, MAX_SCANNED_CHARS_PER_ENTRY)
      : entry.text;
    let sentenceStart = true;
    let last = 0;
    TOKEN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN.exec(text)) !== null) {
      const start = match.index;
      const rawToken = match[0];
      const end = start + rawToken.length;
      if (start > last) {
        // Check whether the gap contains a newline or ends with [.!?:]\s*$
        let sawLineBreak = false;
        let lastNonWs = -1;
        for (let p = last; p < start; p += 1) {
          const ch = text.charCodeAt(p);
          if (ch === 10) {
            sawLineBreak = true;
            break;
          }
          if (ch !== 32 && ch !== 9 && ch !== 13 && ch !== 12 && ch !== 11 && ch !== 160) {
            lastNonWs = ch;
          }
        }
        if (sawLineBreak || lastNonWs === 46 || lastNonWs === 33 || lastNonWs === 63 || lastNonWs === 58) {
          sentenceStart = true;
        } else if (lastNonWs >= 128 && /[.!?:]\s*$|\n/u.test(text.slice(last, start))) {
          sentenceStart = true;
        }
      }
      last = end;
      const prevCode = start > 0 ? text.charCodeAt(start - 1) : 0;
      const nextCode = end < text.length ? text.charCodeAt(end) : 0;
      const atSentenceStart = sentenceStart;
      sentenceStart = false;
      // Emails, URLs, paths and @mentions are not vocabulary.
      if (
        prevCode === 64 || prevCode === 47 || prevCode === 92
        || nextCode === 64 || nextCode === 47 || nextCode === 92
        || (nextCode === 58 && text.charCodeAt(end + 1) === 47 && text.charCodeAt(end + 2) === 47)
      ) {
        continue;
      }
      let token = stripPossessive(rawToken);
      let trimmedEnd = token.length;
      while (trimmedEnd > 0 && token.charCodeAt(trimmedEnd - 1) === 46) trimmedEnd -= 1;
      if (trimmedEnd !== token.length) token = token.slice(0, trimmedEnd);
      if (!token || (token.length > MAX_TERM_CHARS && Array.from(token).length > MAX_TERM_CHARS)) continue;
      const shape = shapeOf(token);
      if (shape === 'other') continue;
      const key = token.toLowerCase();
      let term = stats.get(key);
      if (!term) {
        term = {
          spellings: new Map(), transcripts: new Set(), occurrences: 0,
          identifier: false, midSentenceCapitalized: false, lowercaseSeen: false,
        };
        stats.set(key, term);
      }
      if (shape === 'lowercase') { term.lowercaseSeen = true; continue; }
      if (shape === 'identifier') term.identifier = true;
      if (shape === 'capitalized' && !atSentenceStart) term.midSentenceCapitalized = true;
      term.spellings.set(token, (term.spellings.get(token) ?? 0) + 1);
      term.transcripts.add(index);
      term.occurrences += 1;
    }
  }

  const candidates: CandidateEntry[] = [];
  for (const [key, term] of stats) {
    if (term.transcripts.size < MIN_SUGGESTION_TRANSCRIPTS) continue;
    if (COMMON_CAPITALIZED.has(key)) continue;
    const qualifies = term.identifier || (term.midSentenceCapitalized && !term.lowercaseSeen);
    if (!qualifies) continue;
    let bestSpelling = '';
    let bestCount = -1;
    for (const [spelling, count] of term.spellings) {
      if (count > bestCount || (count === bestCount && spelling < bestSpelling)) {
        bestSpelling = spelling;
        bestCount = count;
      }
    }
    candidates.push({
      key,
      suggestion: { term: bestSpelling, transcripts: term.transcripts.size, occurrences: term.occurrences },
    });
  }
  candidates.sort((left, right) =>
    right.suggestion.transcripts - left.suggestion.transcripts
    || right.suggestion.occurrences - left.suggestion.occurrences
    || (left.suggestion.term < right.suggestion.term ? -1 : left.suggestion.term > right.suggestion.term ? 1 : 0));

  historyCandidatesCache.set(history, candidates);
  return candidates;
}

/**
 * Rank terms that recur across saved transcripts and are not yet vocabulary.
 *
 * A term qualifies when it has an identifier shape, or when it is capitalized
 * in the middle of a sentence and never appears in lowercase (so "Thanks"
 * after a comma does not qualify). It must recur in at least
 * {@link MIN_SUGGESTION_TRANSCRIPTS} distinct transcripts. Existing written
 * forms and spoken aliases in every scope, dismissed terms, email addresses,
 * URLs and paths are excluded. Results are deterministic: most transcripts
 * first, then most occurrences, then alphabetical.
 */
export function suggestVocabularyTerms(
  history: readonly HistoryEntry[],
  vocabulary: readonly VocabularyEntry[],
  dismissed: ReadonlySet<string> = new Set(),
  limit = MAX_VOCABULARY_SUGGESTIONS,
): VocabularySuggestion[] {
  const maxResults = Math.max(0, limit);
  if (maxResults === 0 || history.length < MIN_SUGGESTION_TRANSCRIPTS) return [];

  const candidates = extractCandidates(history);
  if (candidates.length === 0) return [];

  const known = new Set<string>();
  for (let i = 0; i < vocabulary.length; i += 1) {
    const entry = vocabulary[i];
    known.add(normalizeVocabularyValue(entry.written));
    const aliases = entry.aliases;
    for (let k = 0; k < aliases.length; k += 1) known.add(normalizeVocabularyValue(aliases[k]));
  }

  const suggestions: VocabularySuggestion[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    if (known.has(candidate.key) || dismissed.has(candidate.key)) continue;
    suggestions.push(candidate.suggestion);
    if (suggestions.length >= maxResults) break;
  }
  return suggestions;
}

export const DISMISSED_SUGGESTIONS_KEY = 'murmur.vocabularySuggestions.dismissed';
export const MAX_DISMISSED_SUGGESTIONS = 200;

/** Dismissed terms, normalized. Storage failure reads as an empty set. */
export function loadDismissedSuggestions(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED_SUGGESTIONS_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((value): value is string => typeof value === 'string')
      .slice(-MAX_DISMISSED_SUGGESTIONS));
  } catch {
    return new Set();
  }
}

/** Persist dismissals, keeping the newest {@link MAX_DISMISSED_SUGGESTIONS}. */
export function saveDismissedSuggestions(dismissed: ReadonlySet<string>): void {
  try {
    const values = [...dismissed].slice(-MAX_DISMISSED_SUGGESTIONS);
    if (values.length === 0) localStorage.removeItem(DISMISSED_SUGGESTIONS_KEY);
    else localStorage.setItem(DISMISSED_SUGGESTIONS_KEY, JSON.stringify(values));
  } catch {
    // Dismissals are a convenience; failing to store one never blocks the editor.
  }
}
