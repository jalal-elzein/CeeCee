import { describe, expect, it } from 'vitest';
import type { JobRecord, Score } from '@/lib/db';
import { compileFilter, foldText, isFilterActive, parseSearch, type FilterableRow, type JobFilter } from './filters';

const NOW = Date.parse('2026-11-26T12:00:00Z');
const DAY = 86_400_000;

function row(job: Partial<JobRecord> = {}, score: Partial<Score> | null = null, stage: FilterableRow['stage'] = null): FilterableRow {
  return {
    job: {
      id: 'job',
      title: 'Machine Learning Engineer',
      company: 'Snap Inc.',
      location: 'Zürich, Switzerland',
      rawDescription: 'Build recommender systems with PyTorch. Recruiter: Calyptus.',
      extractedTerms: [{ surfaceForm: 'PyTorch', charOffset: 0, section: 'required', resolvedEntryId: 'curated:pytorch' }],
      resolvedEntryIds: ['curated:pytorch', 'curated:recommender-systems'],
      firstSeenAt: NOW - 3 * DAY,
      ...job,
    } as JobRecord,
    score: score && ({ requiredScore: null, overallScore: null, verdict: null, ...score } as Score),
    stage,
  };
}

const passes = (filter: JobFilter, candidate = row()) => compileFilter(filter, NOW)(candidate);

describe('parseSearch', () => {
  it('splits words, keeps quoted phrases whole, and reads -word as an exclusion', () => {
    expect(parseSearch('ml "recommender systems" -recruiter -"big tech"')).toEqual({
      include: ['ml', 'recommender systems'],
      exclude: ['recruiter', 'big tech'],
    });
  });

  it('ignores a lone minus and stray whitespace', () => {
    expect(parseSearch('  python   -  ')).toEqual({ include: ['python'], exclude: [] });
  });
});

describe('foldText', () => {
  it('ignores case and accents', () => {
    expect(foldText('Zürich Résumé')).toBe('zurich resume');
  });
});

describe('compileFilter', () => {
  it('passes everything with an empty filter', () => {
    expect(passes({})).toBe(true);
    expect(isFilterActive({})).toBe(false);
    expect(isFilterActive({ search: '   ', stages: [], mentions: [] })).toBe(false);
  });

  describe('search', () => {
    it('needs every word, anywhere: title, company, location, terms or posting text', () => {
      expect(passes({ search: 'engineer snap' })).toBe(true);
      expect(passes({ search: 'zurich' })).toBe(true);
      expect(passes({ search: 'pytorch' })).toBe(true);
      expect(passes({ search: '"recommender systems"' })).toBe(true);
      expect(passes({ search: 'engineer kubernetes' })).toBe(false);
    });

    it('matches at the start of words, so prefixes work but fragments inside words do not', () => {
      expect(passes({ search: 'py' })).toBe(true);
      expect(passes({ search: 'torch' })).toBe(false);
      expect(passes({ search: 'ml' }, row({ rawDescription: 'Write HTML templates.' }))).toBe(false);
    });

    it('drops jobs containing an excluded word', () => {
      expect(passes({ search: '-calyptus' })).toBe(false);
      expect(passes({ search: 'engineer -kubernetes' })).toBe(true);
    });
  });

  it('filters by verdict, counting a missing score as no verdict', () => {
    expect(passes({ verdicts: ['worth-applying'] }, row({}, { verdict: true }))).toBe(true);
    expect(passes({ verdicts: ['worth-applying'] }, row({}, { verdict: false }))).toBe(false);
    expect(passes({ verdicts: ['no-verdict'] }, row({}, null))).toBe(true);
    expect(passes({ verdicts: ['not-a-match', 'no-verdict'] }, row({}, { verdict: false }))).toBe(true);
  });

  it('filters by minimum score, never passing a job without one', () => {
    expect(passes({ minRequiredScore: 0.8 }, row({}, { requiredScore: 0.8 }))).toBe(true);
    expect(passes({ minRequiredScore: 0.8 }, row({}, { requiredScore: 0.79 }))).toBe(false);
    expect(passes({ minRequiredScore: 0 }, row({}, null))).toBe(false);
    expect(passes({ minOverallScore: 0.5 }, row({}, { overallScore: 0.6 }))).toBe(true);
  });

  it('filters by stage, with not-applied for jobs without an application', () => {
    expect(passes({ stages: ['not-applied'] }, row({}, null, null))).toBe(true);
    expect(passes({ stages: ['onsite', 'offer'] }, row({}, null, 'offer'))).toBe(true);
    expect(passes({ stages: ['onsite'] }, row({}, null, 'applied'))).toBe(false);
  });

  it('filters by work arrangement and visa, with unknown for unstated', () => {
    expect(passes({ workArrangements: ['remote', 'hybrid'] }, row({ workArrangement: 'hybrid' }))).toBe(true);
    expect(passes({ workArrangements: ['remote'] }, row({ workArrangement: 'on-site' }))).toBe(false);
    expect(passes({ workArrangements: ['unknown'] }, row())).toBe(true);
    expect(passes({ visa: ['offered'] }, row({ visaSponsorship: { status: 'offered', evidence: 'We sponsor visas' } }))).toBe(true);
    expect(passes({ visa: ['offered'] }, row())).toBe(false);
    expect(passes({ visa: ['unknown'] }, row())).toBe(true);
  });

  it('keeps only jobs stating a salary', () => {
    expect(passes({ salaryStated: true }, row({ salaryText: '£60k' }))).toBe(true);
    expect(passes({ salaryStated: true }, row())).toBe(false);
  });

  it('keeps jobs first seen within the window', () => {
    expect(passes({ seenWithinDays: 7 })).toBe(true);
    expect(passes({ seenWithinDays: 1 })).toBe(false);
  });

  it('needs every mentioned skill, by vocabulary entry', () => {
    expect(passes({ mentions: ['curated:pytorch'] })).toBe(true);
    expect(passes({ mentions: ['curated:pytorch', 'curated:kubernetes'] })).toBe(false);
  });

  it('combines fields with AND', () => {
    const filter: JobFilter = { search: 'pytorch', minRequiredScore: 0.5, stages: ['not-applied'] };
    expect(passes(filter, row({}, { requiredScore: 0.6 }))).toBe(true);
    expect(passes(filter, row({}, { requiredScore: 0.4 }))).toBe(false);
  });

  it('round-trips through JSON unchanged, as a smart collection will store it', () => {
    const filter: JobFilter = { search: 'engineer -kubernetes', verdicts: ['worth-applying'], minRequiredScore: 0.7, mentions: ['curated:pytorch'] };
    expect(passes(JSON.parse(JSON.stringify(filter)), row({}, { requiredScore: 0.8, verdict: true }))).toBe(true);
  });
});

describe('the IR35 filter', () => {
  it('matches the stated status, with jobs that state none as "unknown"', () => {
    const outside = row({ ir35: { status: 'outside', evidence: 'Outside IR35' } });
    expect(passes({ ir35: ['outside'] }, outside)).toBe(true);
    expect(passes({ ir35: ['inside'] }, outside)).toBe(false);
    expect(passes({ ir35: ['unknown'] })).toBe(true);
    expect(passes({ ir35: ['outside'] })).toBe(false);
    expect(isFilterActive({ ir35: ['outside'] })).toBe(true);
  });

  it('lets search find the status and the contract length', () => {
    const contract = row({ ir35: { status: 'outside', evidence: 'Outside IR35' }, contractLength: { text: '6 month contract', months: 6 } });
    expect(passes({ search: '"outside ir35"' }, contract)).toBe(true);
    expect(passes({ search: '"6 month"' }, contract)).toBe(true);
  });
});
