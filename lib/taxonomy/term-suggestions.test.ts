import { describe, expect, it } from 'vitest';
import { resolveCanonical, suggestTerms, termKey, type SuggestableEntry } from './term-suggestions';

const entries: SuggestableEntry[] = [
  { canonicalName: 'Python', aliases: [] },
  { canonicalName: 'PyTorch', aliases: [] },
  { canonicalName: 'Kubernetes', aliases: ['k8s'] },
  { canonicalName: 'JavaScript', aliases: [] },
  { canonicalName: 'Java', aliases: [] },
  { canonicalName: 'Apache Spark', aliases: [] },
];

const names = (results: ReturnType<typeof suggestTerms>) => results.map((r) => r.name);

describe('suggestTerms', () => {
  it('ranks exact, then prefix, then word prefix, then substring', () => {
    expect(names(suggestTerms('java', entries))).toEqual(['Java', 'JavaScript']);
    expect(names(suggestTerms('spark', entries))).toEqual(['Apache Spark']);
    expect(names(suggestTerms('script', entries))).toEqual(['JavaScript']);
  });

  it('puts shorter names first within a rank', () => {
    expect(names(suggestTerms('py', entries))).toEqual(['Python', 'PyTorch']);
  });

  it('matches aliases and reports which one', () => {
    expect(suggestTerms('k8', entries)).toEqual([{ name: 'Kubernetes', matchedAlias: 'k8s' }]);
  });

  it('prefers a canonical-name match over an alias match for the same entry', () => {
    expect(suggestTerms('kube', entries)).toEqual([{ name: 'Kubernetes', matchedAlias: null }]);
  });

  it('skips substring matches for very short queries', () => {
    expect(names(suggestTerms('va', entries))).toEqual([]);
  });

  it('excludes terms already in the list, ignoring case', () => {
    expect(names(suggestTerms('java', entries, { exclude: ['  JAVA '] }))).toEqual(['JavaScript']);
  });

  it('returns nothing for a blank query and respects the limit', () => {
    expect(suggestTerms('  ', entries)).toEqual([]);
    expect(suggestTerms('p', entries, { limit: 1 })).toHaveLength(1);
  });
});

describe('resolveCanonical', () => {
  it('returns the canonical form for an exact name or alias match', () => {
    expect(resolveCanonical('python', entries)).toBe('Python');
    expect(resolveCanonical(' K8S ', entries)).toBe('Kubernetes');
  });

  it('returns null for anything that is not an exact match', () => {
    expect(resolveCanonical('pyth', entries)).toBeNull();
    expect(resolveCanonical('', entries)).toBeNull();
  });
});

describe('termKey', () => {
  it('ignores case and whitespace only', () => {
    expect(termKey('  Machine   Learning ')).toBe('machine learning');
    expect(termKey('ML')).not.toBe(termKey('Machine Learning'));
  });
});
