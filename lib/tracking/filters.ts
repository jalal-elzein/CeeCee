import type { ApplicationStage, JobRecord, Score, WorkArrangement } from '@/lib/db';

/**
 * Filters for the jobs list (design doc, Phase 2: "filtering/sorting in the
 * job list"). Plain JSON throughout, so a smart collection can store a
 * filter as-is in `Collection.filterJson` and get the same result back.
 *
 * Every field is optional; an absent or empty field doesn't filter. Fields
 * that list values (stages, verdicts…) match any of them; separate fields
 * must all match.
 */
export interface JobFilter {
  /** Words that must all appear; "quoted phrases" match as a whole; -word excludes. */
  search?: string;
  verdicts?: VerdictFilter[];
  /** 0–1. Jobs without a required score never pass a minimum. */
  minRequiredScore?: number | null;
  minOverallScore?: number | null;
  stages?: StageFilter[];
  workArrangements?: (WorkArrangement | 'unknown')[];
  visa?: ('offered' | 'not-offered' | 'unknown')[];
  /** Only jobs whose posting states a salary. */
  salaryStated?: boolean;
  /** Only jobs first seen this many days ago or less. */
  seenWithinDays?: number | null;
  /** Taxonomy entry IDs the posting must all mention, in any section. */
  mentions?: string[];
}

export type VerdictFilter = 'worth-applying' | 'not-a-match' | 'no-verdict';
export type StageFilter = ApplicationStage | 'not-applied';

/** What a row needs for filtering; a subset of `JobListRow`, so filters are testable alone. */
export interface FilterableRow {
  job: JobRecord;
  score: Score | null;
  stage: ApplicationStage | null;
}

const DAY_MS = 86_400_000;

/** Lowercased with accents removed, so "Zürich" finds "Zurich" and "resume" finds "résumé". */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ');
}

export interface ParsedSearch {
  include: string[];
  exclude: string[];
}

/** `ml "recommender systems" -recruiter` → include ml and the phrase, exclude recruiter. */
export function parseSearch(search: string): ParsedSearch {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const match of search.matchAll(/(-?)"([^"]+)"|(-?)(\S+)/g)) {
    const negated = (match[1] ?? match[3]) === '-';
    const term = foldText((match[2] ?? match[4] ?? '').trim());
    if (!term || term === '-') continue;
    (negated ? exclude : include).push(term);
  }
  return { include, exclude };
}

/** Everything searched: the fields shown on the card, the terms found, and the posting itself. */
function searchableText(job: JobRecord): string {
  return foldText(
    [
      job.title,
      job.company,
      job.location,
      job.employmentType,
      job.seniority,
      job.workArrangement,
      job.salaryText,
      ...job.extractedTerms.map((term) => term.surfaceForm),
      job.rawDescription,
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

function verdictOf(score: Score | null): VerdictFilter {
  if (score?.verdict === true) return 'worth-applying';
  if (score?.verdict === false) return 'not-a-match';
  return 'no-verdict';
}

const some = <T>(values: readonly T[] | undefined): values is readonly T[] => Array.isArray(values) && values.length > 0;

/** True when the filter would leave anything out. */
export function isFilterActive(filter: JobFilter): boolean {
  return Boolean(
    filter.search?.trim() ||
      some(filter.verdicts) ||
      filter.minRequiredScore != null ||
      filter.minOverallScore != null ||
      some(filter.stages) ||
      some(filter.workArrangements) ||
      some(filter.visa) ||
      filter.salaryStated ||
      filter.seenWithinDays != null ||
      some(filter.mentions),
  );
}

/**
 * A search term matches at the start of a word, so typing "py" finds
 * PyTorch but "ml" doesn't find "html".
 */
function wordStart(term: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u');
}

/**
 * Builds the predicate once per filter, so search parsing isn't repeated
 * per row. `now` is injectable for the "first seen within" test.
 */
export function compileFilter(filter: JobFilter, now = Date.now()): (row: FilterableRow) => boolean {
  const parsed = filter.search?.trim() ? parseSearch(filter.search) : null;
  const search = parsed && { include: parsed.include.map(wordStart), exclude: parsed.exclude.map(wordStart) };
  const mentions = some(filter.mentions) ? filter.mentions : null;

  return ({ job, score, stage }) => {
    if (search) {
      const text = searchableText(job);
      if (!search.include.every((pattern) => pattern.test(text))) return false;
      if (search.exclude.some((pattern) => pattern.test(text))) return false;
    }
    if (some(filter.verdicts) && !filter.verdicts.includes(verdictOf(score))) return false;
    if (filter.minRequiredScore != null && (score?.requiredScore ?? -1) < filter.minRequiredScore) return false;
    if (filter.minOverallScore != null && (score?.overallScore ?? -1) < filter.minOverallScore) return false;
    if (some(filter.stages) && !filter.stages.includes(stage ?? 'not-applied')) return false;
    if (some(filter.workArrangements) && !filter.workArrangements.includes(job.workArrangement ?? 'unknown')) return false;
    if (some(filter.visa) && !filter.visa.includes(job.visaSponsorship?.status ?? 'unknown')) return false;
    if (filter.salaryStated && !job.salaryText) return false;
    if (filter.seenWithinDays != null && now - job.firstSeenAt > filter.seenWithinDays * DAY_MS) return false;
    if (mentions && !mentions.every((id) => job.resolvedEntryIds.includes(id))) return false;
    return true;
  };
}

/** A salary to sort by: the top of the range, else the bottom. Currencies aren't converted. */
export function salaryForSorting(job: JobRecord): number | null {
  return job.salaryRange?.max ?? job.salaryRange?.min ?? null;
}
