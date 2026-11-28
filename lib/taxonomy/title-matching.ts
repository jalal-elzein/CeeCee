import type { OnetSeed, SeedOccupation } from '@/lib/onet/types';

/**
 * - `exact`: same words as the title ("data scientist" ↔ "Data Scientists")
 * - `partial`: every query word starts a word in the title, so it works as
 *   type-ahead ("softw eng" → "Software Engineer")
 * - `broader`: the title's words all appear in the query, so the title is a
 *   more general version of what was typed ("senior software engineer" →
 *   "Software Engineer")
 */
export type MatchType = 'exact' | 'partial' | 'broader';

export interface JobTitleMatch {
  title: string;
  /**
   * Every O*NET occupation this title is filed under — often more than one
   * ("Machine Learning Engineer" is under three). The title, not the
   * occupation, is the unit: O*NET's occupation groupings don't match how
   * jobs are distinguished in practice (ML Engineer, AI Engineer, and Data
   * Scientist are different jobs, but O*NET groups some of them together).
   * The occupation whose own name is this title, if any, comes first.
   */
  occupations: SeedOccupation[];
  matchType: MatchType;
}

/**
 * The identity of a job title: case and whitespace don't make two titles
 * different jobs, but anything else does. Exported so the UI dedupes picks
 * by exactly the same rule the matcher groups results by.
 */
export function jobTitleKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

interface IndexedTitle {
  title: string;
  occupationCodes: string[];
  words: string[];
  /** Words joined with no separator, so "backend" and "Back End" compare equal. */
  compact: string;
  /** Some occupation's own O*NET-SOC title, as opposed to only an alternate. Preferred when otherwise tied. */
  isCanonical: boolean;
}

const MATCH_TYPE_RANK: Record<MatchType, number> = { exact: 0, partial: 1, broader: 2 };

/** Crude plural folding so "Scientist" and "Scientists" compare equal. Applied to both sides, so it only needs to be consistent, not linguistically correct. */
function stem(word: string): string {
  return word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
}

function toWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(stem);
}

// Grouping and tokenizing ~60k title entries on every keystroke is wasted
// work; do it once per loaded seed.
const indexCache = new WeakMap<OnetSeed, IndexedTitle[]>();

function getIndex(seed: OnetSeed): IndexedTitle[] {
  let index = indexCache.get(seed);
  if (index) return index;

  const canonicalTitles = new Map(seed.occupations.map((occupation) => [occupation.code, occupation.title]));
  const byKey = new Map<string, IndexedTitle>();
  for (const entry of seed.titleIndex) {
    const key = jobTitleKey(entry.text);
    const isCanonical = canonicalTitles.get(entry.occupationCode) === entry.text;
    let title = byKey.get(key);
    if (!title) {
      const words = toWords(entry.text);
      title = { title: entry.text, occupationCodes: [], words, compact: words.join(''), isCanonical: false };
      byKey.set(key, title);
    }
    if (!title.occupationCodes.includes(entry.occupationCode)) {
      // The occupation this title is the canonical name of goes first.
      if (isCanonical) title.occupationCodes.unshift(entry.occupationCode);
      else title.occupationCodes.push(entry.occupationCode);
    }
    title.isCanonical ||= isCanonical;
  }

  index = [...byKey.values()];
  indexCache.set(seed, index);
  return index;
}

/** True when some run of consecutive query words spells out the title, ignoring how either side splits words ("senior backend engineer" contains "Back End Engineer"). */
function queryHasRunSpellingTitle(queryWords: string[], titleCompact: string): boolean {
  for (let start = 0; start < queryWords.length; start++) {
    let joined = '';
    for (let end = start; end < queryWords.length && joined.length < titleCompact.length; end++) {
      joined += queryWords[end];
      if (joined === titleCompact) return true;
    }
  }
  return false;
}

interface Candidate {
  title: IndexedTitle;
  matchType: MatchType;
  /** Words on one side with no counterpart on the other — fewer means a tighter match. */
  unmatchedWords: number;
}

function classify(queryWords: string[], queryCompact: string, title: IndexedTitle): Candidate | null {
  if (title.compact === queryCompact) {
    return { title, matchType: 'exact', unmatchedWords: 0 };
  }

  const titleContainsQuery =
    queryWords.every((queryWord) => title.words.some((titleWord) => titleWord.startsWith(queryWord))) ||
    title.compact.startsWith(queryCompact);
  if (titleContainsQuery) {
    return { title, matchType: 'partial', unmatchedWords: Math.max(0, title.words.length - queryWords.length) };
  }

  // Single-word titles are excluded from this direction: O*NET's short
  // titles include abbreviations like "DA" and "TA" that would otherwise
  // match nearly any query containing those words.
  const queryContainsTitle =
    title.words.length >= 2 &&
    (title.words.every((titleWord) => queryWords.includes(titleWord)) ||
      queryHasRunSpellingTitle(queryWords, title.compact));
  if (queryContainsTitle) {
    return { title, matchType: 'broader', unmatchedWords: queryWords.length - title.words.length };
  }

  return null;
}

function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    MATCH_TYPE_RANK[a.matchType] - MATCH_TYPE_RANK[b.matchType] ||
    a.unmatchedWords - b.unmatchedWords ||
    Number(b.title.isCanonical) - Number(a.title.isCanonical) ||
    a.title.title.length - b.title.title.length ||
    a.title.title.localeCompare(b.title.title)
  );
}

/**
 * Finds job titles matching what the user typed, for picking target jobs.
 * Answers the design doc's open question ("Define the job-title → O*NET
 * occupation matching method") with word-level matching against the
 * bundled title index — canonical O*NET-SOC titles plus ~54k real-world
 * alternate titles, so most everyday phrasings are already in there. No
 * fuzzy-distance algorithm or LLM call: deliberately deterministic and free.
 *
 * Returns one result per distinct title (see `jobTitleKey`), with every
 * occupation that title is filed under.
 */
export function findJobTitleMatches(query: string, seed: OnetSeed, limit = 5): JobTitleMatch[] {
  const queryWords = toWords(query);
  if (queryWords.length === 0) return [];
  const queryCompact = queryWords.join('');

  const candidates: Candidate[] = [];
  for (const title of getIndex(seed)) {
    const candidate = classify(queryWords, queryCompact, title);
    if (candidate) candidates.push(candidate);
  }

  const occupationsByCode = new Map(seed.occupations.map((occupation) => [occupation.code, occupation]));
  return candidates
    .sort(compareCandidates)
    .slice(0, limit)
    .map(({ title, matchType }) => ({
      title: title.title,
      occupations: title.occupationCodes
        .map((code) => occupationsByCode.get(code))
        .filter((occupation): occupation is SeedOccupation => occupation !== undefined),
      matchType,
    }));
}
