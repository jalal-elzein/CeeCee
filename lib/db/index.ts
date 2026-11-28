import Dexie, { type EntityTable } from 'dexie';
import type {
  AnswerLibraryEntry,
  Application,
  ApplicationEvent,
  ApplicationQuestion,
  Collection,
  CollectionItem,
  JobRecord,
  JobSource,
  Score,
  TaxonomyEntry,
  TaxonomyGroup,
  UserProfile,
} from './schema';

// Dexie migrations are append-only (design doc, "Decision — Dexie migrations
// are append-only"): a shipped `version(N).stores({...})` block is never
// edited, only added to. `scores` is the one table that can be freely
// truncated and rebuilt on a taxonomy version bump — everything else here is
// irreplaceable and needs a real migration if its shape ever changes.
class CeeCeeDatabase extends Dexie {
  jobs!: EntityTable<JobRecord, 'id'>;
  jobSources!: EntityTable<JobSource, 'id'>;
  taxonomyEntries!: EntityTable<TaxonomyEntry, 'id'>;
  taxonomyGroups!: EntityTable<TaxonomyGroup, 'id'>;
  scores!: EntityTable<Score, 'id'>;
  collections!: EntityTable<Collection, 'id'>;
  collectionItems!: EntityTable<CollectionItem, 'id'>;
  applications!: EntityTable<Application, 'id'>;
  applicationEvents!: EntityTable<ApplicationEvent, 'id'>;
  applicationQuestions!: EntityTable<ApplicationQuestion, 'id'>;
  answerLibrary!: EntityTable<AnswerLibraryEntry, 'id'>;
  userProfile!: EntityTable<UserProfile, 'id'>;

  constructor() {
    super('ceecee');

    this.version(1).stores({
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

    // Saving extractions: the compound index finds the same posting reached
    // from a new URL (same company + description hash), and a URL can only
    // ever be one job's source. No upgrade function: nothing wrote to either
    // table before this version.
    this.version(2).stores({
      jobs: 'id, sourceUrl, company, extractionTimestamp, *resolvedEntryIds, [company+contentHash]',
      jobSources: '++id, &urlHash, jobId',
    });

    // Substitution groups and "satisfies" links (design doc, "Substitution
    // groups"). Entries written before this version were O*NET seeds and
    // profile candidates, which belong to no group and satisfy nothing.
    this.version(3)
      .stores({
        taxonomyEntries: 'id, canonicalName, category, status, *groupIds',
        taxonomyGroups: 'id, name, status',
      })
      .upgrade((tx) =>
        tx
          .table('taxonomyEntries')
          .toCollection()
          .modify((entry: TaxonomyEntry) => {
            entry.groupIds ??= [];
            entry.satisfiesIds ??= [];
          }),
      );
  }
}

export const db = new CeeCeeDatabase();
export * from './schema';
