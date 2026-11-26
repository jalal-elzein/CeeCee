import { browser } from '#imports';
import { db, type TaxonomyEntry } from '@/lib/db';
import { refreshAllJobs } from '@/lib/jobs/layers';
import { groqModel } from '@/lib/settings';
import { appliedCuratedSeedVersion, ensureCuratedSeed } from '@/lib/taxonomy/curated-seeding';
import { neverPromote } from '@/lib/taxonomy/promotion';

/**
 * Backups (design doc, Phase 2: "DB export"). Everything CeeCee stores lives
 * in this browser only, so a backup file is the user's one copy elsewhere.
 *
 * Deliberately left out:
 * - the Groq API key, so a backup is safe to keep anywhere;
 * - scores, which are derived and rebuilt after a restore;
 * - per-browser conveniences (the jobs page's remembered filters).
 *
 * A restore replaces everything rather than merging: several tables number
 * their rows automatically, so the same ID means different things in two
 * databases, and a merge would cross-link them.
 */

export const BACKUP_FORMAT = 'ceecee-backup';
/** The file's own layout. Bump only if the envelope changes; table contents follow `schemaVersion`. */
export const BACKUP_FORMAT_VERSION = 1;

/** Every table holding user data, in the order they're restored. `scores` is derived and excluded. */
export const BACKED_UP_TABLES = [
  'userProfile',
  'taxonomyGroups',
  'taxonomyEntries',
  'jobs',
  'jobSources',
  'collections',
  'collectionItems',
  'applications',
  'applicationEvents',
  'applicationQuestions',
  'answerLibrary',
] as const;
export type BackedUpTable = (typeof BACKED_UP_TABLES)[number];

export interface CeeCeeBackup {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  /** The database schema version the rows were written under; older ones are upgraded on restore. */
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  tables: Record<BackedUpTable, unknown[]>;
  settings: { groqModel: string; neverPromote: string[] };
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

function appVersion(): string {
  try {
    return browser.runtime.getManifest().version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function exportBackup(now = new Date()): Promise<CeeCeeBackup> {
  await db.open();
  const tables = await db.transaction('r', BACKED_UP_TABLES.map((name) => db.table(name)), async () => {
    const entries = await Promise.all(BACKED_UP_TABLES.map(async (name) => [name, await db.table(name).toArray()] as const));
    return Object.fromEntries(entries) as Record<BackedUpTable, unknown[]>;
  });
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: db.verno,
    appVersion: appVersion(),
    exportedAt: now.toISOString(),
    tables,
    settings: { groqModel: await groqModel.getValue(), neverPromote: await neverPromote.getValue() },
  };
}

export const backupFileName = (date = new Date()) => `ceecee-backup-${date.toISOString().slice(0, 10)}.json`;

export interface BackupSummary {
  exportedAt: string;
  appVersion: string;
  jobs: number;
  saved: number;
  applications: number;
  collections: number;
  learnedTerms: number;
}

/** What a backup holds, for the "you're about to restore…" preview. */
export function summarizeBackup(backup: CeeCeeBackup): BackupSummary {
  const items = backup.tables.collectionItems as { collectionId?: string }[];
  const entries = backup.tables.taxonomyEntries as Partial<TaxonomyEntry>[];
  return {
    exportedAt: backup.exportedAt,
    appVersion: backup.appVersion,
    jobs: backup.tables.jobs.length,
    saved: items.filter((item) => item.collectionId === 'saved').length,
    applications: backup.tables.applications.length,
    // The built-in Saved collection isn't one the user made.
    collections: (backup.tables.collections as { id?: string }[]).filter((collection) => collection.id !== 'saved').length,
    learnedTerms: entries.filter((entry) => entry.status === 'active' && (entry.source === 'promoted' || entry.source === 'user')).length,
  };
}

/**
 * Brings rows written under an older schema up to the current one — the
 * same changes the database's own migrations make (lib/db/index.ts), so a
 * restored backup looks exactly like data that was upgraded in place.
 */
const UPGRADES: Record<number, (tables: Record<BackedUpTable, unknown[]>) => void> = {
  // 2 → 3: substitution groups and satisfies links on taxonomy entries.
  3: (tables) => {
    for (const entry of tables.taxonomyEntries as Partial<TaxonomyEntry>[]) {
      entry.groupIds ??= [];
      entry.satisfiesIds ??= [];
    }
  },
};

const PRIMARY_KEYS: Record<BackedUpTable, 'string' | 'number'> = {
  userProfile: 'string',
  taxonomyGroups: 'string',
  taxonomyEntries: 'string',
  jobs: 'string',
  jobSources: 'number',
  collections: 'string',
  collectionItems: 'number',
  applications: 'number',
  applicationEvents: 'number',
  applicationQuestions: 'number',
  answerLibrary: 'number',
};

/**
 * Reads a backup file, checking everything before anything is written:
 * a file that isn't a CeeCee backup, comes from a newer CeeCee, or has a
 * malformed table is refused with a reason.
 */
export function parseBackup(text: string, currentSchemaVersion = db.verno): CeeCeeBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BackupError("This file isn't valid JSON, so it can't be a CeeCee backup.");
  }
  const backup = data as Partial<CeeCeeBackup> | null;
  if (!backup || typeof backup !== 'object' || backup.format !== BACKUP_FORMAT) {
    throw new BackupError("This file isn't a CeeCee backup.");
  }
  if (typeof backup.formatVersion !== 'number' || backup.formatVersion > BACKUP_FORMAT_VERSION) {
    throw new BackupError('This backup was made by a newer version of CeeCee. Update CeeCee, then try again.');
  }
  if (typeof backup.schemaVersion !== 'number' || backup.schemaVersion < 1) throw new BackupError('This backup is missing its version, so it can’t be read safely.');
  if (backup.schemaVersion > currentSchemaVersion) {
    throw new BackupError('This backup was made by a newer version of CeeCee. Update CeeCee, then try again.');
  }

  const sourceTables = (backup.tables ?? {}) as Partial<Record<BackedUpTable, unknown>>;
  const tables = {} as Record<BackedUpTable, unknown[]>;
  for (const name of BACKED_UP_TABLES) {
    const rows = sourceTables[name] ?? [];
    if (!Array.isArray(rows)) throw new BackupError(`The backup's ${name} data is damaged.`);
    for (const row of rows) {
      const key = (row as { id?: unknown } | null)?.id;
      if (typeof row !== 'object' || row === null || typeof key !== PRIMARY_KEYS[name]) {
        throw new BackupError(`The backup's ${name} data is damaged.`);
      }
    }
    // Copies, so upgrading never mutates the caller's parsed object.
    tables[name] = rows.map((row) => structuredClone(row));
  }

  for (let version = backup.schemaVersion + 1; version <= currentSchemaVersion; version++) UPGRADES[version]?.(tables);

  const settings = (backup.settings ?? {}) as Partial<CeeCeeBackup['settings']>;
  return {
    format: BACKUP_FORMAT,
    formatVersion: backup.formatVersion,
    schemaVersion: currentSchemaVersion,
    appVersion: typeof backup.appVersion === 'string' ? backup.appVersion : 'unknown',
    exportedAt: typeof backup.exportedAt === 'string' ? backup.exportedAt : '',
    tables,
    settings: {
      groqModel: typeof settings.groqModel === 'string' ? settings.groqModel : '',
      neverPromote: Array.isArray(settings.neverPromote) ? settings.neverPromote.filter((name): name is string => typeof name === 'string') : [],
    },
  };
}

/**
 * Replaces everything CeeCee stores with the backup's contents, in one
 * transaction: if any write fails, nothing changes. The API key is left
 * as it is. Afterwards the curated seed is re-applied (the backup may
 * predate the current one) and every job is re-matched and re-scored.
 */
export async function restoreBackup(backup: CeeCeeBackup): Promise<void> {
  const tables = [...BACKED_UP_TABLES.map((name) => db.table(name)), db.scores];
  await db.transaction('rw', tables, async () => {
    for (const table of tables) await table.clear();
    for (const name of BACKED_UP_TABLES) {
      if (backup.tables[name].length > 0) await db.table(name).bulkAdd(backup.tables[name]);
    }
  });

  await groqModel.setValue(backup.settings.groqModel);
  await neverPromote.setValue(backup.settings.neverPromote);
  // Forces the seed to apply again over the restored vocabulary.
  await appliedCuratedSeedVersion.setValue(0);
  await ensureCuratedSeed();
  await refreshAllJobs();
}
