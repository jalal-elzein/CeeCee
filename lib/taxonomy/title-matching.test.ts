import { describe, expect, it } from 'vitest';
import type { OnetSeed } from '@/lib/onet/types';
import { findJobTitleMatches, jobTitleKey } from './title-matching';

function makeSeed(): OnetSeed {
  return {
    onetVersion: '31.0',
    generatedAt: '2026-01-01T00:00:00.000Z',
    tools: [],
    occupations: [
      { code: '15-1252.00', title: 'Software Developers' },
      { code: '15-1254.00', title: 'Web Developers' },
      { code: '15-2051.00', title: 'Data Scientists' },
      { code: '15-1221.00', title: 'Computer and Information Research Scientists' },
      { code: '31-9091.00', title: 'Dental Assistants' },
    ],
    titleIndex: [
      { text: 'Software Developers', occupationCode: '15-1252.00' },
      { text: 'Software Engineer', occupationCode: '15-1252.00' },
      { text: 'DevOps Engineer', occupationCode: '15-1252.00' },
      { text: 'Web Developers', occupationCode: '15-1254.00' },
      { text: 'Back End Developer', occupationCode: '15-1254.00' },
      { text: 'Data Scientists', occupationCode: '15-2051.00' },
      // Same title under two occupations.
      { text: 'Machine Learning Engineer', occupationCode: '15-1221.00' },
      { text: 'Machine Learning Engineer', occupationCode: '15-2051.00' },
      { text: 'Computer and Information Research Scientists', occupationCode: '15-1221.00' },
      { text: 'Dental Assistants', occupationCode: '31-9091.00' },
      // O*NET short titles include abbreviations like this one.
      { text: 'DA', occupationCode: '31-9091.00' },
    ],
  };
}

const titlesOf = (results: ReturnType<typeof findJobTitleMatches>) => results.map((r) => r.title);

describe('findJobTitleMatches', () => {
  it('returns an exact match with its occupation', () => {
    expect(findJobTitleMatches('Software Engineer', makeSeed())[0]).toEqual({
      title: 'Software Engineer',
      occupations: [{ code: '15-1252.00', title: 'Software Developers' }],
      matchType: 'exact',
    });
  });

  it('merges a title filed under several occupations into one result', () => {
    const results = findJobTitleMatches('machine learning engineer', makeSeed());
    expect(titlesOf(results)).toEqual(['Machine Learning Engineer']);
    expect(results[0]?.occupations.map((o) => o.code)).toEqual(['15-1221.00', '15-2051.00']);
  });

  it('keeps different titles from the same occupation as separate results', () => {
    // Both are filed under Software Developers, but they're different jobs.
    expect(titlesOf(findJobTitleMatches('engineer', makeSeed()))).toEqual(
      expect.arrayContaining(['Software Engineer', 'DevOps Engineer']),
    );
  });

  it("lists the occupation whose own name is the title first", () => {
    const seed = makeSeed();
    seed.titleIndex.push({ text: 'Data Scientists', occupationCode: '15-1221.00' });
    seed.titleIndex.reverse();
    expect(findJobTitleMatches('data scientists', seed)[0]?.occupations[0]?.code).toBe('15-2051.00');
  });

  it('ignores case, extra whitespace, and plurals', () => {
    const [first] = findJobTitleMatches('  data   SCIENTIST ', makeSeed());
    expect(first?.matchType).toBe('exact');
    expect(first?.title).toBe('Data Scientists');
  });

  it('treats "backend" and "Back End" as the same', () => {
    const [first] = findJobTitleMatches('backend developer', makeSeed());
    expect(first?.matchType).toBe('exact');
    expect(first?.title).toBe('Back End Developer');
  });

  it('matches word prefixes, for type-ahead', () => {
    const [first] = findJobTitleMatches('softw eng', makeSeed());
    expect(first?.matchType).toBe('partial');
    expect(first?.title).toBe('Software Engineer');
  });

  it('falls back to a broader title when the query has extra words', () => {
    const [first] = findJobTitleMatches('senior software engineer', makeSeed());
    expect(first?.matchType).toBe('broader');
    expect(first?.title).toBe('Software Engineer');
  });

  it('finds a broader title even when the query splits words differently', () => {
    const [first] = findJobTitleMatches('senior backend developer', makeSeed());
    expect(first?.matchType).toBe('broader');
    expect(first?.title).toBe('Back End Developer');
  });

  it("prefers an occupation's own title when matches are otherwise tied", () => {
    // "Software Developers" and "Software Engineer" both leave one word unmatched.
    expect(findJobTitleMatches('software', makeSeed())[0]?.title).toBe('Software Developers');
  });

  it('does not let short abbreviations match inside longer words', () => {
    // Regression: substring matching ranked "DA" (Dental Assistants) first.
    expect(titlesOf(findJobTitleMatches('data scientist', makeSeed()))).toEqual(['Data Scientists']);
  });

  it('ranks exact matches above partial ones', () => {
    const results = findJobTitleMatches('software developers', makeSeed());
    expect(results[0]?.matchType).toBe('exact');
    expect(results.slice(1).every((r) => r.matchType !== 'exact')).toBe(true);
  });

  it('returns nothing when nothing matches, or the query is blank', () => {
    expect(findJobTitleMatches('Astronaut', makeSeed())).toEqual([]);
    expect(findJobTitleMatches('   ', makeSeed())).toEqual([]);
  });

  it('respects the limit', () => {
    expect(findJobTitleMatches('developer', makeSeed(), 1)).toHaveLength(1);
  });
});

describe('jobTitleKey', () => {
  it('ignores case and whitespace only', () => {
    expect(jobTitleKey('  Machine  Learning ENGINEER ')).toBe(jobTitleKey('machine learning engineer'));
    expect(jobTitleKey('ML Engineer')).not.toBe(jobTitleKey('Machine Learning Engineer'));
    expect(jobTitleKey('Data Scientist')).not.toBe(jobTitleKey('Data Scientists'));
  });
});
