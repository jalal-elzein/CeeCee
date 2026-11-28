import type { TermCategory } from '@/lib/db';

/**
 * The curated seed (design doc, "Curated seed alongside O*NET"): the
 * substitution groups O*NET doesn't supply, the entries those groups need
 * that O*NET lacks, "satisfies" links (SageMaker → AWS, TypeScript →
 * JavaScript), and aliases mapping O*NET's names to the forms postings use.
 *
 * Everything references entries by `name`, so the file reads and edits
 * like a list rather than a set of IDs. The tests in `curated.test.ts`
 * check every reference resolves and every alias is findable by the term
 * matcher.
 */

export interface CuratedEntry {
  /** Canonical display name: the short form people actually write ("AWS", not O*NET's "Amazon Web Services AWS software"). */
  name: string;
  /** Defaults to the family's category. */
  category?: TermCategory;
  /** Display only, never scored (design doc, "Category set"). Defaults to the family's subtype. */
  subtype?: string;
  /** Other ways postings write this exact thing. Full credit. */
  aliases?: string[];
  /**
   * O*NET tool names that are this same entry. When seeding, the O*NET entry
   * is merged into this one rather than kept alongside it, and these names
   * also match as aliases. Must match the O*NET seed (`public/onet/seed.json.gz`) exactly.
   */
  onet?: string[];
  /**
   * Entries that listing this one also satisfies, in full: a component
   * satisfies its product (SageMaker → AWS), a superset satisfies what it
   * contains (TypeScript → JavaScript, Scrum → Agile). One-way only, and
   * followed transitively (design doc, "Components satisfy their product").
   */
  satisfies?: string[];
  /**
   * Match only with the capitalization written here, for names that are
   * also ordinary words: "Spark", "React", "Swift", "Excel", "Helm".
   * Short names (two letters or fewer) are always case-sensitive anyway.
   */
  caseSensitive?: boolean;
}

export interface CuratedGroup {
  /** Shown on the card ("Azure — ≈ you have AWS, both cloud platforms"). */
  name: string;
  /** Entry names; all must share a category. */
  members: string[];
  /** Why this grouping is a judgement call. Present means: review this one. */
  contested?: string;
}

export interface CuratedFamily {
  /** Organizes this file only; not stored. */
  family: string;
  category: TermCategory;
  subtype?: string;
  entries: CuratedEntry[];
  groups: CuratedGroup[];
}
