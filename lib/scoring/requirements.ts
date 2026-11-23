import type { ExtractedTerm, TermRequirementResult, TermSection } from '@/lib/db';
import { SCORED_CATEGORIES, type ScoringTaxonomy } from './taxonomy';

/** Credit for a requirement met only by a substitute (design doc, "Substitution groups"). */
export const SUBSTITUTE_CREDIT = 0.5;

/** Strongest first. A term named in both "required" and "preferred" counts as required. */
const SECTION_ORDER: TermSection[] = ['required', 'responsibilities', 'other', 'preferred'];

/**
 * Turns a posting's resolved terms into requirements and checks each
 * against what the user holds (design doc, "Scoring is per requirement,
 * not per term"):
 *
 * 1. Each entry counts once, in the strongest section it appeared in.
 * 2. Entries in the same section that share a substitution group become
 *    one requirement — "AWS, GCP or Azure" is one ask, not three.
 * 3. A requirement earns full credit if the user holds a named entry, or
 *    something that satisfies one; half credit if they hold (or satisfy)
 *    another member of its group; nothing otherwise.
 *
 * `closure` is the satisfies closure of the user's profile entries (see
 * `satisfiesClosure`), mapping each reachable entry to the profile entry
 * that reached it.
 */
export function matchRequirements(
  terms: readonly ExtractedTerm[],
  held: ReadonlySet<string>,
  closure: ReadonlyMap<string, string>,
  taxonomy: ScoringTaxonomy,
): TermRequirementResult[] {
  // 1. Strongest section per scored entry, in order of first appearance.
  const sectionOf = new Map<string, TermSection>();
  for (const term of terms) {
    const entry = term.resolvedEntryId ? taxonomy.entries.get(term.resolvedEntryId) : undefined;
    if (!entry || entry.status !== 'active' || !SCORED_CATEGORIES.has(entry.category)) continue;
    const current = sectionOf.get(entry.id);
    if (!current || SECTION_ORDER.indexOf(term.section) < SECTION_ORDER.indexOf(current)) sectionOf.set(entry.id, term.section);
  }

  const activeGroupsOf = (id: string) => (taxonomy.entries.get(id)?.groupIds ?? []).filter((groupId) => taxonomy.groups.has(groupId));
  const nameOf = (id: string) => taxonomy.entries.get(id)?.canonicalName ?? id;

  // 2. Union entries that share an active group within the same section.
  const parent = new Map([...sectionOf.keys()].map((id) => [id, id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const firstInGroup = new Map<string, string>();
  for (const [id, section] of sectionOf) {
    for (const groupId of activeGroupsOf(id)) {
      const key = `${section}|${groupId}`;
      const other = firstInGroup.get(key);
      if (other) parent.set(find(id), find(other));
      else firstInGroup.set(key, id);
    }
  }
  const components = new Map<string, string[]>();
  for (const id of sectionOf.keys()) components.set(find(id), [...(components.get(find(id)) ?? []), id]);

  // 3. Score each requirement.
  const results = [...components.values()].map((named): TermRequirementResult => {
    const section = sectionOf.get(named[0]!)!;
    const base = { section, named: named.map(nameOf) };

    const direct = named.find((id) => held.has(id));
    if (direct) return { ...base, credit: 1, match: 'exact', via: nameOf(direct), group: null };

    const satisfied = named.find((id) => closure.has(id));
    if (satisfied) return { ...base, credit: 1, match: 'satisfied', via: nameOf(closure.get(satisfied)!), group: null };

    for (const groupId of new Set(named.flatMap(activeGroupsOf))) {
      const substitute = (taxonomy.membersByGroup.get(groupId) ?? []).find((member) => !named.includes(member) && closure.has(member));
      if (substitute) {
        return { ...base, credit: SUBSTITUTE_CREDIT, match: 'substitute', via: nameOf(substitute), group: taxonomy.groups.get(groupId)!.name };
      }
    }

    return { ...base, credit: 0, match: 'missing', via: null, group: null };
  });

  return results.sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section));
}
