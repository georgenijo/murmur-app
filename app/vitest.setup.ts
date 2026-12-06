// jsdom under vitest 4 does not expose a spec-complete `localStorage`
// (notably `clear()` is missing), so tests that persist via localStorage fail
// with "localStorage.clear is not a function". Provide a small in-memory Storage
// so localStorage-backed code (settings, updater check-interval) is deterministic.
class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

if (typeof HTMLElement !== 'undefined') {
  // jsdom does not implement layout scrolling. Keep browser-only scroll calls
  // deterministic so animation-frame callbacks cannot fail after a test ends.
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    value: () => {},
    configurable: true,
  });

  // jsdom does not implement the Pointer Capture API. Several components rely
  // on it unguarded (Sona's hold-to-delete control calls
  // setPointerCapture/releasePointerCapture on pointerdown/pointerup/
  // pointercancel so a small drift off the row doesn't fire pointerleave and
  // cancel the hold, and animated-switch calls setPointerCapture on
  // pointerdown), so stub all three methods once here as a no-op rather than
  // patching them per test file.
  if (!('setPointerCapture' in HTMLElement.prototype)) {
    Object.assign(HTMLElement.prototype, {
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
      hasPointerCapture: () => false,
    });
  }

  // jsdom 28's getComputedStyle recursively re-resolves inherited styles and
  // cssstyle border shorthands up the ancestor chain on every call, which
  // dominates runtime whenever @base-ui/@floating-ui opens a menu or popover.
  // When no stylesheets are loaded in jsdom, resolve directly from inline
  // styles + CSS initial values and fall back to jsdom's full cascade whenever
  // any stylesheet exists or a pseudo-element is requested.
  const nativeGetComputedStyle = window.getComputedStyle.bind(window);
  const INHERITED_PROPS = new Set(['visibility', 'direction', 'pointer-events', 'color', 'font-size', 'line-height']);
  const INITIAL_VALUES: Record<string, string> = {
    display: 'block',
    visibility: 'visible',
    position: 'static',
    overflow: 'visible',
    'overflow-x': 'visible',
    'overflow-y': 'visible',
    direction: 'ltr',
    'pointer-events': 'auto',
    transform: 'none',
    translate: 'none',
    scale: 'none',
    rotate: 'none',
    perspective: 'none',
    filter: 'none',
    'backdrop-filter': 'none',
    contain: 'none',
    'will-change': 'auto',
    'container-type': 'normal',
    opacity: '1',
    zoom: '1',
    'z-index': 'auto',
    'box-sizing': 'content-box',
    'border-top-width': '0px',
    'border-right-width': '0px',
    'border-bottom-width': '0px',
    'border-left-width': '0px',
    'margin-top': '0px',
    'margin-right': '0px',
    'margin-bottom': '0px',
    'margin-left': '0px',
    'padding-top': '0px',
    'padding-right': '0px',
    'padding-bottom': '0px',
    'padding-left': '0px',
  };
  const camelToKebab = (prop: string) =>
    prop.startsWith('--') ? prop : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const readInline = (el: Element, kebab: string): string => {
    const style = (el as HTMLElement).style;
    const direct = style?.getPropertyValue(kebab);
    if (direct) return direct;
    if (kebab === 'display' && (el as HTMLElement).hidden) return 'none';
    if (kebab.startsWith('--') || INHERITED_PROPS.has(kebab)) {
      let parent = el.parentElement;
      while (parent) {
        const inherited = parent.style?.getPropertyValue(kebab);
        if (inherited) return inherited;
        parent = parent.parentElement;
      }
    }
    return INITIAL_VALUES[kebab] ?? '';
  };
  const fastGetComputedStyle = (el: Element, pseudoElt?: string | null): CSSStyleDeclaration => {
    if (pseudoElt || !el?.ownerDocument || el.ownerDocument.styleSheets.length > 0) {
      return nativeGetComputedStyle(el, pseudoElt);
    }
    const target = {
      getPropertyValue(name: string) {
        return readInline(el, name);
      },
    };
    return new Proxy(target, {
      get(obj, prop) {
        if (prop in obj) return Reflect.get(obj, prop);
        if (typeof prop !== 'string') return undefined;
        const kebab = prop === 'cssFloat' ? 'float' : camelToKebab(prop);
        return readInline(el, kebab);
      },
    }) as unknown as CSSStyleDeclaration;
  };
  window.getComputedStyle = fastGetComputedStyle;
  globalThis.getComputedStyle = fastGetComputedStyle;
}
