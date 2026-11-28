import { describe, expect, it } from 'vitest';
import { buildTermMatcher, type MatchableEntry } from './term-matching';

function matcher(names: string[], aliases: Record<string, string[]> = {}) {
  const entries: MatchableEntry[] = names.map((canonicalName, index) => ({
    id: `e${index}`,
    canonicalName,
    aliases: aliases[canonicalName] ?? [],
  }));
  return buildTermMatcher(entries);
}

const found = (text: string, names: string[], aliases?: Record<string, string[]>) =>
  matcher(names, aliases)
    .find(text)
    .map((match) => match.surfaceForm);

describe('buildTermMatcher', () => {
  it('finds terms and reports where they are', () => {
    const matches = matcher(['Python']).find('We use Python daily.');
    expect(matches).toEqual([{ entryId: 'e0', surfaceForm: 'Python', charOffset: 7 }]);
  });

  it('offsets are relative to a base when one is given', () => {
    expect(matcher(['Python']).find('We use Python.', 100)[0]?.charOffset).toBe(107);
  });

  it('matches regardless of case for ordinary names', () => {
    expect(found('we use PYTHON and python', ['Python'])).toEqual(['PYTHON', 'python']);
  });

  it('does not match inside a longer word', () => {
    expect(found('Scalable systems, adaptability, digital', ['Scala', 'Ada', 'Git'])).toEqual([]);
  });

  it('prefers the longest match', () => {
    expect(found('We run Apache Spark here', ['Apache Spark', 'Spark', 'Apache'])).toEqual(['Apache Spark']);
  });

  it('keeps punctuation that belongs to a name', () => {
    expect(found('C++, C#, Node.js and CI/CD', ['C++', 'C#', 'Node.js', 'CI/CD'])).toEqual(['C++', 'C#', 'Node.js', 'CI/CD']);
  });

  it('drops punctuation that only ends a sentence', () => {
    expect(found('We use Python.', ['Python'])).toEqual(['Python']);
  });

  it('requires matching case for one- and two-letter names', () => {
    // Otherwise "R" matches every bullet's "r" and "Go" matches "go".
    expect(found('Experience with R and Go', ['R', 'Go'])).toEqual(['R', 'Go']);
    expect(found('we go there and r is fine', ['R', 'Go'])).toEqual([]);
  });

  it('matches aliases but reports the surface form that appeared', () => {
    expect(found('We run k8s in production', ['Kubernetes'], { Kubernetes: ['k8s'] })).toEqual(['k8s']);
  });

  it('resolves an alias to the entry that owns it', () => {
    expect(matcher(['Kubernetes'], { Kubernetes: ['k8s'] }).find('k8s')[0]?.entryId).toBe('e0');
  });

  it('finds every occurrence', () => {
    expect(found('Python, then more Python', ['Python'])).toEqual(['Python', 'Python']);
  });

  it('matches names containing apostrophes, curly or straight', () => {
    // Postings mix both, sometimes within one sentence.
    expect(found("A Bachelor's Degree is required", ["Bachelor's Degree"])).toEqual(["Bachelor's Degree"]);
    expect(found('A Bachelor’s Degree is required', ["Bachelor's Degree"])).toEqual(['Bachelor’s Degree']);
  });

  it('matches case-sensitive entries only with their own capitalization', () => {
    const spark = buildTermMatcher([{ id: 'spark', canonicalName: 'Apache Spark', aliases: ['Spark'], caseSensitive: true }]);
    expect(spark.find('We use Spark and Apache Spark').map((m) => m.surfaceForm)).toEqual(['Spark', 'Apache Spark']);
    expect(spark.find('ideas that spark joy')).toEqual([]);
  });

  it('allows several exact spellings for a case-sensitive entry', () => {
    const llama = buildTermMatcher([{ id: 'llama', canonicalName: 'Llama', aliases: ['LLaMA'], caseSensitive: true }]);
    expect(llama.find('Llama and LLaMA, not llama').map((m) => m.surfaceForm)).toEqual(['Llama', 'LLaMA']);
  });

  it('lets a case-sensitive and a case-insensitive entry share a spelling', () => {
    const both = buildTermMatcher([
      { id: 'tool', canonicalName: 'Spark', aliases: [], caseSensitive: true },
      { id: 'word', canonicalName: 'spark', aliases: [] },
    ]);
    expect(both.find('Spark').map((m) => m.entryId)).toEqual(['tool']);
    expect(both.find('spark').map((m) => m.entryId)).toEqual(['word']);
  });

  it('matches names whose punctuation is not a token', () => {
    expect(found('Tracked in Weights & Biases and W&B', ['Weights & Biases'], { 'Weights & Biases': ['W&B'] })).toEqual([
      'Weights & Biases',
      'W&B',
    ]);
  });

  it('handles an empty taxonomy', () => {
    expect(found('Python', [])).toEqual([]);
  });
});
