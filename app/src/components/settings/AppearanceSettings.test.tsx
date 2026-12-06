import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AppearanceController,
  ThemeImportPreview,
  ThemeLibraryEntryV1,
} from "../../lib/appearance";
import { OPENCODE_THEME, resolveTheme } from "../../lib/appearance";
import { AppearanceSettings } from "./AppearanceSettings";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  controller: null as AppearanceController | null,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: mocks.open,
  save: mocks.save,
}));
vi.mock("../../lib/hooks/useAppearance", () => ({
  useAppearance: () => {
    if (!mocks.controller)
      throw new Error("Missing appearance test controller");
    return mocks.controller;
  },
}));

const tokens = {
  background: "#f7fafc",
  surface: "#f7fafc",
  "surface-container-low": "#eff4f8",
  "surface-container": "#e9eff3",
  "surface-container-high": "#e2e9ee",
  "surface-container-lowest": "#ffffff",
  "surface-container-highest": "#dbe4e9",
  primary: "#036785",
  "primary-dim": "#005a75",
  "on-primary": "#f3faff",
  "on-surface": "#2b3438",
  "on-surface-variant": "#586065",
  "outline-variant": "#abb3b9",
  error: "#a83836",
  success: "#247a52",
  warning: "#8b5d00",
} as const;

function controller(): AppearanceController {
  const sonicTheme = { version: 1 as const, presetId: "sonic" as const };
  return {
    document: {
      version: 1,
      revision: 1,
      mode: "system",
      theme: { version: 1, presetId: "sonic" },
      cache: {
        version: 1,
        light: resolveTheme(sonicTheme, "light").tokens,
        dark: resolveTheme(sonicTheme, "dark").tokens,
      },
    },
    resolvedAppearance: "light",
    adjustments: [],
    busy: false,
    error: null,
    setMode: vi.fn(async () => {}),
    updateTheme: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
    previewImport: vi.fn(),
    importFromPath: vi.fn(),
    commitImport: vi.fn(async () => {}),
    exportText: vi.fn(() => "{}"),
    exportToPath: vi.fn(async () => {}),
    library: {
      document: { version: 1, revision: 0, themes: [] },
      error: null,
      saveCurrent: vi.fn(),
      savePreview: vi.fn(),
      install: vi.fn(async () => {}),
      replaceCollection: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      previewSelection: vi.fn(),
      exportEntryToPath: vi.fn(async () => {}),
      clearError: vi.fn(),
    },
    clearError: vi.fn(),
  };
}

describe("AppearanceSettings", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    mocks.controller = controller();
    mocks.open.mockReset();
    mocks.save.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<AppearanceSettings />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("exposes accessible mode cards and resets to Sonic", async () => {
    const radios = Array.from(
      container.querySelectorAll('[role="radio"]'),
    ) as HTMLButtonElement[];
    expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Follow the system appearance",
      "Use light mode",
      "Use dark mode",
    ]);
    expect(radios[0].getAttribute("aria-checked")).toBe("true");
    expect(radios[0].textContent).toBe("System");
    expect(container.textContent).not.toContain("Active");
    expect(container.querySelector('[aria-labelledby="active-theme-heading"]')).toBeNull();

    await act(async () => radios[2].click());
    expect(mocks.controller!.setMode).toHaveBeenCalledWith("dark");

    await act(async () => {
      radios[0].focus();
      radios[0].dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(mocks.controller!.setMode).toHaveBeenCalledWith("light");
    expect(document.activeElement).toBe(radios[1]);

    const createTheme = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Create theme"),
    )!;
    await act(async () => createTheme.click());
    const reset = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Reset to Sonic",
    )!;
    await act(async () => reset.click());
    expect(mocks.controller!.reset).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("Create theme");
    expect(container.textContent).not.toContain("Save current");
    expect(container.textContent).not.toContain("Choose dark style");
  });

  it.each(['Create theme', 'Create theme from Sonic'])('restores the actual %s pointer opener after Done', async (name) => {
    (container.querySelector('[role="radio"]') as HTMLElement).focus();
    const opener = Array.from(container.querySelectorAll('button')).find(button =>
      name === 'Create theme' ? button.textContent?.includes('Create theme') : button.getAttribute('aria-label') === name)!;
    await act(async () => opener.click());
    const done = Array.from(container.querySelectorAll('[role="dialog"] button')).find(button => button.textContent === 'Done') as HTMLButtonElement;
    await act(async () => done.click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it.each(['Done', 'Escape', 'Close'])('restores Create theme after Reset removes the Custom opener (%s)', async (close) => {
    mocks.controller!.document.theme = { version: 1, presetId: 'custom', accent: '#123456' };
    await act(async () => root.render(<AppearanceSettings />));
    const opener = container.querySelector<HTMLButtonElement>('[aria-label="Edit Custom"]')!;
    expect(opener).not.toBeNull();
    await act(async () => opener.click());
    mocks.controller!.reset = vi.fn(async () => {
      mocks.controller!.document.theme = { version: 1, presetId: 'sonic' };
      root.render(<AppearanceSettings />);
    });
    const reset = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Reset to Sonic')!;
    await act(async () => reset.click());
    expect(opener.isConnected).toBe(false);
    await act(async () => {
      if (close === 'Escape') {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      } else if (close === 'Close') {
        container.querySelector<HTMLButtonElement>('[aria-label="Close theme editor"]')!.click();
      } else {
        Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Done')!.click();
      }
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    const fallback = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('Create theme'));
    expect(document.activeElement).toBe(fallback);
  });

  it("keeps System distinct from its resolved appearance and follows external changes", async () => {
    mocks.controller!.resolvedAppearance = "dark";
    await act(async () => root.render(<AppearanceSettings />));
    expect(
      container.querySelector('[role="radio"][aria-checked="true"]')?.textContent,
    ).toBe("System");

    mocks.controller!.document.mode = "dark";
    await act(async () => root.render(<AppearanceSettings />));
    expect(
      container.querySelector('[role="radio"][aria-checked="true"]')?.textContent,
    ).toBe("Dark");
    expect(container.textContent).not.toContain("Active");
  });

  it("shows Custom when stale Sonic ownership contains customized values and returns after reset", async () => {
    const customTheme = {
      version: 1 as const,
      presetId: "custom" as const,
      accent: "#123456",
    };
    mocks.controller!.document.theme = customTheme;
    mocks.controller!.document.selection = { light: "sonic", dark: "sonic" };
    mocks.controller!.document.cache = {
      version: 1,
      light: resolveTheme(customTheme, "light").tokens,
      dark: resolveTheme(customTheme, "dark").tokens,
    };
    await act(async () => root.render(<AppearanceSettings />));

    expect(container.textContent).not.toContain("Active theme");
    expect(
      container.querySelector('button[aria-label="Use Custom theme"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      container.querySelector('button[aria-label="Use Sonic theme"]')?.getAttribute("aria-pressed"),
    ).toBe("false");

    const sonicTheme = { version: 1 as const, presetId: "sonic" as const };
    mocks.controller!.document.theme = sonicTheme;
    mocks.controller!.document.selection = { light: "sonic", dark: "sonic" };
    mocks.controller!.document.cache = {
      version: 1,
      light: resolveTheme(sonicTheme, "light").tokens,
      dark: resolveTheme(sonicTheme, "dark").tokens,
    };
    await act(async () => root.render(<AppearanceSettings />));
    expect(container.textContent).not.toContain("Active theme");
    expect(container.querySelector('button[aria-label="Use Custom theme"]')).toBeNull();
  });

  it("consumes mode and reset rejections while preserving hook error UI", async () => {
    vi.mocked(mocks.controller!.setMode).mockRejectedValueOnce(
      new Error("native mode failed"),
    );
    const dark = Array.from(
      container.querySelectorAll('[role="radio"]'),
    ).find((radio) => radio.textContent?.includes("Dark")) as HTMLButtonElement;

    await act(async () => {
      dark.click();
      await Promise.resolve();
    });
    expect(mocks.controller!.setMode).toHaveBeenCalledWith("dark");

    vi.mocked(mocks.controller!.reset).mockRejectedValueOnce(
      new Error("reset failed"),
    );
    const createTheme = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Create theme"),
    )!;
    await act(async () => createTheme.click());
    const reset = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Reset to Sonic",
    )!;
    await act(async () => {
      reset.click();
      await Promise.resolve();
    });
    expect(mocks.controller!.reset).toHaveBeenCalledOnce();

    mocks.controller!.error =
      "Failed to update appearance: Error: reset failed";
    await act(async () => root.render(<AppearanceSettings />));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Failed to update appearance",
    );
  });

  it("validates typed hex and coalesces pointer and keyboard contrast commits", async () => {
    const createTheme = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Create theme"),
    )!;
    await act(async () => createTheme.click());
    const accent = container.querySelector(
      "#appearance-accent",
    ) as HTMLInputElement;
    const setInputValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setInputValue.call(accent, "not-a-color");
      accent.dispatchEvent(new Event("input", { bubbles: true }));
      accent.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "six-digit hex",
    );
    expect(mocks.controller!.updateTheme).not.toHaveBeenCalled();
    const done = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Done",
    )!;
    await act(async () => done.click());
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(accent);

    await act(async () => {
      setInputValue.call(accent, "#123456");
      accent.dispatchEvent(new Event("input", { bubbles: true }));
      accent.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(mocks.controller!.updateTheme).toHaveBeenCalledWith({
      presetId: "custom",
      accent: "#123456",
    });
    vi.mocked(mocks.controller!.updateTheme).mockClear();

    await act(async () => createTheme.click());
    const contrast = container.querySelector(
      "#appearance-contrast",
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue.call(contrast, "100");
      contrast.dispatchEvent(new Event("input", { bubbles: true }));
      setInputValue.call(contrast, "80");
      contrast.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(mocks.controller!.updateTheme).not.toHaveBeenCalled();

    await act(async () => {
      contrast.dispatchEvent(new Event("pointerup", { bubbles: true }));
    });
    expect(mocks.controller!.updateTheme).toHaveBeenCalledWith({
      presetId: "custom",
      contrast: 80,
    });
    expect(mocks.controller!.updateTheme).toHaveBeenCalledTimes(1);

    await act(async () => {
      setInputValue.call(contrast, "-50");
      contrast.dispatchEvent(new Event("input", { bubbles: true }));
      contrast.dispatchEvent(
        new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }),
      );
      contrast.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.controller!.updateTheme).toHaveBeenLastCalledWith({
      presetId: "custom",
      contrast: -50,
    });
    expect(mocks.controller!.updateTheme).toHaveBeenCalledTimes(2);
  });

  it("installs and applies imported files immediately, without a token preview", async () => {
    const preview: ThemeImportPreview = {
      mode: "dark",
      theme: {
        version: 1,
        presetId: "custom",
        accent: "#123456",
        light: { primary: "#112233" },
        dark: { primary: "#ddeeff", "primary-dim": "#ccddee" },
      },
      light: resolveTheme({
        version: 1,
        presetId: "custom",
        accent: "#123456",
        light: { primary: "#112233" },
        dark: { primary: "#ddeeff", "primary-dim": "#ccddee" },
      }, "light").tokens,
      dark: resolveTheme({
        version: 1,
        presetId: "custom",
        accent: "#123456",
        light: { primary: "#112233" },
        dark: { primary: "#ddeeff", "primary-dim": "#ccddee" },
      }, "dark").tokens,
      adjustments: [],
    };
    mocks.open.mockResolvedValue("/tmp/in.json");
    mocks.save.mockResolvedValue("/tmp/out.json");
    vi.mocked(mocks.controller!.importFromPath).mockResolvedValue(preview);
    const savedEntry: ThemeLibraryEntryV1 = {
      version: 1,
      id: "imported-theme",
      label: "Imported theme",
      modes: ["light", "dark"],
      theme: preview.theme,
      source: { kind: "local" as const },
    };
    vi.mocked(mocks.controller!.library.savePreview).mockResolvedValue(savedEntry);
    vi.mocked(mocks.controller!.library.previewSelection).mockReturnValue(preview);
    const clipboardWrite = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    const importButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim().includes("Import theme"),
    )!;
    await act(async () => importButton.click());
    const importFileButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Import file",
    )!;
    await act(async () => importFileButton.click());
    expect(mocks.controller!.importFromPath).toHaveBeenCalledWith(
      "/tmp/in.json",
    );
    expect(mocks.controller!.library.savePreview).toHaveBeenCalledWith(
      "Imported theme",
      preview,
    );
    expect(mocks.controller!.library.previewSelection).toHaveBeenCalledWith(
      "imported-theme",
    );
    expect(mocks.controller!.commitImport).toHaveBeenCalledWith(preview);
    expect(container.textContent).not.toContain("Import preview");
    expect(container.textContent).not.toContain("token override");

    mocks.controller!.library.document = {
      version: 1,
      revision: 1,
      themes: [savedEntry],
    };
    mocks.controller!.document.mode = preview.mode;
    mocks.controller!.document.theme = preview.theme;
    mocks.controller!.document.selection = {
      light: savedEntry.id,
      dark: savedEntry.id,
    };
    mocks.controller!.document.cache = {
      version: 1,
      light: preview.light,
      dark: preview.dark,
    };
    mocks.controller!.resolvedAppearance = "dark";
    await act(async () => root.render(<AppearanceSettings />));
    expect(container.textContent).not.toContain("Active theme");
    expect(
      container.querySelector('button[aria-label="Use Imported theme theme"]')?.getAttribute("aria-pressed"),
    ).toBe("true");

    const createTheme = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Create theme"),
    )!;
    await act(async () => createTheme.click());
    const exportButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Export",
    )!;
    await act(async () => exportButton.click());
    expect(mocks.controller!.exportToPath).toHaveBeenCalledWith(
      "/tmp/out.json",
    );
    expect(clipboardWrite).not.toHaveBeenCalled();
  });

  it("applies a theme when its card is clicked", async () => {
    const preview: ThemeImportPreview = {
      mode: "system",
      theme: { version: 1, presetId: "sonic" },
      light: tokens,
      dark: tokens,
      adjustments: [],
    };
    vi.mocked(mocks.controller!.library.previewSelection).mockReturnValue(preview);

    const sonicCard = container.querySelector(
      'button[aria-label="Use Sonic theme"]',
    ) as HTMLButtonElement;
    await act(async () => sonicCard.click());

    expect(mocks.controller!.library.previewSelection).toHaveBeenCalledWith("sonic");
    expect(mocks.controller!.commitImport).toHaveBeenCalledWith(preview);
  });

  it("returns focus to the actions trigger when Escape dismisses a single-variant card's menu", async () => {
    const darkOnly: ThemeLibraryEntryV1 = {
      version: 1,
      id: "midnight-dark",
      label: "Midnight Dark",
      modes: ["dark"],
      theme: {
        version: 1,
        presetId: "custom",
        dark: { background: "#11151a", "on-surface": "#f2f5f7" },
      },
      source: { kind: "local" },
    };
    mocks.controller!.library.document = { version: 1, revision: 1, themes: [darkOnly] };
    await act(async () => root.render(<AppearanceSettings />));

    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Theme actions for Midnight Dark"]')!;
    await act(async () => trigger.click());
    const menu = container.querySelector('[aria-label="Midnight Dark theme actions"]')!;
    const action = menu.querySelector<HTMLButtonElement>("button")!;
    action.focus();
    expect(document.activeElement).toBe(action);
    await act(async () => {
      action.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[aria-label="Midnight Dark theme actions"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("activates single-mode cards and swatches without replacing the opposite theme", async () => {
    const darkOnly: ThemeLibraryEntryV1 = {
      version: 1,
      id: "midnight-dark",
      label: "Midnight Dark",
      modes: ["dark"],
      theme: {
        version: 1,
        presetId: "custom",
        dark: { background: "#11151a", "on-surface": "#f2f5f7" },
      },
      source: { kind: "local" },
    };
    const preview: ThemeImportPreview = {
      mode: "dark",
      theme: darkOnly.theme,
      light: mocks.controller!.document.cache.light,
      dark: resolveTheme(darkOnly.theme, "dark").tokens,
      adjustments: [],
      selection: { light: "sonic", dark: darkOnly.id },
    };
    mocks.controller!.document.mode = "light";
    mocks.controller!.library.document = {
      version: 1,
      revision: 1,
      themes: [darkOnly],
    };
    vi.mocked(mocks.controller!.library.previewSelection).mockReturnValue(preview);
    await act(async () => root.render(<AppearanceSettings />));

    const cardButton = container.querySelector(
      'button[aria-label="Use Midnight Dark theme"]',
    ) as HTMLButtonElement;
    await act(async () => cardButton.click());
    expect(mocks.controller!.library.previewSelection).toHaveBeenLastCalledWith(
      darkOnly.id,
    );
    expect(mocks.controller!.commitImport).toHaveBeenLastCalledWith(preview);

    vi.mocked(mocks.controller!.library.previewSelection).mockClear();
    vi.mocked(mocks.controller!.commitImport).mockClear();
    const darkSwatch = container.querySelector(
      'button[aria-label^="Use Dark for dark mode"]',
    ) as HTMLButtonElement;
    expect(darkSwatch).not.toBeNull();
    await act(async () => darkSwatch.click());
    expect(mocks.controller!.library.previewSelection).toHaveBeenCalledWith(
      darkOnly.id,
      "dark",
    );
    expect(mocks.controller!.commitImport).toHaveBeenCalledWith(preview);
  });

  it("activates a Custom swatch in its mode while preserving the opposite owner", async () => {
    mocks.controller!.document.mode = "light";
    mocks.controller!.document.theme = {
      version: 1,
      presetId: "custom",
      light: { primary: "#123456" },
      dark: { primary: "#abcdef" },
    };
    mocks.controller!.document.selection = { light: "sonic", dark: "custom" };
    await act(async () => root.render(<AppearanceSettings />));

    const darkSwatch = container.querySelector(
      '[data-theme-collection="Custom"] button[aria-label^="Use Custom for dark mode"]',
    ) as HTMLButtonElement;
    await act(async () => darkSwatch.click());

    expect(mocks.controller!.commitImport).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "dark",
        selection: { light: "sonic", dark: "custom" },
      }),
    );
  });

  it("renders resolved previews and lets a collection choose each mode variant", async () => {
    const collection = { id: "open-vsx:h1dr0n.claude-theme", label: "Claude Theme" };
    const entry = (
      id: string,
      label: string,
      mode: "light" | "dark",
      background: `#${string}`,
    ): ThemeLibraryEntryV1 => ({
      version: 1,
      id,
      label,
      modes: [mode],
      theme: {
        version: 1,
        presetId: "custom",
        [mode]: { background, surface: background },
      },
      source: {
        kind: "open-vsx",
        extensionId: "h1dr0n.claude-theme",
        version: "1.0.0",
        license: "MIT",
      },
      collection,
    });
    const light = entry("claude-light", "Claude Dusk Light", "light", "#f1efe7");
    const dark = entry("claude-dark", "Claude Dusk", "dark", "#1a1d23");
    const midnight = entry("claude-midnight", "Claude Midnight", "dark", "#000000");
    mocks.controller!.library.document = {
      version: 1,
      revision: 1,
      themes: [light, dark, midnight],
    };
    mocks.controller!.document.selection = { light: light.id, dark: midnight.id };
    mocks.controller!.document.cache = {
      version: 1,
      light: resolveTheme(light.theme, "light").tokens,
      dark: resolveTheme(midnight.theme, "dark").tokens,
    };
    mocks.controller!.resolvedAppearance = "dark";
    await act(async () => root.render(<AppearanceSettings />));

    expect(container.querySelectorAll('[data-theme-collection="Claude Theme"]')).toHaveLength(1);
    expect(container.querySelectorAll('button[aria-label="Use Claude Theme theme"]')).toHaveLength(1);
    const claudeCard = container.querySelector('[data-theme-collection="Claude Theme"]')!;
    const sonicCard = container.querySelector('[data-theme-collection="Sonic"]')!;
    expect(sonicCard.querySelectorAll('.settings-theme-preview')).toHaveLength(2);
    expect(claudeCard.querySelectorAll('.settings-theme-preview')).toHaveLength(2);
    expect(claudeCard.querySelector('.settings-theme-mode-status')).toBeNull();
    expect(claudeCard.querySelectorAll('.settings-theme-caption')).toHaveLength(0);
    const darkPreview = claudeCard.querySelector('.settings-theme-mode:nth-child(2) .settings-theme-preview') as HTMLElement;
    expect(darkPreview.style.getPropertyValue('--preview-surface')).toBe(resolveTheme(midnight.theme, 'dark').tokens.surface);
    const choose = claudeCard.querySelector<HTMLButtonElement>('button[aria-label*="dark variant"]')!;
    await act(async () => choose.click());
    const selectedVariant = claudeCard.querySelector<HTMLButtonElement>('.settings-theme-options button[aria-pressed="true"]')!;
    expect(selectedVariant.querySelector('.settings-theme-option-check')?.textContent).toBe('✓');
    const dusk = claudeCard.querySelector<HTMLButtonElement>('button[aria-label="Use Dusk for dark mode"]')!;
    expect(dusk.querySelector('.settings-theme-option-check')).toBeNull();
    await act(async () => dusk.click());
    expect(document.activeElement).toBe(choose);
    expect(choose.getAttribute('aria-expanded')).toBe('false');
    await act(async () => choose.click());
    const selectedAgain = claudeCard.querySelector<HTMLButtonElement>('.settings-theme-options button[aria-pressed="true"]')!;
    await act(async () => {
      selectedAgain.focus();
      selectedAgain.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(claudeCard.querySelector('.settings-theme-options')).toBeNull();
    expect(document.activeElement).toBe(choose);
    expect(mocks.controller!.library.previewSelection).toHaveBeenCalledWith(dark.id, 'dark');
    expect(claudeCard.querySelector('button[aria-label*="dark variant"]')?.getAttribute("aria-pressed")).toBe("true");
    const lightVariant = claudeCard.querySelector<HTMLButtonElement>('button[aria-label^="Use Dusk Light for light mode"]')!;
    const darkVariant = claudeCard.querySelector<HTMLButtonElement>('button[aria-label*="dark variant"]')!;
    expect(lightVariant.getAttribute('aria-pressed')).toBe('true');
    expect(darkVariant.getAttribute('aria-pressed')).toBe('true');
    expect(lightVariant.getAttribute('title')).toContain('used in light mode');
    expect(darkVariant.getAttribute('title')).toContain('showing now');
    expect(claudeCard.querySelectorAll('.settings-theme-variant-check, .settings-theme-variant-assigned')).toHaveLength(0);
    mocks.controller!.resolvedAppearance = 'light';
    await act(async () => root.render(<AppearanceSettings />));
    expect(lightVariant.getAttribute('title')).toContain('showing now');
    expect(darkVariant.getAttribute('title')).toContain('used in dark mode');
    expect(claudeCard.querySelectorAll('.settings-theme-variant-check, .settings-theme-variant-assigned')).toHaveLength(0);
    expect(claudeCard.querySelector('button[aria-label^="Use Dusk Light for light mode"]')).not.toBeNull();
    expect(claudeCard.querySelector('button[aria-label="Use Claude Theme theme"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).not.toContain("Active theme");
    expect(claudeCard.textContent).not.toContain("Active");
    const claudeTitle = claudeCard.querySelector('button[aria-label="Use Claude Theme theme"]')!;
    expect(claudeTitle.getAttribute("title")).toBe("Claude Theme");
    expect(claudeCard.querySelector('button[aria-label="Export Claude Theme"]')).not.toBeNull();
    expect(claudeCard.querySelector('button[aria-label="Remove Claude Theme"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Partly active");
    expect(container.textContent).not.toContain("Choose dark style");
    expect(container.textContent).not.toContain("Claude Midnight (OLED Black)");

    const card = container.querySelector(
      'button[aria-label="Use Claude Theme theme"]',
    ) as HTMLButtonElement;
    await act(async () => card.click());
    expect(mocks.controller!.commitImport).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "system",
        selection: { light: light.id, dark: midnight.id },
      }),
    );
  });

  it("shows OpenCode as a built-in card that exports and duplicates but cannot be removed", async () => {
    const card = container.querySelector(
      '[data-theme-collection="OpenCode"]',
    ) as HTMLElement;
    expect(card).not.toBeNull();
    expect(
      Array.from(card.querySelectorAll("button")).map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Use OpenCode for light mode, not in use",
      "Use OpenCode for dark mode, not in use",
      "Use OpenCode theme",
      "Export OpenCode",
      "Duplicate OpenCode",
    ]);
    expect(card.querySelector('[aria-label="Remove OpenCode"]')).toBeNull();

    await act(async () =>
      (card.querySelector('[aria-label="Use OpenCode theme"]') as HTMLButtonElement).click(),
    );
    expect(mocks.controller!.commitImport).toHaveBeenCalledWith(
      expect.objectContaining({
        theme: OPENCODE_THEME,
        selection: { light: "opencode", dark: "opencode" },
        light: resolveTheme(OPENCODE_THEME, "light").tokens,
        dark: resolveTheme(OPENCODE_THEME, "dark").tokens,
      }),
    );

    mocks.save.mockResolvedValue("/tmp/opencode.json");
    await act(async () =>
      (card.querySelector('[aria-label="Export OpenCode"]') as HTMLButtonElement).click(),
    );
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "opencode.murmur-theme.json" }),
    );
    expect(mocks.controller!.library.exportEntryToPath).toHaveBeenCalledWith(
      expect.objectContaining({ id: "opencode", label: "OpenCode", theme: OPENCODE_THEME }),
      "/tmp/opencode.json",
    );

    await act(async () =>
      (card.querySelector('[aria-label="Duplicate OpenCode"]') as HTMLButtonElement).click(),
    );
    expect(mocks.controller!.library.install).toHaveBeenCalledWith([
      {
        version: 1,
        id: "copy-of-opencode",
        label: "Copy of OpenCode",
        modes: ["light", "dark"],
        theme: OPENCODE_THEME,
        source: { kind: "local" },
      },
    ]);
  });

  it("reports only adjustments attributable to selected controls", async () => {
    mocks.controller!.document.theme = {
      version: 1,
      presetId: "custom",
      accent: "#123456",
      background: "#fefefe",
    };
    mocks.controller!.adjustments = [
      {
        appearance: "light",
        token: "surface-container",
        reason: "contrast",
        from: "#e9eff3",
        to: "#dde5ea",
      },
      {
        appearance: "light",
        token: "primary",
        reason: "contrast",
        from: "#036785",
        to: "#174f75",
      },
      {
        appearance: "light",
        token: "background",
        reason: "gamut",
        from: "#fefefe",
        to: "#fafafa",
      },
    ];
    await act(async () => root.render(<AppearanceSettings />));

    const createTheme = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Create theme"),
    )!;
    await act(async () => createTheme.click());

    const notice = container.querySelector('[role="status"]')!;
    expect(notice.textContent).toContain(
      "Your selected accent #123456 resolves to #174f75",
    );
    expect(notice.textContent).toContain("preserve accessible contrast");
    expect(notice.textContent).toContain(
      "Your selected background #fefefe resolves to #fafafa",
    );
    expect(notice.textContent).toContain("outside the displayable color gamut");
    expect(notice.textContent).not.toContain("surface-container");
    expect(notice.textContent).not.toContain("from #036785");
  });
});
