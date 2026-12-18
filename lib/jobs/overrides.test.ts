import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db, type JobRecord } from '@/lib/db';
import { applyOverrides, overriddenFields, SET_BY_YOU } from '@/lib/extraction/overrides';
import type { LlmProvider, PostingExtractionOutput } from '@/lib/providers';
import { applyCuratedSeed } from '@/lib/taxonomy/curated-seeding';
import { fixturePage } from '@/tests/fixtures/load';
import { extractPosting } from './extract';
import { refreshAllJobs } from './layers';
import { clearJobOverrides, setJobOverrides } from './overrides';

const CALYPTUS = 'linkedin-view-4471456360';

const provider = (fields: Partial<PostingExtractionOutput['fields']> = {}): LlmProvider => ({
  name: 'fake',
  extractJobPosting: vi.fn(async () => ({
    model: 'test-model',
    terms: [],
    hardRequirements: [],
    fields: { title: null, company: null, location: null, employmentType: 'Full-time', seniority: 'Mid', salary: null, ...fields },
  })),
  promoteTerms: vi.fn(async () => []),
  writeAnswer: vi.fn(),
});

const stored = (id: string) => db.jobs.get(id) as Promise<JobRecord>;

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
  await applyCuratedSeed();
});

describe('setJobOverrides', () => {
  it('puts the user’s values on top of what was extracted', async () => {
    const { record } = await extractPosting(fixturePage(CALYPTUS), provider());
    await setJobOverrides(record.id, {
      company: 'Calyptus Ltd',
      seniority: 'Senior',
      workArrangement: 'hybrid',
      salary: { text: '£70k–£80k', min: 70000, max: 80000, currency: 'GBP' },
      visaSponsorship: 'offered',
      ir35: 'outside',
      contractLength: { text: '6 months', months: 6 },
    });

    expect(await stored(record.id)).toMatchObject({
      company: 'Calyptus Ltd',
      seniority: 'Senior',
      workArrangement: 'hybrid',
      salaryText: '£70k–£80k',
      salaryRange: { min: 70000, max: 80000, currency: 'GBP' },
      visaSponsorship: { status: 'offered', evidence: SET_BY_YOU },
      ir35: { status: 'outside', evidence: SET_BY_YOU },
      contractLength: { text: '6 months', months: 6 },
      // What wasn't edited still follows the extraction.
      employmentType: 'Full-time',
    });
    // The job is re-scored with it.
    expect(await db.scores.where('jobId').equals(record.id).count()).toBe(1);
  });

  it('clears a field set to null, and hands back a field left out', async () => {
    const { record } = await extractPosting(fixturePage(CALYPTUS), provider());
    await setJobOverrides(record.id, { seniority: null, employmentType: 'Part-time' });
    expect(await stored(record.id)).toMatchObject({ seniority: undefined, employmentType: 'Part-time' });

    await setJobOverrides(record.id, { employmentType: 'Part-time' });
    expect((await stored(record.id)).seniority).toBe('Mid');

    await clearJobOverrides(record.id);
    expect(await stored(record.id)).toMatchObject({ employmentType: 'Full-time', overrides: undefined });
  });

  it('keeps the user’s values through re-matching and re-extracting, even from scratch', async () => {
    const { record } = await extractPosting(fixturePage(CALYPTUS), provider());
    await setJobOverrides(record.id, { title: 'My title', seniority: 'Lead' });

    await refreshAllJobs();
    expect(await stored(record.id)).toMatchObject({ title: 'My title', seniority: 'Lead' });

    await extractPosting(fixturePage(CALYPTUS), provider({ seniority: 'Junior' }), { fresh: true });
    expect(await stored(record.id)).toMatchObject({ title: 'My title', seniority: 'Lead' });
  });
});

describe('applyOverrides and overriddenFields', () => {
  it('leaves a job without corrections alone, and lists what was corrected', () => {
    const job = { title: 'Engineer', company: 'Acme', seniority: 'Mid' } as JobRecord;
    expect(applyOverrides(job)).toBe(job);
    expect(overriddenFields(undefined)).toEqual([]);
    expect(overriddenFields({ title: 'X', ir35: null, seniority: undefined })).toEqual(['title', 'ir35']);
  });
});
