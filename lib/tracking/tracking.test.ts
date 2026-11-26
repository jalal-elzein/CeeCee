import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db, type JobRecord, type Score } from '@/lib/db';
import { buildJobRecord } from '@/lib/extraction/pipeline';
import { saveExtractedJob } from '@/lib/jobs/store';
import { fixturePage } from '@/tests/fixtures/load';
import { clearApplication, getApplication, markApplied, setStage, stageHistory } from './applications';
import {
  addToCollection,
  collectionIdsOf,
  createCollection,
  deleteCollection,
  isSaved,
  listCollections,
  renameCollection,
  SAVED_COLLECTION_ID,
  setSaved,
} from './collections';
import { deleteJob, listJobs } from './list';

const job = (id: string, firstSeenAt: number) =>
  db.jobs.add({ id, title: id, firstSeenAt, extractedTerms: [], resolvedEntryIds: [] } as Partial<JobRecord> as JobRecord);

const score = (jobId: string, requiredScore: number | null, overallScore: number | null): Score => ({
  jobId,
  requiredScore,
  overallScore,
  verdict: null,
  unavailable: null,
  unevaluated: [],
  requirements: [],
  hardRequirements: [],
  taxonomyVersion: 1,
  computedAt: 0,
});

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('collections', () => {
  it('has a built-in Saved collection, first', async () => {
    const created = await createCollection('MLOps jobs');
    expect((await listCollections()).map((collection) => collection.id)).toEqual([SAVED_COLLECTION_ID, created.id]);
  });

  it('saves and unsaves a job', async () => {
    await job('a', 1);
    await setSaved('a', true);
    await setSaved('a', true);
    expect(await isSaved('a')).toBe(true);
    expect(await db.collectionItems.count()).toBe(1);
    await setSaved('a', false);
    expect(await isSaved('a')).toBe(false);
  });

  it('puts a job in several collections at once', async () => {
    await job('a', 1);
    const mlops = await createCollection('MLOps');
    const dream = await createCollection('Dream jobs');
    await addToCollection('a', mlops.id);
    await addToCollection('a', dream.id);
    expect(await collectionIdsOf('a')).toEqual([mlops.id, dream.id]);
  });

  it('refuses blank and duplicate names', async () => {
    await createCollection('MLOps');
    await expect(createCollection('  ')).rejects.toThrow();
    await expect(createCollection('mlops')).rejects.toThrow(/already/);
  });

  it('deletes a collection but not its jobs, and protects Saved', async () => {
    await job('a', 1);
    const mlops = await createCollection('MLOps');
    await addToCollection('a', mlops.id);
    await deleteCollection(mlops.id);
    expect(await db.jobs.get('a')).toBeDefined();
    expect(await collectionIdsOf('a')).toEqual([]);
    await expect(deleteCollection(SAVED_COLLECTION_ID)).rejects.toThrow();
    await expect(renameCollection(SAVED_COLLECTION_ID, 'Liked')).rejects.toThrow();
  });

  it('keeps saved state when the posting is re-extracted', async () => {
    const page = fixturePage('linkedin-view-4469731943');
    const { record } = await saveExtractedJob(buildJobRecord({ page, entries: [] }));
    await setSaved(record.id, true);
    await saveExtractedJob(buildJobRecord({ page, entries: [] }));
    expect(await isSaved(record.id)).toBe(true);
  });
});

describe('applications', () => {
  it('logs every stage change, keeping the current stage alongside', async () => {
    await markApplied('a', 100);
    await setStage('a', 'phone_screen', 200);
    await setStage('a', 'phone_screen', 250);
    await setStage('a', 'onsite', 300);

    expect(await getApplication('a')).toMatchObject({ jobId: 'a', currentStage: 'onsite', appliedAt: 100 });
    expect(await stageHistory('a')).toEqual([
      { stage: 'applied', occurredAt: 100 },
      { stage: 'phone_screen', occurredAt: 200 },
      { stage: 'onsite', occurredAt: 300 },
    ]);
  });

  it('removes an application and its history entirely', async () => {
    await markApplied('a');
    await setStage('a', 'rejected');
    await clearApplication('a');
    expect(await getApplication('a')).toBeUndefined();
    expect(await db.applicationEvents.count()).toBe(0);
  });
});

describe('listJobs', () => {
  beforeEach(async () => {
    await Promise.all([job('low', 3), job('high', 1), job('unscored', 2), job('nice', 4)]);
    await db.scores.bulkAdd([score('low', 0.4, 0.4), score('high', 0.9, 0.5), score('nice', 0.4, 0.95)]);
  });

  const ids = async (query?: Parameters<typeof listJobs>[0]) => (await listJobs(query)).rows.map((row) => row.job.id);

  it('shows saved jobs by default', async () => {
    await setSaved('high', true);
    expect(await ids()).toEqual(['high']);
  });

  it('shows applied jobs, and everything extracted', async () => {
    await markApplied('low');
    expect(await ids({ view: 'applied' })).toEqual(['low']);
    expect(await ids({ view: 'all' })).toHaveLength(4);
  });

  it('sorts by the required score, unscored last', async () => {
    expect(await ids({ view: 'all' })).toEqual(['high', 'nice', 'low', 'unscored']);
  });

  it('sorts by the overall score, by newest, or by oldest', async () => {
    expect(await ids({ view: 'all', sort: 'overall-match' })).toEqual(['nice', 'high', 'low', 'unscored']);
    expect(await ids({ view: 'all', sort: 'newest' })).toEqual(['nice', 'low', 'unscored', 'high']);
    expect(await ids({ view: 'all', sort: 'oldest' })).toEqual(['high', 'unscored', 'low', 'nice']);
  });

  it('sorts by salary, unstated last', async () => {
    await db.jobs.update('low', { salaryText: '£90k', salaryRange: { max: 90000 } });
    await db.jobs.update('high', { salaryText: 'from £50k', salaryRange: { min: 50000 } });
    expect((await ids({ view: 'all', sort: 'salary' })).slice(0, 2)).toEqual(['low', 'high']);
  });

  it('sorts by company, unidentified last', async () => {
    await db.jobs.update('low', { company: 'beta' });
    await db.jobs.update('high', { company: 'Alpha' });
    expect((await ids({ view: 'all', sort: 'company' })).slice(0, 2)).toEqual(['high', 'low']);
  });

  it('sorts by the latest stage change, or first seen without one', async () => {
    await setStage('high', 'applied', 10);
    await setStage('high', 'onsite', 20);
    expect(await ids({ view: 'all', sort: 'recent-activity' })).toEqual(['high', 'nice', 'low', 'unscored']);
  });

  it('filters by collection within a view', async () => {
    const mlops = await createCollection('MLOps');
    await addToCollection('low', mlops.id);
    await addToCollection('high', mlops.id);
    await setSaved('high', true);
    expect(await ids({ view: 'all', collectionId: mlops.id })).toEqual(['high', 'low']);
    expect(await ids({ view: 'saved', collectionId: mlops.id })).toEqual(['high']);
  });

  it('applies a filter on top of the view, reporting how many the view held', async () => {
    const result = await listJobs({ view: 'all', filter: { minRequiredScore: 0.5 } });
    expect(result.rows.map((row) => row.job.id)).toEqual(['high']);
    expect(result.totalInView).toBe(4);
  });

  it('filters by stage using the current application', async () => {
    await setStage('high', 'onsite');
    await markApplied('low');
    expect(await ids({ view: 'all', filter: { stages: ['onsite'] } })).toEqual(['high']);
    expect(await ids({ view: 'all', filter: { stages: ['not-applied'] } })).toEqual(['nice', 'unscored']);
  });

  it('carries the score, application and saved state on each row', async () => {
    await setSaved('high', true);
    await markApplied('high');
    const [row] = (await listJobs()).rows;
    expect(row).toMatchObject({ saved: true, score: { requiredScore: 0.9 }, application: { currentStage: 'applied' } });
  });
});

describe('deleteJob', () => {
  it('removes the job and everything tracked about it', async () => {
    const page = fixturePage('linkedin-view-4469731943');
    const { record } = await saveExtractedJob(buildJobRecord({ page, entries: [] }));
    await db.scores.add(score(record.id, 0.5, 0.5));
    await setSaved(record.id, true);
    await markApplied(record.id);

    await deleteJob(record.id);

    expect(await db.jobs.count()).toBe(0);
    expect(await db.jobSources.count()).toBe(0);
    expect(await db.scores.count()).toBe(0);
    expect(await db.collectionItems.count()).toBe(0);
    expect(await db.applications.count()).toBe(0);
    expect(await db.applicationEvents.count()).toBe(0);
  });

  it('recounts candidate terms the job mentioned', async () => {
    await db.taxonomyEntries.add({
      id: 'cand',
      canonicalName: 'feature design',
      category: null,
      aliases: [],
      source: 'promoted',
      status: 'candidate',
      occurrenceCount: 2,
      firstSeenAt: 0,
      versionAdded: 1,
      groupIds: [],
      satisfiesIds: [],
    });
    await db.jobs.bulkAdd([
      { id: 'a', resolvedEntryIds: ['cand'], extractedTerms: [] },
      { id: 'b', resolvedEntryIds: ['cand'], extractedTerms: [] },
    ] as Partial<JobRecord>[] as JobRecord[]);

    await deleteJob('a');

    expect((await db.taxonomyEntries.get('cand'))?.occurrenceCount).toBe(1);
  });
});
