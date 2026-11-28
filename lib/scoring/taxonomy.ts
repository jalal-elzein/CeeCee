import type { TaxonomyEntry, TaxonomyGroup, TermCategory, UserProfile } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';

/** Categories inside the headline score (design doc, "Scoring uses categories"). Interpersonal terms never count. */
export const SCORED_CATEGORIES: ReadonlySet<TermCategory> = new Set(['tool', 'credential', 'method', 'domain']);

/** Uncategorized candidates (category null) never score. */
export const isScoredCategory = (category: TermCategory | null): boolean => category !== null && SCORED_CATEGORIES.has(category);

/** The taxonomy indexed for scoring: lookups by ID, by name, and by group. */
export interface ScoringTaxonomy {
  entries: Map<string, TaxonomyEntry>;
  /** Only active groups: proposed ones don't score until accepted. */
  groups: Map<string, TaxonomyGroup>;
  membersByGroup: Map<string, string[]>;
  byKey: Map<string, TaxonomyEntry[]>;
}

export function buildScoringTaxonomy(entries: readonly TaxonomyEntry[], groups: readonly TaxonomyGroup[]): ScoringTaxonomy {
  const activeGroups = new Map(groups.filter((group) => group.status === 'active').map((group) => [group.id, group]));
  const membersByGroup = new Map<string, string[]>();
  const byKey = new Map<string, TaxonomyEntry[]>();

  for (const entry of entries) {
    for (const groupId of entry.groupIds) {
      if (activeGroups.has(groupId)) membersByGroup.set(groupId, [...(membersByGroup.get(groupId) ?? []), entry.id]);
    }
    for (const name of [entry.canonicalName, ...entry.aliases]) {
      const key = termMatchKey(name);
      byKey.set(key, [...(byKey.get(key) ?? []), entry]);
    }
  }

  return { entries: new Map(entries.map((entry) => [entry.id, entry])), groups: activeGroups, membersByGroup, byKey };
}

/**
 * Resolves a term the user typed. Case is ignored — someone listing "spark"
 * under skills means Apache Spark — and when several entries share the
 * spelling, the one in the expected category wins.
 */
export function resolveTerm(term: string, taxonomy: ScoringTaxonomy, category?: TermCategory): TaxonomyEntry | null {
  const candidates = taxonomy.byKey.get(termMatchKey(term)) ?? [];
  return candidates.find((entry) => entry.category === category) ?? candidates[0] ?? null;
}

const PROFILE_FIELDS: [keyof UserProfile, TermCategory][] = [
  ['skillsAndTools', 'tool'],
  ['methods', 'method'],
  ['domainKnowledge', 'domain'],
  ['fieldsOfStudy', 'domain'],
  ['credentials', 'credential'],
  ['clearances', 'credential'],
];

/** Entry IDs for every profile term the taxonomy recognizes, in scored categories. */
export function profileEntryIds(profile: UserProfile, taxonomy: ScoringTaxonomy): Set<string> {
  const ids = new Set<string>();
  for (const [field, category] of PROFILE_FIELDS) {
    for (const term of profile[field] as string[]) {
      const entry = resolveTerm(term, taxonomy, category);
      if (entry && isScoredCategory(entry.category)) ids.add(entry.id);
    }
  }
  return ids;
}

/**
 * Everything the held entries satisfy, followed transitively, mapped to the
 * held entry it came from: SageMaker held gives { SageMaker → SageMaker,
 * AWS → SageMaker }. Never runs downward (design doc, "Satisfies links").
 */
export function satisfiesClosure(held: Iterable<string>, taxonomy: ScoringTaxonomy): Map<string, string> {
  const origin = new Map<string, string>();
  for (const start of held) {
    const queue = [start];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (origin.has(id)) continue;
      origin.set(id, start);
      queue.push(...(taxonomy.entries.get(id)?.satisfiesIds ?? []));
    }
  }
  return origin;
}
