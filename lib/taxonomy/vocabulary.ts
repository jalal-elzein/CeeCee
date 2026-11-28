import { nanoid } from 'nanoid';
import { db, type TaxonomyEntry, type TermCategory } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';
import { addToNeverPromote, neverPromote } from './promotion';
import { CURRENT_TAXONOMY_VERSION } from './version';

/**
 * The user's controls over what the vocabulary learned (design doc,
 * "Groups are user-editable"): reviewing groups the LLM proposed, removing
 * learned terms, and the never-promote list. Callers re-match and re-score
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

/**
 * Takes a learned term back out of the vocabulary: it becomes a candidate
 * again, loses its groups and links, and goes on the never-promote list so
 * it isn't simply re-learned. Groups it alone was linked into are removed.
 */
export async function unlearnTerm(entryId: string): Promise<void> {
  const entry = await db.taxonomyEntries.get(entryId);
  if (!entry) return;
  await db.transaction('rw', db.taxonomyEntries, db.taxonomyGroups, async () => {
    for (const groupId of entry.groupIds) {
      const group = await db.taxonomyGroups.get(groupId);
      if (group?.source !== 'llm') continue;
      const remaining = (await membersOf(groupId)).filter((member) => member.id !== entryId);
      if (remaining.length < 2) {
        for (const member of remaining) await db.taxonomyEntries.update(member.id, { groupIds: member.groupIds.filter((id) => id !== groupId) });
        await db.taxonomyGroups.delete(groupId);
      }
    }
    await db.taxonomyEntries.update(entryId, { status: 'candidate', groupIds: [], satisfiesIds: [], promotedAt: undefined });
  });
  await addToNeverPromote([entry.canonicalName]);
}

export const getNeverPromote = () => neverPromote.getValue();

export async function removeFromNeverPromote(name: string): Promise<void> {
  const key = termMatchKey(name);
  await neverPromote.setValue((await neverPromote.getValue()).filter((existing) => termMatchKey(existing) !== key));
}

export { addToNeverPromote };
