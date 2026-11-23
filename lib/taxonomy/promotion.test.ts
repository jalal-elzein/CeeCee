import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db, type JobRecord, type TaxonomyEntry } from '@/lib/db';
import type { LlmProvider, PromotionDecision } from '@/lib/providers';
import { applyCuratedSeed } from './curated-seeding';
import { findPromotable, neverPromote, PROMOTION_THRESHOLD, promoteCandidates } from './promotion';
import { acceptGroup, addTermNow, listCandidates, listLearnedTerms, listProposedGroups, rejectGroup, unlearnTerm } from './vocabulary';

const candidate = (id: string, canonicalName: string, occurrenceCount = PROMOTION_THRESHOLD): TaxonomyEntry => ({
  id,
  canonicalName,
  category: null,
  aliases: [],
  source: 'promoted',
  status: 'candidate',
  occurrenceCount,
  firstSeenAt: 0,
  versionAdded: 1,
  groupIds: [],
  satisfiesIds: [],
});

const decision = (term: string, overrides: Partial<PromotionDecision> = {}): PromotionDecision => ({
  term,
  isSkill: true,
  canonicalName: term,
  category: 'tool',
  aliases: [],
  joinGroups: [],
  satisfies: [],
  newGroup: null,
  ...overrides,
});

function provider(decisions: PromotionDecision[]) {
  const promoteTerms = vi.fn(async () => decisions);
  const fake: LlmProvider = { name: 'fake', extractJobPosting: vi.fn(), promoteTerms, generateCoverLetter: vi.fn() };
  return { fake, promoteTerms };
}

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
  await applyCuratedSeed();
});

describe('findPromotable', () => {
  it('offers candidates at the threshold that are not on the never-learn list', async () => {
    await db.taxonomyEntries.bulkAdd([
      candidate('due', 'Mage'),
      candidate('early', 'Kedro', PROMOTION_THRESHOLD - 1),
      // Retired from the seed and on the default list.
      candidate('blocked', 'Data science', 10),
    ]);
    expect((await findPromotable()).map((entry) => entry.id)).toEqual(['due']);
  });
});

describe('promoteCandidates', () => {
  it('does nothing when no candidate is due', async () => {
    const { fake, promoteTerms } = provider([]);
    expect(await promoteCandidates(fake)).toBeNull();
    expect(promoteTerms).not.toHaveBeenCalled();
  });

  it('passes candidates with the existing groups and the passages they appeared in', async () => {
    await db.taxonomyEntries.add(candidate('mage', 'Mage'));
    await db.jobs.add({
      id: 'job',
      rawDescription: 'Pipelines are orchestrated in Mage and monitored daily.',
      extractedTerms: [{ surfaceForm: 'Mage', charOffset: 30, section: 'required', resolvedEntryId: 'mage', source: 'llm' }],
      resolvedEntryIds: ['mage'],
    } as Partial<JobRecord> as JobRecord);
    const { fake, promoteTerms } = provider([]);

    await promoteCandidates(fake);

    const [[input]] = promoteTerms.mock.calls as unknown as [[Parameters<LlmProvider['promoteTerms']>[0]]];
    expect(input.candidates).toEqual([{ term: 'Mage', spellings: [], contexts: ['Pipelines are orchestrated in Mage and monitored daily.'], suggestedCategory: null }]);
    expect(input.groups).toContainEqual(expect.objectContaining({ name: 'Workflow orchestration', members: expect.arrayContaining(['Dagster']) }));
  });

  it('promotes a term, joining same-category groups and linking only to valid targets', async () => {
    await db.taxonomyEntries.add(candidate('pipes', 'SageMaker Pipelines'));
    const { fake } = provider([
      decision('SageMaker Pipelines', {
        aliases: ['SM Pipelines'],
        joinGroups: ['ML pipeline orchestration', 'Agile frameworks', 'No such group'],
        satisfies: ['SageMaker', 'Machine learning', 'Kubeflow', 'Nothing'],
      }),
    ]);

    const summary = await promoteCandidates(fake);

    expect(summary?.promoted).toEqual(['SageMaker Pipelines']);
    const promoted = await db.taxonomyEntries.get('pipes');
    expect(promoted).toMatchObject({ status: 'active', source: 'promoted', category: 'tool', aliases: ['SM Pipelines'] });
    expect(promoted?.promotedAt).toBeGreaterThan(0);
    // The method group is the wrong category; the unknown one doesn't exist.
    expect(promoted?.groupIds).toEqual(['curated-group:ml-pipeline-orchestration']);
    // ML is a domain; Kubeflow is in the group it just joined; "Nothing" doesn't exist.
    expect(promoted?.satisfiesIds).toEqual(['curated:sagemaker']);
  });

  it('never groups or links a domain', async () => {
    await db.taxonomyEntries.add(candidate('vs', 'vector search'));
    const { fake } = provider([decision('vector search', { category: 'domain', joinGroups: ['Vector databases'], satisfies: ['Information retrieval'] })]);
    await promoteCandidates(fake);
    expect(await db.taxonomyEntries.get('vs')).toMatchObject({ category: 'domain', groupIds: [], satisfiesIds: [] });
  });

  it('folds another name for a known term into it, repointing saved jobs', async () => {
    await db.taxonomyEntries.add(candidate('pg', 'Postgres DB'));
    await db.jobs.add({
      id: 'job',
      rawDescription: 'Postgres DB experience required.',
      extractedTerms: [{ surfaceForm: 'Postgres DB', charOffset: 0, section: 'required', resolvedEntryId: 'pg', source: 'llm' }],
      resolvedEntryIds: ['pg'],
    } as Partial<JobRecord> as JobRecord);
    const { fake } = provider([decision('Postgres DB', { canonicalName: 'PostgreSQL' })]);

    const summary = await promoteCandidates(fake);

    expect(summary?.merged).toEqual([{ term: 'Postgres DB', into: 'PostgreSQL' }]);
    expect(await db.taxonomyEntries.get('pg')).toBeUndefined();
    expect((await db.taxonomyEntries.get('curated:postgresql'))?.aliases).toContain('Postgres DB');
    expect((await db.jobs.get('job'))?.resolvedEntryIds).toEqual(['curated:postgresql']);
  });

  it('puts terms that are not skills on the never-learn list', async () => {
    await db.taxonomyEntries.add(candidate('users', 'real users'));
    const { fake } = provider([decision('real users', { isSkill: false })]);

    expect((await promoteCandidates(fake))?.rejected).toEqual(['real users']);
    expect(await neverPromote.getValue()).toContain('real users');
    expect((await db.taxonomyEntries.get('users'))?.status).toBe('candidate');
    expect(await findPromotable()).toEqual([]);
  });

  it('only proposes new groups, with members that exist in the same category', async () => {
    await db.taxonomyEntries.add(candidate('mage', 'Mage'));
    const { fake } = provider([decision('Mage', { newGroup: { name: 'Notebook pipelines', members: ['Dagster', 'Machine learning', 'Unknown tool'] } })]);

    expect((await promoteCandidates(fake))?.proposedGroups).toEqual(['Notebook pipelines']);
    expect(await listProposedGroups()).toEqual([expect.objectContaining({ name: 'Notebook pipelines', members: expect.arrayContaining(['Mage', 'Dagster']) })]);
    expect((await listProposedGroups())[0]?.members).toHaveLength(2);
  });

  it('leaves candidates without a usable decision for next time', async () => {
    await db.taxonomyEntries.add(candidate('mage', 'Mage'));
    const { fake } = provider([]);
    expect((await promoteCandidates(fake))?.promoted).toEqual([]);
    expect((await findPromotable()).map((entry) => entry.id)).toEqual(['mage']);
  });
});

describe('adding terms now', () => {
  it('adds a new term straight away, as the user filed it', async () => {
    expect(await addTermNow(' LanceDB ', 'tool', ['Lance DB', '', 'lancedb'])).toEqual({ added: true, name: 'LanceDB' });
    const [entry] = await db.taxonomyEntries.where('canonicalName').equals('LanceDB').toArray();
    // "lancedb" is the same name as "LanceDB" once case is ignored, so it isn't kept twice.
    expect(entry).toMatchObject({ status: 'active', source: 'user', category: 'tool', aliases: ['Lance DB'], groupIds: [] });
    expect((await listLearnedTerms()).map((term) => [term.name, term.addedByUser])).toEqual([['LanceDB', true]]);
  });

  it('promotes the matching candidate in place, so postings already counted keep pointing at it', async () => {
    await db.taxonomyEntries.add(candidate('lance', 'lancedb', 1));
    await addTermNow('LanceDB', 'tool');
    expect(await db.taxonomyEntries.get('lance')).toMatchObject({ canonicalName: 'LanceDB', status: 'active', occurrenceCount: 1 });
  });

  it('refuses a name or spelling that already belongs to a term', async () => {
    expect(await addTermNow('postgres', 'tool')).toEqual({ added: false, name: 'postgres', existing: 'PostgreSQL' });
    expect(await addTermNow('Supabase', 'tool', ['Postgres'])).toEqual({ added: false, name: 'Postgres', existing: 'PostgreSQL' });
    expect(await db.taxonomyEntries.where('canonicalName').equals('Supabase').count()).toBe(0);
  });

  it('takes the term off the never-learn list', async () => {
    await addTermNow('Data science', 'domain');
    expect(await neverPromote.getValue()).not.toContain('Data science');
  });

  it('can learn a chosen candidate before it reaches the threshold', async () => {
    await db.taxonomyEntries.add(candidate('mage', 'Mage', 1));
    const { fake, promoteTerms } = provider([decision('Mage')]);
    expect((await promoteCandidates(fake, {}, ['mage']))?.promoted).toEqual(['Mage']);
    expect(promoteTerms).toHaveBeenCalledOnce();
    expect((await db.taxonomyEntries.get('mage'))?.status).toBe('active');
  });

  it('lists candidates seen in postings, marking blocked ones', async () => {
    await db.taxonomyEntries.bulkAdd([candidate('a', 'Mage', 2), candidate('b', 'Kedro', 5), candidate('c', 'Data science', 9), candidate('d', 'unseen', 0)]);
    expect(await listCandidates()).toEqual([
      { id: 'c', name: 'Data science', postings: 9, blocked: true },
      { id: 'b', name: 'Kedro', postings: 5, blocked: false },
      { id: 'a', name: 'Mage', postings: 2, blocked: false },
    ]);
  });
});

describe('reviewing the vocabulary', () => {
  async function proposeGroup() {
    await db.taxonomyEntries.add(candidate('mage', 'Mage'));
    await promoteCandidates(provider([decision('Mage', { newGroup: { name: 'Notebook pipelines', members: ['Dagster'] } })]).fake);
    return (await listProposedGroups())[0]!;
  }

  it('accepting a group makes it active', async () => {
    const group = await proposeGroup();
    await acceptGroup(group.id);
    expect((await db.taxonomyGroups.get(group.id))?.status).toBe('active');
  });

  it('rejecting a group removes it and every membership', async () => {
    const group = await proposeGroup();
    await rejectGroup(group.id);
    expect(await db.taxonomyGroups.get(group.id)).toBeUndefined();
    expect((await db.taxonomyEntries.get('curated:dagster'))?.groupIds).not.toContain(group.id);
  });

  it('removing a learned term demotes it, blocks it, and drops groups left with one member', async () => {
    const group = await proposeGroup();
    expect((await listLearnedTerms()).map((term) => term.name)).toEqual(['Mage']);

    await unlearnTerm('mage');

    expect(await db.taxonomyEntries.get('mage')).toMatchObject({ status: 'candidate', groupIds: [], satisfiesIds: [] });
    expect(await neverPromote.getValue()).toContain('Mage');
    expect(await db.taxonomyGroups.get(group.id)).toBeUndefined();
    expect((await db.taxonomyEntries.get('curated:dagster'))?.groupIds).not.toContain(group.id);
    expect(await listLearnedTerms()).toEqual([]);
  });

  it('keeps proposed memberships when the curated seed is re-applied', async () => {
    const group = await proposeGroup();
    await applyCuratedSeed();
    expect((await db.taxonomyEntries.get('curated:dagster'))?.groupIds).toEqual(
      expect.arrayContaining(['curated-group:workflow-orchestration', group.id]),
    );
  });
});
