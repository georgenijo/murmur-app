import { describe, expect, it } from 'vitest';
import { tidyReleaseNotes } from './releaseNotes';
import { getUpdateReleaseNotes } from './updater';

const repoUrl = 'https://github.com/example-owner/murmur-app';
const entry = (title: string, number = 1) => `* ${title} by @example-user in ${repoUrl}/pull/${number}`;
const footer = `**Full Changelog**: ${repoUrl}/compare/v0.73.0...v0.74.0`;

describe('tidyReleaseNotes', () => {
  it('regroups GitHub changes, cleans up titles, and drops release metadata', () => {
    const generated = [
      `## What's Changed`,
      '### Other Changes',
      entry('fix(ui): align the settings rows', 1),
      entry('Settings: label-first rows', 2),
      entry('perf: open the history faster', 3),
      entry('feat(export)!: add Markdown export', 4),
      entry('fix: restore the focused control', 5),
      entry('ci: cache toolchains', 6),
      '## New Contributors',
      entry('A first contribution', 4),
      '',
      footer,
    ].join('\r\n');

    expect(tidyReleaseNotes(generated)).toBe([
      '## New Features\n\n- Add Markdown export',
      '## Fixes\n\n- Align the settings rows\n- Restore the focused control',
      '## Performance\n\n- Open the history faster',
      '## Improvements\n\n- Settings: label-first rows',
    ].join('\n\n'));
  });

  it('tidies each manifest version while preserving the order and curated Markdown', () => {
    const curated = '## New Features\n\n- Search can now match **whole words**.\n\n---\n\nA note on shortcuts.';
    const notes = getUpdateReleaseNotes({ release_history: [
      { version: '0.72.0', notes: curated },
      { version: '0.73.0', notes: entry('docs: explain the build') },
    ] }, '0.71.0', '0.74.0', entry('fix: keep focus in the sheet'));

    expect(tidyReleaseNotes(notes)).toBe([
      '# v0.74.0\n\n## Fixes\n\n- Keep focus in the sheet',
      '# v0.73.0\n\nFixes and improvements.',
      `# v0.72.0\n\n${curated}`,
    ].join('\n\n---\n\n'));
  });

  it('preserves hand-written notes with headings, conventional prefixes, and links', () => {
    const curated = `## What's Changed\n\n- fix(ui): uses **Markdown** with [details](${repoUrl}/pull/1).\n\n${footer}\n`;
    expect(tidyReleaseNotes(curated)).toBe(curated);
  });

  it('uses a fallback when generated changes are all internal', () => {
    const entries = ['ci', 'chore', 'build', 'test', 'docs', 'refactor', 'style']
      .map((type, index) => entry(`${type}(app): maintain the project`, index + 1));
    const notes = [`## What's Changed`, '### Other Changes', ...entries, '', footer].join('\n');
    expect(tidyReleaseNotes(notes)).toBe('Fixes and improvements.');
  });

  it('uses the fallback for a generated block with only metadata', () => {
    const notes = ['## New Contributors', entry('A first contribution'), '', footer].join('\n');
    expect(tidyReleaseNotes(notes)).toBe('Fixes and improvements.');
  });
});
