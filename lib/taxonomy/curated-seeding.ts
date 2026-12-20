import { storage } from '#imports';
import { db, type TaxonomyEntry, type TaxonomyGroup } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';
import {
  CURATED_FAMILIES,
  CURATED_SEED_VERSION,
  curatedEntries,
  curatedEntryId,
  curatedGroupId,
  curatedGroups,
  type CuratedFamily,
} from './curated';
import { repointJobs } from './repoint';
import { CURRENT_TAXONOMY_VERSION } from './version';

/** The seed version last applied to this browser's database. */
export const appliedCuratedSeedVersion = storage.defineItem<number>('local:curatedSeedVersion', { fallback: 0 });

export interface ApplyCuratedSeedResult {
  entries: number;
  groups: number;
  /** Pre-existing entries (O*NET seeds, profile candidates) folded into a curated entry. */
  merged: number;
  /** Curated entries from an earlier seed version, no longer in the seed, demoted to candidates. */
  retired: number;
}

/**
 * Writes the curated seed into the taxonomy (design doc, "Curated seed
 * alongside O*NET"). Safe to run any number of times.
 *
 * Entries already present for the same term — an O*NET tool the seed claims
 * ("Amazon Web Services AWS software" → AWS), or a term the user typed into
 * their profile before the seed knew it — are merged into the curated entry
 * rather than kept beside it, since two entries matching the same text would
 * compete. The merged entry keeps their occurrence counts, first-seen time,
 * demand signal and any aliases the seed doesn't already cover, and saved
 * jobs that referenced them are repointed at it.
 *
 * Curated groups and a curated entry's links are replaced on every apply.
 * Memberships in groups the seed didn't create (proposed at promotion, or
 * the user's) are kept, and links live on the entries that hold them, so
 * promoted entries' links survive untouched.
 *
 * An entry the user edited (renamed, re-kinded, re-spelled, removed or
 * restored) is theirs: it's left exactly as they left it, and never merged
 * into a curated entry (design doc, "The user has the last word on the
 * vocabulary").
 */
export async function applyCuratedSeed(families: readonly CuratedFamily[] = CURATED_FAMILIES): Promise<ApplyCuratedSeedResult> {
  const seedEntries = curatedEntries(families);
  const seedGroups = curatedGroups(families);
  const categoryOf = new Map(seedEntries.map((entry) => [entry.name, entry.category]));

  const groups: TaxonomyGroup[] = seedGroups.map((group) => ({
    id: curatedGroupId(group.name),
    name: group.name,
    category: categoryOf.get(group.members[0]!)!,
    source: 'curated',
    status: 'active',
    versionAdded: CURRENT_TAXONOMY_VERSION,
  }));
  const groupIdsByMember = new Map<string, string[]>();
  for (const group of seedGroups) {
    for (const member of group.members) {
      groupIdsByMember.set(member, [...(groupIdsByMember.get(member) ?? []), curatedGroupId(group.name)]);
    }
  }

  return db.transaction('rw', db.taxonomyEntries, db.taxonomyGroups, db.jobs, async () => {
    const existing = await db.taxonomyEntries.toArray();
    const byKey = new Map<string, TaxonomyEntry[]>();
    for (const entry of existing) {
      for (const name of [entry.canonicalName, ...entry.aliases]) {
        const key = termMatchKey(name);
        byKey.set(key, [...(byKey.get(key) ?? []), entry]);
      }
    }

    const now = Date.now();
    const claimed = new Set<string>();
    const remap = new Map<string, string>();
    const written: TaxonomyEntry[] = [];

    for (const entry of existing) if (entry.userEdited) claimed.add(entry.id);

    for (const seed of seedEntries) {
      const id = curatedEntryId(seed.name);
      if (existing.some((entry) => entry.id === id && entry.userEdited)) continue;
      const surfaces = [seed.name, ...seed.aliases, ...seed.onet];
      const seedKeys = new Set(surfaces.map(termMatchKey));

      const matches = existing.filter(
        (entry) => !claimed.has(entry.id) && (entry.id === id || [...seedKeys].some((key) => byKey.get(key)?.includes(entry))),
      );
      for (const match of matches) claimed.add(match.id);

      // Names the merged entries brought that the seed doesn't already cover —
      // a spelling the user typed, say — survive as aliases. Same-key names
      // are dropped so the seed's capitalization governs case-sensitive terms.
      const extraAliases = matches
        .flatMap((match) => [match.canonicalName, ...match.aliases])
        .filter((name, index, all) => !seedKeys.has(termMatchKey(name)) && all.findIndex((other) => termMatchKey(other) === termMatchKey(name)) === index);

      written.push({
        id,
        canonicalName: seed.name,
        category: seed.category,
        subtype: seed.subtype ?? matches.find((match) => match.subtype)?.subtype,
        aliases: [...new Set([...seed.aliases, ...seed.onet, ...extraAliases])].filter((name) => name !== seed.name),
        source: 'curated',
        status: 'active',
        occurrenceCount: matches.reduce((sum, match) => sum + match.occurrenceCount, 0),
        firstSeenAt: matches.length > 0 ? Math.min(...matches.map((match) => match.firstSeenAt)) : now,
        demandSignal: matches.find((match) => match.demandSignal)?.demandSignal,
        versionAdded: matches.length > 0 ? Math.min(...matches.map((match) => match.versionAdded)) : CURRENT_TAXONOMY_VERSION,
        // Curated memberships come from the seed; any other group (proposed
        // by the LLM at promotion, or the user's) is kept.
        groupIds: [
          ...new Set([
            ...(groupIdsByMember.get(seed.name) ?? []),
            ...matches.flatMap((match) => match.groupIds.filter((groupId) => !groupId.startsWith('curated-group:'))),
          ]),
        ],
        satisfiesIds: seed.satisfies.map(curatedEntryId),
        caseSensitive: seed.caseSensitive || undefined,
      });
      for (const match of matches) if (match.id !== id) remap.set(match.id, id);
    }

    // Groups dropped from the seed since the last apply go, and so do references to them.
    const groupIds = new Set(groups.map((group) => group.id));
    const staleGroups = (await db.taxonomyGroups.where('id').startsWith('curated-group:').primaryKeys()).filter((key) => !groupIds.has(key));
    const writtenIds = new Set(written.map((entry) => entry.id));
    const untouched = existing.filter((entry) => !writtenIds.has(entry.id) && !remap.has(entry.id));
    let retired = 0;
    const cleaned = untouched.flatMap((entry): TaxonomyEntry[] => {
      // A curated entry the seed no longer contains stops matching: it becomes
      // a candidate like any term the taxonomy hasn't vetted, keeping its
      // occurrence count rather than vanishing.
      if (entry.source === 'curated' && !entry.userEdited) {
        if (entry.status === 'candidate' && entry.groupIds.length === 0 && entry.satisfiesIds.length === 0) return [];
        retired += 1;
        return [{ ...entry, status: 'candidate', groupIds: [], satisfiesIds: [] }];
      }
      if (!entry.groupIds.some((groupId) => staleGroups.includes(groupId))) return [];
      return [{ ...entry, groupIds: entry.groupIds.filter((groupId) => !staleGroups.includes(groupId)) }];
    });

    await db.taxonomyGroups.bulkDelete(staleGroups);
    await db.taxonomyGroups.bulkPut(groups);
    await db.taxonomyEntries.bulkDelete([...remap.keys()]);
    await db.taxonomyEntries.bulkPut([...written, ...cleaned]);
    if (remap.size > 0) await repointJobs(remap);

    return { entries: written.length, groups: groups.length, merged: remap.size, retired };
  });
}

/**
 * Applies the seed if this browser hasn't got the current version yet.
 * Also re-applies if the groups table is empty despite the recorded
 * version, which means the database was cleared independently of
 * extension storage.
 */
export async function ensureCuratedSeed(): Promise<ApplyCuratedSeedResult | null> {
  const applied = await appliedCuratedSeedVersion.getValue();
  if (applied >= CURATED_SEED_VERSION && (await db.taxonomyGroups.count()) > 0) return null;

  const result = await applyCuratedSeed();
  await appliedCuratedSeedVersion.setValue(CURATED_SEED_VERSION);
  return result;
}
