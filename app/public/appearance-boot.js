(function () {
  'use strict';

  var STORAGE_KEY = 'murmur-appearance';
  var MAX_BYTES = 64 * 1024;
  var CACHE_VERSION = 1;
  var TOKEN_NAMES = [
    'background',
    'surface',
    'surface-container-low',
    'surface-container',
    'surface-container-high',
    'surface-container-lowest',
    'surface-container-highest',
    'primary',
    'primary-dim',
    'on-primary',
    'on-surface',
    'on-surface-variant',
    'outline-variant',
    'error',
    'success',
    'warning',
  ];
  var SONIC_LIGHT = {
    'background': '#fbf9f5',
    'surface': '#fbf9f5',
    'surface-container-low': '#f2eee7',
    'surface-container': '#eee9e1',
    'surface-container-high': '#eae4dc',
    'surface-container-lowest': '#ffffff',
    'surface-container-highest': '#e8e2d9',
    'primary': '#036785',
    'primary-dim': '#005a75',
    'on-primary': '#f3faff',
    'on-surface': '#332f2b',
    'on-surface-variant': '#625c55',
    'outline-variant': '#b9b1a6',
    'error': '#a83836',
    'success': '#146333',
    'warning': '#654500',
  };
  var SONIC_DARK = {
    'background': '#191816',
    'surface': '#191816',
    'surface-container-low': '#201e1c',
    'surface-container': '#282522',
    'surface-container-high': '#332f2b',
    'surface-container-lowest': '#1d1b19',
    'surface-container-highest': '#3e3935',
    'primary': '#92dbfe',
    'primary-dim': '#84cdef',
    'on-primary': '#00394b',
    'on-surface': '#efe9e1',
    'on-surface-variant': '#bdb5aa',
    'outline-variant': '#696158',
    'error': '#fa746f',
    'success': '#66d99a',
    'warning': '#f4bd65',
  };

  function concreteMode(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }

  function validTable(table) {
    if (!table || typeof table !== 'object' || Array.isArray(table)) return false;
    var keys = Object.keys(table);
    if (keys.length !== TOKEN_NAMES.length) return false;
    for (var index = 0; index < TOKEN_NAMES.length; index += 1) {
      var value = table[TOKEN_NAMES[index]];
      if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) return false;
    }
    return true;
  }

  function apply(mode, tokens) {
    var root = document.documentElement;
    root.setAttribute('data-appearance', mode);
    root.style.colorScheme = mode;
    for (var index = 0; index < TOKEN_NAMES.length; index += 1) {
      var token = TOKEN_NAMES[index];
      root.style.setProperty('--murmur-' + token, tokens[token].toLowerCase());
    }
  }

  var stored = null;
  try {
    var raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw !== null) {
      var size = window.TextEncoder ? new window.TextEncoder().encode(raw).byteLength : raw.length;
      if (size <= MAX_BYTES) stored = JSON.parse(raw);
    }
  } catch (_) {
    stored = null;
  }

  var mode = concreteMode(stored && stored.version === 1 ? stored.mode : 'system');
  var fallback = mode === 'dark' ? SONIC_DARK : SONIC_LIGHT;
  var validTheme = stored
    && stored.version === 1
    && stored.theme
    && stored.theme.version === 1
    && (stored.theme.presetId === 'sonic' || stored.theme.presetId === 'custom');
  // An unmodified preset can be painted directly. A valid cache from a
  // previous release can still contain the old preset colors.
  var plainSonic = validTheme && stored.theme.presetId === 'sonic'
    && Object.keys(stored.theme).length === 2;
  var cache = validTheme && !plainSonic && stored.cache
    && stored.cache.version === CACHE_VERSION
    ? stored.cache[mode]
    : null;
  apply(mode, validTable(cache) ? cache : fallback);
}());
