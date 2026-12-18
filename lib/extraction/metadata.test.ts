import { describe, expect, it } from 'vitest';
import { detectPlatform, parseJobMetadata, parseLocation, parsePostedDate, parseTitleAndCompany } from './metadata';

describe('parseTitleAndCompany', () => {
  it('splits the conventional "Role | Company | Site" title', () => {
    expect(parseTitleAndCompany('Machine Learning Engineer | Snap Inc. | LinkedIn', null)).toEqual({
      title: 'Machine Learning Engineer',
      company: 'Snap Inc.',
    });
  });

  it('prefers the article title, which carries less site chrome', () => {
    expect(parseTitleAndCompany('ignored | Nope | LinkedIn', 'AI Engineer | Calyptus')).toEqual({
      title: 'AI Engineer',
      company: 'Calyptus',
    });
  });

  it('never splits a company off at a dash: dashes are part of job titles', () => {
    expect(parseTitleAndCompany('Machine Learning Engineer - Computer Vision', null)).toEqual({
      title: 'Machine Learning Engineer - Computer Vision',
      company: null,
    });
    expect(parseTitleAndCompany('Senior Engineer – Payments | Acme | LinkedIn', null)).toEqual({ title: 'Senior Engineer – Payments', company: 'Acme' });
    // Boards that do separate with a dash disagree on the order, so neither side is taken as the company.
    expect(parseTitleAndCompany('Acme - Data Scientist', null)).toEqual({ title: 'Acme - Data Scientist', company: null });
  });

  it('takes the company from the page title when the heading is the role alone', () => {
    expect(parseTitleAndCompany('Machine Learning Engineer - Computer Vision | Snap Inc. | LinkedIn', 'Machine Learning Engineer - Computer Vision')).toEqual({
      title: 'Machine Learning Engineer - Computer Vision',
      company: 'Snap Inc.',
    });
  });

  it('ignores a page title about something other than the role', () => {
    expect(parseTitleAndCompany('Careers | Acme Jobs', 'Data Scientist')).toEqual({ title: 'Data Scientist', company: null });
  });

  it('reads "Role @ Company", and never takes the board’s name as the company', () => {
    expect(parseTitleAndCompany('Data Scientist @ Verisk | Jobright.ai', 'Data Scientist @ Verisk | Jobright.ai')).toEqual({ title: 'Data Scientist', company: 'Verisk' });
    expect(parseTitleAndCompany('Data Scientist - Defence @ C3 AI | Jobright.ai', null)).toEqual({ title: 'Data Scientist - Defence', company: 'C3 AI' });
    expect(parseTitleAndCompany('Engineer@Home | Acme', null)).toEqual({ title: 'Engineer@Home', company: 'Acme' });
  });

  it('drops an unread-count prefix from the page title', () => {
    expect(parseTitleAndCompany('(3) Data Scientist | Acme | LinkedIn', null)).toEqual({ title: 'Data Scientist', company: 'Acme' });
  });

  it('leaves company null when the title has only a role', () => {
    expect(parseTitleAndCompany('Data Scientist', null)).toEqual({ title: 'Data Scientist', company: null });
  });

  it('never reads the site name as the company', () => {
    expect(parseTitleAndCompany('Data Scientist | Indeed.com', null).company).toBeNull();
  });

  it('keeps hyphenated roles intact', () => {
    expect(parseTitleAndCompany('Full-Stack Engineer | Acme', null)).toEqual({ title: 'Full-Stack Engineer', company: 'Acme' });
  });
});

describe('parsePostedDate', () => {
  const now = Date.parse('2026-09-24T12:00:00Z');

  it('turns a relative age into a date', () => {
    expect(parsePostedDate('London · **2 hours ago** · 19 applicants', now)).toBe('2026-09-24');
    expect(parsePostedDate('Reposted 3 days ago', now)).toBe('2026-09-21');
    expect(parsePostedDate('2 weeks ago', now)).toBe('2026-09-10');
  });

  it('returns null when no age is stated', () => {
    expect(parsePostedDate('London, England', now)).toBeNull();
  });
});

describe('parseLocation', () => {
  it('reads the location from the line that carries the posting facts', () => {
    const head = 'Machine Learning Engineer\nLondon, England, United Kingdom · **2 hours ago** · 19 people clicked apply';
    expect(parseLocation(head)).toBe('London, England, United Kingdom');
  });

  it('skips lines that are headings or start with posting status', () => {
    expect(parseLocation('## About the job\nPromoted by hirer · Responses managed off LinkedIn')).toBeNull();
  });

  it('returns null when there is no such line', () => {
    expect(parseLocation('Machine Learning Engineer\nApply')).toBeNull();
  });
});

describe('detectPlatform', () => {
  it('recognizes known boards and falls back to the hostname', () => {
    expect(detectPlatform('https://www.linkedin.com/jobs/view/1')).toBe('linkedin');
    expect(detectPlatform('https://uk.indeed.com/viewjob?jk=1')).toBe('indeed');
    expect(detectPlatform('https://boards.greenhouse.io/acme/jobs/1')).toBe('greenhouse');
    expect(detectPlatform('https://careers.acme.com/jobs/1')).toBe('careers.acme.com');
    expect(detectPlatform('not a url')).toBe('unknown');
  });
});

describe('parseJobMetadata', () => {
  it('pulls every field it can from a LinkedIn page', () => {
    expect(
      parseJobMetadata({
        url: 'https://www.linkedin.com/jobs/view/4469731943/?trackingId=abc',
        pageTitle: 'Machine Learning Engineer | Snap Inc. | LinkedIn',
        articleTitle: 'Machine Learning Engineer | Snap Inc.',
        head: 'Machine Learning Engineer\nLondon, England, United Kingdom · **2 hours ago** · 19 people clicked apply',
        extractedAt: Date.parse('2026-09-24T14:21:00Z'),
      }),
    ).toEqual({
      title: 'Machine Learning Engineer',
      company: 'Snap Inc.',
      location: 'London, England, United Kingdom',
      postedDate: '2026-09-24',
      sourcePlatform: 'linkedin',
    });
  });

  it('returns nulls rather than guesses when the page gives nothing', () => {
    const metadata = parseJobMetadata({ url: 'https://example.com/x', pageTitle: '', articleTitle: null, head: '', extractedAt: 0 });
    expect(metadata).toMatchObject({ title: null, company: null, location: null, postedDate: null });
  });
});
