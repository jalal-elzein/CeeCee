import { describe, expect, it } from 'vitest';
import { findJobPosting, normalizeJobPosting, structuredJobFrom } from './structured-data';

const posting = (overrides: Record<string, unknown> = {}) => ({
  '@context': 'https://schema.org/',
  '@type': 'JobPosting',
  title: 'Data Scientist',
  hiringOrganization: { '@type': 'Organization', name: 'Verisk' },
  employmentType: 'FULL_TIME',
  datePosted: '2026-12-16 23:46:35',
  jobLocation: { '@type': 'Place', address: { addressLocality: 'London', addressRegion: 'England', addressCountry: 'US' } },
  ...overrides,
});

describe('structuredJobFrom', () => {
  it('reads the site’s own statement of the job', () => {
    expect(structuredJobFrom([JSON.stringify(posting())])).toEqual({
      title: 'Data Scientist',
      company: 'Verisk',
      location: 'London, England',
      employmentType: 'Full-time',
      contractType: null,
      workArrangement: null,
      postedDate: '2026-12-16',
      salary: null,
    });
  });

  it('finds the posting among other blocks, in arrays and @graph, and skips malformed ones', () => {
    const graph = JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebSite' }, posting({ title: 'In a graph' })] });
    expect(structuredJobFrom(['{not json', JSON.stringify({ '@type': 'Organization' }), graph])?.title).toBe('In a graph');
    expect(structuredJobFrom([JSON.stringify([{ '@type': 'BreadcrumbList' }, posting({ title: 'In an array' })])])?.title).toBe('In an array');
    expect(findJobPosting([{ '@type': ['Thing', 'JobPosting'], title: 'Typed twice' }])).toMatchObject({ title: 'Typed twice' });
    expect(structuredJobFrom([JSON.stringify({ '@type': 'Organization' })])).toBeNull();
  });
});

describe('normalizeJobPosting', () => {
  it('drops tags boards put in front of the title', () => {
    expect(normalizeJobPosting(posting({ title: '[Remote] AI Developer' })).title).toBe('AI Developer');
  });

  it('reads remote from jobLocationType, and contract kinds from employmentType', () => {
    expect(normalizeJobPosting(posting({ jobLocationType: 'TELECOMMUTE' })).workArrangement).toBe('remote');
    expect(normalizeJobPosting(posting({ employmentType: ['CONTRACTOR', 'FULL_TIME'] }))).toMatchObject({ employmentType: 'Full-time', contractType: 'Contract' });
    expect(normalizeJobPosting(posting({ employmentType: 'part-time' })).employmentType).toBe('Part-time');
    expect(normalizeJobPosting(posting({ employmentType: 'INTERN' })).contractType).toBe('Internship');
  });

  it('uses the country only when there is nothing more specific, and counts extra locations', () => {
    const place = (address: object) => ({ '@type': 'Place', address });
    expect(normalizeJobPosting(posting({ jobLocation: place({ addressLocality: 'United Kingdom', addressCountry: 'US' }) })).location).toBe('United Kingdom');
    expect(normalizeJobPosting(posting({ jobLocation: place({ addressCountry: { name: 'Ireland' } }) })).location).toBe('Ireland');
    expect(
      normalizeJobPosting(posting({ jobLocation: [place({ addressLocality: 'London', addressRegion: 'England' }), place({ addressLocality: 'Norwich', addressRegion: 'England' })] }))
        .location,
    ).toBe('London, England (+1 more)');
  });

  it('writes a salary only when it has numbers', () => {
    const salary = (value: object) => ({ '@type': 'MonetaryAmount', currency: 'GBP', value: { '@type': 'QuantitativeValue', ...value } });
    expect(normalizeJobPosting(posting({ baseSalary: salary({ minValue: 40000, maxValue: 50000, unitText: 'YEAR' }) })).salary).toEqual({
      text: '£40,000–£50,000 a year',
      min: 40000,
      max: 50000,
      currency: 'GBP',
    });
    expect(normalizeJobPosting(posting({ baseSalary: salary({ value: 550, unitText: 'DAY' }) })).salary?.text).toBe('£550 a day');
    // Jobright publishes an empty one when the pay is only in the page text.
    expect(normalizeJobPosting(posting({ baseSalary: salary({}) })).salary).toBeNull();
    expect(normalizeJobPosting(posting({ baseSalary: null })).salary).toBeNull();
  });

  it('leaves out what is malformed', () => {
    expect(normalizeJobPosting({ '@type': 'JobPosting', title: '  ', datePosted: 'yesterday', employmentType: 'SOMETIMES' })).toEqual({
      title: null,
      company: null,
      location: null,
      employmentType: null,
      contractType: null,
      workArrangement: null,
      postedDate: null,
      salary: null,
    });
  });
});
