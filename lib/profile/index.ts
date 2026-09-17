import { db } from '@/lib/db';
import type { TargetJob, UserProfile } from '@/lib/db';
import { seedTaxonomyFromOccupations, type SeedTaxonomyResult } from '@/lib/taxonomy/onet-seeding';

export const MAX_TARGET_JOBS = 5;

const PROFILE_ID = 'singleton';

// Every field starts blank: nothing in the profile is required (design doc,
// "User profile"), and blank fields make requirements unevaluable, not failed.
function emptyProfile(): UserProfile {
  return {
    id: PROFILE_ID,
    skillsAndTools: [],
    credentials: [],
    methods: [],
    domainKnowledge: [],
    clearances: [],
    targetJobs: [],
    targetIndustries: [],
  };
}

/** Shape saved before target jobs were identified by name: one occupation each. */
interface LegacyTargetJob {
  title: string;
  occupationCode: string;
  occupationTitle: string;
}

/**
 * Converts target jobs saved in the old one-occupation shape. A converted
 * job keeps only the occupation it was saved with; picking the title again
 * brings in every occupation it's filed under. Only pre-release dev builds
 * wrote the old shape, so this can go once none of those profiles remain.
 */
function normalizeTargetJob(job: TargetJob | LegacyTargetJob): TargetJob {
  if ('occupations' in job) return job;
  return { title: job.title, occupations: [{ code: job.occupationCode, title: job.occupationTitle }] };
}

export async function getUserProfile(): Promise<UserProfile> {
  const profile = await db.userProfile.get(PROFILE_ID);
  if (!profile) return emptyProfile();
  const storedJobs = profile.targetJobs as (TargetJob | LegacyTargetJob)[];
  return { ...profile, targetJobs: storedJobs.map(normalizeTargetJob) };
}

/**
 * Saves the user's target jobs and seeds the taxonomy with the tools their
 * occupations use.
 *
 * Seeding runs first: if loading the O*NET bundle or writing tools fails,
 * the profile isn't updated either, so a retry starts from a consistent
 * state. The reverse partial failure (tools added, profile write fails) is
 * harmless — seeding skips tools already present, so retrying doesn't
 * duplicate them.
 *
 * Removing a target job does not remove the tools it seeded. The taxonomy
 * only grows (design doc, "Taxonomy & Extraction"), and a seeded tool may
 * also belong to another target job or have since shown up in postings.
 */
export async function saveTargetJobs(targetJobs: TargetJob[]): Promise<SeedTaxonomyResult> {
  if (targetJobs.length > MAX_TARGET_JOBS) {
    throw new Error(`At most ${MAX_TARGET_JOBS} target jobs can be saved.`);
  }

  const occupationCodes = [...new Set(targetJobs.flatMap((job) => job.occupations.map((occupation) => occupation.code)))];
  const result = await seedTaxonomyFromOccupations(occupationCodes);

  await db.transaction('rw', db.userProfile, async () => {
    const profile = await getUserProfile();
    await db.userProfile.put({ ...profile, targetJobs });
  });

  return result;
}
