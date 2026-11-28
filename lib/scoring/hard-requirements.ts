import {
  EDUCATION_LEVELS,
  type EducationLevel,
  type HardRequirement,
  type HardRequirementOutcome,
  type HardRequirementResult,
  type UserProfile,
} from '@/lib/db';

/**
 * Hard requirements gate the verdict (design doc, "Hard Requirements & the
 * Verdict"). Each is `{ minimum, preferred }`, both nullable:
 *
 * - a null minimum passes automatically, so an absent or preferred-only
 *   requirement never gates;
 * - below the minimum fails, at or above it passes, at or above the
 *   preferred value "exceeds";
 * - a profile field left blank makes a stated minimum unevaluable rather
 *   than failed.
 *
 * Set dimensions (certifications, clearances) compare terms through
 * `sameTerm`, so "AWS Solutions Architect" in the profile can satisfy
 * an alias of it in the posting.
 */

type SameTerm = (a: string, b: string) => boolean;

function educationRank(value: unknown): number | null {
  const index = EDUCATION_LEVELS.indexOf(value as EducationLevel);
  return index === -1 ? null : index;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asSet(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const terms = value.filter((term): term is string => typeof term === 'string' && term.trim() !== '');
  return terms.length > 0 ? terms : null;
}

function compareOrdinal(held: number | null, minimum: number | null, preferred: number | null): HardRequirementOutcome {
  if (held === null) return minimum === null ? 'pass' : 'unevaluated';
  if (minimum !== null && held < minimum) return 'fail';
  if (preferred !== null && held >= preferred) return 'exceeds';
  return 'pass';
}

function compareSet(held: string[], minimum: string[] | null, preferred: string[] | null, sameTerm: SameTerm): HardRequirementOutcome {
  const holds = (term: string) => held.some((own) => sameTerm(own, term));
  // An empty list means "not provided" (see UserProfile), not "holds none".
  if (held.length === 0) return minimum === null ? 'pass' : 'unevaluated';
  if (minimum !== null && !minimum.every(holds)) return 'fail';
  if (preferred !== null && preferred.every(holds)) return 'exceeds';
  return 'pass';
}

export function evaluateHardRequirement(requirement: HardRequirement, profile: UserProfile, sameTerm: SameTerm): HardRequirementOutcome {
  const { minimum, preferred } = requirement;
  switch (requirement.dimension) {
    case 'yoe':
      return compareOrdinal(profile.yearsOfExperience ?? null, asNumber(minimum), asNumber(preferred));
    case 'education':
      return compareOrdinal(educationRank(profile.educationLevel), educationRank(minimum), educationRank(preferred));
    case 'certification':
      return compareSet(profile.credentials, asSet(minimum), asSet(preferred), sameTerm);
    case 'clearance':
      return compareSet(profile.clearances, asSet(minimum), asSet(preferred), sameTerm);
  }
}

export function evaluateHardRequirements(requirements: readonly HardRequirement[], profile: UserProfile, sameTerm: SameTerm): HardRequirementResult[] {
  return requirements.map((requirement) => ({
    dimension: requirement.dimension,
    outcome: evaluateHardRequirement(requirement, profile, sameTerm),
  }));
}
