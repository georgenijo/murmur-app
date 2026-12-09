import { describe, expect, it } from 'vitest';
import contract from './keyIdContract.json';
import {
  comboLabel,
  comboRefusal,
  domHeldPrefix,
  domKeyId,
  formatCombo,
  isKeyId,
  isTriggerKeyId,
  keyLabel,
  keyRefusalMessage,
  normalizePasteLastShortcut,
  parseCombo,
  partialCaptureLabel,
  triggerKeyRefusal,
} from './keys';

function comboVerdict(id: string): string {
  const combo = parseCombo(id);
  return combo ? comboRefusal(combo) ?? 'allowed' : 'unsupported';
}

describe('key id contract shared with the native listener', () => {
  // key_ids.rs runs the same file through its own parser.
  it.each(['allowed', 'types_text', 'unsupported'] as const)('classifies %s trigger keys', (verdict) => {
    for (const id of contract.triggers[verdict]) {
      expect([id, triggerKeyRefusal(id) ?? 'allowed']).toEqual([id, verdict]);
      expect([id, isTriggerKeyId(id)]).toEqual([id, verdict === 'allowed']);
    }
  });

  it('normalizes every accepted shortcut to its canonical id', () => {
    for (const [id, canonical] of Object.entries(contract.combos.canonical)) {
      expect([id, normalizePasteLastShortcut(id)]).toEqual([id, canonical]);
      expect([id, formatCombo(parseCombo(id)!)]).toEqual([id, canonical]);
    }
  });

  it.each(['needs_modifier', 'reserved', 'unsupported'] as const)('refuses %s shortcuts', (verdict) => {
    for (const id of contract.combos[verdict]) {
      expect([id, comboVerdict(id)]).toEqual([id, verdict]);
      expect([id, normalizePasteLastShortcut(id)]).toEqual([id, null]);
    }
  });
});

describe('key labels', () => {
  it.each([
    ['fn', '🌐 Fn / Globe'],
    ['shift_l', '⇧ Left Shift'],
    ['shift_r', '⇧ Right Shift'],
    ['alt_r', '⌥ Right Option'],
    ['ctrl_r', '⌃ Right Control'],
    ['cmd_l', '⌘ Left Command'],
    ['f13', 'F13'],
    ['f24', 'F24'],
    ['left', '← Left Arrow'],
    ['code_115', '↖ Home'],
    ['code_117', '⌦ Forward Delete'],
    ['code_121', '⇟ Page Down'],
    ['code_83', 'Keypad 1'],
    ['code_200', 'Key 200'],
  ])('labels %s as %s', (id, label) => {
    expect(isKeyId(id)).toBe(true);
    expect(keyLabel(id)).toBe(label);
  });

  it('falls back to the raw id for anything outside the grammar', () => {
    expect(isKeyId('hyper')).toBe(false);
    expect(keyLabel('hyper')).toBe('hyper');
  });

  it('labels shortcuts in macOS modifier order, legacy ids included', () => {
    expect(comboLabel('ctrl+alt+shift+cmd+f5')).toBe('⌃⌥⇧⌘F5');
    expect(comboLabel('shift+cmd+v')).toBe('⇧⌘V');
    expect(comboLabel('command_option_v')).toBe('⌥⌘V');
    expect(comboLabel('alt+code_115')).toBe('⌥↖');
    expect(comboLabel('ctrl+space')).toBe('⌃Space');
  });

  it('labels a capture in progress', () => {
    expect(partialCaptureLabel('trigger', 'shift_r')).toBe('⇧ Right Shift');
    expect(partialCaptureLabel('shortcut', 'shift+cmd+')).toBe('⇧⌘');
    expect(partialCaptureLabel('shortcut', 'cmd+ctrl+')).toBe('⌃⌘');
    expect(partialCaptureLabel('shortcut', '')).toBe('');
  });

  it('explains each refusal for the kind of field', () => {
    expect(keyRefusalMessage('types_text', 'trigger')).toContain('types text');
    expect(keyRefusalMessage('needs_modifier', 'shortcut')).toContain('⌘, ⌥ or ⌃');
    expect(keyRefusalMessage('unsupported', 'trigger')).not.toBe(keyRefusalMessage('unsupported', 'shortcut'));
  });
});

describe('webview keyboard events', () => {
  it.each([
    [{ code: 'ShiftRight', key: 'Shift' }, 'shift_r'],
    [{ code: 'AltLeft', key: 'Alt' }, 'alt_l'],
    [{ code: 'MetaRight', key: 'Meta' }, 'cmd_r'],
    [{ code: 'OSLeft', key: 'Meta' }, 'cmd_l'],
    [{ code: '', key: 'Fn' }, 'fn'],
    [{ code: 'F19', key: 'F19' }, 'f19'],
    [{ code: 'KeyQ', key: 'q' }, 'q'],
    [{ code: 'Digit7', key: '7' }, '7'],
    [{ code: 'Home', key: 'Home' }, 'code_115'],
    [{ code: 'Delete', key: 'Delete' }, 'code_117'],
    [{ code: 'Numpad1', key: '1' }, 'code_83'],
    [{ code: 'NumpadEnter', key: 'Enter' }, 'code_76'],
    [{ code: 'ArrowDown', key: 'ArrowDown' }, 'down'],
    [{ code: 'Unidentified', key: 'Unidentified' }, null],
    [{ code: 'F25', key: 'F25' }, null],
    [{ code: 'constructor', key: 'x' }, null],
  ])('maps %o to %s', (event, id) => {
    expect(domKeyId(event)).toBe(id);
  });

  it('maps every recognised browser key to a valid key id', () => {
    const codes = [
      ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `Key${letter}`),
      ...'0123456789'.split('').flatMap((digit) => [`Digit${digit}`, `Numpad${digit}`]),
      ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`),
      'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight',
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter', 'Tab', 'Backspace', 'Escape', 'CapsLock',
      'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote', 'Backslash', 'Comma',
      'Period', 'Slash', 'IntlBackslash', 'IntlYen', 'IntlRo', 'Lang1', 'Lang2', 'Help', 'Insert', 'Home', 'PageUp',
      'Delete', 'End', 'PageDown', 'NumLock', 'NumpadDecimal', 'NumpadMultiply', 'NumpadAdd', 'NumpadDivide',
      'NumpadEnter', 'NumpadSubtract', 'NumpadEqual', 'NumpadComma',
    ];
    for (const code of codes) {
      const id = domKeyId({ code, key: '' });
      expect([code, id !== null && isKeyId(id)]).toEqual([code, true]);
    }
  });

  it('reports held modifiers as a shortcut prefix', () => {
    expect(domHeldPrefix({ ctrlKey: false, altKey: true, shiftKey: true, metaKey: true })).toBe('alt+shift+cmd+');
    expect(domHeldPrefix({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false })).toBe('');
  });
});
