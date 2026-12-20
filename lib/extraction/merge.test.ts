import { describe, expect, it } from 'vitest';
import type { HardRequirement, LlmExtraction, LlmFields } from '@/lib/db';
import { locateAll, mergeExtraction, withoutCompany } from './merge';
import { buildJobRecord } from './pipeline';
import type { MatchableEntry } from './term-matching';

const MARKDOWN = `London, UK · 2 days ago

## About the job

We build data platforms.

**Requirements:**

- 3+ years of experience with Apache Spark Streaming and Python
- Hands-on experience with spark and Kubernetes
- Bachelor's degree in Computer Science

**Nice to have:**

- A PhD in a quantitative field
- AWS Certified Solutions Architect

**Benefits:**

- Snowflake-themed socials`;

const ENTRIES: MatchableEntry[] = [
  { id: 'spark', canonicalName: 'Apache Spark', aliases: ['Spark'], caseSensitive: true },
  { id: 'python', canonicalName: 'Python', aliases: [] },
];

const ruleBased = buildJobRecord({
  page: { url: 'https://example.com/jobs/1', pageTitle: 'Data Engineer | Acme | LinkedIn', articleTitle: null, siteName: null, markdown: MARKDOWN },
  entries: ENTRIES,
  extractedAt: Date.parse('2026-11-01T00:00:00Z'),
});

const noFields: LlmFields = { title: null, company: null, location: null, employmentType: null, seniority: null, salary: null };

const llm = (overrides: Partial<LlmExtraction> = {}): LlmExtraction => ({
  contentHash: 'hash',
  model: 'test-model',
  extractedAt: 0,
  terms: [],
  hardRequirements: [],
  fields: noFields,
  ...overrides,
});

// Resolves the taxonomy's names ignoring case, as the real resolver does.
const resolve = (surface: string) => (/^(apache )?spark$/i.test(surface) ? 'spark' : /^python$/i.test(surface) ? 'python' : null);

const merge = (layer: LlmExtraction | null) => mergeExtraction({ ruleBased, llm: layer, resolve });
const llmTerms = (layer: LlmExtraction) => merge(layer).extractedTerms.filter((term) => term.source === 'llm');

describe('locateAll', () => {
  it('finds whole terms only, tolerating whitespace and apostrophe style', () => {
    expect(locateAll('Java and JavaScript', 'Java')).toEqual([{ start: 0, end: 4 }]);
    expect(locateAll('a Bachelor’s  degree', "Bachelor's degree")).toHaveLength(1);
  });

  it('prefers exact-case occurrences, falling back to ignoring case', () => {
    expect(locateAll('Spark it, then spark joy', 'Spark')).toEqual([{ start: 0, end: 5 }]);
    expect(locateAll('use SPARK daily', 'Spark')).toEqual([{ start: 4, end: 9 }]);
  });
});

describe('mergeExtraction: terms', () => {
  it('starts from the rule-based terms', () => {
    expect(ruleBased.extractedTerms.map((term) => term.surfaceForm)).toEqual(['Apache Spark', 'Python']);
  });

  it('keeps one term when both passes find the same span', () => {
    expect(llmTerms(llm({ terms: ['Python'] }))).toEqual([]);
    expect(merge(llm({ terms: ['Python'] })).extractedTerms.filter((term) => term.surfaceForm === 'Python')).toHaveLength(1);
  });

  it('drops an LLM term inside a rule-based one', () => {
    // "Spark" in "Apache Spark"; the exact-case match is the only one tried.
    expect(llmTerms(llm({ terms: ['Spark'] }))).toEqual([]);
  });

  it('keeps an LLM term that contains a rule-based one, and the rule-based one too', () => {
    const merged = merge(llm({ terms: ['Apache Spark Streaming'] }));
    expect(merged.extractedTerms.map((term) => [term.surfaceForm, term.source, term.resolvedEntryId])).toEqual(
      expect.arrayContaining([
        ['Apache Spark', 'taxonomy', 'spark'],
        ['Apache Spark Streaming', 'llm', null],
      ]),
    );
  });

  it('drops an LLM term crossing a rule-based one partially', () => {
    expect(llmTerms(llm({ terms: ['Spark Streaming'] }))).toEqual([]);
  });

  it('drops terms not in the posting, and counts them', () => {
    const merged = merge(llm({ terms: ['TensorFlow', 'Kubernetes'] }));
    expect(merged.extractedTerms.map((term) => term.surfaceForm)).not.toContain('TensorFlow');
    expect(merged.extractionNotes?.ungroundedTerms).toBe(1);
  });

  it('resolves a term the matcher skipped for case', () => {
    expect(llmTerms(llm({ terms: ['spark'] }))).toEqual([expect.objectContaining({ surfaceForm: 'spark', resolvedEntryId: 'spark', section: 'required' })]);
  });

  it('takes sections from segmentation, never the model', () => {
    expect(llmTerms(llm({ terms: ['AWS Certified Solutions Architect'] }))[0]?.section).toBe('preferred');
  });

  it('ignores terms in benefits, without counting them as ungrounded', () => {
    const merged = merge(llm({ terms: ['Snowflake'] }));
    expect(merged.extractedTerms.map((term) => term.surfaceForm)).not.toContain('Snowflake');
    expect(merged.extractionNotes?.ungroundedTerms).toBe(0);
  });

  it('indexes resolved entries from both passes', () => {
    expect(merge(llm({ terms: ['spark'] })).resolvedEntryIds).toEqual(['spark', 'python']);
  });
});

describe('mergeExtraction: fields', () => {
  it("keeps the page's value and records a disagreement", () => {
    const merged = merge(llm({ fields: { ...noFields, title: 'Senior Data Platform Engineer' } }));
    expect(merged.title).toBe('Data Engineer');
    expect(merged.extractionNotes?.disagreements).toEqual([{ field: 'title', page: 'Data Engineer', llm: 'Senior Data Platform Engineer' }]);
  });

  it('treats near-identical values as agreeing', () => {
    expect(merge(llm({ fields: { ...noFields, company: 'Acme Inc.' } })).extractionNotes?.disagreements).toEqual([]);
  });

  it('lets the LLM fill fields the page lacks', () => {
    const withoutCompany = { ...ruleBased, company: null, pageFields: { ...ruleBased.pageFields!, company: null } };
    const merged = mergeExtraction({ ruleBased: withoutCompany, llm: llm({ fields: { ...noFields, company: 'Acme' } }), resolve });
    expect(merged.company).toBe('Acme');
  });

  it('takes salary, employment type and seniority from the LLM', () => {
    const merged = merge(
      llm({
        fields: { ...noFields, employmentType: 'Full-time', seniority: 'Mid', salary: { text: '£60k–£70k', min: 60000, max: 70000, currency: 'GBP' } },
      }),
    );
    expect(merged).toMatchObject({ employmentType: 'Full-time', seniority: 'Mid', salaryText: '£60k–£70k', salaryRange: { min: 60000, max: 70000, currency: 'GBP' } });
  });

  it('keeps visa sponsorship only when its evidence is in the posting', () => {
    const grounded = merge(llm({ fields: { ...noFields, visaSponsorship: { status: 'offered', evidence: 'We build data platforms' } } }));
    expect(grounded.visaSponsorship).toEqual({ status: 'offered', evidence: 'We build data platforms' });
    const invented = merge(llm({ fields: { ...noFields, visaSponsorship: { status: 'offered', evidence: 'Visa sponsorship available' } } }));
    expect(invented.visaSponsorship).toBeUndefined();
  });

  it('keeps the full read’s IR35 status only when its evidence is in the posting', () => {
    const grounded = merge(llm({ fields: { ...noFields, ir35: { status: 'inside', evidence: 'We build data platforms' } } }));
    expect(grounded.ir35).toEqual({ status: 'inside', evidence: 'We build data platforms' });
    const invented = merge(llm({ fields: { ...noFields, ir35: { status: 'outside', evidence: 'Outside IR35' } } }));
    expect(invented.ir35).toBeUndefined();
  });

  it('reads IR35 from the posting’s standard phrasing when the full read has none, or there is no full read', () => {
    const outside = buildJobRecord({
      page: { url: 'https://example.com/jobs/2', pageTitle: 'Contract Data Engineer', articleTitle: null, siteName: null, markdown: `${MARKDOWN}\n\n6 month contract, outside IR35.` },
      entries: ENTRIES,
      extractedAt: 0,
    });
    const expected = { status: 'outside', evidence: 'outside IR35' };
    expect(mergeExtraction({ ruleBased: outside, llm: null, resolve }).ir35).toEqual(expected);
    expect(mergeExtraction({ ruleBased: outside, llm: llm({ fields: noFields }), resolve }).ir35).toEqual(expected);
  });

  it('keeps clearance eligibility only when its evidence is in the posting', () => {
    expect(merge(llm({ fields: { ...noFields, clearanceEligibility: { level: 'SC', evidence: 'We build data platforms' } } })).clearanceEligibility).toEqual({
      level: 'SC',
      evidence: 'We build data platforms',
    });
    expect(merge(llm({ fields: { ...noFields, clearanceEligibility: { level: 'SC', evidence: 'Must be SC eligible' } } })).clearanceEligibility).toBeUndefined();
  });

  it('takes the contract length from the LLM', () => {
    const length = { text: '6 month contract', months: 6 };
    expect(merge(llm({ fields: { ...noFields, contractLength: length } })).contractLength).toEqual(length);
    expect(merge(null).contractLength).toBeUndefined();
  });

  it('takes the work arrangement from the LLM', () => {
    expect(merge(llm({ fields: { ...noFields, workArrangement: 'remote' } })).workArrangement).toBe('remote');
  });

  it('lowers confidence for each disagreement', () => {
    const agreed = merge(llm()).extractionConfidence;
    const disagreed = merge(llm({ fields: { ...noFields, title: 'Something Else Entirely' } })).extractionConfidence;
    expect(disagreed).toBeCloseTo(agreed - 0.1);
  });
});

describe('mergeExtraction: hard requirements', () => {
  const requirement = (overrides: Partial<HardRequirement> & Pick<HardRequirement, 'dimension'>): HardRequirement => ({
    minimum: null,
    preferred: null,
    ...overrides,
  });

  it('keeps requirements whose evidence is in the posting, dropping and counting the rest', () => {
    const merged = merge(
      llm({
        hardRequirements: [
          requirement({ dimension: 'yoe', minimum: 3, evidence: '3+ years of experience' }),
          requirement({ dimension: 'clearance', minimum: ['SC'], evidence: 'Must hold SC clearance' }),
        ],
      }),
    );
    expect(merged.hardRequirements).toEqual([{ dimension: 'yoe', minimum: 3, preferred: null, evidence: '3+ years of experience' }]);
    expect(merged.extractionNotes?.ungroundedRequirements).toBe(1);
  });

  it('keeps the most lenient minimum when a dimension is stated twice', () => {
    const merged = merge(
      llm({
        hardRequirements: [
          requirement({ dimension: 'yoe', minimum: 5, evidence: 'Apache Spark Streaming' }),
          requirement({ dimension: 'yoe', minimum: 3, preferred: 6, evidence: '3+ years of experience' }),
        ],
      }),
    );
    expect(merged.hardRequirements).toEqual([expect.objectContaining({ dimension: 'yoe', minimum: 3, preferred: 6 })]);
  });

  it('demotes a minimum whose evidence sits in a preferred section', () => {
    const merged = merge(llm({ hardRequirements: [requirement({ dimension: 'education', minimum: 'doctorate', evidence: 'A PhD in a quantitative field' })] }));
    expect(merged.hardRequirements).toEqual([expect.objectContaining({ dimension: 'education', minimum: null, preferred: 'doctorate' })]);
  });

  it('unions certification sets', () => {
    const merged = merge(
      llm({
        hardRequirements: [
          requirement({ dimension: 'certification', minimum: ['CKA'], evidence: 'Hands-on experience with spark' }),
          requirement({ dimension: 'certification', minimum: ['cka', 'CKAD'], evidence: 'and Kubernetes' }),
        ],
      }),
    );
    expect(merged.hardRequirements).toEqual([expect.objectContaining({ minimum: ['CKA', 'CKAD'] })]);
  });
});

describe('mergeExtraction: without an LLM layer', () => {
  it('is the rule-based layer, with no requirements and no notes', () => {
    const merged = merge(null);
    expect(merged.extractedTerms).toEqual(ruleBased.extractedTerms);
    expect(merged.hardRequirements).toEqual([]);
    expect(merged.extractionNotes).toBeUndefined();
    expect(merged.llm).toBeUndefined();
  });
});

describe('withoutCompany', () => {
  it('trims a company left on the title, before or after it', () => {
    expect(withoutCompany('Data Scientist - Acme Corp', 'Acme Corp')).toBe('Data Scientist');
    expect(withoutCompany('Acme Corp – Data Scientist', 'Acme Corp')).toBe('Data Scientist');
    expect(withoutCompany('Data Scientist at Acme Corp', 'acme corp')).toBe('Data Scientist');
  });

  it('keeps a dash that belongs to the role', () => {
    expect(withoutCompany('Machine Learning Engineer - Computer Vision', 'Snap Inc.')).toBe('Machine Learning Engineer - Computer Vision');
    expect(withoutCompany('Data Engineer - Acme Payments', 'Acme')).toBe('Data Engineer - Acme Payments');
    expect(withoutCompany('Data Scientist', null)).toBe('Data Scientist');
  });
});

describe('a title with a dash', () => {
  it('keeps the role whole and takes the company from the full read', () => {
    const page = buildJobRecord({
      page: { url: 'https://example.com/jobs/3', pageTitle: 'Machine Learning Engineer - Computer Vision', articleTitle: null, siteName: null, markdown: MARKDOWN },
      entries: ENTRIES,
      extractedAt: 0,
    });
    expect(page).toMatchObject({ title: 'Machine Learning Engineer - Computer Vision', company: null });
    const merged = mergeExtraction({ ruleBased: page, llm: llm({ fields: { ...noFields, company: 'Snap Inc.' } }), resolve });
    expect(merged).toMatchObject({ title: 'Machine Learning Engineer - Computer Vision', company: 'Snap Inc.' });
    expect(merged.extractionNotes?.disagreements).toEqual([]);
  });

  it('drops the company from a "Role - Company" title once the full read names it', () => {
    const page = buildJobRecord({
      page: { url: 'https://example.com/jobs/4', pageTitle: 'Data Scientist - Acme Corp', articleTitle: null, siteName: null, markdown: MARKDOWN },
      entries: ENTRIES,
      extractedAt: 0,
    });
    const merged = mergeExtraction({ ruleBased: page, llm: llm({ fields: { ...noFields, title: 'Data Scientist', company: 'Acme Corp' } }), resolve });
    expect(merged).toMatchObject({ title: 'Data Scientist', company: 'Acme Corp' });
  });
});
