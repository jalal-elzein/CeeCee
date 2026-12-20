import {
  EDUCATION_LEVELS,
  type EducationLevel,
  type HardRequirement,
  type HardRequirementOutcome,
  type HardRequirementResult,
  type UserProfile,
} from '@/lib/db';
import { meetsClearance } from './clearance';

/**
 * Hard requirements gate the verdict (design doc, "Hard Requirements & the
 * Verdict"). Each is `{ minimum, preferred }`, both nullable:
 *
 * - below the minimum fails, at or above it passes, at or above the
 *   preferred value "exceeds";
 * - with no minimum, it never gates: meeting the preferred value
 *   "exceeds", missing it is "short" (a nice-to-have the user lacks, shown
 *   as missing, never as matched);
 * - a profile field left blank makes it unevaluable rather than failed or
 *   met, whether or not a minimum is stated.
 *
 * Set dimensions (certifications, clearances) compare terms through
 * `sameTerm`, so "AWS Solutions Architect" in the profile can satisfy
 * an alias of it in the posting. Clearances also compare by level within a
 * country's scheme, so DV meets SC.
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

/** Given whether the user meets each side (null when that side isn't stated). */
function outcomeOf(meetsMinimum: boolean | null, meetsPreferred: boolean | null): HardRequirementOutcome {
  if (meetsMinimum === false) return 'fail';
  if (meetsPreferred === true) return 'exceeds';
  // Nothing required and the preferred level not met: a nice-to-have the user lacks.
  if (meetsMinimum === null && meetsPreferred === false) return 'short';
  return 'pass';
}

function compareOrdinal(held: number | null, minimum: number | null, preferred: number | null): HardRequirementOutcome {
  if (held === null) return 'unevaluated';
  return outcomeOf(minimum === null ? null : held >= minimum, preferred === null ? null : held >= preferred);
}

/**
 * `held` is null when the profile doesn't say: an empty list means "not
 * provided" (see UserProfile), not "holds none", unless the user said so.
 */
function compareSet(held: string[] | null, minimum: string[] | null, preferred: string[] | null, holds: (own: string, term: string) => boolean): HardRequirementOutcome {
  if (held === null) return 'unevaluated';
  const has = (term: string) => held.some((own) => holds(own, term));
  return outcomeOf(minimum === null ? null : minimum.every(has), preferred === null ? null : preferred.every(has));
}

export function evaluateHardRequirement(requirement: HardRequirement, profile: UserProfile, sameTerm: SameTerm): HardRequirementOutcome {
  const { minimum, preferred } = requirement;
  switch (requirement.dimension) {
    case 'yoe':
      return compareOrdinal(profile.yearsOfExperience ?? null, asNumber(minimum), asNumber(preferred));
    case 'education':
      return compareOrdinal(educationRank(profile.educationLevel), educationRank(minimum), educationRank(preferred));
    case 'certification':
      return compareSet(profile.credentials.length > 0 ? profile.credentials : null, asSet(minimum), asSet(preferred), sameTerm);
    case 'clearance': {
      const held = profile.clearances.length > 0 ? profile.clearances : profile.holdsNoClearance ? [] : null;
      return compareSet(held, asSet(minimum), asSet(preferred), (own, term) => meetsClearance(own, term, sameTerm));
    }
  }
}

export function evaluateHardRequirements(requirements: readonly HardRequirement[], profile: UserProfile, sameTerm: SameTerm): HardRequirementResult[] {
  return requirements.map((requirement) => ({
    dimension: requirement.dimension,
    outcome: evaluateHardRequirement(requirement, profile, sameTerm),
  }));
}
