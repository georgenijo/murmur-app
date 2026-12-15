import type { MurmurTokens, ThemeConfigV1 } from './types';

export const SONIC_LIGHT: MurmurTokens = {
  background: '#fbf9f5',
  surface: '#fbf9f5',
  'surface-container-low': '#f2eee7',
  'surface-container': '#eee9e1',
  'surface-container-high': '#eae4dc',
  'surface-container-lowest': '#ffffff',
  'surface-container-highest': '#e8e2d9',
  primary: '#036785',
  'primary-dim': '#005a75',
  'on-primary': '#f3faff',
  'on-surface': '#332f2b',
  'on-surface-variant': '#625c55',
  'outline-variant': '#b9b1a6',
  error: '#a83836',
  success: '#146333',
  warning: '#654500',
};

export const SONIC_DARK: MurmurTokens = {
  background: '#191816',
  surface: '#191816',
  'surface-container-low': '#201e1c',
  'surface-container': '#282522',
  'surface-container-high': '#332f2b',
  'surface-container-lowest': '#1d1b19',
  'surface-container-highest': '#3e3935',
  primary: '#92dbfe',
  'primary-dim': '#84cdef',
  'on-primary': '#00394b',
  'on-surface': '#efe9e1',
  'on-surface-variant': '#bdb5aa',
  'outline-variant': '#696158',
  error: '#fa746f',
  success: '#66d99a',
  warning: '#f4bd65',
};

export const DEFAULT_THEME: ThemeConfigV1 = {
  version: 1,
  presetId: 'sonic',
};

// OpenCode's light/dark neutrals, accent and status colors from Rune's
// `rune-theme-opencode` (anomalyco/rune @ 100b7d93, MIT,
// themes/opencode/assets/theme.json), mapped onto Murmur roles. Translucent
// borders are composited over `v2-background-bg-base`, matching Rune's sRGB
// blend. These are stored inputs: the mutable-palette resolver still repairs
// them against the semantic contrast matrix.
export const OPENCODE_LIGHT: MurmurTokens = {
  background: '#f8f8f8',
  surface: '#f8f8f8',
  'surface-container-low': '#fafafa',
  'surface-container': '#f2f2f2',
  'surface-container-high': '#eeeeee',
  'surface-container-lowest': '#ffffff',
  'surface-container-highest': '#dbdbdb',
  primary: '#3b5cf6',
  'primary-dim': '#3250df',
  'on-primary': '#ffffff',
  'on-surface': '#161616',
  'on-surface-variant': '#5c5c5c',
  'outline-variant': '#cccccc',
  error: '#b82d35',
  success: '#198b43',
  warning: '#cb9f34',
};

export const OPENCODE_DARK: MurmurTokens = {
  background: '#121212',
  surface: '#121212',
  'surface-container-low': '#242424',
  'surface-container': '#2e2e2e',
  'surface-container-high': '#3a3a3a',
  'surface-container-lowest': '#161616',
  'surface-container-highest': '#5c5c5c',
  primary: '#a2bcff',
  'primary-dim': '#7698fd',
  'on-primary': '#161616',
  'on-surface': '#fafafa',
  'on-surface-variant': '#aeaeae',
  'outline-variant': '#454545',
  error: '#f17471',
  success: '#6bd586',
  warning: '#f2cf76',
};

export const OPENCODE_THEME: ThemeConfigV1 = {
  version: 1,
  presetId: 'custom',
  light: OPENCODE_LIGHT,
  dark: OPENCODE_DARK,
};
