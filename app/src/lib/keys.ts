/**
 * Key ids shared with the native listener (`app/src-tauri/src/keyboard.rs`).
 *
 * A trigger key is one id (`shift_l`, `fn`, `f13`, `code_115`). A Paste Last
 * shortcut is a combination id: `[ctrl+][alt+][shift+][cmd+]<key>`, in that
 * order. Both sides parse the same grammar; the native listener is the
 * authority when a key is recorded, and this module labels and validates what
 * reaches settings.
 */

export type KeyRefusal = 'types_text' | 'unsupported' | 'combination' | 'needs_modifier' | 'reserved';
export type KeyCaptureKind = 'trigger' | 'shortcut';

type KeyKind = 'modifier' | 'function' | 'arrow' | 'text' | 'blocked' | 'other';

interface KeyInfo {
  /** Full name, as shown in a key field. */
  label: string;
  /** Compact form, as shown inside a combination. */
  glyph: string;
  kind: KeyKind;
}

const MODIFIERS: Record<string, KeyInfo> = {
  fn: { label: '🌐 Fn / Globe', glyph: '🌐', kind: 'modifier' },
  shift_l: { label: '⇧ Left Shift', glyph: '⇧', kind: 'modifier' },
  shift_r: { label: '⇧ Right Shift', glyph: '⇧', kind: 'modifier' },
  alt_l: { label: '⌥ Left Option', glyph: '⌥', kind: 'modifier' },
  alt_r: { label: '⌥ Right Option', glyph: '⌥', kind: 'modifier' },
  ctrl_l: { label: '⌃ Left Control', glyph: '⌃', kind: 'modifier' },
  ctrl_r: { label: '⌃ Right Control', glyph: '⌃', kind: 'modifier' },
  cmd_l: { label: '⌘ Left Command', glyph: '⌘', kind: 'modifier' },
  cmd_r: { label: '⌘ Right Command', glyph: '⌘', kind: 'modifier' },
};

const OTHER_NAMED: Record<string, KeyInfo> = {
  up: { label: '↑ Up Arrow', glyph: '↑', kind: 'arrow' },
  down: { label: '↓ Down Arrow', glyph: '↓', kind: 'arrow' },
  left: { label: '← Left Arrow', glyph: '←', kind: 'arrow' },
  right: { label: '→ Right Arrow', glyph: '→', kind: 'arrow' },
  space: { label: 'Space', glyph: 'Space', kind: 'text' },
  return: { label: '↩ Return', glyph: '↩', kind: 'text' },
  tab: { label: '⇥ Tab', glyph: '⇥', kind: 'text' },
  backspace: { label: '⌫ Delete', glyph: '⌫', kind: 'text' },
  escape: { label: 'Esc', glyph: 'Esc', kind: 'blocked' },
  caps_lock: { label: '⇪ Caps Lock', glyph: '⇪', kind: 'blocked' },
  backquote: { label: '`', glyph: '`', kind: 'text' },
  minus: { label: '-', glyph: '-', kind: 'text' },
  equal: { label: '=', glyph: '=', kind: 'text' },
  bracket_l: { label: '[', glyph: '[', kind: 'text' },
  bracket_r: { label: ']', glyph: ']', kind: 'text' },
  semicolon: { label: ';', glyph: ';', kind: 'text' },
  quote: { label: "'", glyph: "'", kind: 'text' },
  backslash: { label: '\\', glyph: '\\', kind: 'text' },
  comma: { label: ',', glyph: ',', kind: 'text' },
  period: { label: '.', glyph: '.', kind: 'text' },
  slash: { label: '/', glyph: '/', kind: 'text' },
};

/** macOS virtual key codes that rdev reports as `Unknown(code)` and that type text. */
const TEXT_CODES: ReadonlySet<number> = new Set([
  10, 65, 67, 69, 75, 76, 78, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95,
]);

/** The Globe key's system companion event. Never a key of its own. */
const GLOBE_COMPANION_CODE = 179;

const KEYPAD_DIGIT_CODES: Record<number, string> = {
  82: '0', 83: '1', 84: '2', 85: '3', 86: '4', 87: '5', 88: '6', 89: '7', 91: '8', 92: '9',
};

const RAW_CODE_LABELS: Record<number, [label: string, glyph: string]> = {
  10: ['§', '§'],
  65: ['Keypad .', 'Keypad .'],
  67: ['Keypad *', 'Keypad *'],
  69: ['Keypad +', 'Keypad +'],
  71: ['⌧ Clear', '⌧'],
  75: ['Keypad /', 'Keypad /'],
  76: ['⌤ Keypad Enter', '⌤'],
  78: ['Keypad -', 'Keypad -'],
  81: ['Keypad =', 'Keypad ='],
  93: ['¥', '¥'],
  94: ['_', '_'],
  95: ['Keypad ,', 'Keypad ,'],
  102: ['英数', '英数'],
  104: ['かな', 'かな'],
  114: ['Help', 'Help'],
  115: ['↖ Home', '↖'],
  116: ['⇞ Page Up', '⇞'],
  117: ['⌦ Forward Delete', '⌦'],
  119: ['↘ End', '↘'],
  121: ['⇟ Page Down', '⇟'],
};

function rawCode(id: string): number | null {
  const match = /^code_(0|[1-9]\d{0,2})$/.exec(id);
  if (!match) return null;
  const code = Number(match[1]);
  return code <= 255 && code !== GLOBE_COMPANION_CODE ? code : null;
}

function keyInfo(id: string): KeyInfo | null {
  if (Object.prototype.hasOwnProperty.call(MODIFIERS, id)) return MODIFIERS[id];
  if (Object.prototype.hasOwnProperty.call(OTHER_NAMED, id)) return OTHER_NAMED[id];
  if (/^[a-z]$/.test(id) || /^[0-9]$/.test(id)) {
    const upper = id.toUpperCase();
    return { label: upper, glyph: upper, kind: 'text' };
  }
  const fn = /^f([1-9]|1\d|2[0-4])$/.exec(id);
  if (fn) return { label: `F${fn[1]}`, glyph: `F${fn[1]}`, kind: 'function' };
  const code = rawCode(id);
  if (code === null) return null;
  const keypadDigit = KEYPAD_DIGIT_CODES[code];
  const [label, glyph] = keypadDigit !== undefined
    ? [`Keypad ${keypadDigit}`, `Keypad ${keypadDigit}`]
    : RAW_CODE_LABELS[code] ?? [`Key ${code}`, `Key ${code}`];
  return { label, glyph, kind: TEXT_CODES.has(code) ? 'text' : 'other' };
}

export function isKeyId(value: unknown): value is string {
  return typeof value === 'string' && keyInfo(value) !== null;
}

export function isModifierKeyId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(MODIFIERS, id);
}

export function isFunctionKeyId(id: string): boolean {
  return keyInfo(id)?.kind === 'function';
}

/** Why a key can't start dictation, or null when it can. */
export function triggerKeyRefusal(id: string): KeyRefusal | null {
  const info = keyInfo(id);
  if (!info) return 'unsupported';
  if (info.kind === 'text') return 'types_text';
  if (info.kind === 'blocked') return 'unsupported';
  return null;
}

export function isTriggerKeyId(value: unknown): value is string {
  return typeof value === 'string' && triggerKeyRefusal(value) === null;
}

export function keyLabel(id: string): string {
  return keyInfo(id)?.label ?? id;
}

// -- Combinations (Paste Last) --

export interface KeyCombo {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  cmd: boolean;
  key: string;
}

const COMBO_MODIFIERS = ['ctrl', 'alt', 'shift', 'cmd'] as const;

/** Paste Last ids from before any key could be recorded. */
const LEGACY_COMBOS: Record<string, string> = {
  command_shift_v: 'shift+cmd+v',
  command_option_v: 'alt+cmd+v',
  command_control_v: 'ctrl+cmd+v',
};

const RESERVED_COMMAND_KEYS: ReadonlySet<string> = new Set([
  'a', 'c', 'v', 'x', 'z', 'q', 'w', 'h', 'm', 'tab', 'space', 'comma', 'k', 'f', 'l',
]);

export function parseCombo(value: string): KeyCombo | null {
  const id = LEGACY_COMBOS[value] ?? value;
  const parts = id.split('+');
  const key = parts.pop();
  if (!key) return null;
  const combo: KeyCombo = { ctrl: false, alt: false, shift: false, cmd: false, key };
  let order = 0;
  for (const part of parts) {
    const index = COMBO_MODIFIERS.indexOf(part as (typeof COMBO_MODIFIERS)[number]);
    if (index < order) return null; // unknown, repeated, or out of order
    combo[COMBO_MODIFIERS[index]] = true;
    order = index + 1;
  }
  const info = keyInfo(key);
  if (!info || info.kind === 'modifier' || info.kind === 'blocked') return null;
  return combo;
}

export function formatCombo(combo: KeyCombo): string {
  return [...COMBO_MODIFIERS.filter((modifier) => combo[modifier]), combo.key].join('+');
}

/** Why a combination can't be the Paste Last shortcut, or null when it can. */
export function comboRefusal(combo: KeyCombo): KeyRefusal | null {
  if (!combo.ctrl && !combo.alt && !combo.cmd) return 'needs_modifier';
  if (combo.cmd && !combo.ctrl && !combo.alt && !combo.shift && RESERVED_COMMAND_KEYS.has(combo.key)) {
    return 'reserved';
  }
  return null;
}

/** The canonical id of a usable Paste Last shortcut, or null. Accepts legacy ids. */
export function normalizePasteLastShortcut(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const combo = parseCombo(value);
  if (!combo || comboRefusal(combo) !== null) return null;
  return formatCombo(combo);
}

export function comboLabel(id: string): string {
  const combo = parseCombo(id);
  if (!combo) return id;
  return (combo.ctrl ? '⌃' : '')
    + (combo.alt ? '⌥' : '')
    + (combo.shift ? '⇧' : '')
    + (combo.cmd ? '⌘' : '')
    + (keyInfo(combo.key)?.glyph ?? combo.key);
}

/** Label for a capture in progress: a held modifier, or held shortcut classes. */
export function partialCaptureLabel(kind: KeyCaptureKind, partial: string): string {
  if (!partial) return '';
  if (kind === 'trigger') return keyLabel(partial);
  const held = partial.split('+');
  return (held.includes('ctrl') ? '⌃' : '')
    + (held.includes('alt') ? '⌥' : '')
    + (held.includes('shift') ? '⇧' : '')
    + (held.includes('cmd') ? '⌘' : '');
}

export function keyRefusalMessage(reason: KeyRefusal, kind: KeyCaptureKind): string {
  switch (reason) {
    case 'types_text':
      return 'That key types text, so it would keep typing while you dictate. Try a modifier such as ⇧ or ⌥, 🌐, or an F-key.';
    case 'combination':
      return 'Press one key on its own. A recording trigger can’t be a combination.';
    case 'needs_modifier':
      return 'Include ⌘, ⌥ or ⌃ so the shortcut can’t fire while you type.';
    case 'reserved':
      return 'macOS or Murmur already uses that shortcut. Choose another.';
    case 'unsupported':
      return kind === 'trigger'
        ? 'Murmur can’t use that key as a trigger. Try a modifier, 🌐, or an F-key.'
        : 'Murmur can’t use that key in a shortcut. Choose another.';
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

// -- Browser keyboard events --
//
// The native listener records keys in the app. The webview fallback (no
// Accessibility permission yet, browser fixtures, tests) maps
// `KeyboardEvent.code` onto the same ids. It cannot see 🌐.

const DOM_CODES: Record<string, string> = {
  ShiftLeft: 'shift_l', ShiftRight: 'shift_r',
  AltLeft: 'alt_l', AltRight: 'alt_r',
  ControlLeft: 'ctrl_l', ControlRight: 'ctrl_r',
  MetaLeft: 'cmd_l', MetaRight: 'cmd_r',
  OSLeft: 'cmd_l', OSRight: 'cmd_r',
  Fn: 'fn',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Space: 'space', Enter: 'return', Tab: 'tab', Backspace: 'backspace',
  Escape: 'escape', CapsLock: 'caps_lock',
  Backquote: 'backquote', Minus: 'minus', Equal: 'equal',
  BracketLeft: 'bracket_l', BracketRight: 'bracket_r', Semicolon: 'semicolon',
  Quote: 'quote', Backslash: 'backslash', Comma: 'comma', Period: 'period', Slash: 'slash',
  IntlBackslash: 'code_10', IntlYen: 'code_93', IntlRo: 'code_94',
  Lang2: 'code_102', Lang1: 'code_104',
  Help: 'code_114', Insert: 'code_114', Home: 'code_115', PageUp: 'code_116',
  Delete: 'code_117', End: 'code_119', PageDown: 'code_121', NumLock: 'code_71',
  NumpadDecimal: 'code_65', NumpadMultiply: 'code_67', NumpadAdd: 'code_69',
  NumpadDivide: 'code_75', NumpadEnter: 'code_76', NumpadSubtract: 'code_78',
  NumpadEqual: 'code_81', NumpadComma: 'code_95',
  Numpad0: 'code_82', Numpad1: 'code_83', Numpad2: 'code_84', Numpad3: 'code_85',
  Numpad4: 'code_86', Numpad5: 'code_87', Numpad6: 'code_88', Numpad7: 'code_89',
  Numpad8: 'code_91', Numpad9: 'code_92',
};

export function domKeyId(event: Pick<KeyboardEvent, 'code' | 'key'>): string | null {
  if (event.key === 'Fn' && !event.code) return 'fn';
  if (Object.prototype.hasOwnProperty.call(DOM_CODES, event.code)) return DOM_CODES[event.code];
  const letter = /^Key([A-Z])$/.exec(event.code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(event.code);
  if (digit) return digit[1];
  const fn = /^F([1-9]|1\d|2[0-4])$/.exec(event.code);
  if (fn) return `f${fn[1]}`;
  return null;
}

/** Modifier classes a browser event reports as held, as a shortcut prefix. */
export function domHeldPrefix(event: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string {
  return [
    event.ctrlKey && 'ctrl',
    event.altKey && 'alt',
    event.shiftKey && 'shift',
    event.metaKey && 'cmd',
  ].filter(Boolean).map((part) => `${part}+`).join('');
}
