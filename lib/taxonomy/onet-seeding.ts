import { nanoid } from 'nanoid';
import { db } from '@/lib/db';
import type { TaxonomyEntry } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';
import { loadOnetSeed } from '@/lib/onet/loader';
import { CURRENT_TAXONOMY_VERSION } from './version';

export interface SeedTaxonomyResult {
  insertedCount: number;
  alreadyPresentCount: number;
}

/**
 * Inserts every Tool-category entry referencing any of the given occupation
 * codes into the user's taxonomy (design doc, "Seeding from O*NET"),
 * skipping ones already present by canonical name so re-running onboarding,
 * or adding a second target title later, doesn't create duplicates.
 *
 * Entries land directly as status: 'active' — O*NET is a trusted source,
 * unlike postings-derived candidates, which need the 3-posting promotion
 * threshold (design doc, "Growth by automatic promotion") before they're
 * trusted the same way.
 *
 * Domain-category seeding from O*NET's Knowledge table is deliberately not
 * here — reviewed by hand and dropped as unusable (see lib/onet/README.md).
 * Domain, Method, and Credential entries all come from automatic promotion
 * only, from day one.
 */
export async function seedTaxonomyFromOccupations(occupationCodes: string[]): Promise<SeedTaxonomyResult> {
  const seed = await loadOnetSeed();
  const codeSet = new Set(occupationCodes);

  const relevantTools = seed.tools.filter((tool) => tool.occupationCodes.some((code) => codeSet.has(code)));

  // Aliases count, in every category: the curated seed claims O*NET names as
  // aliases ("Amazon Web Services AWS software" → AWS, "Microservices
  // Architecture" → the Microservices method), and re-adding them as
  // separate entries would make two entries compete for the same text.
  const existingNames = new Set<string>();
  await db.taxonomyEntries.each((entry) => {
    for (const name of [entry.canonicalName, ...entry.aliases]) existingNames.add(termMatchKey(name));
  });

  const now = Date.now();
  const newEntries: TaxonomyEntry[] = [];
  for (const tool of relevantTools) {
    const key = termMatchKey(tool.canonicalName);
    if (existingNames.has(key)) continue;
    existingNames.add(key); // guards duplicates when a tool matches more than one requested occupation

    newEntries.push({
      id: nanoid(),
      canonicalName: tool.canonicalName,
      category: 'tool',
      subtype: tool.subtype ?? undefined,
      aliases: [],
      source: 'onet',
      status: 'active',
      occurrenceCount: 0,
      firstSeenAt: now,
      demandSignal: tool.demandSignal ?? undefined,
      versionAdded: CURRENT_TAXONOMY_VERSION,
      groupIds: [],
      satisfiesIds: [],
    });
  }

  if (newEntries.length > 0) {
    await db.taxonomyEntries.bulkAdd(newEntries);
  }

  return {
    insertedCount: newEntries.length,
    alreadyPresentCount: relevantTools.length - newEntries.length,
  };
}
