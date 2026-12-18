import { nanoid } from 'nanoid';
import { salaryRangeOf } from '@/lib/extraction/pipeline';
import { db, type JobRecord, type LlmExtraction, type TaxonomyEntry } from '@/lib/db';
import { mergeExtraction, pageFieldsOf } from '@/lib/extraction/merge';
import { matchSectionTerms, resolvedEntryIdsOf, type JobRecordDraft } from '@/lib/extraction/pipeline';
import { termMatchKey } from '@/lib/extraction/term-matching';
import { rescoreAllJobs } from '@/lib/scoring/store';
import { CURRENT_TAXONOMY_VERSION } from '@/lib/taxonomy/version';

/**
 * Storing merged jobs (design doc, "Merging the two passes"): rebuilding a
 * job's rule-based layer against the current taxonomy, merging it with its
 * stored LLM layer, and recording LLM-found terms the taxonomy doesn't know
 * as candidates.
 */

/**
 * Resolves names against every entry, active entries first, so an LLM term
 * matching a known entry resolves to it and one matching only a candidate
 * resolves to the candidate (which counts its occurrence without scoring).
 * Updated in place as candidates are added.
 */
export class TermResolver {
  private readonly byKey = new Map<string, string>();

  constructor(entries: readonly TaxonomyEntry[]) {
    const ordered = [...entries].sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active'));
    for (const entry of ordered) this.add(entry);
  }

  add(entry: TaxonomyEntry): void {
    for (const name of [entry.canonicalName, ...entry.aliases]) {
      const key = termMatchKey(name);
      if (key && !this.byKey.has(key)) this.byKey.set(key, entry.id);
    }
  }

  readonly resolve = (surface: string): string | null => this.byKey.get(termMatchKey(surface)) ?? null;
}

/** A job reduced to its rule-based layer, with terms re-matched against the given active entries. */
export function ruleBasedLayer<T extends JobRecordDraft>(job: T, activeEntries: readonly TaxonomyEntry[]): T {
  const page = pageFieldsOf(job);
  return {
    ...job,
    title: page.title,
    company: page.company,
    location: page.location ?? undefined,
    postedDate: page.postedDate ?? undefined,
    employmentType: page.employmentType ?? undefined,
    seniority: undefined,
    contractType: page.contractType ?? undefined,
    industry: undefined,
    companySummary: undefined,
    workArrangement: page.workArrangement ?? undefined,
    visaSponsorship: undefined,
    ir35: undefined,
    contractLength: undefined,
    clearanceEligibility: undefined,
    salaryText: page.salary?.text,
    salaryRange: salaryRangeOf(page.salary),
    hardRequirements: [],
    extractedTerms: matchSectionTerms(job.rawDescription, job.sections, activeEntries),
    llm: undefined,
    extractionNotes: undefined,
    pageFields: page,
  };
}

/**
 * Merges and writes one job, creating candidate entries for LLM-found terms
 * nothing resolves to. A candidate's occurrence count is the number of saved
 * jobs mentioning it, recounted from the jobs themselves, so re-extracting a
 * posting never counts it twice. Run inside a rw transaction on `jobs` and
 * `taxonomyEntries`.
 */
export async function mergeAndStore(ruleBased: JobRecord, llm: LlmExtraction | null, resolver: TermResolver, now = Date.now()): Promise<JobRecord> {
  const previous = await db.jobs.get(ruleBased.id);
  const merged = mergeExtraction({ ruleBased, llm, resolve: resolver.resolve }) as JobRecord;

  const newCandidates = new Map<string, TaxonomyEntry>();
  for (const term of merged.extractedTerms) {
    if (term.resolvedEntryId) continue;
    const key = termMatchKey(term.surfaceForm);
    let candidate = newCandidates.get(key);
    if (!candidate) {
      candidate = {
        id: nanoid(),
        canonicalName: term.surfaceForm,
        category: null,
        aliases: [],
        source: 'promoted',
        status: 'candidate',
        occurrenceCount: 0,
        firstSeenAt: now,
        versionAdded: CURRENT_TAXONOMY_VERSION,
        groupIds: [],
        satisfiesIds: [],
      };
      newCandidates.set(key, candidate);
      resolver.add(candidate);
    }
    term.resolvedEntryId = candidate.id;
  }
  if (newCandidates.size > 0) await db.taxonomyEntries.bulkAdd([...newCandidates.values()]);

  merged.resolvedEntryIds = resolvedEntryIdsOf(merged.extractedTerms);
  await db.jobs.put(merged);

  // Recount every candidate this job mentions now or mentioned before.
  const touched = new Set([...(previous?.resolvedEntryIds ?? []), ...merged.resolvedEntryIds]);
  const candidates = (await db.taxonomyEntries.bulkGet([...touched])).filter((entry): entry is TaxonomyEntry => entry?.status === 'candidate');
  for (const candidate of candidates) {
    const occurrenceCount = await db.jobs.where('resolvedEntryIds').equals(candidate.id).count();
    if (occurrenceCount !== candidate.occurrenceCount) await db.taxonomyEntries.update(candidate.id, { occurrenceCount });
  }
  return merged;
}

/**
 * Re-matches every saved job against the current taxonomy, re-merges it
 * with its stored LLM layer, and re-scores — no model calls. Run after
 * anything that changes the taxonomy, so vocabulary learned later reaches
 * postings saved earlier.
 */
export async function refreshAllJobs(): Promise<number> {
  const count = await db.transaction('rw', db.jobs, db.taxonomyEntries, async () => {
    const entries = await db.taxonomyEntries.toArray();
    const active = entries.filter((entry) => entry.status === 'active');
    const resolver = new TermResolver(entries);
    const jobs = await db.jobs.toArray();
    for (const job of jobs) await mergeAndStore(ruleBasedLayer(job, active), job.llm ?? null, resolver);
    return jobs.length;
  });
  await rescoreAllJobs();
  return count;
}

/** For callers whose own work already succeeded; see `rescoreAllJobsInBackground`. */
export function refreshAllJobsInBackground(): void {
  refreshAllJobs().catch((error: unknown) => console.error('[ceecee] refreshing saved jobs failed', error));
}
