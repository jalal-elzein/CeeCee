import type { ContractLength, ExtractedTerm, JobOverrides, JobRecord } from '@/lib/db';

/**
 * The user's own corrections to a job (design doc, "The user has the last
 * word on a job's facts"). They're a layer of their own, applied after the
 * page and the full read, so re-extracting, re-matching and restoring never
 * overwrite them. A field set to null means "not stated" (the user cleared
 * it); a field absent means "use what was extracted".
 */

/** What the user can change, in the order the editor shows it. */
export const EDITABLE_FIELDS = [
  'title',
  'company',
  'location',
  'seniority',
  'employmentType',
  'contractType',
  'contractLength',
  'workArrangement',
  'salary',
  'visaSponsorship',
  'ir35',
  'industry',
  'companySummary',
  'postedDate',
] as const satisfies readonly (keyof JobOverrides)[];

export type EditableField = (typeof EDITABLE_FIELDS)[number];

/** Evidence shown for a status the user set rather than one quoted from the posting. */
export const SET_BY_YOU = 'Set by you';

type OverridableJob = Pick<
  JobRecord,
  | 'title'
  | 'company'
  | 'location'
  | 'seniority'
  | 'employmentType'
  | 'contractType'
  | 'contractLength'
  | 'workArrangement'
  | 'salaryText'
  | 'salaryRange'
  | 'visaSponsorship'
  | 'ir35'
  | 'industry'
  | 'companySummary'
  | 'postedDate'
  | 'extractedTerms'
  | 'resolvedEntryIds'
  | 'hardRequirements'
> & { overrides?: JobOverrides };

const has = <K extends keyof JobOverrides>(overrides: JobOverrides, key: K) => Object.prototype.hasOwnProperty.call(overrides, key) && overrides[key] !== undefined;

/** The job with the user's values on top. */
export function applyOverrides<T extends OverridableJob>(job: T): T {
  const overrides = job.overrides;
  if (!overrides) return job;
  const out: T = { ...job };
  const text = (value: string | null | undefined) => value ?? undefined;

  if (has(overrides, 'title')) out.title = overrides.title ?? null;
  if (has(overrides, 'company')) out.company = overrides.company ?? null;
  if (has(overrides, 'location')) out.location = text(overrides.location);
  if (has(overrides, 'seniority')) out.seniority = text(overrides.seniority);
  if (has(overrides, 'employmentType')) out.employmentType = text(overrides.employmentType);
  if (has(overrides, 'contractType')) out.contractType = text(overrides.contractType);
  if (has(overrides, 'industry')) out.industry = text(overrides.industry);
  if (has(overrides, 'companySummary')) out.companySummary = text(overrides.companySummary);
  if (has(overrides, 'postedDate')) out.postedDate = text(overrides.postedDate);
  if (has(overrides, 'workArrangement')) out.workArrangement = overrides.workArrangement ?? undefined;
  if (has(overrides, 'contractLength')) out.contractLength = (overrides.contractLength as ContractLength | null) ?? undefined;
  if (has(overrides, 'salary')) {
    const salary = overrides.salary ?? null;
    out.salaryText = salary?.text;
    out.salaryRange = salary
      ? {
          ...(salary.min !== null && { min: salary.min }),
          ...(salary.max !== null && { max: salary.max }),
          ...(salary.currency !== null && { currency: salary.currency }),
        }
      : undefined;
  }
  if (has(overrides, 'visaSponsorship')) {
    out.visaSponsorship = overrides.visaSponsorship ? { status: overrides.visaSponsorship, evidence: SET_BY_YOU } : undefined;
  }
  if (has(overrides, 'ir35')) out.ir35 = overrides.ir35 ? { status: overrides.ir35, evidence: SET_BY_YOU } : undefined;
  if (overrides.skills) {
    out.extractedTerms = applySkillDecisions(out.extractedTerms, overrides.skills);
    out.resolvedEntryIds = [...new Set(out.extractedTerms.map((term) => term.resolvedEntryId).filter((id): id is string => Boolean(id)))];
  }
  if (overrides.hardRequirements) out.hardRequirements = overrides.hardRequirements;
  return out;
}

/**
 * A skill counts once, in the strongest section it appears in, so moving it
 * moves every mention of it. A skill the posting doesn't mention is added
 * as a term of its own, with no position in the text.
 */
function applySkillDecisions(terms: readonly ExtractedTerm[], decisions: NonNullable<JobOverrides['skills']>): ExtractedTerm[] {
  const decisionOf = (term: ExtractedTerm) => (term.resolvedEntryId ? decisions[term.resolvedEntryId] : undefined);
  const kept = terms
    .filter((term) => decisionOf(term)?.section !== 'removed')
    .map((term) => {
      const decision = decisionOf(term);
      return decision && decision.section !== 'removed' ? { ...term, section: decision.section } : term;
    });
  for (const [entryId, decision] of Object.entries(decisions)) {
    if (decision.section === 'removed' || kept.some((term) => term.resolvedEntryId === entryId)) continue;
    kept.push({ surfaceForm: decision.name, charOffset: -1, section: decision.section, resolvedEntryId: entryId, source: 'user' });
  }
  return kept;
}

/** Whether the user changed this job's skills or its hard requirements. */
export const editedSkills = (overrides: JobOverrides | undefined) => Boolean(overrides?.skills && Object.keys(overrides.skills).length > 0);
export const editedRequirements = (overrides: JobOverrides | undefined) => overrides?.hardRequirements !== undefined;

/** Which fields the user has set, for marking them in the job's details. */
export function overriddenFields(overrides: JobOverrides | undefined): EditableField[] {
  if (!overrides) return [];
  return EDITABLE_FIELDS.filter((field) => has(overrides, field));
}
