import { db, type Application, type JobRecord, type Score } from '@/lib/db';
import { clearApplication } from './applications';
import { SAVED_COLLECTION_ID } from './collections';
import { compileFilter, salaryForSorting, type JobFilter } from './filters';

/**
 * The tracked-jobs list (design doc, MVP: "a single list view of tracked
 * jobs with the match score and application verdict visible"; Phase 2:
 * "filtering/sorting in the job list").
 */

export type JobListView = 'saved' | 'applied' | 'all';
export type JobListSort = 'best-match' | 'overall-match' | 'newest' | 'oldest' | 'recent-activity' | 'salary' | 'company';

export const SORT_LABELS: Record<JobListSort, string> = {
  'best-match': 'Best match',
  'overall-match': 'Best match, with nice-to-haves',
  'recent-activity': 'Recent activity',
  newest: 'Newest',
  oldest: 'Oldest',
  salary: 'Highest salary',
  company: 'Company (A–Z)',
};

export interface JobListRow {
  job: JobRecord;
  score: Score | null;
  application: Application | null;
  collectionIds: string[];
  saved: boolean;
  /** The latest stage change, or when the job was first seen if it has none. */
  lastActivityAt: number;
}

export interface JobListQuery {
  view?: JobListView;
  /** Only jobs in this collection, on top of the view. */
  collectionId?: string | null;
  sort?: JobListSort;
  filter?: JobFilter;
  /** For "first seen within"; injectable for tests. */
  now?: number;
}

export interface JobListResult {
  rows: JobListRow[];
  /** How many the view and collection hold before filtering, for "12 of 40". */
  totalInView: number;
}

/** Missing values sort last, whatever the direction. */
const descending = (pick: (row: JobListRow) => number | null | undefined) => (a: JobListRow, b: JobListRow) =>
  (pick(b) ?? -Infinity) - (pick(a) ?? -Infinity) || 0;
const newestFirst = (a: JobListRow, b: JobListRow) => b.job.firstSeenAt - a.job.firstSeenAt;

const SORTS: Record<JobListSort, (a: JobListRow, b: JobListRow) => number> = {
  'best-match': (a, b) =>
    descending((row) => row.score?.requiredScore)(a, b) || descending((row) => row.score?.overallScore)(a, b) || newestFirst(a, b),
  'overall-match': (a, b) => descending((row) => row.score?.overallScore)(a, b) || newestFirst(a, b),
  'recent-activity': (a, b) => b.lastActivityAt - a.lastActivityAt || newestFirst(a, b),
  newest: newestFirst,
  oldest: (a, b) => a.job.firstSeenAt - b.job.firstSeenAt,
  // Currencies aren't converted: comparing £ with $ is approximate at best.
  salary: (a, b) => descending((row) => salaryForSorting(row.job))(a, b) || newestFirst(a, b),
  company: (a, b) => {
    const left = a.job.company ?? '';
    const right = b.job.company ?? '';
    // Jobs without a company go last, not first.
    if (!left !== !right) return left ? -1 : 1;
    return left.localeCompare(right, undefined, { sensitivity: 'base' }) || newestFirst(a, b);
  },
};

export async function listJobs({ view = 'saved', collectionId = null, sort = 'best-match', filter = {}, now }: JobListQuery = {}): Promise<JobListResult> {
  const [jobs, scores, applications, events, items] = await Promise.all([
    db.jobs.toArray(),
    db.scores.toArray(),
    db.applications.toArray(),
    db.applicationEvents.toArray(),
    db.collectionItems.toArray(),
  ]);
  const scoreOf = new Map(scores.map((score) => [score.jobId, score]));
  const applicationOf = new Map(applications.map((application) => [application.jobId, application]));
  const lastEventOf = new Map<number, number>();
  for (const event of events) lastEventOf.set(event.applicationId, Math.max(lastEventOf.get(event.applicationId) ?? 0, event.occurredAt));
  const collectionsOf = new Map<string, string[]>();
  for (const item of items) collectionsOf.set(item.jobId, [...(collectionsOf.get(item.jobId) ?? []), item.collectionId]);

  const rows: JobListRow[] = jobs.map((job) => {
    const collectionIds = collectionsOf.get(job.id) ?? [];
    const application = applicationOf.get(job.id) ?? null;
    return {
      job,
      score: scoreOf.get(job.id) ?? null,
      application,
      collectionIds,
      saved: collectionIds.includes(SAVED_COLLECTION_ID),
      lastActivityAt: (application?.id !== undefined && lastEventOf.get(application.id)) || job.firstSeenAt,
    };
  });

  const inView = rows
    .filter((row) => (view === 'saved' ? row.saved : view === 'applied' ? row.application !== null : true))
    .filter((row) => !collectionId || row.collectionIds.includes(collectionId));
  const matches = compileFilter(filter, now);
  return {
    rows: inView.filter((row) => matches({ job: row.job, score: row.score, stage: row.application?.currentStage ?? null })).sort(SORTS[sort]),
    totalInView: inView.length,
  };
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
