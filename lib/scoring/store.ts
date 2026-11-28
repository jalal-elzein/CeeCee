import { db, type Score } from '@/lib/db';
import { getUserProfile } from '@/lib/profile';
import { scoreJob, type ScorableJob } from './score';
import { buildScoringTaxonomy, type ScoringTaxonomy } from './taxonomy';

export interface ScoringContext {
  profile: Awaited<ReturnType<typeof getUserProfile>>;
  taxonomy: ScoringTaxonomy;
}

export async function loadScoringContext(): Promise<ScoringContext> {
  const [profile, entries, groups] = await Promise.all([getUserProfile(), db.taxonomyEntries.toArray(), db.taxonomyGroups.toArray()]);
  return { profile, taxonomy: buildScoringTaxonomy(entries, groups) };
}

/** Replaces a job's score. `scores` keeps one row per job; it's derived data, rebuilt freely. */
async function storeScores(scores: Score[]): Promise<void> {
  await db.transaction('rw', db.scores, async () => {
    await db.scores.where('jobId').anyOf(scores.map((score) => score.jobId)).delete();
    await db.scores.bulkAdd(scores);
  });
}

export async function scoreAndStoreJob(job: ScorableJob, context?: ScoringContext): Promise<Score> {
  const { profile, taxonomy } = context ?? (await loadScoringContext());
  const score = scoreJob(job, profile, taxonomy);
  await storeScores([score]);
  return score;
}

/**
 * Re-scores every saved job. Run after anything that changes what a score
 * would be — the profile, the taxonomy — so the corpus is always scored
 * under one profile and one taxonomy (design doc, "Scores are recomputed,
 * never frozen"). Matching is local and deterministic, so this is fast.
 */
export async function rescoreAllJobs(): Promise<number> {
  const context = await loadScoringContext();
  const jobs = await db.jobs.toArray();
  if (jobs.length === 0) return 0;
  const computedAt = Date.now();
  await storeScores(jobs.map((job) => scoreJob(job, context.profile, context.taxonomy, computedAt)));
  return jobs.length;
}

/**
 * For callers whose own work already succeeded (a profile save, a taxonomy
 * update): a failed re-score is logged rather than reported as their
 * failure. Scores refresh on the next extraction or save regardless.
 */
export function rescoreAllJobsInBackground(): void {
  rescoreAllJobs().catch((error: unknown) => console.error('[ceecee] re-scoring saved jobs failed', error));
}

export async function getScore(jobId: string): Promise<Score | undefined> {
  return db.scores.where('jobId').equals(jobId).first();
}
