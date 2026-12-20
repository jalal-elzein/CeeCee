import { db, type JobRecord } from '@/lib/db';

/**
 * Rewrites saved jobs' resolved entry IDs after entries were merged
 * (old ID → surviving ID), including the user's skill decisions, which are
 * keyed by entry. Run inside a rw transaction on `jobs`.
 */
export async function repointJobs(remap: ReadonlyMap<string, string>): Promise<void> {
  if (remap.size === 0) return;
  const affected = (job: JobRecord) =>
    job.resolvedEntryIds.some((entryId) => remap.has(entryId)) || Object.keys(job.overrides?.skills ?? {}).some((entryId) => remap.has(entryId));
  await db.jobs
    .filter(affected)
    .modify((job: JobRecord) => {
      if (job.overrides?.skills) {
        job.overrides.skills = Object.fromEntries(Object.entries(job.overrides.skills).map(([entryId, decision]) => [remap.get(entryId) ?? entryId, decision]));
      }
      for (const term of job.extractedTerms) {
        if (term.resolvedEntryId && remap.has(term.resolvedEntryId)) term.resolvedEntryId = remap.get(term.resolvedEntryId)!;
      }
      job.resolvedEntryIds = [...new Set(job.resolvedEntryIds.map((entryId) => remap.get(entryId) ?? entryId))];
    });
}
