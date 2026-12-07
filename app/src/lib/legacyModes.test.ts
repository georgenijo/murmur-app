import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import legacyMatrix from './fixtures/modes-retirement/legacy-matrix.json';
import migratedMatrix from './fixtures/modes-retirement/migrated-matrix.json';
import {
  applyLegacyModes,
  legacyGlobalModelId,
  readLegacyModeState,
  stripLegacyModeKeys,
  type MigratableProfile,
  type MigratableSettings,
} from './legacyModes';

type Profile = MigratableProfile & { label: string };

const profile = (bundleId: string, overrides: Partial<Profile> = {}): Profile => ({
  bundleId,
  label: bundleId,
  autoPasteOverride: null,
  cleanupOverride: null,
  smartFormattingOverride: null,
  cliFormattingOverride: null,
  writingStyle: null,
  ideContextEnabled: false,
  ideProjectRoots: [],
  ...overrides,
});

const mode = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, name: id, builtIn: false, enabled: true, writingStyle: null, cleanupEnabled: null,
  smartFormattingEnabled: null, cliFormattingEnabled: null, vocabularyPolicy: 'inherit',
  contextPolicy: 'none', modelId: null, language: null, autoPaste: null, ...overrides,
});

const globals = (overrides: Partial<MigratableSettings<Profile>> = {}): MigratableSettings<Profile> => ({
  model: 'tiny.en', language: 'en', autoPaste: true, cleanupEnabled: false,
  smartFormattingEnabled: false, appProfiles: [], ...overrides,
});

interface Doc {
  modes?: unknown[];
  activeModeId?: string;
  siteModeLookupEnabled?: boolean;
  browserSiteRules?: unknown[];
}

function migrate(
  settings: MigratableSettings<Profile>,
  doc: Doc = {},
  installed: string[] | null = [],
) {
  const legacy = readLegacyModeState({
    modes: [], activeModeId: 'builtin.everyday', ...doc,
    appProfiles: settings.appProfiles,
  });
  return applyLegacyModes(settings, legacy, {
    installedModelIds: installed === null ? null : new Set(installed),
  });
}

const only = (result: MigratableSettings<Profile>) => result.appProfiles[0];

describe('legacy Mode parser', () => {
  it('reuses the retired sanitizer rejection rules', () => {
    const valid = mode('custom.ok', { writingStyle: 'notes', modelId: 'small.en', language: 'de' });
    const state = readLegacyModeState({
      modes: [
        valid,
        mode('custom.badstyle', { writingStyle: 'inherit' }),
        mode('custom.badmodel', { modelId: 'gpt-4' }),
        mode('custom.badlang', { language: 'xx' }),
        mode('custom.badbool', { autoPaste: 'yes' }),
        mode('custom.badvocab', { vocabularyPolicy: 'loud' }),
        mode('custom.badcontext', { contextPolicy: 'always' }),
        mode('builtin.email', { writingStyle: 'verbatim' }),
        mode('custom.claimsbuiltin', { builtIn: true }),
        mode('  ', {}),
        { id: 'custom.noname' },
        mode('custom.ok', { writingStyle: 'verbatim' }),
        'junk',
      ],
    });
    expect(state.modes.map((entry) => entry.id)).toEqual(['custom.ok']);
    expect(state.modes[0]).toMatchObject({ writingStyle: 'notes', modelId: 'small.en', language: 'de' });
  });

  it('bounds the list to 100 modes and 128 characters per id or name', () => {
    const many = Array.from({ length: 101 }, (_, index) => mode(`custom.${index}`));
    expect(readLegacyModeState({ modes: many }).modes).toHaveLength(100);
    expect(readLegacyModeState({ modes: [mode('x'.repeat(129))] }).modes).toHaveLength(0);
    expect(readLegacyModeState({ modes: [mode('custom.a', { name: 'n'.repeat(129) })] }).modes).toHaveLength(0);
  });

  it('falls back to Everyday for a missing, disabled, or non-string active mode', () => {
    const modes = [mode('custom.off', { enabled: false }), mode('custom.on')];
    expect(readLegacyModeState({ modes, activeModeId: 'custom.on' }).activeModeId).toBe('custom.on');
    expect(readLegacyModeState({ modes, activeModeId: 'custom.off' }).activeModeId).toBe('builtin.everyday');
    expect(readLegacyModeState({ modes, activeModeId: 'custom.gone' }).activeModeId).toBe('builtin.everyday');
    expect(readLegacyModeState({ modes, activeModeId: 7 }).activeModeId).toBe('builtin.everyday');
    expect(readLegacyModeState({ modes, activeModeId: 'builtin.terminal' }).activeModeId).toBe('builtin.terminal');
  });

  it('reports whether any legacy key is present', () => {
    expect(readLegacyModeState({ model: 'tiny.en' }).present).toBe(false);
    for (const key of ['modes', 'activeModeId', 'siteModeLookupEnabled', 'browserSiteRules']) {
      expect(readLegacyModeState({ [key]: key === 'activeModeId' ? 'builtin.everyday' : [] }).present).toBe(true);
    }
    expect(readLegacyModeState({ appProfiles: [{ bundleId: 'a', modeId: 'builtin.email' }] }).present).toBe(true);
    expect(readLegacyModeState({ appProfiles: [{ bundleId: 'a' }] }).present).toBe(false);
  });

  it('strips every legacy key including profile bindings', () => {
    const doc: Record<string, unknown> = {
      model: 'tiny.en', modes: [], activeModeId: 'builtin.email', siteModeLookupEnabled: true, browserSiteRules: [],
      appProfiles: [{ bundleId: 'a', modeId: 'builtin.email', label: 'A' }],
    };
    stripLegacyModeKeys(doc);
    expect(doc).toEqual({ model: 'tiny.en', appProfiles: [{ bundleId: 'a', label: 'A' }] });
  });
});

describe('edge cases beyond the committed matrix', () => {
  const g = mode('custom.g', {
    autoPaste: false, cleanupEnabled: true, smartFormattingEnabled: true, modelId: 'small.en', language: 'de',
    writingStyle: 'polished', cliFormattingEnabled: true, vocabularyPolicy: 'technical',
  });

  it('folds nothing for a disabled custom mode and does not fall back to the global mode', () => {
    const result = migrate(
      globals({ appProfiles: [profile('a', { modeId: 'custom.off' })] }),
      {
        modes: [mode('custom.off', { enabled: false, writingStyle: 'verbatim', autoPaste: false }),
          mode('custom.global', { writingStyle: 'polished', autoPaste: false })],
        activeModeId: 'custom.global',
      },
    );
    expect(only(result)).toEqual(profile('a', { autoPasteOverride: true }));
  });

  it('leaves the model alone when it is not installed or installation is unknown', () => {
    for (const installed of [[], ['tiny.en'], null]) {
      const result = migrate(globals(), { modes: [g], activeModeId: 'custom.g' }, installed);
      expect(result.model).toBe('tiny.en');
      expect(result.language).toBe('de');
    }
  });

  it('exposes the global model for installed-model lookup', () => {
    const state = readLegacyModeState({ modes: [g], activeModeId: 'custom.g' });
    expect(legacyGlobalModelId(state)).toBe('small.en');
    expect(legacyGlobalModelId(readLegacyModeState({ modes: [g] }))).toBeNull();
  });

  it('skips pins for fields whose global does not change', () => {
    const pinG = mode('custom.g', { autoPaste: false, cleanupEnabled: true, smartFormattingEnabled: false });
    const doc = { modes: [pinG, mode('custom.other', { autoPaste: true })], activeModeId: 'custom.g' };
    const base = { autoPaste: true, cleanupEnabled: false, smartFormattingEnabled: true };
    const result = migrate(
      globals({ ...base, autoPaste: false, appProfiles: [profile('a', { modeId: 'builtin.everyday' })] }),
      doc,
    );
    expect(only(result).autoPasteOverride).toBeNull();
  });

  it('pins one profile per bundle and honors duplicate first-match order', () => {
    const pinG = mode('custom.g', { autoPaste: false, cleanupEnabled: true, smartFormattingEnabled: false });
    const doc = { modes: [pinG, mode('custom.other', { autoPaste: true })], activeModeId: 'custom.g' };
    const base = { autoPaste: true, cleanupEnabled: false, smartFormattingEnabled: true };
    const result = migrate(
      globals({
        ...base,
        appProfiles: [
          profile('a', { modeId: 'builtin.everyday' }),
          profile('a', { autoPasteOverride: false }),
        ],
      }),
      doc,
    );
    expect(result.appProfiles.map((entry) => entry.autoPasteOverride)).toEqual([null, false]);
  });

  it('is a no-op when no legacy key is present', () => {
    const input = globals({ appProfiles: [profile('a', { autoPasteOverride: false })] });
    const legacy = readLegacyModeState({ appProfiles: input.appProfiles });
    expect(legacy.present).toBe(false);
    expect(applyLegacyModes(input, legacy, { installedModelIds: new Set() })).toEqual(input);
  });
});

// ── Fixture matrix ──────────────────────────────────────────────────────────

interface MatrixCase {
  id: string;
  installedModels: string[];
  settings: MigratableSettings<Profile> & { voiceCommandsEnabled: boolean };
}

function migrateMatrixCase(entry: MatrixCase) {
  const settings = structuredClone(entry.settings);
  const legacy = readLegacyModeState(settings as unknown as Record<string, unknown>);
  const result = applyLegacyModes(settings, legacy, {
    installedModelIds: new Set(entry.installedModels),
  });
  return {
    id: entry.id,
    settings: {
      model: result.model,
      language: result.language,
      autoPaste: result.autoPaste,
      cleanupEnabled: result.cleanupEnabled,
      smartFormattingEnabled: result.smartFormattingEnabled,
      voiceCommandsEnabled: entry.settings.voiceCommandsEnabled,
      appProfiles: result.appProfiles,
    },
  };
}

describe('legacy settings matrix', () => {
  const cases = (legacyMatrix as unknown as { cases: MatrixCase[] }).cases;

  it('migrates to the committed migrated-settings fixture', () => {
    const actual = { version: 1, cases: cases.map(migrateMatrixCase) };
    if (process.env.MURMUR_UPDATE_MODES_FIXTURES) {
      writeFileSync(
        resolve(process.cwd(), 'src/lib/fixtures/modes-retirement/migrated-matrix.json'),
        `${JSON.stringify(actual, null, 2)}\n`,
      );
      return;
    }
    expect(actual).toEqual(migratedMatrix);
  });

  it('leaves no legacy key behind and migrates a second time without change', () => {
    for (const entry of cases) {
      const migrated = migrateMatrixCase(entry);
      expect(JSON.stringify(migrated)).not.toContain('modeId');
      const again = migrateMatrixCase({
        id: entry.id,
        installedModels: entry.installedModels,
        settings: { ...(migrated.settings as object) } as MatrixCase['settings'],
      });
      expect(again).toEqual(migrated);
    }
  });
});
