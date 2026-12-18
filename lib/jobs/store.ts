import { db, type JobRecord } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import { canonicalizeUrl } from './canonical-url';
import { hashDescription, sha256Hex } from './hash';

/**
 * - `new`: first time this posting has been seen.
 * - `unchanged`: seen before with the same description. This is the cache
 *   hit: the LLM pass reuses what it stored last time instead of calling
 *   the model again (design doc, "Decision — cache extractions by URL +
 *   content hash").
 * - `updated`: seen before, but the posting's text has changed since.
 */
export type SaveOutcome = 'new' | 'unchanged' | 'updated';

/** What the popup is told: a save outcome, or `unsaved` when extraction worked but writing it failed. */
export type ExtractOutcome = SaveOutcome | 'unsaved';

export interface SavedJob {
  record: JobRecord;
  outcome: SaveOutcome;
}

/**
 * Writes an extraction, merging it into the job it duplicates if there is
 * one. Two deterministic rules, neither of which can produce a wrong merge
 * (design doc, "Dedup is deliberately minimal"):
 *
 * 1. Same canonical URL → same job.
 * 2. Same description hash at the same company → same job, reached from a
 *    new URL (a search-results link to a posting already saved from its own
 *    page). A posting with no identified company is never merged this way.
 *
 * A merged job keeps its ID, first-seen time and original source URL, so
 * nothing that references it (applications, collections) is disturbed.
 * Everything extracted is overwritten: the deterministic pass is cheap, and
 * re-running it picks up terms the taxonomy has learned since.
 *
 * `fresh` also drops the stored full read, so the posting is read again
 * from scratch instead of from the cache. The job keeps its ID, so what's
 * tracked about it (saved, collections, stage history) is untouched.
 */
export async function saveExtractedJob(draft: JobRecordDraft, { fresh = false }: { fresh?: boolean } = {}): Promise<SavedJob> {
  const canonicalUrl = canonicalizeUrl(draft.sourceUrl);
  const [urlHash, contentHash] = await Promise.all([sha256Hex(canonicalUrl), hashDescription(draft.rawDescription)]);

  return db.transaction('rw', db.jobs, db.jobSources, async () => {
    const source = await db.jobSources.where('urlHash').equals(urlHash).first();
    let existing = source ? await db.jobs.get(source.jobId) : undefined;
    if (!existing && draft.company !== null) {
      existing = await db.jobs.where('[company+contentHash]').equals([draft.company, contentHash]).first();
    }

    // Boards give a relative age ("2 hours ago") that gets coarser with
    // every revisit ("3 weeks ago"), so the first reading is the most precise.
    const postedDate = existing?.pageFields?.postedDate ?? existing?.postedDate ?? draft.pageFields?.postedDate ?? null;

    const record: JobRecord = existing
      ? {
          ...draft,
          id: existing.id,
          firstSeenAt: existing.firstSeenAt,
          sourceUrl: existing.sourceUrl,
          sourcePlatform: existing.sourcePlatform ?? draft.sourcePlatform,
          postedDate: postedDate ?? undefined,
          pageFields: draft.pageFields && { ...draft.pageFields, postedDate },
          // The LLM layer is the extraction cache: kept while the text is
          // unchanged, dropped when it changed, since it describes old text.
          llm: !fresh && existing.llm?.contentHash === contentHash ? existing.llm : undefined,
          // The user's corrections aren't extraction: no re-read, fresh or not, drops them.
          overrides: existing.overrides,
          contentHash,
        }
      : { ...draft, contentHash };

    await db.jobs.put(record);

    if (!source) {
      await db.jobSources.add({ urlHash, canonicalUrl, platform: draft.sourcePlatform, jobId: record.id });
    } else if (source.jobId !== record.id) {
      // The job this source pointed at is gone; repoint rather than leave it dangling.
      await db.jobSources.update(source.id!, { jobId: record.id });
    }

    const outcome: SaveOutcome = !existing ? 'new' : existing.contentHash === contentHash ? 'unchanged' : 'updated';
    return { record, outcome };
  });
}

/**
 * The saved job for a page address, if any: the popup shows it on opening
 * instead of waiting for the user to extract again. Matched by canonical
 * URL only, the same rule as saving, without reading the page.
 */
export async function findJobByUrl(url: string): Promise<JobRecord | undefined> {
  const urlHash = await sha256Hex(canonicalizeUrl(url));
  const source = await db.jobSources.where('urlHash').equals(urlHash).first();
  return source ? db.jobs.get(source.jobId) : undefined;
}
