// The floating pill's Live Words wheel: words wrap into lines, the line being
// spoken sits in front and each finished line rolls up and back out of the
// top of the slim 34pt pill, like a picker wheel turning; the next line fades
// in where it left. Curvature 27°, older line blur 1.1px and the "medium"
// roll speed are the approved settings. The pill's width hugs the front line
// (see overlayPillFit.ts).

/** Height of one line of words (px). The cylinder's radius follows from it. */
export const WHEEL_LINE_H = 16;
/** Rotation between neighbouring lines on the cylinder. */
export const WHEEL_STEP_DEG = 27;
/** Blur added per line of distance from the front line (px). */
export const WHEEL_BLUR_PER_LINE = 1.1;
/** Spring stiffness of the roll (1/s²), critically damped. */
export const WHEEL_SPRING_K = 90;
/** Lines kept in the DOM: the front line, the one rolling away and a spare
 * for fast speech. */
export const WHEEL_RENDERED_LINES = 3;
/** An outgoing line is fully gone one line behind the front: at rest only the
 * front line is drawn, and the previous one shows only while it rolls away. */
const WHEEL_OUTGOING_RANGE = 1;
/** A new line does not roll in from below (two lines would crowd the 34pt
 * pill): it waits in the front position and fades in once the outgoing line
 * is half way out of the top. */
const WHEEL_INCOMING_RANGE = 0.5;
/** A word that would start a new line only does so once it has existed this
 * long. While paused the model keeps re-guessing its last word; a guess that
 * crosses the line edge and is dropped again never rolls the wheel. */
export const WHEEL_COMMIT_MS = 700;
/** A word already shown on the front line keeps its place until it is this
 * far past the edge (px), so a re-guess a pixel wider does not flip it. */
export const WHEEL_EDGE_HYSTERESIS = 4;
/** Slack kept at the right edge of a line (px), so a held word's hysteresis
 * never takes the text past the line's width. */
const LINE_SLACK = WHEEL_EDGE_HYSTERESIS;

/** The words of one line, in order. */
export type WheelLine = string[];

/** The partial transcript as wheel tokens: its words, with any word wider
 * than a whole line (one very long word, unspaced CJK text) cut between code
 * points, never inside a surrogate pair. Cutting is prefix-stable: a word
 * that grows keeps its earlier pieces. */
export function wheelTokens(text: string, measure: (s: string) => number, maxWidth: number): string[] {
  const max = Math.max(1, maxWidth - LINE_SLACK);
  const tokens: string[] = [];
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    if (!word) continue;
    if (measure(word) <= max) { tokens.push(word); continue; }
    let piece = '';
    for (const point of Array.from(word)) {
      if (piece && measure(piece + point) > max) { tokens.push(piece); piece = ''; }
      piece += point;
    }
    if (piece) tokens.push(piece);
  }
  return tokens;
}

/** What the wheel has committed for one dictation. Kept across partials. */
export interface WheelCommitState {
  /** Every word of the dictation so far, stitched from the partials (see
   * `stitchWheelTokens`). Line ends and ages index into it. */
  words: string[];
  /** End token index (exclusive) of each finished line. Only ever grows. */
  done: number[];
  /** When each token index first appeared (ms). A word revised in place keeps
   * its age. */
  born: number[];
  /** Tokens the front line showed last time, for the edge hysteresis. */
  frontCount: number;
}

export function newWheelCommitState(): WheelCommitState {
  return { words: [], done: [], born: [], frontCount: 0 };
}

/** Most trailing words a clipped partial may take back when it is laid over
 * the words already there. On silence the model adds words that are not there
 * (a whole made-up phrase) and drops them again a partial later. */
const STITCH_MAX_DROP = 48;
/** A clipped partial joins the words already there where at least this share
 * of its overlap matches them word for word; below it, it is new speech. Well
 * under half: a re-decode that splits or joins one word ("20-second", "20
 * second") moves every later word to the next offset, halving the matches. */
const STITCH_MIN_MATCH = 0.3;

/** A word compared without case or punctuation: the model re-punctuates and
 * re-capitalises the words at the edges of its window. */
function stitchKey(word: string): string {
  // Fast ASCII path avoids Unicode regex overhead on typical English tokens.
  let out = '';
  let changed = false;
  for (let i = 0; i < word.length; i += 1) {
    const code = word.charCodeAt(i);
    if (code >= 128) {
      return word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || word;
    }
    if (code >= 65 && code <= 90) {
      if (!changed) { out = word.slice(0, i); changed = true; }
      out += String.fromCharCode(code + 32);
    } else if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) {
      if (changed) out += word[i];
    } else {
      if (!changed) { out = word.slice(0, i); changed = true; }
    }
  }
  return (changed ? out : word) || word;
}

/** The dictation's words after one more partial, kept in `state.words`.
 *
 * A partial decodes only the trailing window of the recording (20s for Core
 * ML, 6s for Whisper). Until the recording outgrows it the partial is the
 * whole transcript, so it replaces the words. Once it is `clipped` its first
 * words have slid out of view: read as the whole transcript, it would shift
 * every word, and a pause, which lets the window drain without new words,
 * would leave the front line past its end and blank the wheel. A clipped
 * partial is therefore laid over the words already there, at the offset where
 * it matches them best, keeping the earlier words (including any the cut at
 * the window's start garbled). A partial that matches nowhere is new speech
 * after a long pause, and is appended. */
export function stitchWheelTokens(state: WheelCommitState, tokens: string[], clipped: boolean): string[] {
  if (!clipped || !state.words.length) {
    state.words = tokens.slice();
    return state.words;
  }
  if (!tokens.length) return state.words;
  const words = state.words;
  const keys = tokens.map(stitchKey);
  // The partial ends with the newest audio, so it ends no earlier than the
  // words do, except for words the model takes back: only offsets that drop
  // at most STITCH_MAX_DROP trailing words are tried.
  const from = Math.max(0, words.length - tokens.length - STITCH_MAX_DROP);
  const wordKeys: string[] = new Array(words.length - from);
  for (let i = from; i < words.length; i += 1) {
    wordKeys[i - from] = stitchKey(words[i]);
  }
  let best: { matched: number; at: number; skip: number } | null = null;
  // Each offset lays the partial's first word on words[offset]; the best one
  // matches the most words, and the latest wins a tie (the window only moves
  // forward).
  for (let offset = from; offset < words.length; offset++) {
    const overlap = Math.min(tokens.length, words.length - offset);
    const base = offset - from;
    let matched = 0;
    let first = -1;
    for (let j = 0; j < overlap; j++) {
      if (wordKeys[base + j] !== keys[j]) continue;
      matched++;
      if (first < 0) first = j;
    }
    // Laid short of the end, the partial takes back the words after it: that
    // takes two matching words plus one per two words taken back, so a short
    // partial of new speech never latches onto a common word nearby and cuts
    // the line, while a re-decode can drop a made-up tail.
    const dropped = Math.max(0, words.length - offset - tokens.length);
    const need = dropped ? 2 + Math.ceil(dropped / 2) : Math.min(2, overlap);
    if (!matched || matched < need || matched < overlap * STITCH_MIN_MATCH) continue;
    if (!best || matched >= best.matched) best = { matched, at: offset + first, skip: first };
  }
  state.words = best
    ? words.slice(0, best.at).concat(tokens.slice(best.skip))
    : words.concat(tokens);
  return state.words;
}

export interface WheelView {
  /** Finished lines, then the front line. Never fewer lines than before. */
  lines: WheelLine[];
  /** Words held back from the front line until they are old enough to start
   * a new line (they do not fit yet). */
  held: number;
  /** Milliseconds until a held word may start a new line, or null. */
  recheckInMs: number | null;
}

/** Lay the tokens out on the wheel. Finished lines are committed and never
 * roll back while their words last. A word that does not fit on the front line
 * is held back, and only starts a new line once it has existed for
 * WHEEL_COMMIT_MS, so a pause spent re-guessing the last word never moves the
 * wheel backwards. Only words the model takes back for good past a line end
 * roll it back, to the last line that still has words. */
export function advanceWheel(
  state: WheelCommitState,
  tokens: string[],
  now: number,
  measure: (s: string) => number,
  maxWidth: number,
): WheelView {
  state.born.length = Math.min(state.born.length, tokens.length);
  for (let i = state.born.length; i < tokens.length; i++) state.born[i] = now;
  // On silence the model can add a phrase that is not there, long enough for
  // it to start a line, then take it back. A line end at or past the end of
  // the words would leave the front line empty and the pill bare, so the
  // wheel rolls back to the last line that still has words. A word taken back
  // is new again when it returns, so it waits WHEEL_COMMIT_MS to roll again.
  while (state.done.length && state.done[state.done.length - 1] >= tokens.length) state.done.pop();
  const max = Math.max(1, maxWidth - LINE_SLACK);
  const space = measure(' ');
  for (;;) {
    const start = state.done.length ? state.done[state.done.length - 1] : 0;
    let width = 0;
    let k = 0;
    for (let i = start; i < tokens.length; i++) {
      const w = measure(tokens[i]);
      const edge = k < state.frontCount ? max + WHEEL_EDGE_HYSTERESIS : max;
      if (k > 0 && width + space + w > edge) break;
      width += (k > 0 ? space : 0) + w;
      k++;
    }
    const firstHeld = start + k;
    if (firstHeld < tokens.length && k > 0 && now - state.born[firstHeld] >= WHEEL_COMMIT_MS) {
      state.done.push(firstHeld);
      state.frontCount = 0;
      continue;
    }
    state.frontCount = k;
    const lines: WheelLine[] = [];
    let from = 0;
    for (const end of state.done) { lines.push(tokens.slice(from, end)); from = end; }
    lines.push(tokens.slice(start, firstHeld));
    const held = Math.max(0, tokens.length - firstHeld);
    return {
      lines,
      held,
      recheckInMs: held ? Math.max(0, WHEEL_COMMIT_MS - (now - state.born[firstHeld])) : null,
    };
  }
}

/** The width (px) of one line as the wheel renders it: words with one space
 * between them. */
export function wheelLineWidth(line: WheelLine, measure: (s: string) => number): number {
  if (!line.length) return 0;
  return line.reduce((sum, word) => sum + measure(word), 0) + measure(' ') * (line.length - 1);
}

/** The pose of the line `offset` lines from the wheel's position (negative:
 * older, rolling up and back; positive: the next line, waiting in front). */
export interface WheelPose { visible: boolean; transform: string; opacity: number; blur: number }

export function wheelPose(offset: number): WheelPose {
  const distance = Math.abs(offset);
  if (offset > 0) {
    if (distance >= WHEEL_INCOMING_RANGE) return { visible: false, transform: 'none', opacity: 0, blur: 0 };
    return { visible: true, transform: 'none', opacity: 1 - distance / WHEEL_INCOMING_RANGE, blur: 0 };
  }
  if (distance >= WHEEL_OUTGOING_RANGE) return { visible: false, transform: 'none', opacity: 0, blur: 0 };
  const step = WHEEL_STEP_DEG * Math.PI / 180;
  const radius = WHEEL_LINE_H / step;
  const angle = -offset * step;
  // The outgoing line dims with its angle and fades linearly to nothing one
  // line back, so it is only glimpsed while it rolls away.
  return {
    visible: true,
    transform: `translateZ(${-radius.toFixed(3)}px) rotateX(${angle.toFixed(4)}rad) translateZ(${radius.toFixed(3)}px)`,
    opacity: Math.pow(Math.cos(angle), 5) * (1 - distance / WHEEL_OUTGOING_RANGE),
    blur: distance * WHEEL_BLUR_PER_LINE,
  };
}

/** One step of the critically damped spring toward `target`. */
export function stepWheelSpring(pos: number, vel: number, target: number, dt: number): [number, number] {
  const k = WHEEL_SPRING_K;
  const nextVel = vel + (k * (target - pos) - 2 * Math.sqrt(k) * vel) * dt;
  return [pos + nextVel * dt, nextVel];
}
