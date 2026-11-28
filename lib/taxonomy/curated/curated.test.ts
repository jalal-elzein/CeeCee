import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTermMatcher, termMatchKey } from '@/lib/extraction/term-matching';
import type { OnetSeed } from '@/lib/onet/types';
import { curatedEntries, curatedEntryId, curatedGroupId, curatedGroups } from './index';

// These tests are the guard rails for hand-editing the seed: each failure
// message names the entry or group to fix.

const entries = curatedEntries();
const groups = curatedGroups();
const byName = new Map(entries.map((entry) => [entry.name, entry]));
const onetSeed: OnetSeed = JSON.parse(gunzipSync(readFileSync(join(__dirname, '../../../public/onet/seed.json.gz'))).toString('utf8'));

/** Every surface form an entry can be matched by. */
const surfaces = (entry: (typeof entries)[number]) => [entry.name, ...entry.aliases, ...entry.onet];

describe('curated seed: entries', () => {
  it('has unique names', () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const entry of entries) {
      const key = termMatchKey(entry.name);
      if (seen.has(key)) clashes.push(`${entry.name} (also ${seen.get(key)})`);
      seen.set(key, entry.name);
    }
    expect(clashes).toEqual([]);
  });

  it('gives every entry and group a distinct stored ID', () => {
    const ids = [...entries.map((entry) => curatedEntryId(entry.name)), ...groups.map((group) => curatedGroupId(group.name))];
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it('never lets one surface form resolve to two entries', () => {
    const owner = new Map<string, string>();
    const clashes: string[] = [];
    for (const entry of entries) {
      for (const surface of new Set(surfaces(entry).map(termMatchKey))) {
        const existing = owner.get(surface);
        if (existing && existing !== entry.name) clashes.push(`"${surface}": ${existing} and ${entry.name}`);
        owner.set(surface, entry.name);
      }
    }
    expect(clashes).toEqual([]);
  });

  it('has no redundant aliases', () => {
    // An alias that differs from the name only in case does nothing unless the entry is case-sensitive.
    const redundant: string[] = [];
    for (const entry of entries) {
      const seen = new Set<string>();
      for (const surface of [entry.name, ...entry.aliases]) {
        const key = entry.caseSensitive ? surface : termMatchKey(surface);
        if (seen.has(key)) redundant.push(`${entry.name}: "${surface}"`);
        seen.add(key);
      }
    }
    expect(redundant).toEqual([]);
  });

  it('references only O*NET names that exist', () => {
    const onetNames = new Set(onetSeed.tools.map((tool) => tool.canonicalName));
    const missing = entries.flatMap((entry) => entry.onet.filter((name) => !onetNames.has(name)).map((name) => `${entry.name}: "${name}"`));
    expect(missing).toEqual([]);
  });

  it('claims every O*NET tool that shares a surface form with an entry', () => {
    // Otherwise seeding would create the O*NET tool as a second entry beside
    // the curated one, and the two would compete for the same text.
    const claimed = new Set(entries.flatMap((entry) => entry.onet));
    const owner = new Map(entries.flatMap((entry) => surfaces(entry).map((surface) => [termMatchKey(surface), entry.name] as const)));
    const unclaimed = onetSeed.tools
      .filter((tool) => owner.has(termMatchKey(tool.canonicalName)) && !claimed.has(tool.canonicalName))
      .map((tool) => `"${tool.canonicalName}" → add to ${owner.get(termMatchKey(tool.canonicalName))}'s onet list`);
    expect(unclaimed).toEqual([]);
  });

  it('can find every name and alias in text with the real term matcher', () => {
    const matcher = buildTermMatcher(
      entries.map((entry) => ({ id: entry.name, canonicalName: entry.name, aliases: [...entry.aliases, ...entry.onet], caseSensitive: entry.caseSensitive })),
    );
    const unmatched: string[] = [];
    for (const entry of entries) {
      for (const surface of surfaces(entry)) {
        const found = matcher.find(`We use ${surface} daily.`);
        // Compared by key: a trailing ")" in "(GCE)" is trimmed as punctuation, which is fine.
        const exact = found.length === 1 && found[0]!.entryId === entry.name && termMatchKey(found[0]!.surfaceForm) === termMatchKey(surface);
        if (!exact) unmatched.push(`${entry.name}: "${surface}" → ${JSON.stringify(found.map((match) => match.surfaceForm))}`);
      }
    }
    expect(unmatched).toEqual([]);
  });
});

describe('curated seed: satisfies links', () => {
  it('point at entries that exist, never at themselves', () => {
    const broken = entries.flatMap((entry) =>
      entry.satisfies.filter((target) => target === entry.name || !byName.has(target)).map((target) => `${entry.name} → ${target}`),
    );
    expect(broken).toEqual([]);
  });

  it('never form a cycle', () => {
    const cycles: string[] = [];
    const visit = (name: string, path: string[]) => {
      if (path.includes(name)) {
        cycles.push([...path, name].join(' → '));
        return;
      }
      for (const next of byName.get(name)?.satisfies ?? []) visit(next, [...path, name]);
    };
    for (const entry of entries) visit(entry.name, []);
    expect(cycles).toEqual([]);
  });

  it('never involve domains, which stay flat', () => {
    const domainLinks = entries.flatMap((entry) =>
      entry.satisfies
        .filter((target) => entry.category === 'domain' || byName.get(target)?.category === 'domain')
        .map((target) => `${entry.name} → ${target}`),
    );
    expect(domainLinks).toEqual([]);
  });
});

describe('curated seed: substitution groups', () => {
  it('have unique names', () => {
    const names = groups.map((group) => group.name);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it('have at least two distinct members that exist', () => {
    const problems = groups.flatMap((group) => {
      const unknown = group.members.filter((member) => !byName.has(member)).map((member) => `${group.name}: unknown member ${member}`);
      const duplicates = group.members.filter((member, index) => group.members.indexOf(member) !== index).map((member) => `${group.name}: ${member} listed twice`);
      const tooSmall = new Set(group.members).size < 2 ? [`${group.name}: needs at least two members`] : [];
      return [...unknown, ...duplicates, ...tooSmall];
    });
    expect(problems).toEqual([]);
  });

  it('keep each group to one scored category', () => {
    const problems = groups.flatMap((group) => {
      const categories = new Set(group.members.map((member) => byName.get(member)?.category));
      if (categories.size > 1) return [`${group.name}: mixes ${[...categories].join(', ')}`];
      if (categories.has('domain') || categories.has('interpersonal')) return [`${group.name}: ${[...categories][0]} terms are not grouped`];
      return [];
    });
    expect(problems).toEqual([]);
  });

  it('never put a member and something it satisfies in the same group', () => {
    // EKS satisfies Kubernetes in full; grouping them would also offer half credit, which is contradictory.
    const satisfiesClosure = (name: string, seen = new Set<string>()): Set<string> => {
      for (const next of byName.get(name)?.satisfies ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          satisfiesClosure(next, seen);
        }
      }
      return seen;
    };
    const problems = groups.flatMap((group) =>
      group.members.flatMap((member) =>
        [...satisfiesClosure(member)].filter((target) => group.members.includes(target)).map((target) => `${group.name}: ${member} satisfies ${target}`),
      ),
    );
    expect(problems).toEqual([]);
  });
});
