import { db, type Application, type JobRecord, type Score } from '@/lib/db';
import { clearApplication } from './applications';
import { SAVED_COLLECTION_ID } from './collections';

/**
 * The tracked-jobs list (design doc, MVP: "a single list view of tracked
 * jobs with the match score and application verdict visible").
 */

export type JobListView = 'saved' | 'applied' | 'all';
export type JobListSort = 'best-match' | 'overall-match' | 'newest';

export interface JobListRow {
  job: JobRecord;
  score: Score | null;
  application: Application | null;
  collectionIds: string[];
  saved: boolean;
}

export interface JobListQuery {
  view?: JobListView;
  /** Only jobs in this collection, on top of the view. */
  collectionId?: string | null;
  sort?: JobListSort;
}

/** Unscored jobs sort after scored ones, whatever the direction. */
const byScore = (pick: (row: JobListRow) => number | null | undefined) => (a: JobListRow, b: JobListRow) =>
  (pick(b) ?? -1) - (pick(a) ?? -1);

const SORTS: Record<JobListSort, (a: JobListRow, b: JobListRow) => number> = {
  'best-match': (a, b) =>
    byScore((row) => row.score?.requiredScore)(a, b) || byScore((row) => row.score?.overallScore)(a, b) || b.job.firstSeenAt - a.job.firstSeenAt,
  'overall-match': (a, b) => byScore((row) => row.score?.overallScore)(a, b) || b.job.firstSeenAt - a.job.firstSeenAt,
  newest: (a, b) => b.job.firstSeenAt - a.job.firstSeenAt,
};

export async function listJobs({ view = 'saved', collectionId = null, sort = 'best-match' }: JobListQuery = {}): Promise<JobListRow[]> {
  const [jobs, scores, applications, items] = await Promise.all([
    db.jobs.toArray(),
    db.scores.toArray(),
    db.applications.toArray(),
    db.collectionItems.toArray(),
  ]);
  const scoreOf = new Map(scores.map((score) => [score.jobId, score]));
  const applicationOf = new Map(applications.map((application) => [application.jobId, application]));
  const collectionsOf = new Map<string, string[]>();
  for (const item of items) collectionsOf.set(item.jobId, [...(collectionsOf.get(item.jobId) ?? []), item.collectionId]);

  const rows: JobListRow[] = jobs.map((job) => {
    const collectionIds = collectionsOf.get(job.id) ?? [];
    return {
      job,
      score: scoreOf.get(job.id) ?? null,
      application: applicationOf.get(job.id) ?? null,
      collectionIds,
      saved: collectionIds.includes(SAVED_COLLECTION_ID),
    };
  });

  return rows
    .filter((row) => (view === 'saved' ? row.saved : view === 'applied' ? row.application !== null : true))
    .filter((row) => !collectionId || row.collectionIds.includes(collectionId))
    .sort(SORTS[sort]);
}

/**
 * Removes a job and everything about it: its sources, score, collection
 * memberships and application history. Candidate terms it mentioned are
 * recounted, since a candidate's count is the postings that mention it.
 */
export async function deleteJob(jobId: string): Promise<void> {
  await clearApplication(jobId);
  await db.transaction('rw', [db.jobs, db.jobSources, db.scores, db.collectionItems, db.taxonomyEntries], async () => {
    const mentioned = (await db.jobs.get(jobId))?.resolvedEntryIds ?? [];
    await db.jobSources.where('jobId').equals(jobId).delete();
    await db.scores.where('jobId').equals(jobId).delete();
    await db.collectionItems.where('jobId').equals(jobId).delete();
    await db.jobs.delete(jobId);

    const candidates = (await db.taxonomyEntries.bulkGet(mentioned)).filter((entry) => entry?.status === 'candidate');
    for (const candidate of candidates) {
      await db.taxonomyEntries.update(candidate!.id, { occurrenceCount: await db.jobs.where('resolvedEntryIds').equals(candidate!.id).count() });
    }
  });
}
