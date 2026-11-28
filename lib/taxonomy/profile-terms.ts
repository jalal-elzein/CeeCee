import { nanoid } from 'nanoid';
import { db } from '@/lib/db';
import type { TaxonomyEntry, TermCategory } from '@/lib/db';
import { termKey } from './term-suggestions';
import { CURRENT_TAXONOMY_VERSION } from './version';

export interface ProfileTerm {
  term: string;
  category: TermCategory;
}

/**
 * Active entries of one category, for profile autocomplete. Candidates are
 * left out on purpose: autocomplete nudges toward established canonical
 * forms, and unpromoted candidates haven't earned that yet.
 */
export async function loadActiveEntries(category: TermCategory): Promise<TaxonomyEntry[]> {
  const entries = await db.taxonomyEntries.where('category').equals(category).toArray();
  return entries.filter((entry) => entry.status === 'active');
}

/**
 * Adds profile terms the taxonomy doesn't know yet as candidates, so
 * they're treated like any other unrecognized term from then on (design
 * doc, "anything unrecognized is accepted and stored raw, becoming a
 * candidate like any other"). A term counts as known if it matches any
 * entry's canonical name or alias in any category, active or candidate —
 * category is a property of the term, so typing it into a different field
 * doesn't make it a new term.
 *
 * Must be called inside a transaction that includes `taxonomyEntries` when
 * it should commit together with the profile. Returns the number added.
 */
export async function registerProfileTerms(terms: readonly ProfileTerm[]): Promise<number> {
  const known = new Set<string>();
  await db.taxonomyEntries.each((entry) => {
    known.add(termKey(entry.canonicalName));
    for (const alias of entry.aliases) known.add(termKey(alias));
  });

  const now = Date.now();
  const candidates: TaxonomyEntry[] = [];
  for (const { term, category } of terms) {
    const key = termKey(term);
    if (!key || known.has(key)) continue;
    known.add(key);
    candidates.push({
      id: nanoid(),
      canonicalName: term.trim(),
      category,
      aliases: [],
      source: 'user',
      status: 'candidate',
      occurrenceCount: 0,
      firstSeenAt: now,
      versionAdded: CURRENT_TAXONOMY_VERSION,
      groupIds: [],
      satisfiesIds: [],
    });
  }

  if (candidates.length > 0) await db.taxonomyEntries.bulkAdd(candidates);
  return candidates.length;
}
