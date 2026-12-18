import { db, type JobOverrides, type JobRecord } from '@/lib/db';
import { scoreAndStoreJob } from '@/lib/scoring/store';
import { mergeAndStore, ruleBasedLayer, TermResolver } from './layers';

/**
 * Saving the user's corrections to a job (design doc, "The user has the
 * last word on a job's facts"). The job is rebuilt from its stored layers
 * with the new corrections on top, then re-scored.
 */

/** Removes undefined fields, and the whole layer when nothing is left. */
function tidy(overrides: JobOverrides): JobOverrides | undefined {
  const kept = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined)) as JobOverrides;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * Replaces the job's corrections with `overrides`. A field left out goes
 * back to what was extracted; a field set to null is "not stated".
 */
export async function setJobOverrides(jobId: string, overrides: JobOverrides): Promise<JobRecord> {
  const record = await db.transaction('rw', db.jobs, db.taxonomyEntries, async () => {
    const job = await db.jobs.get(jobId);
    if (!job) throw new Error('That job no longer exists.');
    const entries = await db.taxonomyEntries.toArray();
    const active = entries.filter((entry) => entry.status === 'active');
    const updated: JobRecord = { ...job, overrides: tidy(overrides) };
    return mergeAndStore(ruleBasedLayer(updated, active), job.llm ?? null, new TermResolver(entries));
  });
  await scoreAndStoreJob(record);
  return record;
}

/** Puts every field back to what was extracted. */
export const clearJobOverrides = (jobId: string) => setJobOverrides(jobId, {});
