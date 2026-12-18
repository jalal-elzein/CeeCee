import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';
import { LlmError, type LlmProvider, type PostingExtractionInput, type PostingExtractionOutput } from '@/lib/providers';
import { POSTING_PROMPT_VERSION } from '@/lib/providers/posting-extraction';
import { applyCuratedSeed } from '@/lib/taxonomy/curated-seeding';
import { fixturePage } from '@/tests/fixtures/load';
import { extractPosting } from './extract';
import { refreshAllJobs } from './layers';

const CALYPTUS = 'linkedin-view-4471456360';
const SNAP = 'linkedin-view-4469731943';

const reply = (overrides: Partial<PostingExtractionOutput> = {}): PostingExtractionOutput & { model: string } => ({
  model: 'test-model',
  terms: [],
  hardRequirements: [],
  fields: { title: null, company: null, location: null, employmentType: 'Full-time', seniority: null, salary: null },
  ...overrides,
});

function fakeProvider(extract: (input: PostingExtractionInput) => Promise<PostingExtractionOutput & { model: string }>) {
  const extractJobPosting = vi.fn(extract);
  const provider: LlmProvider = {
    name: 'fake',
    extractJobPosting,
    promoteTerms: vi.fn(async () => []),
    writeAnswer: vi.fn(),
  };
  return { provider, extractJobPosting };
}

const candidateNamed = async (name: string) =>
  (await db.taxonomyEntries.where('status').equals('candidate').toArray()).find((entry) => termMatchKey(entry.canonicalName) === termMatchKey(name));

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
  await applyCuratedSeed();
});

describe('extractPosting', () => {
  it('shows the full read the page header, and accepts a salary quoted from it', async () => {
    const VERISK = 'jobright-ai-jobs-info-6b22978093b485be5433f08d';
    const { provider, extractJobPosting } = fakeProvider(async () =>
      reply({ fields: { ...reply().fields, employmentType: null, workArrangement: 'hybrid', seniority: 'Entry', salary: { text: '£40K/yr - £50K/yr', min: 40000, max: 50000, currency: 'GBP' } } }),
    );
    const result = await extractPosting(fixturePage(VERISK), provider);

    expect(extractJobPosting.mock.calls[0]![0].head).toContain('Hybrid\nEntry Level\n£40K/yr - £50K/yr');
    expect(await db.jobs.get(result.record.id)).toMatchObject({
      company: 'Verisk',
      workArrangement: 'hybrid',
      seniority: 'Entry',
      // The structured data's hours win over the full read's.
      employmentType: 'Full-time',
      salaryText: '£40K/yr - £50K/yr',
    });
  });

  it('keeps a contract length only when the posting says it word for word', async () => {
    const answer = (text: string) => reply({ fields: { ...reply().fields, contractLength: { text, months: 6 } } });
    const invented = await extractPosting(fixturePage(CALYPTUS), fakeProvider(async () => answer('6 month contract')).provider);
    expect((await db.jobs.get(invented.record.id))?.contractLength).toBeUndefined();

    // Any phrase from the posting stands in for one stating a length.
    const grounded = await extractPosting(fixturePage(CALYPTUS), fakeProvider(async () => answer('recommendation systems')).provider, { fresh: true });
    expect((await db.jobs.get(grounded.record.id))?.contractLength).toEqual({ text: 'recommendation systems', months: 6 });
  });

  it('re-extracts from scratch when asked, keeping the job and what is tracked about it', async () => {
    const { provider, extractJobPosting } = fakeProvider(async () => reply());
    const first = await extractPosting(fixturePage(CALYPTUS), provider);
    await db.collectionItems.add({ jobId: first.record.id, collectionId: 'saved', addedAt: 1 });

    const cached = await extractPosting(fixturePage(CALYPTUS), provider);
    expect(cached.llm).toEqual({ state: 'cached' });
    expect(extractJobPosting).toHaveBeenCalledTimes(1);

    extractJobPosting.mockImplementation(async () => reply({ fields: { ...reply().fields, employmentType: 'Part-time' } }));
    const fresh = await extractPosting(fixturePage(CALYPTUS), provider, { fresh: true });
    expect(fresh.llm).toEqual({ state: 'done' });
    expect(extractJobPosting).toHaveBeenCalledTimes(2);
    expect(fresh.record.id).toBe(first.record.id);
    expect((await db.jobs.get(first.record.id))?.employmentType).toBe('Part-time');
    expect(await db.jobs.count()).toBe(1);
    expect(await db.collectionItems.where('jobId').equals(first.record.id).count()).toBe(1);
  });

  it('saves the rule-based result when no API key is set', async () => {
    const { provider } = fakeProvider(async () => {
      throw new LlmError('no-key', 'No Groq API key is set.');
    });
    const result = await extractPosting(fixturePage(CALYPTUS), provider);

    expect(result.llm).toEqual({ state: 'no-key' });
    expect(result.outcome).toBe('new');
    const stored = await db.jobs.get(result.record.id);
    expect(stored?.llm).toBeUndefined();
    expect(stored?.extractedTerms.length).toBeGreaterThan(0);
  });

  it('merges and stores the full read, recording unknown terms as candidates', async () => {
    const { provider, extractJobPosting } = fakeProvider(async () =>
      reply({
        terms: ['feature design', 'Kafka'],
        hardRequirements: [{ dimension: 'yoe', minimum: 3, preferred: null, evidence: 'Demonstrable experience building and productionising' }],
      }),
    );
    const result = await extractPosting(fixturePage(CALYPTUS), provider);

    expect(result.llm).toEqual({ state: 'done' });
    // The terms the rule-based pass found are passed on so the model doesn't repeat them.
    expect(extractJobPosting.mock.calls[0]![0].knownTerms).toEqual(expect.arrayContaining(['recommendation systems']));

    const stored = (await db.jobs.get(result.record.id))!;
    expect(stored.llm?.contentHash).toBe(stored.contentHash);
    expect(stored.employmentType).toBe('Full-time');
    expect(stored.hardRequirements).toEqual([expect.objectContaining({ dimension: 'yoe', minimum: 3 })]);
    expect(stored.extractionNotes).toMatchObject({ ungroundedTerms: 1 });

    const candidate = await candidateNamed('feature design');
    expect(candidate).toMatchObject({ status: 'candidate', category: null, occurrenceCount: 1 });
    expect(stored.extractedTerms).toEqual(
      expect.arrayContaining([expect.objectContaining({ surfaceForm: 'feature design', source: 'llm', resolvedEntryId: candidate!.id })]),
    );
  });

  it('reuses the stored read for an unchanged posting, without counting it twice', async () => {
    const { provider, extractJobPosting } = fakeProvider(async () => reply({ terms: ['feature design'] }));
    await extractPosting(fixturePage(CALYPTUS), provider);
    const again = await extractPosting(fixturePage(CALYPTUS), provider);

    expect(again.llm).toEqual({ state: 'cached' });
    expect(extractJobPosting).toHaveBeenCalledTimes(1);
    expect(again.record.extractedTerms.some((term) => term.surfaceForm === 'feature design')).toBe(true);
    expect((await candidateNamed('feature design'))?.occurrenceCount).toBe(1);
  });

  it('reads an unchanged posting again when the prompt has changed since its stored read', async () => {
    const { provider, extractJobPosting } = fakeProvider(async () => reply());
    const { record } = await extractPosting(fixturePage(CALYPTUS), provider);
    // As stored before the prompt asked for visa sponsorship.
    const stored = (await db.jobs.get(record.id))!;
    await db.jobs.update(record.id, { llm: { ...stored.llm!, promptVersion: undefined } });

    const again = await extractPosting(fixturePage(CALYPTUS), provider);

    expect(again.llm).toEqual({ state: 'done' });
    expect(extractJobPosting).toHaveBeenCalledTimes(2);
    expect((await db.jobs.get(record.id))?.llm?.promptVersion).toBe(POSTING_PROMPT_VERSION);
  });

  it('counts a candidate once per posting that mentions it', async () => {
    const { provider } = fakeProvider(async () => reply({ terms: ['production deployment'] }));
    await extractPosting(fixturePage(CALYPTUS), provider);
    await extractPosting(fixturePage(SNAP), provider);
    expect((await candidateNamed('production deployment'))?.occurrenceCount).toBe(2);
  });

  it('shows the rule-based result when the full read fails, and tries again next time', async () => {
    let calls = 0;
    const { provider } = fakeProvider(async () => {
      calls += 1;
      if (calls === 1) throw new LlmError('rate-limit', 'Rate limit reached');
      return reply();
    });

    const failed = await extractPosting(fixturePage(CALYPTUS), provider);
    expect(failed.llm).toEqual({ state: 'failed', kind: 'rate-limit', message: 'Rate limit reached' });
    expect((await db.jobs.get(failed.record.id))?.llm).toBeUndefined();

    expect((await extractPosting(fixturePage(CALYPTUS), provider)).llm).toEqual({ state: 'done' });
  });

  it('discards a read whose posting changed while the model was reading', async () => {
    const { provider } = fakeProvider(async () => {
      const [job] = await db.jobs.toArray();
      await db.jobs.update(job!.id, { contentHash: 'changed-meanwhile' });
      return reply({ terms: ['feature design'] });
    });
    const result = await extractPosting(fixturePage(CALYPTUS), provider);

    expect((await db.jobs.get(result.record.id))?.llm).toBeUndefined();
    expect(await candidateNamed('feature design')).toBeUndefined();
  });
});

describe('promotion during extraction', () => {
  it('learns a term on the posting that takes it to the threshold, and the card reflects it', async () => {
    const promoteTerms = vi.fn(async () => [
      {
        term: 'production deployment',
        isSkill: true,
        canonicalName: 'production deployment',
        category: 'method' as const,
        aliases: [],
        joinGroups: [],
        satisfies: [],
        newGroup: null,
      },
    ]);
    const { provider } = fakeProvider(async () => reply({ terms: ['production deployment'] }));
    provider.promoteTerms = promoteTerms;

    // Three distinct postings mention it: two fixtures and a variant of one at another company.
    await extractPosting(fixturePage(CALYPTUS), provider);
    await extractPosting(fixturePage(SNAP), provider);
    expect(promoteTerms).not.toHaveBeenCalled();
    const calyptus = fixturePage(CALYPTUS);
    const third = await extractPosting(
      {
        ...calyptus,
        url: 'https://example.com/careers/ml',
        pageTitle: 'ML Engineer | Other Co',
        articleTitle: 'ML Engineer | Other Co',
        markdown: calyptus.markdown.replace('This role is being recruited', 'This role, at Other Co, is being recruited'),
      },
      provider,
    );

    expect(third.learned?.promoted).toEqual(['production deployment']);
    // Re-matched after promotion: now found by the rule-based pass.
    expect(third.record.extractedTerms).toEqual(
      expect.arrayContaining([expect.objectContaining({ surfaceForm: 'production deployment', source: 'taxonomy' })]),
    );
  });

  it("doesn't try to promote without an API key", async () => {
    const { provider } = fakeProvider(async () => {
      throw new LlmError('no-key', 'No Groq API key is set.');
    });
    const promoteTerms = vi.fn(async () => []);
    provider.promoteTerms = promoteTerms;
    expect((await extractPosting(fixturePage(CALYPTUS), provider)).learned).toBeNull();
    expect(promoteTerms).not.toHaveBeenCalled();
  });
});

describe('refreshAllJobs', () => {
  it('matches vocabulary learned later into saved jobs, without calling the model', async () => {
    const { provider, extractJobPosting } = fakeProvider(async () => reply({ terms: ['feature design'] }));
    const { record } = await extractPosting(fixturePage(CALYPTUS), provider);

    // As promotion will: the candidate becomes an active, categorized entry.
    const candidate = (await candidateNamed('feature design'))!;
    await db.taxonomyEntries.update(candidate.id, { status: 'active', category: 'method' });
    await refreshAllJobs();

    const refreshed = (await db.jobs.get(record.id))!;
    const terms = refreshed.extractedTerms.filter((term) => term.surfaceForm === 'feature design');
    // Now found by the rule-based pass; the LLM's copy of the same span is dropped.
    expect(terms).toEqual([expect.objectContaining({ source: 'taxonomy', resolvedEntryId: candidate.id })]);
    expect(refreshed.llm).toBeDefined();
    expect(extractJobPosting).toHaveBeenCalledTimes(1);
    expect(await db.scores.where('jobId').equals(record.id).count()).toBe(1);
  });
});
