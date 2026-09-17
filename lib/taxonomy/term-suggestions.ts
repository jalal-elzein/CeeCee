import type { TaxonomyEntry } from '@/lib/db';

export type SuggestableEntry = Pick<TaxonomyEntry, 'canonicalName' | 'aliases'>;

export interface TermSuggestion {
  /** The canonical form — what gets stored when the suggestion is picked. */
  name: string;
  /** Set when the query matched an alias rather than the canonical name, so the UI can show why ("k8s" → Kubernetes). */
  matchedAlias: string | null;
}

/**
 * Identity of a free-text term: case and whitespace don't make two entries
 * different, anything else does. Used both to dedupe a profile list and to
 * decide whether a term is already in the taxonomy.
 */
export function termKey(term: string): string {
  return term.trim().toLowerCase().replace(/\s+/g, ' ');
}

// Substring matches anywhere in a name ("script" → "JavaScript") are useful
// but noisy for very short queries.
const MIN_QUERY_FOR_SUBSTRING = 3;

function rank(name: string, query: string): number | null {
  const key = termKey(name);
  if (key === query) return 0;
  if (key.startsWith(query)) return 1;
  if (key.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query))) return 2;
  if (query.length >= MIN_QUERY_FOR_SUBSTRING && key.includes(query)) return 3;
  return null;
}

/**
 * Autocomplete for profile fields: nudges free text toward canonical
 * taxonomy forms (design doc, "Profile entry is free-text, not
 * pool-picking"). Matches canonical names and aliases; ranks exact, then
 * prefix, then word-prefix, then substring, shorter names first.
 */
export function suggestTerms(
  query: string,
  entries: readonly SuggestableEntry[],
  { exclude = [], limit = 8 }: { exclude?: readonly string[]; limit?: number } = {},
): TermSuggestion[] {
  const normalizedQuery = termKey(query);
  if (!normalizedQuery) return [];
  const excluded = new Set(exclude.map(termKey));

  const best = new Map<string, TermSuggestion & { rank: number }>();
  for (const entry of entries) {
    const key = termKey(entry.canonicalName);
    if (excluded.has(key)) continue;

    for (const [name, isAlias] of [
      [entry.canonicalName, false],
      ...entry.aliases.map((alias) => [alias, true] as const),
    ] as const) {
      const r = rank(name, normalizedQuery);
      if (r === null) continue;
      const existing = best.get(key);
      if (!existing || r < existing.rank) {
        best.set(key, { name: entry.canonicalName, matchedAlias: isAlias ? name : null, rank: r });
      }
    }
  }

  return [...best.values()]
    .sort((a, b) => a.rank - b.rank || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name, matchedAlias }) => ({ name, matchedAlias }));
}

/** The canonical form of `term` if it exactly matches a known name or alias, otherwise null. */
export function resolveCanonical(term: string, entries: readonly SuggestableEntry[]): string | null {
  const key = termKey(term);
  if (!key) return null;
  const match = entries.find(
    (entry) => termKey(entry.canonicalName) === key || entry.aliases.some((alias) => termKey(alias) === key),
  );
  return match?.canonicalName ?? null;
}
