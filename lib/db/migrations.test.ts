import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { expect, it } from 'vitest';
import { db } from './index';

it('version 3 backfills group and satisfies lists on existing taxonomy entries', async () => {
  // A database as an install would have it before version 3: O*NET entries without the new fields.
  const previous = new Dexie('ceecee');
  previous.version(1).stores({
    jobs: 'id, sourceUrl, company, extractionTimestamp, *resolvedEntryIds',
    jobSources: '++id, urlHash, jobId',
    taxonomyEntries: 'id, canonicalName, category, status',
    scores: '++id, jobId, taxonomyVersion',
    collections: 'id, name',
    collectionItems: '++id, collectionId, jobId',
    applications: '++id, jobId, currentStage',
    applicationEvents: '++id, applicationId, occurredAt',
    applicationQuestions: '++id, applicationId',
    answerLibrary: '++id, normalizedQuestion',
    userProfile: 'id',
  });
  previous.version(2).stores({
    jobs: 'id, sourceUrl, company, extractionTimestamp, *resolvedEntryIds, [company+contentHash]',
    jobSources: '++id, &urlHash, jobId',
  });
  await previous.table('taxonomyEntries').add({ id: 'onet-1', canonicalName: 'Kubernetes', category: 'tool', aliases: [], status: 'active' });
  previous.close();

  const upgraded = await db.taxonomyEntries.get('onet-1');
  expect(upgraded).toMatchObject({ canonicalName: 'Kubernetes', groupIds: [], satisfiesIds: [] });
  expect(await db.taxonomyGroups.count()).toBe(0);
});
