import { describe, expect, it } from 'vitest';
import pausePartials from './__fixtures__/live-words-pause-partials.json';
import {
  WHEEL_BLUR_PER_LINE, WHEEL_COMMIT_MS, advanceWheel, newWheelCommitState, stepWheelSpring,
  stitchWheelTokens, wheelLineWidth, wheelPose, wheelTokens,
} from './liveWordsWheel';

// 10px per code point keeps the arithmetic readable.
const measure = (s: string) => Array.from(s).length * 10;
// 84px usable on a line (88 - 4 slack): "aaa bbb" is 70, adding " ccc" makes 110.
const MAX = 88;
const lay = (state: ReturnType<typeof newWheelCommitState>, text: string, now: number) =>
  advanceWheel(state, wheelTokens(text, measure, MAX), now, measure, MAX);

describe('wheelTokens', () => {
  it('splits words and collapses whitespace', () => {
    expect(wheelTokens('  aaa \n bbb   ccc ', measure, MAX)).toEqual(['aaa', 'bbb', 'ccc']);
    expect(wheelTokens('   ', measure, MAX)).toEqual([]);
  });

  it('cuts a word wider than a line, and unspaced CJK, between code points', () => {
    expect(wheelTokens(`hi ${'x'.repeat(25)}`, measure, 104)).toEqual(['hi', 'x'.repeat(10), 'x'.repeat(10), 'xxxxx']);
    const cjk = '今日は天気がとても良いので公園まで散歩に行きたい';
    const cut = wheelTokens(cjk, measure, 64);
    expect(cut.join('')).toBe(cjk);
    for (const piece of cut) expect(measure(piece)).toBeLessThanOrEqual(60);
    const emoji = '😀'.repeat(9);
    const pieces = wheelTokens(emoji, measure, 34);
    expect(pieces.join('')).toBe(emoji);
    expect(pieces.every((p) => !/[\uD800-\uDBFF]$/.test(p))).toBe(true);
  });
});

describe('advanceWheel', () => {
  it('holds a word that does not fit until it has existed for the commit time', () => {
    const state = newWheelCommitState();
    expect(lay(state, 'aaa bbb', 0).lines).toEqual([['aaa', 'bbb']]);
    const held = lay(state, 'aaa bbb ccc', 100);
    expect(held).toMatchObject({ lines: [['aaa', 'bbb']], held: 1, recheckInMs: WHEEL_COMMIT_MS });
    expect(lay(state, 'aaa bbb ccc', 100 + WHEEL_COMMIT_MS - 1).lines).toEqual([['aaa', 'bbb']]);
    const rolled = lay(state, 'aaa bbb ccc', 100 + WHEEL_COMMIT_MS);
    expect(rolled).toMatchObject({ lines: [['aaa', 'bbb'], ['ccc']], held: 0, recheckInMs: null });
  });

  it('keeps a word revised in place at its age', () => {
    const state = newWheelCommitState();
    lay(state, 'aaa bbb ccc', 0);
    // The tail is re-guessed (same index), so it rolls on its first age.
    expect(lay(state, 'aaa bbb cee', WHEEL_COMMIT_MS).lines).toEqual([['aaa', 'bbb'], ['cee']]);
  });

  it('a partial re-guess around a line break never moves the wheel backwards', () => {
    const state = newWheelCommitState();
    // The model alternately adds and drops a tail word across the edge while
    // the speaker pauses, faster than the commit time: nothing rolls.
    let now = 0;
    for (let i = 0; i < 12; i++, now += 520) {
      const view = lay(state, i % 2 ? 'aaa bbb you' : 'aaa bbb', now);
      expect(view.lines).toEqual([['aaa', 'bbb']]);
    }
    // Once committed, a re-guess that keeps a word on the new line keeps the
    // line count and the finished line.
    let count = lay(state, 'aaa bbb ccc', now).lines.length;
    now += WHEEL_COMMIT_MS;
    for (const text of ['aaa bbb ccc', 'aaa bbb cc', 'aaa bbb ccc ddd eee fff', 'aaa bbb ccc']) {
      const view = lay(state, text, now);
      expect(view.lines.length).toBeGreaterThanOrEqual(count);
      expect(view.lines[0]).toEqual(['aaa', 'bbb']);
      count = view.lines.length;
      now += 300;
    }
  });

  it('rolls back to the last line with words when the model takes the new line back', () => {
    // On silence the model can add a phrase that is not there, long enough to
    // start a line, then drop it. The front line never goes empty.
    const state = newWheelCommitState();
    lay(state, 'aaa bbb', 0);
    lay(state, 'aaa bbb ccc', 100);
    expect(lay(state, 'aaa bbb ccc', 100 + WHEEL_COMMIT_MS).lines).toEqual([['aaa', 'bbb'], ['ccc']]);
    expect(lay(state, 'aaa bbb', 1000).lines).toEqual([['aaa', 'bbb']]);
    // Back again, the word is new: it waits the commit time before it rolls.
    expect(lay(state, 'aaa bbb ccc', 1100)).toMatchObject({ lines: [['aaa', 'bbb']], held: 1 });
    expect(lay(state, 'aaa bbb ccc', 1100 + WHEEL_COMMIT_MS).lines).toEqual([['aaa', 'bbb'], ['ccc']]);
    // Every word taken back leaves one empty line, not a stack of them.
    expect(lay(state, '', 2000).lines).toEqual([[]]);
  });

  it('lets a word already on the front line run a few px past the edge', () => {
    // 'aaa bbbb' is 80 of the 84 usable. Re-guessed 7px wider (87) it is
    // past the edge but inside the 4px hysteresis, so it keeps its place; a
    // cold layout of the same words holds the wider word back.
    const wide = (s: string) => (s === 'bbbb+' ? 43 + 4 : measure(s));
    const warm = newWheelCommitState();
    advanceWheel(warm, ['aaa', 'bbbb'], 0, wide, MAX);
    expect(advanceWheel(warm, ['aaa', 'bbbb+'], 10, wide, MAX)).toMatchObject({ lines: [['aaa', 'bbbb+']], held: 0 });
    expect(advanceWheel(newWheelCommitState(), ['aaa', 'bbbb+'], 10, wide, MAX).held).toBe(1);
  });

  it('measures a line with one space between words', () => {
    expect(wheelLineWidth(['aaa', 'bb'], measure)).toBe(60);
    expect(wheelLineWidth([], measure)).toBe(0);
  });
});

describe('stitchWheelTokens', () => {
  const words = (text: string) => text.split(' ');
  const stitch = (state: ReturnType<typeof newWheelCommitState>, text: string, clipped: boolean) =>
    stitchWheelTokens(state, text ? words(text) : [], clipped).join(' ');

  it('takes an unclipped partial as the whole transcript, revisions and all', () => {
    const state = newWheelCommitState();
    expect(stitch(state, 'so I think', false)).toBe('so I think');
    expect(stitch(state, 'So, I think we', false)).toBe('So, I think we');
    expect(stitch(state, 'So I', false)).toBe('So I');
  });

  it('lays a clipped partial over the words it overlaps and keeps the ones that slid out', () => {
    const state = newWheelCommitState();
    stitch(state, 'one two three four five six', false);
    // The window moved on two words and two new ones arrived.
    expect(stitch(state, 'three four five six seven eight', true)).toBe('one two three four five six seven eight');
    // A pause: the window drains and no words arrive. Nothing is lost.
    expect(stitch(state, 'five six seven eight', true)).toBe('one two three four five six seven eight');
    expect(stitch(state, 'seven eight', true)).toBe('one two three four five six seven eight');
    expect(stitch(state, 'eight', true)).toBe('one two three four five six seven eight');
    // Speech resumes.
    expect(stitch(state, 'eight nine ten', true)).toBe('one two three four five six seven eight nine ten');
  });

  it('matches across case and punctuation, and takes the partial\'s revision of its overlap', () => {
    const state = newWheelCommitState();
    stitch(state, 'and then we can make it', false);
    expect(stitch(state, 'We can make it more. Minimal', true)).toBe('and then We can make it more. Minimal');
    // A re-guessed word inside the overlap follows the newest partial.
    expect(stitch(state, 'we can bake it more minimal', true)).toBe('and then we can bake it more minimal');
  });

  it('skips a word the cut at the window start garbled', () => {
    const state = newWheelCommitState();
    stitch(state, 'tell me about the weather today', false);
    expect(stitch(state, 'bout the weather today please', true)).toBe('tell me about the weather today please');
  });

  it('takes back a made-up tail when the partial matches enough words to vouch for it', () => {
    const state = newWheelCommitState();
    stitch(state, 'a b c d e f g h i j', false);
    // On silence the model adds a phrase, then drops it a partial later.
    expect(stitch(state, 'e f g h i j so they have really hard', true)).toBe('a b c d e f g h i j so they have really hard');
    expect(stitch(state, 'f g h i j', true)).toBe('a b c d e f g h i j');
    // A re-guessed last word goes the same way.
    expect(stitch(state, 'g h i', true)).toBe('a b c d e f g h i');
    // Two matching words do not vouch for cutting six: that partial is new.
    stitch(state, 'a b c d e f g h i j k l', false);
    expect(stitch(state, 'e f', true)).toBe('a b c d e f g h i j k l e f');
  });

  it('survives a re-decode that splits one word in two', () => {
    const state = newWheelCommitState();
    stitch(state, 'longer than the 20-second window that the preview decodes every partial', false);
    // "20-second" becomes "20 second": every later word moves one place. The
    // partial joins where most of it matches, after the split, so nothing is
    // repeated or lost.
    expect(stitch(state, 'than the 20 second window that the preview decodes every partial after', true))
      .toBe('longer than the 20-second window that the preview decodes every partial after');
  });

  it('appends new speech after a silence longer than the window, never latching onto a common word', () => {
    const state = newWheelCommitState();
    stitch(state, 'I think I nailed it', false);
    expect(stitch(state, 'I', true)).toBe('I think I nailed it I');
    expect(stitch(state, 'I want to try', true)).toBe('I think I nailed it I want to try');
  });

  it('is unchanged by the same partial twice', () => {
    const state = newWheelCommitState();
    stitch(state, 'tell me about the weather today', false);
    const once = stitch(state, 'bout the weather today please', true);
    expect(stitch(state, 'bout the weather today please', true)).toBe(once);
  });

  // A dictation replayed through the backend's trailing window: words at
  // 2.5 per second, a partial every 700ms that decodes only the last 20s, the
  // first word of a window that starts mid-word garbled by the cut, the last
  // word sometimes not yet recognised. The speaker pauses twice, once for less than
  // the window and once for longer.
  it('keeps every word and a non-empty front line through a long dictation with pauses', () => {
    const spoken = ('so the live transcription thing after a certain threshold it blanks out and it does '
      + 'this short thing and then it just does not keep it there I do not know if that is only on certain '
      + 'things but right now I am continuously talking and it continues to pick up but then if I stop talking '
      + 'and then I continue I do not really know how to recreate this but I have seen it happen a couple of '
      + 'times it seems like it is when I go quiet yes so when I stop talking for a little bit it does that '
      + 'okay I think I nailed it and now I keep going after the long pause to see what the wheel does next').split(' ');
    const WINDOW_MS = 20_000;
    const at: number[] = [];
    let t = 0;
    for (let i = 0; i < spoken.length; i++) {
      if (i === 60) t += 8_000; // a pause shorter than the window
      if (i === 110) t += 26_000; // and one longer than it
      at.push(t);
      t += 400;
    }
    const MEASURED = 200;
    const state = newWheelCommitState();
    let tick = 0;
    for (let now = 800; now <= t + 2_000; now += 700, tick++) {
      const heard = spoken.filter((_, i) => at[i] <= now);
      const inWindow = spoken.filter((_, i) => at[i] <= now && at[i] > now - WINDOW_MS);
      if (!inWindow.length) continue; // an empty decode is never sent
      const clipped = now >= WINDOW_MS;
      const window = inWindow.slice();
      // The cut lands inside the word before the window (each word takes 400ms).
      const cutWord = heard.length - inWindow.length - 1;
      const garbled = cutWord >= 0 && at[cutWord] > now - WINDOW_MS - 400 && tick % 3 === 0;
      if (garbled) window[0] = window[0].slice(-2) + 'x';
      const unsure = tick % 4 === 1 && window.length > 2;
      if (unsure) window.pop();
      const stitched = stitchWheelTokens(state, window, clipped);
      expect(stitched).toEqual(heard.slice(0, unsure ? -1 : undefined));
      const view = advanceWheel(state, stitched, now, measure, MEASURED);
      expect(view.lines[view.lines.length - 1].length).toBeGreaterThan(0);
      expect(view.lines.flat()).toEqual(stitched.slice(0, stitched.length - view.held));
    }
    // A last, settled partial: every word said, in order, once.
    const end = t + 2_000;
    expect(stitchWheelTokens(state, spoken.filter((_, i) => at[i] > end - WINDOW_MS), true)).toEqual(spoken);
  });
});

describe('stitchWheelTokens on real partials', () => {
  it('keeps the last words through a silence the model fills with invented phrases', () => {
    // Logged from the app: 20s-window partials while the speaker finishes,
    // falls silent for 12s (the model adds phrases and takes them back) and
    // starts again. The first row stands in for the words so far.
    const rows = pausePartials.partials;
    const measure = (s: string) => Array.from(s).length * 6;
    const MAX = 168;
    const state = newWheelCommitState();
    for (const [i, row] of rows.entries()) {
      const words = stitchWheelTokens(state, wheelTokens(row.text, measure, MAX), i > 0 && row.clipped);
      const view = advanceWheel(state, words, row.ms, measure, MAX);
      expect(view.lines[view.lines.length - 1].length, `front line at ${row.ms}ms`).toBeGreaterThan(0);
    }
    const said = state.words.join(' ').toLowerCase().replace(/[^a-z0-9 ]/g, '');
    const count = (phrase: string) => said.split(phrase).length - 1;
    expect(count('the interesting part comes when i stop')).toBe(1);
    expect(count('slide out of view')).toBe(1);
    expect(count('i am back after a short')).toBe(1);
  });
});

describe('wheelPose', () => {
  it('shows the front line flat and centred', () => {
    const front = wheelPose(0);
    expect(front).toMatchObject({ visible: true, opacity: 1, blur: 0 });
    expect(front.transform).toContain('rotateX(0.0000rad)');
    expect(front.transform).not.toContain('translateY');
  });

  it('rolls an outgoing line up and back, gone one line behind the front', () => {
    const half = wheelPose(-0.5);
    expect(half.transform).toContain('rotateX(0.2356rad)'); // 13.5°, half of 27°
    expect(half.opacity).toBeCloseTo(Math.pow(Math.cos(13.5 * Math.PI / 180), 5) * 0.5, 5);
    expect(half.blur).toBeCloseTo(WHEEL_BLUR_PER_LINE / 2);
    // It fades continuously from the front line's full opacity to nothing.
    expect(wheelPose(-0.001).opacity).toBeGreaterThan(0.99);
    expect(wheelPose(-0.99).opacity).toBeLessThan(0.01);
    // At rest the previous line is not drawn at all.
    expect(wheelPose(-1).visible).toBe(false);
  });

  it('fades the next line in at the front, without rolling it up from below', () => {
    expect(wheelPose(0.25)).toMatchObject({ visible: true, transform: 'none', opacity: 0.5, blur: 0 });
    expect(wheelPose(0.5).visible).toBe(false);
    expect(wheelPose(1).visible).toBe(false);
  });
});

describe('stepWheelSpring', () => {
  it('settles on the target without overshooting (critically damped)', () => {
    let pos = 0, vel = 0, max = 0;
    for (let i = 0; i < 120; i++) {
      [pos, vel] = stepWheelSpring(pos, vel, 1, 1 / 60);
      max = Math.max(max, pos);
    }
    expect(pos).toBeCloseTo(1, 3);
    expect(max).toBeLessThanOrEqual(1.0001);
  });
});
