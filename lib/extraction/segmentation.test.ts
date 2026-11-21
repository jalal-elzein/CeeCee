import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { segmentPosting, type SectionKind } from './segmentation';

/** Fixtures are generated from real captures by `npm run fixtures:build`. */
function fixture(name: string): string {
  const raw = readFileSync(join(__dirname, '../../tests/fixtures/markdown', `${name}.md`), 'utf8');
  return raw.replace(/^---\n[\s\S]*?\n---\n\n/, '');
}

const kindsOf = (markdown: string): SectionKind[] => segmentPosting(markdown).sections.map((section) => section.kind);
const headingsOf = (markdown: string) => segmentPosting(markdown).sections.map((section) => section.heading);

describe('segmentPosting', () => {
  it('treats bold lines as headings', () => {
    // LinkedIn postings mark sections this way; the only real headings on the
    // page belong to LinkedIn's own UI.
    const { sections } = segmentPosting('Intro text\n\n**Minimum Qualifications:**\n\n- 5 years of Python\n');
    expect(sections.map((s) => [s.kind, s.heading])).toEqual([
      ['other', null],
      ['required', 'Minimum Qualifications'],
    ]);
  });

  it('reads preferred before required, so "Preferred Qualifications" is not required', () => {
    expect(kindsOf('**Preferred Qualifications:**\n\n- A PhD\n')).toEqual(['preferred']);
    expect(kindsOf('**Nice to have**\n\n- Kubernetes\n')).toEqual(['preferred']);
  });

  it('keeps everything as one section when there are no headings at all', () => {
    const { sections, description } = segmentPosting('We need a developer.\nPython required.\n');
    expect(sections).toHaveLength(1);
    expect(sections[0]?.kind).toBe('other');
    expect(sections[0]?.text).toBe(description);
  });

  it('trims platform chrome from both ends', () => {
    const markdown = [
      '## Use AI to assess how you fit',
      '',
      '## About the job',
      '',
      'Real description.',
      '',
      '## Set alert for similar jobs',
      '',
      'Chrome that mentions Kubernetes.',
    ].join('\n');
    const { description, head } = segmentPosting(markdown);
    expect(description).toBe('Real description.');
    expect(head).toContain('Use AI to assess');
    expect(description).not.toContain('Kubernetes');
  });

  it('keeps the whole text when no chrome markers are recognized', () => {
    const markdown = 'Some posting\n\n**Requirements**\n\n- Go\n';
    expect(segmentPosting(markdown).description).toBe(markdown.trim());
  });

  describe('against real LinkedIn captures', () => {
    const fixtures = ['linkedin-view-4469731943', 'linkedin-search-4469731943', 'linkedin-view-4471456360'];

    it.each(fixtures)('%s: section offsets point back at the source text', (name) => {
      const markdown = fixture(name);
      for (const section of segmentPosting(markdown).sections) {
        expect(markdown.slice(section.offset, section.offset + section.text.length)).toBe(section.text);
      }
    });

    it.each(fixtures)('%s: finds at least one required and one responsibilities section', (name) => {
      const kinds = kindsOf(fixture(name));
      expect(kinds).toContain('required');
      expect(kinds).toContain('responsibilities');
    });

    it('splits the Snap posting into its four labelled sections', () => {
      const markdown = fixture('linkedin-view-4469731943');
      expect(headingsOf(markdown)).toEqual([
        null,
        'What you’ll do',
        'Knowledge, Skills & Abilities',
        'Minimum Qualifications',
        'Preferred Qualifications',
      ]);
      expect(kindsOf(markdown)).toEqual(['other', 'responsibilities', 'required', 'required', 'preferred']);
    });

    it('extracts the same description from the permalink and the search pane', () => {
      // Same job, two completely different pages: this is what makes the
      // content-hash cache and cross-URL dedup work.
      expect(segmentPosting(fixture('linkedin-view-4469731943')).description).toBe(
        segmentPosting(fixture('linkedin-search-4469731943')).description,
      );
    });

    it('drops LinkedIn chrome from the permalink but keeps the head for metadata', () => {
      const { description, head } = segmentPosting(fixture('linkedin-view-4469731943'));
      expect(description).not.toMatch(/Set alert|Powered by Bing|people clicked apply/);
      expect(head).toMatch(/London, England/);
    });

    it('recognizes a posting that uses only bold pseudo-headings', () => {
      expect(kindsOf(fixture('linkedin-view-4471456360'))).toEqual([
        'about',
        'other',
        'responsibilities',
        'required',
        'preferred',
        'other',
        'benefits',
      ]);
    });
  });
});
