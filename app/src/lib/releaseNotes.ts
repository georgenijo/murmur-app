const generatedItem = /^[*-][ \t]+(.+?) by @[\w-]+(?:\[bot\])? in https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+[ \t]*\r?$/gm;
const generatedFooter = /^\*\*Full Changelog\*\*:[ \t]+https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/compare\/\S+$/;
const internalPrefix = /^(?:ci|chore|build|test|docs|refactor|style)(?:\([^)]+\))?!?:[ \t]+/i;
const releasePrefix = /^(feat|fix|perf)(?:\([^)]+\))?!?:[ \t]+/i;

function tidyBlock(block: string): string {
  const version = block.match(/^# v\d+\.\d+\.\d+[ \t]*\r?\n\r?\n/)?.[0] ?? '';
  const changes = block.slice(version.length).split(/(?=^(?:#{1,2}[ \t]|\*\*Full Changelog\*\*:))/m)
    .filter(section => !/^##[ \t]+New Contributors[ \t]*\r?$/im.test(section))
    .join('');
  const items = [...changes.matchAll(generatedItem)];
  if (!items.length && !generatedFooter.test(changes.trim())) return block;

  const groups = {
    feat: { heading: 'New Features', items: [] as string[] },
    fix: { heading: 'Fixes', items: [] as string[] },
    perf: { heading: 'Performance', items: [] as string[] },
    other: { heading: 'Improvements', items: [] as string[] },
  };
  for (const [, title] of items) {
    if (internalPrefix.test(title)) continue;
    const prefix = title.match(releasePrefix);
    const group = prefix ? prefix[1].toLowerCase() as 'feat' | 'fix' | 'perf' : 'other';
    const description = title.slice(prefix?.[0].length ?? 0);
    groups[group].items.push(`- ${description.charAt(0).toUpperCase()}${description.slice(1)}`);
  }

  const formatted = Object.values(groups)
    .filter(group => group.items.length)
    .map(({ heading, items }) => `## ${heading}\n\n${items.join('\n')}`)
    .join('\n\n');
  return version + (formatted || 'Fixes and improvements.');
}

/** Tidy GitHub's generated entries within each updater manifest version. */
export function tidyReleaseNotes(notes: string): string {
  return notes.split(/(\r?\n\r?\n---\r?\n\r?\n)(?=# v\d+\.\d+\.\d+[ \t]*\r?$)/m)
    .map((block, index) => index % 2 === 0 ? tidyBlock(block) : block)
    .join('');
}
