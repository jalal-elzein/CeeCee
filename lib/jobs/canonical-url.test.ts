import { describe, expect, it } from 'vitest';
import { canonicalizeUrl } from './canonical-url';

describe('canonicalizeUrl', () => {
  it('strips LinkedIn tracking params and the trailing slash', () => {
    expect(canonicalizeUrl('https://www.linkedin.com/jobs/view/4469731943/?alternateChannel=search&trackingId=nETMm71mTOi1tz44pYxOPQ%3D%3D')).toBe(
      'https://www.linkedin.com/jobs/view/4469731943',
    );
  });

  it('strips utm_* and click IDs', () => {
    expect(canonicalizeUrl('https://jobs.example.com/role/42?utm_source=x&utm_medium=email&gclid=abc')).toBe(
      'https://jobs.example.com/role/42',
    );
  });

  it('keeps params that identify the job', () => {
    // Indeed's `jk` is the job key; dropping it would merge every Indeed posting into one.
    expect(canonicalizeUrl('https://uk.indeed.com/viewjob?jk=abc123&from=serp&tk=xyz')).toBe('https://uk.indeed.com/viewjob?jk=abc123');
  });

  it('lowercases the host and drops the fragment', () => {
    expect(canonicalizeUrl('https://Boards.Greenhouse.io/acme/jobs/123#app')).toBe('https://boards.greenhouse.io/acme/jobs/123');
  });

  it('orders the remaining params so equivalent links compare equal', () => {
    expect(canonicalizeUrl('https://example.com/jobs?b=2&a=1')).toBe(canonicalizeUrl('https://example.com/jobs?a=1&b=2'));
  });

  it('matches tracking params case-insensitively', () => {
    expect(canonicalizeUrl('https://example.com/job/1?UTM_Source=x&TrackingId=y')).toBe('https://example.com/job/1');
  });

  it('keeps the root path intact', () => {
    expect(canonicalizeUrl('https://example.com/?utm_source=x')).toBe('https://example.com/');
  });

  it('returns unparseable input as-is rather than losing it', () => {
    expect(canonicalizeUrl('  not a url ')).toBe('not a url');
  });
});
