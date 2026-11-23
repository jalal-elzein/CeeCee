import type { TermCategory } from '@/lib/db';
import { extractJsonObject } from './posting-extraction';

/**
 * The promotion call's contract (design doc, "Growth by automatic
 * promotion" and "Categorize and group at promotion, not per job"): once a
 * candidate term has been seen in enough postings, the model decides how it
 * enters the vocabulary — once per term, not once per posting.
 */

export interface PromotionCandidate {
  /** The candidate as stored; decisions are matched back by this exact string. */
  term: string;
  /** Other spellings seen in postings. */
  spellings: string[];
  /** Short passages from postings that mention it. */
  contexts: string[];
  /** The category the user filed it under, for terms that came from their profile. */
  suggestedCategory: TermCategory | null;
}

export interface PromotionInput {
  candidates: PromotionCandidate[];
  /** Existing substitution groups, so the model can name ones to join. */
  groups: { name: string; category: TermCategory; members: string[] }[];
}

export interface PromotionDecision {
  term: string;
  /** False for generic phrases, company names, benefits: never promoted. */
  isSkill: boolean;
  canonicalName: string;
  category: TermCategory;
  aliases: string[];
  joinGroups: string[];
  satisfies: string[];
  newGroup: { name: string; members: string[] } | null;
}

export const PROMOTION_SYSTEM_PROMPT = `You maintain a skills vocabulary used to match job postings against candidates' profiles. Each candidate term below has appeared in several postings. Decide how each enters the vocabulary.

Return one JSON object: {"decisions": [one decision per candidate]}. Each decision:
{
  "term": the candidate exactly as given,
  "isSkill": false if it isn't a tool, method, credential, knowledge area or working skill at all — a generic phrase, a company or product name the role doesn't require using, a perk. When false, the other fields are ignored.
  "canonicalName": the name people most commonly write for it ("PostgreSQL" for "Postgres DB"). If it is the same thing as a term already in the vocabulary, use that term's exact name.
  "category": one of
     "tool" — named software, platforms, languages, frameworks, equipment;
     "credential" — certifications, licences, security clearances;
     "method" — a prescribed way of working an organization adopts (Agile, CI/CD, A/B testing);
     "domain" — a body of knowledge a person holds (causal inference, recommender systems);
     "interpersonal" — working and communication expectations (stakeholder management).
  "aliases": other ways postings write exactly the same thing — abbreviations and alternate spellings. Never related or broader terms.
  "joinGroups": names of the listed groups whose members are interchangeable with this term: a hiring manager asking for one would accept another after weeks, not months, of ramp-up. Same category only. Usually empty.
  "satisfies": names of existing vocabulary terms that knowing this term fully implies — the product it is part of (SageMaker → AWS) or what it is a superset of (TypeScript → JavaScript). Never for domains. Usually empty.
  "newGroup": null, or {"name": ..., "members": [exact names of existing vocabulary terms]} when this term and existing terms are interchangeable peers that no listed group covers.
}

Be conservative. A wrong group or link inflates every match score; when unsure, leave it out. Return only the JSON object.`;

export function buildPromotionUserMessage(input: PromotionInput): string {
  const groups = input.groups.map((group) => `- ${group.name} (${group.category}): ${group.members.join(', ')}`).join('\n');
  const candidates = input.candidates
    .map((candidate) => {
      const parts = [`- term: "${candidate.term}"`];
      if (candidate.spellings.length > 0) parts.push(`  also written: ${candidate.spellings.map((spelling) => `"${spelling}"`).join(', ')}`);
      if (candidate.suggestedCategory) parts.push(`  the user filed it as: ${candidate.suggestedCategory}`);
      for (const context of candidate.contexts) parts.push(`  seen in: "${context}"`);
      return parts.join('\n');
    })
    .join('\n');
  return `Existing groups:\n${groups || '(none)'}\n\nCandidates:\n${candidates}`;
}

const CATEGORIES: readonly TermCategory[] = ['tool', 'credential', 'method', 'domain', 'interpersonal'];

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter((item): item is string => item !== null) : []);

function normalizeDecision(item: unknown): PromotionDecision | null {
  if (typeof item !== 'object' || item === null) return null;
  const record = item as Record<string, unknown>;
  const term = text(record.term);
  if (!term) return null;
  if (record.isSkill === false) {
    return { term, isSkill: false, canonicalName: term, category: 'tool', aliases: [], joinGroups: [], satisfies: [], newGroup: null };
  }
  const category = CATEGORIES.find((candidate) => candidate === record.category);
  if (!category) return null;

  const group = typeof record.newGroup === 'object' && record.newGroup !== null ? (record.newGroup as Record<string, unknown>) : null;
  const groupName = group ? text(group.name) : null;
  return {
    term,
    isSkill: true,
    canonicalName: text(record.canonicalName) ?? term,
    category,
    aliases: texts(record.aliases),
    joinGroups: texts(record.joinGroups),
    satisfies: texts(record.satisfies),
    newGroup: group && groupName ? { name: groupName, members: texts(group.members) } : null,
  };
}

/** Parses a reply, or returns null when it isn't the expected shape. A bad decision is dropped; its candidate waits for the next attempt. */
export function parsePromotionReply(reply: string): PromotionDecision[] | null {
  const json = extractJsonObject(reply);
  if (!json) return null;
  try {
    const data = JSON.parse(json) as { decisions?: unknown };
    if (!Array.isArray(data.decisions)) return null;
    return data.decisions.map(normalizeDecision).filter((decision): decision is PromotionDecision => decision !== null);
  } catch {
    return null;
  }
}
