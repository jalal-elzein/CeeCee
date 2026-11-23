import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db } from '@/lib/db';
import { buildJobRecord } from '@/lib/extraction/pipeline';
import { saveExtractedJob } from '@/lib/jobs/store';
import { saveProfileDetails } from '@/lib/profile';
import { applyCuratedSeed } from '@/lib/taxonomy/curated-seeding';
import { fixturePage } from '@/tests/fixtures/load';
import { getScore, rescoreAllJobs, scoreAndStoreJob } from './store';

const blankDetails = {
  skillsAndTools: [],
  credentials: [],
  methods: [],
  domainKnowledge: [],
  fieldsOfStudy: [],
  clearances: [],
  targetIndustries: [],
};

async function saveFixture(name: string) {
  const entries = await db.taxonomyEntries.where('status').equals('active').toArray();
  return (await saveExtractedJob(buildJobRecord({ page: fixturePage(name), entries }))).record;
}

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
  await applyCuratedSeed();
});

describe('scoring saved jobs', () => {
  it('scores a real posting against the profile', async () => {
    await saveProfileDetails({ ...blankDetails, domainKnowledge: ['Recommender systems', 'Machine learning', 'Personalisation'] });
    const job = await saveFixture('linkedin-view-4471456360');

    const score = await scoreAndStoreJob(job);

    expect(score.requiredScore).toBeGreaterThan(0.5);
    expect(score.requirements).toEqual(
      expect.arrayContaining([expect.objectContaining({ named: ['Recommender systems'], match: 'exact', section: 'required' })]),
    );
    expect(await getScore(job.id)).toMatchObject({ jobId: job.id, requiredScore: score.requiredScore });
  });

  it('keeps one score per job and re-scores everything after a profile change', async () => {
    const snap = await saveFixture('linkedin-view-4469731943');
    const calyptus = await saveFixture('linkedin-view-4471456360');

    expect(await rescoreAllJobs()).toBe(2);
    expect((await getScore(snap.id))?.unavailable).toBe('empty-profile');

    await saveProfileDetails({ ...blankDetails, domainKnowledge: ['Machine learning'] });
    await rescoreAllJobs();

    expect(await db.scores.count()).toBe(2);
    expect((await getScore(snap.id))?.requiredScore).toBeGreaterThan(0);
    expect((await getScore(calyptus.id))?.requiredScore).toBeGreaterThan(0);
  });
});
