import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db } from '@/lib/db';
import { buildJobRecord } from '@/lib/extraction/pipeline';
import { saveExtractedJob } from '@/lib/jobs/store';
import { saveProfileDetails } from '@/lib/profile';
import { groqApiKey, groqModel } from '@/lib/settings';
import { applyCuratedSeed } from '@/lib/taxonomy/curated-seeding';
import { addToNeverPromote, neverPromote } from '@/lib/taxonomy/promotion';
import { addTermNow } from '@/lib/taxonomy/vocabulary';
import { markApplied, setStage, stageHistory } from '@/lib/tracking/applications';
import { addToCollection, createCollection, setSaved } from '@/lib/tracking/collections';
import { fixturePage } from '@/tests/fixtures/load';
import { backupFileName, BackupError, exportBackup, parseBackup, restoreBackup, summarizeBackup } from './backup';

const blankDetails = { skillsAndTools: [], credentials: [], methods: [], domainKnowledge: [], fieldsOfStudy: [], clearances: [], targetIndustries: [] };

/** A small but complete set of user data: a job, saved, in a collection, applied with history, a learned term, a profile. */
async function seedUserData() {
  await applyCuratedSeed();
  await saveProfileDetails({ ...blankDetails, skillsAndTools: ['Python'], yearsOfExperience: 4 });
  const entries = await db.taxonomyEntries.where('status').equals('active').toArray();
  const { record } = await saveExtractedJob(buildJobRecord({ page: fixturePage('linkedin-view-4469731943'), entries }));
  await setSaved(record.id, true);
  const mlops = await createCollection('MLOps');
  await addToCollection(record.id, mlops.id);
  await markApplied(record.id, 100);
  await setStage(record.id, 'onsite', 200);
  await addTermNow('LanceDB', 'tool');
  await groqModel.setValue('openai/gpt-oss-20b');
  await addToNeverPromote(['real users']);
  return record;
}

const tableCounts = async () => Object.fromEntries(await Promise.all(db.tables.map(async (table) => [table.name, await table.count()])));

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('exportBackup', () => {
  it('captures every table of user data and the settings, but not the API key or scores', async () => {
    await seedUserData();
    await groqApiKey.setValue('gsk_secret');
    await db.scores.add({ jobId: 'x' } as never);

    const backup = await exportBackup(new Date('2026-11-26T10:00:00Z'));

    expect(backup).toMatchObject({ format: 'ceecee-backup', formatVersion: 1, schemaVersion: db.verno, exportedAt: '2026-11-26T10:00:00.000Z' });
    expect(backup.tables.jobs).toHaveLength(1);
    expect(backup.tables.applicationEvents).toHaveLength(2);
    expect(backup.settings).toEqual({ groqModel: 'openai/gpt-oss-20b', neverPromote: expect.arrayContaining(['real users']) });
    expect(JSON.stringify(backup)).not.toContain('gsk_secret');
    expect(backup.tables).not.toHaveProperty('scores');
  });

  it('summarizes what a backup holds', async () => {
    await seedUserData();
    expect(summarizeBackup(await exportBackup())).toMatchObject({ jobs: 1, saved: 1, applications: 1, collections: 1, learnedTerms: 1 });
  });

  it('names files by date', () => {
    expect(backupFileName(new Date('2026-11-26T23:00:00Z'))).toBe('ceecee-backup-2026-11-26.json');
  });
});

describe('restoreBackup', () => {
  it('round-trips: restoring a backup into an emptied browser gives back the same data', async () => {
    const job = await seedUserData();
    const text = JSON.stringify(await exportBackup());
    const before = await tableCounts();

    await Promise.all(db.tables.map((table) => table.clear()));
    fakeBrowser.reset();
    await restoreBackup(parseBackup(text));

    const after = await tableCounts();
    expect(after).toEqual({ ...before, scores: after.scores });
    expect(await db.jobs.get(job.id)).toMatchObject({ title: 'Machine Learning Engineer' });
    expect(await stageHistory(job.id)).toEqual([
      { stage: 'applied', occurredAt: 100 },
      { stage: 'onsite', occurredAt: 200 },
    ]);
    expect(await groqModel.getValue()).toBe('openai/gpt-oss-20b');
    expect(await neverPromote.getValue()).toContain('real users');
    // Scores aren't in backups; they're rebuilt.
    expect(await db.scores.where('jobId').equals(job.id).count()).toBe(1);
  });

  it('replaces what was there rather than merging', async () => {
    await seedUserData();
    const backup = parseBackup(JSON.stringify(await exportBackup()));
    await createCollection('Made after the backup');

    await restoreBackup(backup);

    expect((await db.collections.toArray()).map((collection) => collection.name)).not.toContain('Made after the backup');
  });

  it('leaves the API key as it is', async () => {
    await seedUserData();
    const backup = parseBackup(JSON.stringify(await exportBackup()));
    await groqApiKey.setValue('gsk_current');
    await restoreBackup(backup);
    expect(await groqApiKey.getValue()).toBe('gsk_current');
  });
});

describe('parseBackup', () => {
  const valid = async () => JSON.parse(JSON.stringify(await exportBackup()));

  it('refuses files that are not CeeCee backups', () => {
    expect(() => parseBackup('not json')).toThrow(BackupError);
    expect(() => parseBackup('{"jobs": []}')).toThrow(/isn't a CeeCee backup/);
  });

  it('refuses backups from a newer CeeCee', async () => {
    const backup = await valid();
    expect(() => parseBackup(JSON.stringify({ ...backup, schemaVersion: db.verno + 1 }))).toThrow(/newer version/);
    expect(() => parseBackup(JSON.stringify({ ...backup, formatVersion: 99 }))).toThrow(/newer version/);
  });

  it('refuses damaged tables, naming them', async () => {
    const backup = await valid();
    expect(() => parseBackup(JSON.stringify({ ...backup, tables: { ...backup.tables, jobs: 'oops' } }))).toThrow(/jobs data is damaged/);
    expect(() => parseBackup(JSON.stringify({ ...backup, tables: { ...backup.tables, jobs: [{ title: 'no id' }] } }))).toThrow(/jobs/);
  });

  it('leaves the current data untouched when a file is refused', async () => {
    await seedUserData();
    const before = await tableCounts();
    expect(() => parseBackup('{"format": "ceecee-backup", "formatVersion": 1, "schemaVersion": 1, "tables": {"jobs": [1]}}')).toThrow();
    expect(await tableCounts()).toEqual(before);
  });

  it('upgrades backups written under an older schema', async () => {
    await seedUserData();
    const backup = await valid();
    for (const entry of backup.tables.taxonomyEntries) {
      delete entry.groupIds;
      delete entry.satisfiesIds;
    }

    const parsed = parseBackup(JSON.stringify({ ...backup, schemaVersion: 2 }));

    expect(parsed.schemaVersion).toBe(db.verno);
    expect(parsed.tables.taxonomyEntries.every((entry) => Array.isArray((entry as { groupIds?: unknown }).groupIds))).toBe(true);
  });

  it('treats tables missing from the file as empty', async () => {
    const backup = await valid();
    delete backup.tables.answerLibrary;
    expect(parseBackup(JSON.stringify(backup)).tables.answerLibrary).toEqual([]);
  });
});
