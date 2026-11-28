import { db, type JobRecord } from '@/lib/db';

/**
 * Rewrites saved jobs' resolved entry IDs after entries were merged
 * (old ID → surviving ID). Run inside a rw transaction on `jobs`.
 */
export async function repointJobs(remap: ReadonlyMap<string, string>): Promise<void> {
  if (remap.size === 0) return;
  await db.jobs
    .where('resolvedEntryIds')
    .anyOf([...remap.keys()])
    .modify((job: JobRecord) => {
      for (const term of job.extractedTerms) {
        if (term.resolvedEntryId && remap.has(term.resolvedEntryId)) term.resolvedEntryId = remap.get(term.resolvedEntryId)!;
      }
      job.resolvedEntryIds = [...new Set(job.resolvedEntryIds.map((entryId) => remap.get(entryId) ?? entryId))];
    });
}
