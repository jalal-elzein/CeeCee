import { nanoid } from 'nanoid';
import { db, type Collection } from '@/lib/db';
import { isFilterActive, normalizeFilter, type JobFilter } from './filters';

/**
 * Collections are the user's own lists of jobs (design doc, "Collections are
 * a join table, not a field on the job"). "Saved" is one of them, built in:
 * saving a job is putting it on that list, so like every collection it lives
 * apart from the job record and survives re-extraction, which overwrites
 * jobs freely.
 *
 * A smart collection (design doc, Phase 2) holds a filter instead of jobs:
 * its jobs are whichever match when the list is shown, so new extractions
 * join it on their own and nothing is ever added or removed by hand.
 */
export const SAVED_COLLECTION_ID = 'saved';

const SAVED: Collection = { id: SAVED_COLLECTION_ID, name: 'Saved', sortOrder: 0 };

async function ensureSavedCollection(): Promise<void> {
  if (!(await db.collections.get(SAVED_COLLECTION_ID))) await db.collections.put(SAVED);
}

/** Saved first, then the user's own in the order they were made. */
export async function listCollections(): Promise<Collection[]> {
  await ensureSavedCollection();
  return (await db.collections.toArray()).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

const tidyName = (name: string) => name.trim().replace(/\s+/g, ' ');

async function addCollection(name: string, filterJson: string | null): Promise<Collection> {
  const trimmed = tidyName(name);
  if (!trimmed) throw new Error('Give the collection a name.');
  const existing = await db.collections.toArray();
  if (existing.some((collection) => collection.name.toLowerCase() === trimmed.toLowerCase())) {
    throw new Error(`There's already a collection called “${trimmed}”.`);
  }
  const collection: Collection = {
    id: nanoid(),
    name: trimmed,
    sortOrder: Math.max(0, ...existing.map((item) => item.sortOrder)) + 1,
    filterJson,
  };
  await db.collections.add(collection);
  return collection;
}

export const createCollection = (name: string) => addCollection(name, null);

export const isSmart = (collection: Collection) => typeof collection.filterJson === 'string';

/** The smart collection's filter, or null if it can't be read (it then matches nothing, rather than everything). */
export function smartFilterOf(collection: Collection): JobFilter | null {
  if (!isSmart(collection)) return null;
  try {
    return normalizeFilter(JSON.parse(collection.filterJson!));
  } catch {
    return null;
  }
}

function filterJsonFor(filter: JobFilter): string {
  const normalized = normalizeFilter(filter);
  // With nothing to narrow by, it would just be "All extracted".
  if (!isFilterActive(normalized)) throw new Error('Search or pick a filter first: a smart collection needs something to choose jobs by.');
  return JSON.stringify(normalized);
}

export async function createSmartCollection(name: string, filter: JobFilter): Promise<Collection> {
  return addCollection(name, filterJsonFor(filter));
}

export async function updateSmartFilter(collectionId: string, filter: JobFilter): Promise<void> {
  const collection = await db.collections.get(collectionId);
  if (!collection || !isSmart(collection)) throw new Error('That smart collection no longer exists.');
  await db.collections.update(collectionId, { filterJson: filterJsonFor(filter) });
}

export async function renameCollection(collectionId: string, name: string): Promise<void> {
  const trimmed = tidyName(name);
  if (!trimmed) throw new Error('Give the collection a name.');
  if (collectionId === SAVED_COLLECTION_ID) throw new Error('Saved is built in and keeps its name.');
  const clash = (await db.collections.toArray()).find(
    (collection) => collection.id !== collectionId && collection.name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (clash) throw new Error(`There's already a collection called “${trimmed}”.`);
  await db.collections.update(collectionId, { name: trimmed });
}

/** Deletes the list, not the jobs on it. */
export async function deleteCollection(collectionId: string): Promise<void> {
  if (collectionId === SAVED_COLLECTION_ID) throw new Error('Saved is built in and can’t be deleted.');
  await db.transaction('rw', db.collections, db.collectionItems, async () => {
    await db.collectionItems.where('collectionId').equals(collectionId).delete();
    await db.collections.delete(collectionId);
  });
}

export async function addToCollection(jobId: string, collectionId: string, addedAt = Date.now()): Promise<void> {
  if (collectionId === SAVED_COLLECTION_ID) await ensureSavedCollection();
  const collection = await db.collections.get(collectionId);
  if (collection && isSmart(collection)) throw new Error(`“${collection.name}” is a smart collection: it picks its jobs by its filters.`);
  await db.transaction('rw', db.collectionItems, async () => {
    const already = await db.collectionItems.where('jobId').equals(jobId).filter((item) => item.collectionId === collectionId).count();
    if (already === 0) await db.collectionItems.add({ jobId, collectionId, addedAt });
  });
}

export async function removeFromCollection(jobId: string, collectionId: string): Promise<void> {
  await db.collectionItems.where('jobId').equals(jobId).filter((item) => item.collectionId === collectionId).delete();
}

export async function collectionIdsOf(jobId: string): Promise<string[]> {
  return (await db.collectionItems.where('jobId').equals(jobId).toArray()).map((item) => item.collectionId);
}

export const isSaved = async (jobId: string) => (await collectionIdsOf(jobId)).includes(SAVED_COLLECTION_ID);

export async function setSaved(jobId: string, saved: boolean): Promise<void> {
  if (saved) await addToCollection(jobId, SAVED_COLLECTION_ID);
  else await removeFromCollection(jobId, SAVED_COLLECTION_ID);
}
