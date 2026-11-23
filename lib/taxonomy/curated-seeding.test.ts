import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db, type JobRecord, type TaxonomyEntry } from '@/lib/db';
import { buildJobRecord } from '@/lib/extraction/pipeline';
import type { OnetSeed } from '@/lib/onet/types';
import { fixturePage } from '@/tests/fixtures/load';
import type { CuratedFamily } from './curated';
import { applyCuratedSeed, ensureCuratedSeed } from './curated-seeding';
import { seedTaxonomyFromOccupations } from './onet-seeding';

// A small O*NET seed for the O*NET-after-curated test: one tool the curated
// seed claims, one it doesn't.
vi.mock('@/lib/onet/loader', () => ({
  loadOnetSeed: async (): Promise<OnetSeed> => ({
    onetVersion: 'test',
    generatedAt: '',
    occupations: [],
    titleIndex: [],
    tools: [
      { canonicalName: 'Amazon Web Services AWS software', category: 'tool', subtype: null, demandSignal: 'hot', occupationCodes: ['15-1252.00'] },
      { canonicalName: 'Atlassian Fisheye', category: 'tool', subtype: null, demandSignal: null, occupationCodes: ['15-1252.00'] },
    ],
  }),
}));

function entry(overrides: Partial<TaxonomyEntry> & Pick<TaxonomyEntry, 'id' | 'canonicalName'>): TaxonomyEntry {
  return {
    category: 'tool',
    aliases: [],
    source: 'onet',
    status: 'active',
    occurrenceCount: 0,
    firstSeenAt: 1000,
    versionAdded: 1,
    groupIds: [],
    satisfiesIds: [],
    ...overrides,
  };
}

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all([db.taxonomyEntries.clear(), db.taxonomyGroups.clear(), db.jobs.clear()]);
});

describe('applyCuratedSeed', () => {
  it('writes entries, groups and links with stable IDs', async () => {
    const result = await applyCuratedSeed();
    expect(result.entries).toBeGreaterThan(300);
    expect(result.groups).toBeGreaterThan(50);

    const aws = await db.taxonomyEntries.get('curated:aws');
    expect(aws).toMatchObject({ canonicalName: 'AWS', source: 'curated', status: 'active', category: 'tool' });
    expect(aws?.aliases).toContain('Amazon Web Services AWS software');
    expect(aws?.groupIds).toContain('curated-group:cloud-platforms');

    expect((await db.taxonomyEntries.get('curated:eks'))?.satisfiesIds).toEqual(['curated:aws', 'curated:kubernetes']);
    expect((await db.taxonomyEntries.get('curated:apache-spark'))?.caseSensitive).toBe(true);
    expect(await db.taxonomyGroups.get('curated-group:vector-databases')).toMatchObject({ category: 'tool', status: 'active' });
  });

  it('merges an O*NET entry for the same tool and repoints saved jobs', async () => {
    await db.taxonomyEntries.add(
      entry({ id: 'onet-aws', canonicalName: 'Amazon Web Services AWS software', demandSignal: 'hot_and_in_demand', occurrenceCount: 2, firstSeenAt: 500 }),
    );
    const job = {
      id: 'job1',
      extractedTerms: [{ surfaceForm: 'Amazon Web Services AWS software', charOffset: 0, section: 'required', resolvedEntryId: 'onet-aws' }],
      resolvedEntryIds: ['onet-aws'],
    } as Partial<JobRecord> as JobRecord;
    await db.jobs.add(job);

    const result = await applyCuratedSeed();

    expect(result.merged).toBe(1);
    expect(await db.taxonomyEntries.get('onet-aws')).toBeUndefined();
    expect(await db.taxonomyEntries.get('curated:aws')).toMatchObject({ demandSignal: 'hot_and_in_demand', occurrenceCount: 2, firstSeenAt: 500 });
    const saved = await db.jobs.get('job1');
    expect(saved?.resolvedEntryIds).toEqual(['curated:aws']);
    expect(saved?.extractedTerms[0]?.resolvedEntryId).toBe('curated:aws');
  });

  it('promotes a profile candidate the seed knows to an active curated entry', async () => {
    await db.taxonomyEntries.add(entry({ id: 'cand', canonicalName: 'qdrant', source: 'user', status: 'candidate' }));
    await applyCuratedSeed();

    expect(await db.taxonomyEntries.get('cand')).toBeUndefined();
    const qdrant = await db.taxonomyEntries.get('curated:qdrant');
    expect(qdrant).toMatchObject({ status: 'active', canonicalName: 'Qdrant' });
    // Same term, different capitalization: not kept as an extra alias.
    expect(qdrant?.aliases).toEqual([]);
  });

  it('keeps aliases a merged entry had that the seed lacks', async () => {
    await db.taxonomyEntries.add(entry({ id: 'pg', canonicalName: 'Postgres', aliases: ['PG database'], source: 'user' }));
    await applyCuratedSeed();
    expect((await db.taxonomyEntries.get('curated:postgresql'))?.aliases).toContain('PG database');
  });

  it('leaves entries the seed does not cover alone', async () => {
    await db.taxonomyEntries.add(entry({ id: 'onet-fisheye', canonicalName: 'Atlassian Fisheye' }));
    await applyCuratedSeed();
    expect(await db.taxonomyEntries.get('onet-fisheye')).toMatchObject({ canonicalName: 'Atlassian Fisheye', source: 'onet' });
  });

  it('is idempotent', async () => {
    await applyCuratedSeed();
    const before = await db.taxonomyEntries.count();
    const again = await applyCuratedSeed();
    expect(again.merged).toBe(0);
    expect(await db.taxonomyEntries.count()).toBe(before);
  });

  it('demotes entries dropped from the seed so they stop matching', async () => {
    const seed = (names: string[]): CuratedFamily[] => [
      { family: 'Test', category: 'domain', entries: names.map((name) => ({ name })), groups: [] },
    ];
    await applyCuratedSeed(seed(['Machine learning', 'Data science']));
    const result = await applyCuratedSeed(seed(['Machine learning']));

    expect(result.retired).toBe(1);
    expect(await db.taxonomyEntries.get('curated:data-science')).toMatchObject({ status: 'candidate', groupIds: [], satisfiesIds: [] });
    expect((await db.taxonomyEntries.get('curated:machine-learning'))?.status).toBe('active');
    expect((await applyCuratedSeed(seed(['Machine learning']))).retired).toBe(0);
  });

  it('removes groups dropped from the seed, and references to them', async () => {
    const family = (groups: CuratedFamily['groups']): CuratedFamily[] => [
      { family: 'Test', category: 'tool', entries: [{ name: 'Alpha' }, { name: 'Beta' }, { name: 'Gamma' }], groups },
    ];
    await applyCuratedSeed(
      family([
        { name: 'First', members: ['Alpha', 'Beta'] },
        { name: 'Second', members: ['Beta', 'Gamma'] },
      ]),
    );
    await applyCuratedSeed(family([{ name: 'First', members: ['Alpha', 'Beta'] }]));

    expect(await db.taxonomyGroups.get('curated-group:second')).toBeUndefined();
    expect((await db.taxonomyEntries.get('curated:beta'))?.groupIds).toEqual(['curated-group:first']);
    expect((await db.taxonomyEntries.get('curated:gamma'))?.groupIds).toEqual([]);
  });
});

describe('ensureCuratedSeed', () => {
  it('applies once per seed version', async () => {
    expect(await ensureCuratedSeed()).not.toBeNull();
    expect(await ensureCuratedSeed()).toBeNull();
  });

  it('re-applies when the database was cleared but extension storage was not', async () => {
    await ensureCuratedSeed();
    await Promise.all([db.taxonomyEntries.clear(), db.taxonomyGroups.clear()]);
    expect(await ensureCuratedSeed()).not.toBeNull();
    expect(await db.taxonomyEntries.get('curated:aws')).toBeDefined();
  });
});

describe('with the seed applied', () => {
  it('O*NET seeding skips tools the seed already claims', async () => {
    await applyCuratedSeed();
    const result = await seedTaxonomyFromOccupations(['15-1252.00']);

    expect(result).toEqual({ insertedCount: 1, alreadyPresentCount: 1 });
    expect(await db.taxonomyEntries.where('canonicalName').equals('Amazon Web Services AWS software').count()).toBe(0);
  });

  it('extraction resolves posting terms to curated entries', async () => {
    await applyCuratedSeed();
    const entries = await db.taxonomyEntries.where('status').equals('active').toArray();
    const record = buildJobRecord({ page: fixturePage('linkedin-view-4471456360'), entries });

    expect(record.resolvedEntryIds).toEqual(expect.arrayContaining(['curated:recommender-systems', 'curated:personalization']));
  });
});
