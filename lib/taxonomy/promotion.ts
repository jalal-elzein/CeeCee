import { storage } from '#imports';
import { nanoid } from 'nanoid';
import { db, type TaxonomyEntry, type TaxonomyGroup, type TermCategory } from '@/lib/db';
import { termMatchKey } from '@/lib/extraction/term-matching';
import type { LlmCallOptions, LlmProvider, PromotionCandidate, PromotionDecision } from '@/lib/providers';
import { repointJobs } from './repoint';
import { CURRENT_TAXONOMY_VERSION } from './version';

/**
 * Growth by automatic promotion (design doc, "Growth by automatic
 * promotion"): a candidate seen in this many saved postings is promoted,
 * with the LLM deciding its category, canonical name, aliases, groups and
 * links once — never per posting.
 */
export const PROMOTION_THRESHOLD = 3;

/** Bounds one promotion call; anything past this waits for the next extraction. */
export const MAX_PROMOTIONS_PER_RUN = 8;

/**
 * Terms never promoted, compared by name. Starts with the broad domains the
 * curated seed deliberately omits (see lib/taxonomy/curated/practice.ts);
 * terms the LLM judges not to be skills are added, and the user can edit it.
 */
export const DEFAULT_NEVER_PROMOTE = ['Artificial intelligence', 'Data science', 'Data analysis', 'Statistics', 'Software engineering'];
export const neverPromote = storage.defineItem<string[]>('local:neverPromote', { fallback: DEFAULT_NEVER_PROMOTE });

/** Groups that link a term to another are restricted to categories where substitution means something. */
const GROUPABLE: ReadonlySet<TermCategory> = new Set(['tool', 'credential', 'method']);

const CONTEXTS_PER_TERM = 2;
const CONTEXT_RADIUS = 120;

export interface PromotionSummary {
  /** Candidates that became vocabulary terms. */
  promoted: string[];
  /** Candidates folded into an existing term as aliases. */
  merged: { term: string; into: string }[];
  /** Candidates judged not to be skills, now on the never-promote list. */
  rejected: string[];
  /** New substitution groups awaiting the user's review. */
  proposedGroups: string[];
}

export const changedTaxonomy = (summary: PromotionSummary | null) => Boolean(summary && (summary.promoted.length > 0 || summary.merged.length > 0));

const namesOf = (entry: TaxonomyEntry) => [entry.canonicalName, ...entry.aliases];

async function blockedKeys(): Promise<Set<string>> {
  return new Set((await neverPromote.getValue()).map(termMatchKey));
}

/** Candidates due for promotion, most-seen first. */
export async function findPromotable(): Promise<TaxonomyEntry[]> {
  const blocked = await blockedKeys();
  const candidates = await db.taxonomyEntries.where('status').equals('candidate').toArray();
  return candidates
    .filter((entry) => entry.occurrenceCount >= PROMOTION_THRESHOLD && !namesOf(entry).some((name) => blocked.has(termMatchKey(name))))
    .sort((a, b) => b.occurrenceCount - a.occurrenceCount)
    .slice(0, MAX_PROMOTIONS_PER_RUN);
}

/** Passages and spellings from saved postings that mention the candidate, so the model sees how it's used. */
async function describeCandidate(candidate: TaxonomyEntry): Promise<PromotionCandidate> {
  const jobs = await db.jobs.where('resolvedEntryIds').equals(candidate.id).toArray();
  const spellings = new Set<string>();
  const contexts: string[] = [];
  for (const job of jobs) {
    for (const term of job.extractedTerms) {
      if (term.resolvedEntryId !== candidate.id) continue;
      if (term.surfaceForm !== candidate.canonicalName) spellings.add(term.surfaceForm);
      // A term the user added to the job isn't in its text, so has no context to quote.
      if (term.charOffset >= 0 && contexts.length < CONTEXTS_PER_TERM && !contexts.some((context) => context.includes(term.surfaceForm))) {
        const start = Math.max(0, term.charOffset - CONTEXT_RADIUS);
        const end = term.charOffset + term.surfaceForm.length + CONTEXT_RADIUS;
        contexts.push(job.rawDescription.slice(start, end).replace(/\s+/g, ' ').trim());
      }
    }
  }
  return { term: candidate.canonicalName, spellings: [...spellings], contexts, suggestedCategory: candidate.category };
}

/**
 * Promotes every candidate that's due, in one model call — or, when the user
 * asks for specific ones ("Learn now"), those, whatever their count. Returns
 * null when there was nothing to promote. The caller re-matches saved jobs
 * afterwards, since newly active terms change what the rule-based pass finds.
 */
export async function promoteCandidates(
  provider: LlmProvider,
  options: LlmCallOptions = {},
  only?: readonly string[],
): Promise<PromotionSummary | null> {
  const due = only
    ? (await db.taxonomyEntries.bulkGet([...only])).filter((entry): entry is TaxonomyEntry => entry?.status === 'candidate')
    : await findPromotable();
  if (due.length === 0) return null;

  const [candidates, groups, entries] = await Promise.all([
    Promise.all(due.map(describeCandidate)),
    db.taxonomyGroups.where('status').equals('active').toArray(),
    db.taxonomyEntries.where('status').equals('active').toArray(),
  ]);
  const groupContext = groups.map((group) => ({
    name: group.name,
    category: group.category,
    members: entries.filter((entry) => entry.groupIds.includes(group.id)).map((entry) => entry.canonicalName),
  }));

  const decisions = await provider.promoteTerms({ candidates, groups: groupContext }, options);
  const summary = await applyPromotionDecisions(due, decisions);
  if (summary.rejected.length > 0) await addToNeverPromote(summary.rejected);
  return summary;
}

export async function addToNeverPromote(names: string[]): Promise<void> {
  const current = await neverPromote.getValue();
  const keys = new Set(current.map(termMatchKey));
  await neverPromote.setValue([...current, ...names.filter((name) => !keys.has(termMatchKey(name)))]);
}

/**
 * Applies the model's decisions, enforcing what the curated seed's tests
 * enforce: groups hold one category and never domains or interpersonal
 * terms; satisfies links never involve domains, never point at the entry
 * itself or at a member of its own group; every name resolves to a real
 * entry. Anything that fails a check is left out rather than guessed at.
 */
export async function applyPromotionDecisions(candidates: readonly TaxonomyEntry[], decisions: readonly PromotionDecision[]): Promise<PromotionSummary> {
  const summary: PromotionSummary = { promoted: [], merged: [], rejected: [], proposedGroups: [] };
  const now = Date.now();

  await db.transaction('rw', db.taxonomyEntries, db.taxonomyGroups, db.jobs, async () => {
    const active = await db.taxonomyEntries.where('status').equals('active').toArray();
    const activeByKey = new Map<string, TaxonomyEntry>();
    const index = (entry: TaxonomyEntry) => {
      for (const name of namesOf(entry)) if (!activeByKey.has(termMatchKey(name))) activeByKey.set(termMatchKey(name), entry);
    };
    active.forEach(index);
    const groupsByName = new Map((await db.taxonomyGroups.where('status').equals('active').toArray()).map((group) => [group.name.toLowerCase(), group]));
    const remap = new Map<string, string>();

    for (const candidate of candidates) {
      const decision = decisions.find((item) => item.term === candidate.canonicalName);
      if (!decision) continue; // No usable decision: it stays a candidate and is retried later.

      if (!decision.isSkill) {
        summary.rejected.push(candidate.canonicalName);
        continue;
      }

      // Another name for a term the vocabulary already has: fold it in.
      const existing = activeByKey.get(termMatchKey(decision.canonicalName));
      if (existing && existing.id !== candidate.id) {
        const known = new Set(namesOf(existing).map(termMatchKey));
        const added = [...namesOf(candidate), ...decision.aliases].filter((name) => {
          const key = termMatchKey(name);
          const owner = activeByKey.get(key);
          if (known.has(key) || (owner && owner.id !== existing.id)) return false;
          known.add(key);
          return true;
        });
        existing.aliases = [...existing.aliases, ...added];
        await db.taxonomyEntries.put(existing);
        await db.taxonomyEntries.delete(candidate.id);
        remap.set(candidate.id, existing.id);
        index(existing);
        summary.merged.push({ term: candidate.canonicalName, into: existing.canonicalName });
        continue;
      }

      const { category } = decision;
      const canonicalName = decision.canonicalName;
      const ownKeys = new Set([termMatchKey(canonicalName)]);
      const aliases = [...namesOf(candidate), ...decision.aliases].filter((name) => {
        const key = termMatchKey(name);
        if (ownKeys.has(key) || activeByKey.has(key)) return false;
        ownKeys.add(key);
        return true;
      });

      const groupIds = GROUPABLE.has(category)
        ? [...new Set(decision.joinGroups.map((name) => groupsByName.get(name.toLowerCase())).filter((group) => group?.category === category).map((group) => group!.id))]
        : [];
      const groupMemberIds = new Set(active.filter((entry) => entry.groupIds.some((groupId) => groupIds.includes(groupId))).map((entry) => entry.id));
      const satisfiesIds =
        category === 'domain'
          ? []
          : [
              ...new Set(
                decision.satisfies
                  .map((name) => activeByKey.get(termMatchKey(name)))
                  .filter((target): target is TaxonomyEntry => Boolean(target) && target!.id !== candidate.id && target!.category !== 'domain' && !groupMemberIds.has(target!.id))
                  .map((target) => target.id),
              ),
            ];

      const promoted: TaxonomyEntry = {
        ...candidate,
        canonicalName,
        aliases,
        category,
        status: 'active',
        source: 'promoted',
        promotedAt: now,
        groupIds,
        satisfiesIds,
        caseSensitive: undefined,
      };

      // A new group is only proposed: it scores nothing until the user accepts it.
      if (decision.newGroup && GROUPABLE.has(category)) {
        const members = decision.newGroup.members
          .map((name) => activeByKey.get(termMatchKey(name)))
          .filter(
            (member): member is TaxonomyEntry =>
              Boolean(member) && member!.id !== candidate.id && member!.category === category && !satisfiesIds.includes(member!.id) && !member!.satisfiesIds.includes(candidate.id),
          );
        const unique = [...new Map(members.map((member) => [member.id, member])).values()];
        if (unique.length > 0) {
          const group: TaxonomyGroup = {
            id: `group:${nanoid()}`,
            name: decision.newGroup.name,
            category,
            source: 'llm',
            status: 'proposed',
            versionAdded: CURRENT_TAXONOMY_VERSION,
          };
          await db.taxonomyGroups.add(group);
          promoted.groupIds = [...promoted.groupIds, group.id];
          for (const member of unique) {
            member.groupIds = [...member.groupIds, group.id];
            await db.taxonomyEntries.put(member);
          }
          summary.proposedGroups.push(group.name);
        }
      }

      await db.taxonomyEntries.put(promoted);
      index(promoted);
      summary.promoted.push(canonicalName);
    }

    await repointJobs(remap);
  });

  return summary;
}
