import { nanoid } from 'nanoid';
import { db, type TaxonomyEntry, type TermCategory } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';
import { addToNeverPromote, neverPromote } from './promotion';
import { CURRENT_TAXONOMY_VERSION } from './version';

/**
 * The user's controls over the vocabulary (design doc, "Groups are
 * user-editable" and "The user has the last word on the vocabulary"):
 * reviewing groups the LLM proposed, the never-promote list, and editing
 * any term, whatever its source: renaming it, changing its kind and its
 * other spellings, removing and restoring it. Callers re-match and re-score
 * saved jobs afterwards, since each of these changes scores.
 */

export interface ProposedGroupView {
  id: string;
  name: string;
  category: TermCategory;
  members: string[];
}

export interface LearnedTermView {
  id: string;
  name: string;
  category: TermCategory | null;
  aliases: string[];
  groups: string[];
  satisfies: string[];
  promotedAt: number;
  /** Added by the user directly, rather than learned from postings. */
  addedByUser: boolean;
}

export interface CandidateView {
  id: string;
  name: string;
  /** Saved postings that mention it. */
  postings: number;
  /** On the never-learn list, so it won't be learned automatically. */
  blocked: boolean;
}

/** Where a term stands: matched and scored, seen in postings but not learned, or taken out by the user. */
export type TermState = 'active' | 'candidate' | 'removed';

export interface TermView {
  id: string;
  name: string;
  category: TermCategory | null;
  aliases: string[];
  source: TaxonomyEntry['source'];
  state: TermState;
  /** Saved postings that mention it. */
  postings: number;
  groups: string[];
  satisfies: string[];
  edited: boolean;
}

export type AddTermResult = { added: true; name: string } | { added: false; name: string; existing: string };

const cleanNames = (names: readonly string[]) => names.map((name) => name.trim().replace(/\s+/g, ' ')).filter(Boolean);

/**
 * Adds a term to the vocabulary straight away — no threshold, no model call
 * (the user decides the category). If CeeCee has already seen it as a
 * candidate, that candidate is promoted in place, so postings that mention
 * it count immediately. A name or spelling already belonging to a term is
 * refused, naming that term, rather than creating a competing duplicate.
 */
export async function addTermNow(name: string, category: TermCategory, aliases: readonly string[] = []): Promise<AddTermResult> {
  const [canonicalName, ...spellings] = cleanNames([name, ...aliases]);
  if (!canonicalName) throw new Error('Enter a term.');

  const result = await db.transaction('rw', db.taxonomyEntries, async (): Promise<AddTermResult> => {
    const entries = await db.taxonomyEntries.toArray();
    const ownerOf = (key: string, status: TaxonomyEntry['status']) =>
      entries.find((entry) => entry.status === status && [entry.canonicalName, ...entry.aliases].some((other) => termMatchKey(other) === key));

    for (const surface of [canonicalName, ...spellings]) {
      const owner = ownerOf(termMatchKey(surface), 'active');
      if (owner) return { added: false, name: surface, existing: owner.canonicalName };
    }

    const candidate = ownerOf(termMatchKey(canonicalName), 'candidate');
    const keys = new Set([termMatchKey(canonicalName)]);
    const allAliases = [...spellings, ...(candidate ? [candidate.canonicalName, ...candidate.aliases] : [])].filter((alias) => {
      const key = termMatchKey(alias);
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });

    const now = Date.now();
    await db.taxonomyEntries.put({
      ...(candidate ?? { id: nanoid(), occurrenceCount: 0, firstSeenAt: now, versionAdded: CURRENT_TAXONOMY_VERSION }),
      canonicalName,
      aliases: allAliases,
      category,
      source: 'user',
      status: 'active',
      groupIds: [],
      satisfiesIds: [],
      promotedAt: now,
    });
    return { added: true, name: canonicalName };
  });

  // Adding it is an explicit "yes": it shouldn't stay on the never-learn list.
  if (result.added) await removeFromNeverPromote(canonicalName);
  return result;
}

/** What CeeCee has seen in postings but not learned yet, most-seen first. */
export async function listCandidates(limit = 50): Promise<CandidateView[]> {
  const [candidates, blocked] = await Promise.all([db.taxonomyEntries.where('status').equals('candidate').toArray(), neverPromote.getValue()]);
  const blockedKeys = new Set(blocked.map(termMatchKey));
  return candidates
    .filter((entry) => entry.occurrenceCount > 0)
    .sort((a, b) => b.occurrenceCount - a.occurrenceCount || a.canonicalName.localeCompare(b.canonicalName))
    .slice(0, limit)
    .map((entry) => ({
      id: entry.id,
      name: entry.canonicalName,
      postings: entry.occurrenceCount,
      blocked: [entry.canonicalName, ...entry.aliases].some((alias) => blockedKeys.has(termMatchKey(alias))),
    }));
}

const membersOf = (groupId: string) => db.taxonomyEntries.where('groupIds').equals(groupId).toArray();

export async function listProposedGroups(): Promise<ProposedGroupView[]> {
  const groups = await db.taxonomyGroups.where('status').equals('proposed').toArray();
  return Promise.all(
    groups.map(async (group) => ({
      id: group.id,
      name: group.name,
      category: group.category,
      members: (await membersOf(group.id)).map((entry) => entry.canonicalName),
    })),
  );
}

export async function acceptGroup(groupId: string): Promise<void> {
  await db.taxonomyGroups.update(groupId, { status: 'active' });
}

/** Deletes a group and every membership in it. */
export async function rejectGroup(groupId: string): Promise<void> {
  await db.transaction('rw', db.taxonomyGroups, db.taxonomyEntries, async () => {
    await db.taxonomyEntries
      .where('groupIds')
      .equals(groupId)
      .modify((entry: TaxonomyEntry) => {
        entry.groupIds = entry.groupIds.filter((id) => id !== groupId);
      });
    await db.taxonomyGroups.delete(groupId);
  });
}

export async function listLearnedTerms(): Promise<LearnedTermView[]> {
  const [entries, groups] = await Promise.all([db.taxonomyEntries.toArray(), db.taxonomyGroups.toArray()]);
  const names = new Map(entries.map((entry) => [entry.id, entry.canonicalName]));
  const groupNames = new Map(groups.map((group) => [group.id, group.status === 'proposed' ? `${group.name} (proposed)` : group.name]));
  return entries
    .filter((entry) => entry.status === 'active' && (entry.source === 'promoted' || (entry.source === 'user' && entry.promotedAt !== undefined)))
    .sort((a, b) => (b.promotedAt ?? 0) - (a.promotedAt ?? 0))
    .map((entry) => ({
      addedByUser: entry.source === 'user',
      id: entry.id,
      name: entry.canonicalName,
      category: entry.category,
      aliases: entry.aliases,
      groups: entry.groupIds.map((id) => groupNames.get(id)).filter((name): name is string => Boolean(name)),
      satisfies: entry.satisfiesIds.map((id) => names.get(id)).filter((name): name is string => Boolean(name)),
      promotedAt: entry.promotedAt ?? 0,
    }));
}

/** Every term in the vocabulary and every candidate, by name, for the term manager. */
export async function listAllTerms(): Promise<TermView[]> {
  const [entries, groups, blocked] = await Promise.all([db.taxonomyEntries.toArray(), db.taxonomyGroups.toArray(), neverPromote.getValue()]);
  const blockedKeys = new Set(blocked.map(termMatchKey));
  const names = new Map(entries.map((entry) => [entry.id, entry.canonicalName]));
  const groupNames = new Map(groups.map((group) => [group.id, group.status === 'proposed' ? `${group.name} (proposed)` : group.name]));
  return entries
    .map((entry): TermView => ({
      id: entry.id,
      name: entry.canonicalName,
      category: entry.category,
      aliases: entry.aliases,
      source: entry.source,
      state:
        entry.status === 'active'
          ? 'active'
          : [entry.canonicalName, ...entry.aliases].some((name) => blockedKeys.has(termMatchKey(name)))
            ? 'removed'
            : 'candidate',
      postings: entry.occurrenceCount,
      groups: entry.groupIds.map((id) => groupNames.get(id)).filter((name): name is string => Boolean(name)),
      satisfies: entry.satisfiesIds.map((id) => names.get(id)).filter((name): name is string => Boolean(name)),
      edited: entry.userEdited === true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

async function entryOrThrow(entryId: string): Promise<TaxonomyEntry> {
  const entry = await db.taxonomyEntries.get(entryId);
  if (!entry) throw new Error('That term no longer exists.');
  return entry;
}

/** Refuses a name or spelling another term in the vocabulary already has: two terms matching the same text would compete. */
async function assertNamesFree(names: readonly string[], ownerId: string): Promise<void> {
  const active = await db.taxonomyEntries.where('status').equals('active').toArray();
  for (const name of names) {
    const key = termMatchKey(name);
    const owner = active.find((entry) => entry.id !== ownerId && [entry.canonicalName, ...entry.aliases].some((other) => termMatchKey(other) === key));
    if (owner) throw new Error(`“${name}” already belongs to “${owner.canonicalName}”.`);
  }
}

/** Distinct by match key, dropping any that match `exclude`. */
function distinctNames(names: readonly string[], exclude: readonly string[] = []): string[] {
  const seen = new Set(exclude.map(termMatchKey));
  return cleanNames(names).filter((name) => {
    const key = termMatchKey(name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Renames a term. The old name stays as another spelling, so postings and
 * profile entries written the old way still match; the user can delete it.
 * A change of capitals only is just a rename.
 */
export async function renameTerm(entryId: string, newName: string): Promise<void> {
  const [name] = cleanNames([newName]);
  if (!name) throw new Error('Enter a name.');
  const entry = await entryOrThrow(entryId);
  if (name === entry.canonicalName) return;
  await assertNamesFree([name], entryId);
  const aliases = distinctNames([entry.canonicalName, ...entry.aliases], [name]);
  await db.taxonomyEntries.update(entryId, { canonicalName: name, aliases, userEdited: true });
}

/** Replaces a term's other spellings. */
export async function setTermAliases(entryId: string, aliases: readonly string[]): Promise<void> {
  const entry = await entryOrThrow(entryId);
  const cleaned = distinctNames(aliases, [entry.canonicalName]);
  await assertNamesFree(cleaned, entryId);
  await db.taxonomyEntries.update(entryId, { aliases: cleaned, userEdited: true });
}

/**
 * Changes what kind of term it is, which decides whether it's scored at all
 * (working-style terms aren't). Groups are per kind, so it leaves any group
 * of another kind.
 */
export async function setTermCategory(entryId: string, category: TermCategory): Promise<void> {
  const entry = await entryOrThrow(entryId);
  if (entry.category === category) return;
  const groups = await db.taxonomyGroups.bulkGet(entry.groupIds);
  const groupIds = entry.groupIds.filter((_, index) => groups[index]?.category === category);
  await db.taxonomyEntries.update(entryId, { category, groupIds, userEdited: true });
}

/**
 * Takes a term out of the vocabulary, whatever its source: it stops
 * matching (becoming a candidate again, still counted), leaves its groups
 * and links, and goes on the never-learn list so it isn't simply re-learned
 * or re-seeded. A learned or user group left with one member goes too.
 */
export async function removeTerm(entryId: string): Promise<void> {
  const entry = await entryOrThrow(entryId);
  await db.transaction('rw', db.taxonomyEntries, db.taxonomyGroups, async () => {
    for (const groupId of entry.groupIds) {
      const group = await db.taxonomyGroups.get(groupId);
      if (!group || group.source === 'curated') continue;
      const remaining = (await membersOf(groupId)).filter((member) => member.id !== entryId);
      if (remaining.length < 2) {
        for (const member of remaining) await db.taxonomyEntries.update(member.id, { groupIds: member.groupIds.filter((id) => id !== groupId) });
        await db.taxonomyGroups.delete(groupId);
      }
    }
    // Links pointing at it ("SageMaker counts as AWS") would point at nothing scored.
    await db.taxonomyEntries
      .filter((other) => other.satisfiesIds.includes(entryId))
      .modify((other: TaxonomyEntry) => {
        other.satisfiesIds = other.satisfiesIds.filter((id) => id !== entryId);
      });
    await db.taxonomyEntries.update(entryId, { status: 'candidate', groupIds: [], satisfiesIds: [], promotedAt: undefined, userEdited: true });
  });
  await addToNeverPromote([entry.canonicalName]);
}

/** The old name for removing a learned term. */
export const unlearnTerm = removeTerm;

/**
 * Puts a removed term, or a candidate seen in postings, into the
 * vocabulary. A term with no kind yet (one the full read found) needs one.
 */
export async function restoreTerm(entryId: string, category?: TermCategory): Promise<void> {
  const entry = await entryOrThrow(entryId);
  const kind = category ?? entry.category;
  if (!kind) throw new Error(`Choose what kind of term “${entry.canonicalName}” is first.`);
  await assertNamesFree([entry.canonicalName, ...entry.aliases], entryId);
  await db.taxonomyEntries.update(entryId, { status: 'active', category: kind, promotedAt: entry.promotedAt ?? Date.now(), userEdited: true });
  for (const name of [entry.canonicalName, ...entry.aliases]) await removeFromNeverPromote(name);
}

export const getNeverPromote = () => neverPromote.getValue();

export async function removeFromNeverPromote(name: string): Promise<void> {
  const key = termMatchKey(name);
  await neverPromote.setValue((await neverPromote.getValue()).filter((existing) => termMatchKey(existing) !== key));
}

export { addToNeverPromote };
