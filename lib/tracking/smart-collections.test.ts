import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db, type JobRecord } from '@/lib/db';
import { APPLICATION_STAGES, markApplied } from './applications';
import {
  addToCollection,
  createCollection,
  createSmartCollection,
  deleteCollection,
  isSmart,
  renameCollection,
  setSaved,
  smartFilterOf,
  updateSmartFilter,
} from './collections';
import { describeFilter } from './describe-filter';
import { compileFilter, normalizeFilter, type JobFilter } from './filters';
import { filterForView, listJobs, viewForFilter } from './list';

const job = (id: string, extra: Partial<JobRecord> = {}) =>
  db.jobs.add({ id, title: id, firstSeenAt: 1, extractedTerms: [], resolvedEntryIds: [], ...extra } as Partial<JobRecord> as JobRecord);

const ids = async (collectionId: string, filter: JobFilter = {}) =>
  (await listJobs({ collectionId, filter, sort: 'oldest' })).rows.map((row) => row.job.id).sort();

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('smart collections', () => {
  it('hold whichever jobs match their filter, including ones extracted later', async () => {
    await job('remote-a', { workArrangement: 'remote' });
    await job('onsite', { workArrangement: 'on-site' });
    const remote = await createSmartCollection('Remote', { workArrangements: ['remote'] });
    expect(isSmart(remote)).toBe(true);
    expect(await ids(remote.id)).toEqual(['remote-a']);

    await job('remote-b', { workArrangement: 'remote' });
    expect(await ids(remote.id)).toEqual(['remote-a', 'remote-b']);
  });

  it('pick from every job, whatever tab the page is on', async () => {
    await job('unsaved', { workArrangement: 'remote' });
    const remote = await createSmartCollection('Remote', { workArrangements: ['remote'] });
    const { rows } = await listJobs({ view: 'saved', collectionId: remote.id });
    expect(rows.map((row) => row.job.id)).toEqual(['unsaved']);
  });

  it('can be narrowed further by the page’s own search and filters', async () => {
    await job('python', { workArrangement: 'remote', rawDescription: 'Python services' });
    await job('rust', { workArrangement: 'remote', rawDescription: 'Rust services' });
    const remote = await createSmartCollection('Remote', { workArrangements: ['remote'] });
    const result = await listJobs({ collectionId: remote.id, filter: { search: 'python' } });
    expect(result.rows.map((row) => row.job.id)).toEqual(['python']);
    expect(result.totalInView).toBe(2);
  });

  it('keep a Saved tab as part of their filter', async () => {
    await job('saved', { workArrangement: 'remote' });
    await job('not-saved', { workArrangement: 'remote' });
    await setSaved('saved', true);
    const savedRemote = await createSmartCollection('Saved remote', filterForView('saved', { workArrangements: ['remote'] }));
    expect(await ids(savedRemote.id)).toEqual(['saved']);
  });

  it('report which smart collections each job is in', async () => {
    await job('a', { workArrangement: 'remote', salaryText: '$100k' });
    const remote = await createSmartCollection('Remote', { workArrangements: ['remote'] });
    const paid = await createSmartCollection('Salary stated', { salaryStated: true });
    await createSmartCollection('Hybrid', { workArrangements: ['hybrid'] });
    const { rows } = await listJobs({ view: 'all' });
    expect(rows[0]!.smartCollectionIds.sort()).toEqual([remote.id, paid.id].sort());
    expect(rows[0]!.collectionIds).toEqual([]);
  });

  it('need something to filter by', async () => {
    await expect(createSmartCollection('Everything', {})).rejects.toThrow(/needs something/);
    await expect(createSmartCollection('Blank', { search: '   ', stages: [] })).rejects.toThrow(/needs something/);
  });

  it('share names with manual collections, and refuse clashes either way', async () => {
    await createCollection('Remote');
    await expect(createSmartCollection('remote', { salaryStated: true })).rejects.toThrow(/already/);
    const paid = await createSmartCollection('Paid', { salaryStated: true });
    await expect(renameCollection(paid.id, 'REMOTE')).rejects.toThrow(/already/);
    await renameCollection(paid.id, 'paid');
    expect((await db.collections.get(paid.id))?.name).toBe('paid');
  });

  it('can’t have jobs added by hand', async () => {
    await job('a');
    const paid = await createSmartCollection('Paid', { salaryStated: true });
    await expect(addToCollection('a', paid.id)).rejects.toThrow(/smart collection/);
    expect(await db.collectionItems.count()).toBe(0);
  });

  it('change when their filter is edited', async () => {
    await job('remote', { workArrangement: 'remote' });
    await job('hybrid', { workArrangement: 'hybrid' });
    const flexible = await createSmartCollection('Flexible', { workArrangements: ['remote'] });
    await updateSmartFilter(flexible.id, { workArrangements: ['remote', 'hybrid'] });
    expect(await ids(flexible.id)).toEqual(['hybrid', 'remote']);
    await expect(updateSmartFilter(flexible.id, {})).rejects.toThrow(/needs something/);
    const manual = await createCollection('Manual');
    await expect(updateSmartFilter(manual.id, { salaryStated: true })).rejects.toThrow();
  });

  it('delete without touching any job', async () => {
    await job('a', { salaryText: '$1' });
    const paid = await createSmartCollection('Paid', { salaryStated: true });
    await deleteCollection(paid.id);
    expect(await db.collections.get(paid.id)).toBeUndefined();
    expect(await db.jobs.get('a')).toBeDefined();
  });

  it('show nothing, and say so, when the stored filter can’t be read', async () => {
    await job('a');
    const paid = await createSmartCollection('Paid', { salaryStated: true });
    await db.collections.update(paid.id, { filterJson: '{not json' });
    expect(smartFilterOf((await db.collections.get(paid.id))!)).toBeNull();
    const result = await listJobs({ collectionId: paid.id });
    expect(result.rows).toEqual([]);
    expect(result.unreadableSmartCollection).toBe(true);
  });
});

describe('the Saved filter', () => {
  it('only passes saved rows', () => {
    const row = { job: { extractedTerms: [], resolvedEntryIds: [] } as unknown as JobRecord, score: null, stage: null };
    expect(compileFilter({ saved: true })({ ...row, saved: true })).toBe(true);
    expect(compileFilter({ saved: true })({ ...row, saved: false })).toBe(false);
    expect(compileFilter({ saved: true })(row)).toBe(false);
  });
});

describe('filterForView and viewForFilter', () => {
  it('fold the Saved tab into the filter and back out', () => {
    const filter = filterForView('saved', { salaryStated: true });
    expect(filter).toEqual({ salaryStated: true, saved: true });
    expect(viewForFilter(filter)).toEqual({ view: 'saved', filter: { salaryStated: true } });
    expect(viewForFilter({ salaryStated: true })).toEqual({ view: 'all', filter: { salaryStated: true } });
  });

  it('turn the Applied tab into every applied stage, keeping a narrower choice', async () => {
    expect(filterForView('applied', {}).stages).toEqual([...APPLICATION_STAGES]);
    expect(filterForView('applied', { stages: ['not-applied', 'offer'] }).stages).toEqual(['offer']);
    expect(() => filterForView('applied', { stages: ['not-applied'] })).toThrow();

    await job('applied');
    await job('not-applied');
    await markApplied('applied');
    const appliedOnes = await createSmartCollection('Applied', filterForView('applied', {}));
    expect(await ids(appliedOnes.id)).toEqual(['applied']);
  });
});

describe('normalizeFilter', () => {
  it('keeps well-formed fields as they are', () => {
    const filter: JobFilter = {
      search: 'ml -senior',
      verdicts: ['worth-applying'],
      minRequiredScore: 0.7,
      minOverallScore: 0.5,
      stages: ['not-applied', ...APPLICATION_STAGES],
      workArrangements: ['remote', 'unknown'],
      visa: ['offered'],
      ir35: ['outside', 'unknown'],
      salaryStated: true,
      seenWithinDays: 7,
      mentions: ['curated:pytorch'],
      saved: true,
    };
    expect(normalizeFilter(JSON.parse(JSON.stringify(filter)))).toEqual(filter);
  });

  it('drops malformed and empty fields', () => {
    expect(
      normalizeFilter({
        search: 3,
        verdicts: ['worth-applying', 'bogus'],
        minRequiredScore: 70,
        stages: [],
        workArrangements: 'remote',
        salaryStated: 'yes',
        seenWithinDays: -1,
        mentions: [1, '', 'curated:rust'],
        unknownField: true,
      }),
    ).toEqual({ verdicts: ['worth-applying'], mentions: ['curated:rust'] });
    expect(normalizeFilter(null)).toEqual({});
    expect(normalizeFilter([1])).toEqual({});
  });
});

describe('describeFilter', () => {
  const names: Record<string, string> = { 'curated:pytorch': 'PyTorch', 'curated:kubernetes': 'Kubernetes' };
  const describeAll = (filter: JobFilter) => describeFilter(filter, (id) => names[id]);

  it('puts each field in words', () => {
    expect(
      describeAll({
        saved: true,
        search: 'ml',
        verdicts: ['worth-applying', 'no-verdict'],
        minRequiredScore: 0.7,
        stages: ['not-applied', 'phone_screen'],
        workArrangements: ['remote', 'hybrid', 'unknown'],
        visa: ['offered'],
        ir35: ['outside', 'unknown'],
        salaryStated: true,
        seenWithinDays: 7,
        mentions: ['curated:pytorch', 'curated:kubernetes'],
      }),
    ).toEqual([
      'saved',
      'matching “ml”',
      'worth applying or no verdict',
      'at least 70% required match',
      'not applied or phone screen',
      'remote, hybrid or work arrangement not stated',
      'sponsors visas',
      'outside IR35 or IR35 not stated',
      'salary stated',
      'first seen in the last week',
      'mentions PyTorch and Kubernetes',
    ]);
  });

  it('names a term that has since been removed from the vocabulary', () => {
    expect(describeAll({ mentions: ['curated:gone'] })).toEqual(['mentions a removed term']);
  });
});
