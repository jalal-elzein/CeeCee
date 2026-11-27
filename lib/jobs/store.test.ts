import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { buildJobRecord, type JobRecordDraft } from '@/lib/extraction/pipeline';
import { fixturePage } from '@/tests/fixtures/load';
import { findJobByUrl, saveExtractedJob } from './store';

const DAY = 86_400_000;
const T0 = Date.parse('2026-09-24T14:21:00Z');

function extract(fixture: string, extractedAt = T0): JobRecordDraft {
  return buildJobRecord({ page: fixturePage(fixture), entries: [], extractedAt });
}

beforeEach(async () => {
  await Promise.all([db.jobs.clear(), db.jobSources.clear()]);
});

describe('saveExtractedJob', () => {
  it('saves a new posting with one source', async () => {
    const { record, outcome } = await saveExtractedJob(extract('linkedin-view-4469731943'));

    expect(outcome).toBe('new');
    expect(await db.jobs.get(record.id)).toMatchObject({ title: 'Machine Learning Engineer', company: 'Snap Inc.' });
    expect(record.contentHash).toMatch(/^[0-9a-f]{64}$/);

    const sources = await db.jobSources.toArray();
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ jobId: record.id, canonicalUrl: 'https://www.linkedin.com/jobs/view/4469731943' });
  });

  it('treats a revisit with the same text as a cache hit on the same job', async () => {
    const first = await saveExtractedJob(extract('linkedin-view-4469731943'));
    const again = await saveExtractedJob({
      ...extract('linkedin-view-4469731943', T0 + DAY),
      sourceUrl: 'https://www.linkedin.com/jobs/view/4469731943/?trackingId=different&refId=other',
    });

    expect(again.outcome).toBe('unchanged');
    expect(again.record.id).toBe(first.record.id);
    expect(again.record.firstSeenAt).toBe(T0);
    expect(again.record.extractionTimestamp).toBe(T0 + DAY);
    expect(await db.jobs.count()).toBe(1);
    expect(await db.jobSources.count()).toBe(1);
  });

  it('updates the same job when the posting text has changed', async () => {
    const first = await saveExtractedJob(extract('linkedin-view-4469731943'));
    const edited = extract('linkedin-view-4469731943', T0 + DAY);
    const again = await saveExtractedJob({ ...edited, rawDescription: `${edited.rawDescription}\n\nNow hiring in Paris too.` });

    expect(again.outcome).toBe('updated');
    expect(again.record.id).toBe(first.record.id);
    expect(again.record.contentHash).not.toBe(first.record.contentHash);
    expect(await db.jobs.count()).toBe(1);
  });

  it('ignores whitespace-only differences in the description', async () => {
    await saveExtractedJob(extract('linkedin-view-4469731943'));
    const draft = extract('linkedin-view-4469731943');
    const again = await saveExtractedJob({ ...draft, rawDescription: draft.rawDescription.replace(/\n\n/g, '\n\n\n') });
    expect(again.outcome).toBe('unchanged');
  });

  it('keeps the first, most precise posted date', async () => {
    // "2 hours ago" today becomes "3 weeks ago" on a later visit.
    await saveExtractedJob(extract('linkedin-view-4469731943'));
    const later = await saveExtractedJob({ ...extract('linkedin-view-4469731943', T0 + 21 * DAY), postedDate: '2026-09-01' });
    expect(later.record.postedDate).toBe('2026-09-24');
  });

  it('merges the same posting reached from a search-results URL', async () => {
    const fromView = await saveExtractedJob(extract('linkedin-view-4469731943'));
    const fromSearch = await saveExtractedJob(extract('linkedin-search-4469731943', T0 + DAY));

    expect(fromSearch.outcome).toBe('unchanged');
    expect(fromSearch.record.id).toBe(fromView.record.id);
    // The job keeps the URL it was first saved from; the new URL becomes a second source.
    expect(fromSearch.record.sourceUrl).toBe(fromView.record.sourceUrl);
    expect(await db.jobs.count()).toBe(1);
    expect((await db.jobSources.where('jobId').equals(fromView.record.id).toArray()).map((s) => s.canonicalUrl)).toHaveLength(2);
  });

  it('never merges by description across different companies', async () => {
    const snap = await saveExtractedJob(extract('linkedin-view-4469731943'));
    const copy = await saveExtractedJob({
      ...extract('linkedin-view-4469731943'),
      company: 'Another Co',
      sourceUrl: 'https://example.com/careers/ml-engineer',
    });

    expect(copy.outcome).toBe('new');
    expect(copy.record.id).not.toBe(snap.record.id);
  });

  it('never merges by description when the company is unknown', async () => {
    const unknown = () => ({ ...extract('linkedin-view-4469731943'), company: null });
    await saveExtractedJob({ ...unknown(), sourceUrl: 'https://example.com/a' });
    const second = await saveExtractedJob({ ...unknown(), sourceUrl: 'https://example.com/b' });

    expect(second.outcome).toBe('new');
    expect(await db.jobs.count()).toBe(2);
  });

  it('repoints a source whose job was deleted', async () => {
    const first = await saveExtractedJob(extract('linkedin-view-4469731943'));
    await db.jobs.delete(first.record.id);

    const again = await saveExtractedJob(extract('linkedin-view-4469731943'));
    expect(again.outcome).toBe('new');
    expect(await db.jobSources.toArray()).toEqual([expect.objectContaining({ jobId: again.record.id })]);
  });
});

describe('findJobByUrl', () => {
  it('finds a saved job from its page address, ignoring tracking parameters and fragments', async () => {
    const { record } = await saveExtractedJob(extract('linkedin-view-4469731943'));
    expect((await findJobByUrl('https://www.linkedin.com/jobs/view/4469731943/?trackingId=abc&refId=xyz#top'))?.id).toBe(record.id);
  });

  it('finds nothing for a page that was never extracted', async () => {
    await saveExtractedJob(extract('linkedin-view-4469731943'));
    expect(await findJobByUrl('https://www.linkedin.com/jobs/view/1111111111/')).toBeUndefined();
    expect(await findJobByUrl('not a url')).toBeUndefined();
  });
});
