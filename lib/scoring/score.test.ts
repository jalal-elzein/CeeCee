import { describe, expect, it } from 'vitest';
import type { ExtractedTerm, HardRequirement, TaxonomyEntry, TaxonomyGroup, TermCategory, TermSection, UserProfile } from '@/lib/db';
import { scoreJob } from './score';
import { buildScoringTaxonomy } from './taxonomy';

const entry = (id: string, category: TermCategory, more: Partial<TaxonomyEntry> = {}): TaxonomyEntry => ({
  id,
  canonicalName: id,
  category,
  aliases: [],
  source: 'curated',
  status: 'active',
  occurrenceCount: 0,
  firstSeenAt: 0,
  versionAdded: 1,
  groupIds: [],
  satisfiesIds: [],
  ...more,
});

const group = (id: string, status: TaxonomyGroup['status'] = 'active'): TaxonomyGroup => ({
  id,
  name: id,
  category: 'tool',
  source: 'curated',
  status,
  versionAdded: 1,
});

const taxonomy = buildScoringTaxonomy(
  [
    entry('AWS', 'tool', { aliases: ['Amazon Web Services'], groupIds: ['Cloud platforms'] }),
    entry('Azure', 'tool', { groupIds: ['Cloud platforms'] }),
    entry('GCP', 'tool', { groupIds: ['Cloud platforms'] }),
    entry('SageMaker', 'tool', { satisfiesIds: ['AWS'] }),
    entry('Python', 'tool', { groupIds: ['Proposed'] }),
    entry('Kubernetes', 'tool', { groupIds: ['Proposed'] }),
    entry('Docker', 'tool'),
    entry('Terraform', 'tool'),
    entry('Machine learning', 'domain'),
    entry('Communication', 'interpersonal'),
    entry('Pending', 'tool', { status: 'candidate' }),
    entry('AWS Solutions Architect', 'credential', { aliases: ['AWS SA'] }),
  ],
  [group('Cloud platforms'), group('Proposed', 'proposed')],
);

const profile = (skillsAndTools: string[], more: Partial<UserProfile> = {}): UserProfile => ({
  id: 'singleton',
  skillsAndTools,
  credentials: [],
  methods: [],
  domainKnowledge: [],
  fieldsOfStudy: [],
  clearances: [],
  targetJobs: [],
  targetIndustries: [],
  ...more,
});

const term = (resolvedEntryId: string, section: TermSection = 'required'): ExtractedTerm => ({
  surfaceForm: resolvedEntryId,
  charOffset: 0,
  section,
  resolvedEntryId,
});

const job = (terms: ExtractedTerm[], hardRequirements: HardRequirement[] = []) => ({ id: 'job', extractedTerms: terms, hardRequirements });

const score = (terms: ExtractedTerm[], skills: string[], more?: Partial<UserProfile>, hard?: HardRequirement[]) =>
  scoreJob(job(terms, hard), profile(skills, more), taxonomy, 0);

describe('scoreJob: credit per requirement', () => {
  it('gives full credit for a term the profile names', () => {
    expect(score([term('AWS')], ['AWS']).requirements).toEqual([
      { section: 'required', named: ['AWS'], credit: 1, match: 'exact', via: 'AWS', group: null },
    ]);
  });

  it('gives full credit through a satisfies link', () => {
    expect(score([term('AWS')], ['SageMaker']).requirements[0]).toMatchObject({ credit: 1, match: 'satisfied', via: 'SageMaker' });
  });

  it('gives half credit for a substitute from the same group', () => {
    expect(score([term('Azure')], ['AWS']).requirements[0]).toMatchObject({
      credit: 0.5,
      match: 'substitute',
      via: 'AWS',
      group: 'Cloud platforms',
    });
  });

  it('composes satisfies with substitution once', () => {
    // SageMaker → AWS (satisfies) → Azure (substitute).
    expect(score([term('Azure')], ['SageMaker']).requirements[0]).toMatchObject({ credit: 0.5, via: 'AWS' });
  });

  it('never runs satisfies links downward', () => {
    expect(score([term('SageMaker')], ['AWS']).requirements[0]).toMatchObject({ credit: 0, match: 'missing' });
  });

  it('ignores groups that are only proposed', () => {
    expect(score([term('Kubernetes')], ['Python']).requirements[0]?.match).toBe('missing');
  });
});

describe('scoreJob: grouping terms into requirements', () => {
  it('treats alternatives from one group in one section as a single requirement', () => {
    // "AWS, GCP or Azure": someone with AWS fully meets it.
    const result = score([term('AWS'), term('GCP'), term('Azure')], ['AWS']);
    expect(result.requirements).toHaveLength(1);
    expect(result.requirements[0]).toMatchObject({ named: ['AWS', 'GCP', 'Azure'], credit: 1 });
    expect(result.requiredScore).toBe(1);
  });

  it('keeps group members in different sections apart', () => {
    expect(score([term('AWS', 'required'), term('Azure', 'responsibilities')], ['AWS']).requirements).toHaveLength(2);
  });

  it('counts a term once, in the strongest section it appears in', () => {
    const result = score([term('Docker', 'preferred'), term('Docker', 'required'), term('Docker', 'other')], ['Docker']);
    expect(result.requirements).toEqual([expect.objectContaining({ section: 'required', named: ['Docker'] })]);
  });

  it('ignores interpersonal, candidate and unresolved terms', () => {
    const terms = [term('Docker'), term('Communication'), term('Pending'), { ...term('x'), resolvedEntryId: null }];
    expect(score(terms, ['Docker']).requirements.map((requirement) => requirement.named)).toEqual([['Docker']]);
  });
});

describe('scoreJob: the score and verdict', () => {
  it('scores required terms alone, and with nice-to-haves', () => {
    const result = score([term('Docker', 'required'), term('Terraform', 'preferred')], ['Docker']);
    expect(result.requiredScore).toBe(1);
    expect(result.overallScore).toBe(0.5);
    expect(result.requirements.find((requirement) => requirement.section === 'preferred')?.match).toBe('missing');
  });

  it('bases the verdict on the required score, so nice-to-haves never cost it', () => {
    const result = score(
      [term('Docker'), term('AWS'), term('Python'), term('Terraform', 'preferred'), term('Kubernetes', 'preferred'), term('Machine learning', 'preferred')],
      ['Docker', 'AWS', 'Python'],
    );
    expect(result.overallScore).toBeLessThan(0.8);
    expect(result.verdict).toBe(true);
  });

  it('gives no verdict on too few required requirements, but still scores', () => {
    const result = score([term('Docker'), term('AWS')], ['Docker', 'AWS']);
    expect(result).toMatchObject({ requiredScore: 1, verdict: null, unavailable: null });
  });

  it('still says no on a failed hard requirement with too few requirements', () => {
    const result = score([term('Docker')], ['Docker'], { yearsOfExperience: 1 }, [{ dimension: 'yoe', minimum: 3, preferred: null }]);
    expect(result.verdict).toBe(false);
  });

  it('has only an overall score when the posting lists nothing but nice-to-haves', () => {
    const result = score([term('Docker', 'preferred')], ['Docker']);
    expect(result).toMatchObject({ requiredScore: null, overallScore: 1, verdict: null, unavailable: null });
  });

  it('averages credit over requirements', () => {
    // Docker (1) + Azure via AWS (0.5) + Terraform (0) over 3.
    expect(score([term('Docker'), term('Azure'), term('Terraform')], ['Docker', 'AWS']).requiredScore).toBe(0.5);
  });

  it('says worth applying at 80% or above with no failed hard requirement', () => {
    const fiveTerms = [term('Docker'), term('Terraform'), term('AWS'), term('Machine learning'), term('Python')];
    const result = score(fiveTerms, ['Docker', 'Terraform', 'AWS', 'Python']);
    expect(result.requiredScore).toBe(0.8);
    expect(result.verdict).toBe(true);
    expect(score(fiveTerms, ['Docker', 'Terraform', 'AWS']).verdict).toBe(false);
  });

  it('fails the verdict on a failed hard requirement whatever the score', () => {
    const result = score([term('Docker')], ['Docker'], { yearsOfExperience: 2 }, [{ dimension: 'yoe', minimum: 5, preferred: null }]);
    expect(result.requiredScore).toBe(1);
    expect(result.verdict).toBe(false);
  });

  it('lists hard requirements it could not evaluate without failing them', () => {
    const result = score([term('Docker'), term('AWS'), term('Python')], ['Docker', 'AWS', 'Python'], {}, [
      { dimension: 'education', minimum: 'bachelor', preferred: null },
    ]);
    expect(result.unevaluated).toEqual(['education']);
    expect(result.verdict).toBe(true);
  });

  it('has no score when the profile has no recognized terms', () => {
    const result = score([term('Docker')], ['Something unknown']);
    expect(result).toMatchObject({ requiredScore: null, overallScore: null, verdict: null, unavailable: 'empty-profile' });
  });

  it('has no score when the posting has nothing to score', () => {
    expect(score([term('Communication')], ['Docker'])).toMatchObject({
      requiredScore: null,
      overallScore: null,
      verdict: null,
      unavailable: 'no-job-terms',
    });
  });
});

describe('scoreJob: reading the profile', () => {
  it('resolves profile terms by alias, ignoring case', () => {
    expect(score([term('AWS')], ['amazon web services']).requirements[0]?.match).toBe('exact');
  });

  it('reads domains and fields of study as well as tools', () => {
    expect(score([term('Machine learning')], [], { fieldsOfStudy: ['machine learning'] }).requiredScore).toBe(1);
  });

  it('compares certifications through aliases', () => {
    const certification: HardRequirement = { dimension: 'certification', minimum: ['AWS Solutions Architect'], preferred: null };
    const result = score([term('Docker')], ['Docker'], { credentials: ['AWS SA'] }, [certification]);
    expect(result.hardRequirements).toEqual([{ dimension: 'certification', outcome: 'pass' }]);
  });
});
