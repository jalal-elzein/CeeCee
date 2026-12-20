import { db, EDUCATION_LEVELS } from '@/lib/db';
import type { TargetJob, TermCategory, UserProfile } from '@/lib/db';
import { seedTaxonomyFromOccupations, type SeedTaxonomyResult } from '@/lib/taxonomy/onet-seeding';
import { registerProfileTerms, type ProfileTerm } from '@/lib/taxonomy/profile-terms';
import { termKey } from '@/lib/taxonomy/term-suggestions';

export const MAX_TARGET_JOBS = 5;
export const MAX_YEARS_OF_EXPERIENCE = 80;

const PROFILE_ID = 'singleton';

/** Everything in the profile except target jobs, which save separately because saving them seeds the taxonomy. */
export type ProfileDetails = Omit<UserProfile, 'id' | 'targetJobs'>;

type ListField = {
  [K in keyof ProfileDetails]-?: ProfileDetails[K] extends string[] ? K : never;
}[keyof ProfileDetails];

/**
 * Which taxonomy category each list field's terms belong to. Target
 * industries have none — there's no Industry category — so they're stored
 * but never registered as taxonomy terms.
 */
export const LIST_FIELD_CATEGORIES: Record<ListField, TermCategory | null> = {
  skillsAndTools: 'tool',
  methods: 'method',
  domainKnowledge: 'domain',
  fieldsOfStudy: 'domain',
  credentials: 'credential',
  clearances: 'credential',
  targetIndustries: null,
};

// Every field starts blank: nothing in the profile is required (design doc,
// "User profile"), and blank fields make requirements unevaluable, not failed.
function emptyProfile(): UserProfile {
  return {
    id: PROFILE_ID,
    skillsAndTools: [],
    credentials: [],
    methods: [],
    domainKnowledge: [],
    fieldsOfStudy: [],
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
  const stored = await db.userProfile.get(PROFILE_ID);
  if (!stored) return emptyProfile();
  // Defaults first, so fields added after a profile was saved read as blank.
  const profile = { ...emptyProfile(), ...stored };
  const storedJobs = profile.targetJobs as (TargetJob | LegacyTargetJob)[];
  return { ...profile, targetJobs: storedJobs.map(normalizeTargetJob) };
}

/** Trimmed, blanks dropped, deduplicated by `termKey` keeping the first spelling. */
function cleanTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const term of terms) {
    const trimmed = term.trim().replace(/\s+/g, ' ');
    const key = termKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
  }
  return cleaned;
}

/**
 * Saves everything except target jobs, and registers any terms the
 * taxonomy doesn't know yet as candidates — in one transaction, so the
 * profile never references terms that weren't registered.
 *
 * Only these fields are written; target jobs saved from the other form are
 * left alone even if both are saved around the same time.
 */
export async function saveProfileDetails(details: ProfileDetails): Promise<void> {
  const { yearsOfExperience, educationLevel } = details;
  if (
    yearsOfExperience !== undefined &&
    !(Number.isFinite(yearsOfExperience) && yearsOfExperience >= 0 && yearsOfExperience <= MAX_YEARS_OF_EXPERIENCE)
  ) {
    throw new Error(`Years of experience must be between 0 and ${MAX_YEARS_OF_EXPERIENCE}.`);
  }
  if (educationLevel !== undefined && !EDUCATION_LEVELS.includes(educationLevel)) {
    throw new Error(`Unknown education level: ${educationLevel}`);
  }

  const cleaned: ProfileDetails = {
    ...details,
    ...Object.fromEntries(
      (Object.keys(LIST_FIELD_CATEGORIES) as ListField[]).map((field) => [field, cleanTerms(details[field])]),
    ),
  };
  // Listing a clearance and saying you hold none can't both be true: the list wins.
  cleaned.holdsNoClearance = cleaned.clearances.length === 0 && details.holdsNoClearance === true ? true : undefined;

  const termsToRegister: ProfileTerm[] = (Object.entries(LIST_FIELD_CATEGORIES) as [ListField, TermCategory | null][])
    .filter((entry): entry is [ListField, TermCategory] => entry[1] !== null)
    .flatMap(([field, category]) => cleaned[field].map((term) => ({ term, category })));

  await db.transaction('rw', db.userProfile, db.taxonomyEntries, async () => {
    const profile = await getUserProfile();
    await db.userProfile.put({ ...profile, ...cleaned, id: PROFILE_ID, targetJobs: profile.targetJobs });
    await registerProfileTerms(termsToRegister);
  });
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
