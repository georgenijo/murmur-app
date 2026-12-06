import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Issue #177 regression guard.
//
// Calling `navigator.mediaDevices.getUserMedia({ audio: true })` from the WebView
// opens the microphone through macOS voice-processing I/O (VPIO), which DUCKS all
// other system audio for as long as the session is live. The PermissionsBanner used
// to do this on every window focus to check mic permission, so surfacing Murmur
// quieted/stuttered any other audio playing (e.g. a video in another app).
//
// Recording must always go through the native cpal pipeline (Rust), and mic
// permission must be read via the `check_microphone_permission` Tauri command
// (AVCaptureDevice authorization status — never opens the device). The WebView must
// never call getUserMedia. This test fails the build if it is reintroduced anywhere.

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function collectSources(dir: string): [string, string][] {
  const entries: [string, string][] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      entries.push(...collectSources(full));
    } else if (/\.(?:ts|tsx)$/.test(name)) {
      entries.push([relative(srcRoot, full), readFileSync(full, 'utf8')]);
    }
  }
  return entries;
}

const sources = collectSources(srcRoot);

const CALL_RE = /getUserMedia\s*\(/;

describe('webview must never open the microphone (issue #177)', () => {
  it('actually scans the source tree (guard against a vacuous pass)', () => {
    // If the scan ever resolves to nothing, the getUserMedia check below would
    // pass for the wrong reason. Fail loudly instead.
    expect(sources.length).toBeGreaterThan(10);
  });

  it('no source file calls getUserMedia', () => {
    const offenders = sources
      .filter(([path]) => !/\.test\.(ts|tsx)$/.test(path))
      .filter(([, src]) => CALL_RE.test(src))
      .map(([path]) => path);
    expect(
      offenders,
      `getUserMedia() must not be called from the WebView (issue #177 — it ducks ` +
        `other system audio). Use the check_microphone_permission command instead. ` +
        `Found in:\n  ${offenders.join('\n  ')}`
    ).toEqual([]);
  });
});
