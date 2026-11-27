import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { db, type Application, type JobRecord } from '@/lib/db';
import { getApplication, markApplied, setStage, stageHistory } from './applications';
import { BOARD_COLUMNS, groupByColumn, moveLosesHistory, moveToColumn, timeInColumn } from './board';
import { listJobs } from './list';

const job = (id: string, firstSeenAt = 1) =>
  db.jobs.add({ id, title: id, firstSeenAt, extractedTerms: [], resolvedEntryIds: [] } as Partial<JobRecord> as JobRecord);

const at = (stage: Application['currentStage'] | null) => ({ application: stage ? ({ currentStage: stage } as Application) : null });

const DAY = 86_400_000;

beforeEach(async () => {
  fakeBrowser.reset();
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe('groupByColumn', () => {
  it('gives every column, in stage order, keeping each column’s rows in the order given', () => {
    const rows = [
      { id: 'b', ...at('onsite') },
      { id: 'a', ...at(null) },
      { id: 'c', ...at('onsite') },
      { id: 'd', ...at('rejected') },
    ];
    const grouped = groupByColumn(rows);
    expect([...grouped.keys()]).toEqual([...BOARD_COLUMNS]);
    expect(grouped.get('not-applied')!.map((row) => row.id)).toEqual(['a']);
    expect(grouped.get('onsite')!.map((row) => row.id)).toEqual(['b', 'c']);
    expect(grouped.get('offer')).toEqual([]);
  });

  it('works on the rows listJobs returns', async () => {
    await job('a');
    await job('b');
    await setStage('b', 'phone_screen');
    const grouped = groupByColumn((await listJobs({ view: 'all' })).rows);
    expect(grouped.get('not-applied')!.map((row) => row.job.id)).toEqual(['a']);
    expect(grouped.get('phone_screen')!.map((row) => row.job.id)).toEqual(['b']);
  });
});

describe('moveToColumn', () => {
  it('logs each move in the stage history, like the stage dropdown', async () => {
    await job('a');
    expect(await moveToColumn('a', 'applied', 100)).toBe(true);
    expect(await moveToColumn('a', 'onsite', 200)).toBe(true);
    expect(await stageHistory('a')).toEqual([
      { stage: 'applied', occurredAt: 100 },
      { stage: 'onsite', occurredAt: 200 },
    ]);
  });

  it('does nothing when dropped where it already is', async () => {
    await job('a');
    expect(await moveToColumn('a', 'not-applied')).toBe(false);
    await markApplied('a', 100);
    expect(await moveToColumn('a', 'applied', 200)).toBe(false);
    expect(await stageHistory('a')).toHaveLength(1);
  });

  it('removes the application when moved back to Not applied', async () => {
    await job('a');
    await setStage('a', 'onsite');
    await moveToColumn('a', 'not-applied');
    expect(await getApplication('a')).toBeUndefined();
    expect(await db.applicationEvents.count()).toBe(0);
  });
});

describe('moveLosesHistory', () => {
  it('asks only when moving to Not applied would delete more than "applied"', () => {
    expect(moveLosesHistory(at('onsite'), 'not-applied')).toBe(true);
    expect(moveLosesHistory(at('applied'), 'not-applied')).toBe(false);
    expect(moveLosesHistory(at(null), 'not-applied')).toBe(false);
    expect(moveLosesHistory(at('onsite'), 'offer')).toBe(false);
  });
});

describe('timeInColumn', () => {
  const NOW = 10 * DAY;
  it('counts from the last stage change, or from first seen before applying', () => {
    expect(timeInColumn({ ...at('onsite'), lastActivityAt: NOW - 3 * DAY }, NOW)).toBe('Moved here 3 days ago');
    expect(timeInColumn({ ...at('onsite'), lastActivityAt: NOW - DAY - 5 }, NOW)).toBe('Moved here 1 day ago');
    expect(timeInColumn({ ...at(null), lastActivityAt: NOW - 1000 }, NOW)).toBe('First seen today');
  });

  it('uses the latest move, which listJobs reports as lastActivityAt', async () => {
    await job('a', 0);
    await setStage('a', 'applied', 1 * DAY);
    await setStage('a', 'onsite', 4 * DAY);
    const [row] = (await listJobs({ view: 'all' })).rows;
    expect(timeInColumn(row!, 6 * DAY)).toBe('Moved here 2 days ago');
  });
});
