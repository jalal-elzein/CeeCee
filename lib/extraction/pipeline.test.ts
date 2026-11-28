import { describe, expect, it } from 'vitest';
import { fixturePage } from '@/tests/fixtures/load';
import { buildJobRecord } from './pipeline';
import type { MatchableEntry } from './term-matching';

const EXTRACTED_AT = Date.parse('2026-09-24T14:21:00Z');

const entries = (names: string[]): MatchableEntry[] =>
  names.map((canonicalName, index) => ({ id: `e${index}`, canonicalName, aliases: [] }));

describe('buildJobRecord', () => {
  it('fills the fields a LinkedIn posting makes available', () => {
    const record = buildJobRecord({ page: fixturePage('linkedin-view-4469731943'), entries: [], extractedAt: EXTRACTED_AT });
    expect(record).toMatchObject({
      title: 'Machine Learning Engineer',
      company: 'Snap Inc.',
      location: 'London, England, United Kingdom',
      postedDate: '2026-09-24',
      sourcePlatform: 'linkedin',
      extractionTimestamp: EXTRACTED_AT,
    });
    expect(record.id).toBeTruthy();
  });

  it('stores the posting without platform chrome', () => {
    const { rawDescription } = buildJobRecord({ page: fixturePage('linkedin-view-4469731943'), entries: [] });
    expect(rawDescription).toContain('Minimum Qualifications');
    expect(rawDescription).not.toMatch(/Set alert|Powered by Bing|people clicked apply/);
  });

  it('records sections as offsets into the stored description', () => {
    const { rawDescription, sections } = buildJobRecord({ page: fixturePage('linkedin-view-4469731943'), entries: [] });
    const required = sections.find((section) => section.heading === 'Minimum Qualifications');
    expect(required?.kind).toBe('required');
    expect(rawDescription.slice(required!.offset, required!.offset + required!.length)).toContain("Bachelor's Degree");
  });

  it('term offsets point at the term inside the stored description', () => {
    const page = fixturePage('linkedin-view-4469731943');
    const { rawDescription, extractedTerms } = buildJobRecord({ page, entries: entries(['Snapchat']) });
    expect(extractedTerms.length).toBeGreaterThan(0);
    for (const term of extractedTerms) {
      expect(rawDescription.slice(term.charOffset, term.charOffset + term.surfaceForm.length)).toBe(term.surfaceForm);
    }
  });

  it('labels each term with the section it came from', () => {
    const page = fixturePage('linkedin-view-4469731943');
    const { extractedTerms } = buildJobRecord({ page, entries: entries(["Bachelor's Degree"]) });
    expect(extractedTerms.map((term) => term.section)).toContain('required');
  });

  it('ignores terms in benefits and company blurbs', () => {
    // Calyptus's "Why work with Calyptus?" section is benefits; nothing there
    // should count as a requirement.
    const { extractedTerms } = buildJobRecord({
      page: fixturePage('linkedin-view-4471456360'),
      entries: entries(['specialist recruiters']),
    });
    expect(extractedTerms).toEqual([]);
  });

  it('collects resolved entry ids for the multiEntry index', () => {
    const record = buildJobRecord({ page: fixturePage('linkedin-view-4469731943'), entries: entries(['Snapchat']) });
    expect(record.resolvedEntryIds).toEqual(['e0']);
  });

  it('scores confidence from what was actually found', () => {
    const rich = buildJobRecord({ page: fixturePage('linkedin-view-4469731943'), entries: entries(['Snapchat']) });
    const bare = buildJobRecord({
      page: { url: 'https://example.com', pageTitle: '', articleTitle: null, siteName: null, markdown: 'Short text.' },
      entries: [],
    });
    expect(rich.extractionConfidence).toBeGreaterThan(0.8);
    expect(bare.extractionConfidence).toBeLessThan(0.3);
  });

  it('does not lower confidence just because the taxonomy is empty', () => {
    // Confidence describes how well the page was read, not how much
    // vocabulary the user has accumulated.
    const page = fixturePage('linkedin-view-4469731943');
    expect(buildJobRecord({ page, entries: [] }).extractionConfidence).toBe(
      buildJobRecord({ page, entries: entries(['Snapchat']) }).extractionConfidence,
    );
  });

  it('leaves hard requirements empty until the model pass exists', () => {
    expect(buildJobRecord({ page: fixturePage('linkedin-view-4469731943'), entries: [] }).hardRequirements).toEqual([]);
  });
});
