import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { shouldCloseSettingsOnEscape, useSettingsEscape } from './useSettingsEscape';

function Probe({ enabled, onClose }: { enabled: boolean; onClose: () => void }) {
  useSettingsEscape(enabled, onClose);
  return (
    <div>
      <button type="button" id="plain">Plain</button>
      <input id="text" type="text" />
      <input id="search" type="search" />
    </div>
  );
}

describe('Escape closes Settings', () => {
  let container: HTMLDivElement;
  let root: Root;
  let onClose: Mock<() => void>;

  const render = (enabled = true) => act(async () => root.render(<Probe enabled={enabled} onClose={onClose} />));
  const press = (target: Element | Document = document.body, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
    (target as EventTarget).dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    onClose = vi.fn();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.querySelectorAll('[data-layer]').forEach((node) => node.remove());
  });

  const layer = (html: string) => {
    const node = document.createElement('div');
    node.dataset.layer = 'true';
    node.innerHTML = html;
    document.body.appendChild(node);
  };

  it('closes from the page and from a focused button', async () => {
    await render();
    press();
    press(container.querySelector('#plain')!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('does nothing while Settings is closed', async () => {
    await render(false);
    press();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ['a dialog', '<div role="dialog"></div>'],
    ['an alert dialog', '<div role="alertdialog"></div>'],
    ['an open menu', '<div role="menu"></div>'],
    ['an open dropdown list', '<ul role="listbox"></ul>'],
    ['an expanded dropdown trigger', '<button role="combobox" aria-haspopup="listbox" aria-expanded="true"></button>'],
    ['a popover trigger', '<button data-popup-open></button>'],
  ])('leaves Escape to %s', async (_name, html) => {
    await render();
    layer(html);
    press();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still closes when a dropdown trigger is collapsed, and ignores modified or composing keys', async () => {
    await render();
    layer('<button role="combobox" aria-haspopup="listbox" aria-expanded="false"></button>');
    press();
    expect(onClose).toHaveBeenCalledTimes(1);
    press(document.body, { metaKey: true });
    press(document.body, { shiftKey: true });
    expect(onClose).toHaveBeenCalledTimes(1);
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true });
    expect(shouldCloseSettingsOnEscape(event)).toBe(false);
  });

  it('keeps Escape for text being edited, except in an empty Settings search', async () => {
    await render();
    const text = container.querySelector<HTMLInputElement>('#text')!;
    const search = container.querySelector<HTMLInputElement>('#search')!;
    press(text);
    expect(onClose).not.toHaveBeenCalled();
    search.value = 'overlay';
    press(search);
    expect(onClose).not.toHaveBeenCalled();
    search.value = '';
    press(search);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close when something already handled the key', async () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    event.preventDefault();
    expect(shouldCloseSettingsOnEscape(event)).toBe(false);
  });
});
