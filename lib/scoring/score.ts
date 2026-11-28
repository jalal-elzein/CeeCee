import type { JobRecord, Score, TermRequirementResult, UserProfile } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';
import { CURRENT_TAXONOMY_VERSION } from '@/lib/taxonomy/version';
import { evaluateHardRequirements } from './hard-requirements';
import { matchRequirements } from './requirements';
import { profileEntryIds, resolveTerm, satisfiesClosure, type ScoringTaxonomy } from './taxonomy';

/** The application verdict's match-score threshold (design doc, "Decision — match score is keyword overlap…"). */
export const VERDICT_THRESHOLD = 0.8;

/**
 * Below this many required requirements, the score is shown but no verdict
 * is given: with two recognized terms, "100%" says little about fit. A
 * failed hard requirement still gives a "no", since that's decisive alone.
 */
export const MIN_REQUIREMENTS_FOR_VERDICT = 3;

export type ScorableJob = Pick<JobRecord, 'id' | 'extractedTerms' | 'hardRequirements'>;

function averageCredit(requirements: readonly TermRequirementResult[]): number | null {
  if (requirements.length === 0) return null;
  return Number((requirements.reduce((sum, requirement) => sum + requirement.credit, 0) / requirements.length).toFixed(3));
}

/**
 * Scores one job against the profile. Pure and cheap, so the whole corpus
 * can be re-scored whenever the profile or taxonomy changes.
 */
export function scoreJob(job: ScorableJob, profile: UserProfile, taxonomy: ScoringTaxonomy, computedAt = Date.now()): Score {
  const held = profileEntryIds(profile, taxonomy);
  const closure = satisfiesClosure(held, taxonomy);
  const requirements = matchRequirements(job.extractedTerms, held, closure, taxonomy);

  // A held credential meets a required one if it is it (via aliases) or satisfies it.
  const holdsCredential = (own: string, required: string) => {
    const ownEntry = resolveTerm(own, taxonomy, 'credential');
    const requiredEntry = resolveTerm(required, taxonomy, 'credential');
    if (!ownEntry || !requiredEntry) return termMatchKey(own) === termMatchKey(required);
    return satisfiesClosure([ownEntry.id], taxonomy).has(requiredEntry.id);
  };
  const hardRequirements = evaluateHardRequirements(job.hardRequirements, profile, holdsCredential);
  const unevaluated = [...new Set(hardRequirements.filter((result) => result.outcome === 'unevaluated').map((result) => result.dimension))];

  // Two views of the same requirements: the required score drives the
  // verdict, so nice-to-haves never count against the user there; the
  // overall score shows how close they are to the full wish list.
  const required = requirements.filter((requirement) => requirement.section !== 'preferred');
  const unavailable = held.size === 0 ? 'empty-profile' : requirements.length === 0 ? 'no-job-terms' : null;
  const requiredScore = unavailable ? null : averageCredit(required);
  const overallScore = unavailable ? null : averageCredit(requirements);
  const failsHardRequirement = hardRequirements.some((result) => result.outcome === 'fail');
  const verdict =
    requiredScore === null
      ? null
      : failsHardRequirement
        ? false
        : required.length < MIN_REQUIREMENTS_FOR_VERDICT
          ? null
          : requiredScore >= VERDICT_THRESHOLD;

  return {
    jobId: job.id,
    requiredScore,
    overallScore,
    verdict,
    unavailable,
    unevaluated,
    requirements,
    hardRequirements,
    taxonomyVersion: CURRENT_TAXONOMY_VERSION,
    computedAt,
  };
}
