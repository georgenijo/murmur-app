import type { VocabularyEntry, VocabularyScope } from './settings';

const BUILTIN_COMMAND_PHRASES = [
  'new paragraph', 'new line', 'scratch that', 'open paren', 'close paren',
  'question mark', 'period', 'comma',
];

const COMMAND_PHRASES = new Set(BUILTIN_COMMAND_PHRASES.map(normalizeVocabularyValue));

export function normalizeVocabularyValue(value: string): string {
  const trimmed = value.trim();
  // Fast path: already trimmed single-spaced strings without consecutive/non-space whitespace.
  if (!/[\t\r\n\f\v]|  /.test(trimmed)) return trimmed.toLowerCase();
  return trimmed.replace(/\s+/g, ' ').toLowerCase();
}

function scopesOverlap(left: VocabularyScope, right: VocabularyScope): boolean {
  if (left.kind === 'global' || right.kind === 'global') return true;
  if (left.kind === 'app' && right.kind === 'app') return left.bundleId === right.bundleId;
  if (left.kind === 'project' && right.kind === 'project') {
    return left.bundleId === right.bundleId && left.root === right.root;
  }
  return left.bundleId === right.bundleId;
}

export function validateVocabularyEntries(entries: VocabularyEntry[]): string | null {
  if (entries.length > 500) return 'Vocabulary supports at most 500 entries.';
  const enabled = entries.filter((entry) => entry.enabled);

  for (const entry of enabled) {
    if (!entry.written.trim()) return 'Every enabled vocabulary entry needs a written form.';
    if (entry.written.length > 256 && Array.from(entry.written).length > 256) {
      return `The written form '${entry.written.trim()}' is too long.`;
    }
    if (entry.aliases.length > 16) return `'${entry.written.trim()}' supports at most 16 spoken aliases.`;
    if (entry.aliases.some((alias) => !alias.trim())) return `'${entry.written.trim()}' contains an empty spoken alias.`;
    if (entry.aliases.some((alias) => alias.length > 256 && Array.from(alias).length > 256)) {
      return `The spoken alias for '${entry.written.trim()}' is too long.`;
    }
  }

  // Normalize once per entry/alias and index by normalized value (O(N*A) instead of O(N^2*A^2)).
  const normWritten: string[] = new Array(enabled.length);
  const normAliases: string[][] = new Array(enabled.length);
  const writtenIndex = new Map<string, number[]>();
  const aliasIndex = new Map<string, number[]>();

  for (let i = 0; i < enabled.length; i += 1) {
    const entry = enabled[i];
    const w = normalizeVocabularyValue(entry.written);
    normWritten[i] = w;
    let wBucket = writtenIndex.get(w);
    if (wBucket) wBucket.push(i);
    else writtenIndex.set(w, [i]);

    const aliases = entry.aliases;
    const normalizedList: string[] = new Array(aliases.length);
    for (let k = 0; k < aliases.length; k += 1) {
      const a = normalizeVocabularyValue(aliases[k]);
      normalizedList[k] = a;
      let aBucket = aliasIndex.get(a);
      if (aBucket) {
        if (aBucket[aBucket.length - 1] !== i) aBucket.push(i);
      } else {
        aliasIndex.set(a, [i]);
      }
    }
    normAliases[i] = normalizedList;
  }

  for (let i = 0; i < enabled.length; i += 1) {
    const bucket = writtenIndex.get(normWritten[i])!;
    if (bucket.length <= 1) continue;
    const left = enabled[i];
    for (let b = 0; b < bucket.length; b += 1) {
      const j = bucket[b];
      if (j <= i) continue;
      const right = enabled[j];
      if (!scopesOverlap(left.scope, right.scope)) continue;
      return `'${right.written.trim()}' conflicts with the existing written term '${left.written.trim()}'.`;
    }
  }

  const edges: number[][] = new Array(enabled.length);
  for (let i = 0; i < enabled.length; i += 1) {
    const entry = enabled[i];
    const aliases = normAliases[i];
    const targets: number[] = [];
    for (let k = 0; k < aliases.length; k += 1) {
      const bucket = writtenIndex.get(aliases[k]);
      if (!bucket) continue;
      for (let b = 0; b < bucket.length; b += 1) {
        const targetIdx = bucket[b];
        if (scopesOverlap(entry.scope, enabled[targetIdx].scope)) {
          targets.push(targetIdx);
        }
      }
    }
    edges[i] = targets;
  }
  // 0 = unvisited, 1 = visiting, 2 = visited
  const state = new Uint8Array(enabled.length);
  const visitsCycle = (node: number): boolean => {
    const s = state[node];
    if (s === 1) return true;
    if (s === 2) return false;
    state[node] = 1;
    const nexts = edges[node];
    for (let k = 0; k < nexts.length; k += 1) {
      if (visitsCycle(nexts[k])) return true;
    }
    state[node] = 2;
    return false;
  };
  for (let i = 0; i < enabled.length; i += 1) {
    if (edges[i].length > 0 && visitsCycle(i)) {
      return 'Cyclic aliases are not allowed. A spoken alias cannot lead back to its starting written term.';
    }
  }

  for (let i = 0; i < enabled.length; i += 1) {
    const entry = enabled[i];
    const seen = new Set<string>();
    const aliases = entry.aliases;
    const normalizedList = normAliases[i];
    const entryNormWritten = normWritten[i];
    for (let k = 0; k < aliases.length; k += 1) {
      const alias = aliases[k];
      const normalized = normalizedList[k];
      if (seen.has(normalized)) return `Spoken alias '${alias.trim()}' is duplicated for '${entry.written.trim()}'.`;
      seen.add(normalized);
      if (normalized === entryNormWritten) {
        return `'${alias.trim()}' is already the written form; remove it from Spoken aliases.`;
      }
      if (COMMAND_PHRASES.has(normalized)) {
        return `'${alias.trim()}' is a built-in spoken formatting phrase. Aliases cannot override it.`;
      }
      let bestWrittenJ = -1;
      const wBucket = writtenIndex.get(normalized);
      if (wBucket) {
        for (let b = 0; b < wBucket.length; b += 1) {
          const j = wBucket[b];
          if (j !== i && scopesOverlap(entry.scope, enabled[j].scope)) {
            bestWrittenJ = j;
            break;
          }
        }
      }
      let bestAliasJ = -1;
      const aBucket = aliasIndex.get(normalized);
      if (aBucket && aBucket.length > 1) {
        for (let b = 0; b < aBucket.length; b += 1) {
          const j = aBucket[b];
          if (j !== i && scopesOverlap(entry.scope, enabled[j].scope)) {
            bestAliasJ = j;
            break;
          }
        }
      }
      if (bestWrittenJ >= 0 && (bestAliasJ < 0 || bestWrittenJ <= bestAliasJ)) {
        return `'${alias.trim()}' is already the written form for '${enabled[bestWrittenJ].written.trim()}'.`;
      }
      if (bestAliasJ >= 0) {
        return `Spoken alias '${alias.trim()}' is ambiguous between '${entry.written.trim()}' and '${enabled[bestAliasJ].written.trim()}'.`;
      }
    }
  }
  return null;
}
