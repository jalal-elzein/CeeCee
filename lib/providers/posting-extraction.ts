import { z } from 'zod';
import {
  EDUCATION_LEVELS,
  type EducationLevel,
  type HardRequirement,
  type ClearanceEligibility,
  type ContractLength,
  type HardRequirementDimension,
  type Ir35Status,
  type LlmFields,
  type VisaSponsorship,
  type WorkArrangement,
} from '@/lib/db';
import { canonicalClearance } from '@/lib/scoring/clearance';

/**
 * The LLM pass's contract, independent of provider: what's sent, the
 * prompt, and how a reply is validated (design doc, "Extraction pipeline"
 * steps 3–4). The model's only jobs are finding terms the taxonomy doesn't
 * know, reading hard requirements, and filling fields no rule can — never
 * normalizing or categorizing.
 */

export interface PostingExtractionInput {
  pageTitle: string;
  /** Text above the posting: where boards put title, location and dates. */
  head: string;
  description: string;
  /** Terms the rule-based pass already found, so the model doesn't spend tokens repeating them. */
  knownTerms: string[];
}

/** A validated reply. Grounding against the posting happens later, at merge time. */
export interface PostingExtractionOutput {
  terms: string[];
  hardRequirements: HardRequirement[];
  fields: LlmFields;
}

// Keeps a request inside Groq's free-tier tokens-per-minute budget with room
// for the reply. Postings longer than this are rare; the tail is usually
// boilerplate.
const MAX_DESCRIPTION_CHARS = 12_000;
const MAX_HEAD_CHARS = 1_500;
const MAX_KNOWN_TERMS = 150;

export const POSTING_SYSTEM_PROMPT = `You read job postings and return one JSON object. Your job is narrow.

1. "terms": skill-like terms the posting asks for that are NOT in the "Already found" list — tools, software, programming languages, frameworks, platforms, methods, certifications and knowledge areas.
   - Copy each exactly as it appears in the posting, character for character. Never normalize, expand, abbreviate, translate or invent.
   - Skip soft skills, perks and benefits, and the employer's own product names unless the role requires using them.

2. "hardRequirements": overall years of experience, education level, certifications and security clearances. One object per requirement:
   {"dimension": "yoe" | "education" | "certification" | "clearance", "minimum": ..., "preferred": ..., "evidence": "..."}
   - yoe: numbers. "3-5 years" → minimum 3, preferred 5. "5+ years" → minimum 5, preferred null.
   - education: one of "high_school", "associate", "bachelor", "master", "doctorate".
   - certification and clearance: arrays of names.
   - clearance is only for a security clearance the candidate must already HOLD (minimum) or would ideally hold (preferred), named by level: "BPSS", "CTC", "SC", "eSC", "DV", "eDV", "NPPV3", "Public Trust", "Confidential", "Secret", "Top Secret", "TS/SCI". If the posting only asks that candidates be eligible for, able to obtain or willing to undergo a clearance, that is NOT a clearance requirement: put it in fields.clearanceEligibility instead.
   - Use null for a side the posting doesn't state. Something only preferred or "nice to have" has minimum null.
   - Only overall experience is yoe; skip per-skill years like "3 years of Python".
   - "evidence" is the sentence or phrase stating the requirement, copied exactly from the posting.

3. "fields": {"title", "company", "location", "employmentType", "contractType", "seniority", "workArrangement", "salary", "visaSponsorship", "industry", "companySummary", "ir35", "contractLength", "clearanceEligibility"}, each null when the posting doesn't say.
   - employmentType: hours only, "Full-time" or "Part-time".
   - contractType: "Permanent", "Contract", "Temporary", "Internship" or "Freelance".
   - industry: the employer's industry in one to three words, e.g. "Fintech", "Healthcare", "E-commerce", "Cybersecurity".
   - seniority: e.g. "Entry", "Mid", "Senior", "Lead", "Principal".
   - workArrangement: "remote", "hybrid" or "on-site".
   - salary: {"text": exact quote from the posting, "min": number or null, "max": number or null, "currency": ISO code or null}.
   - visaSponsorship: null unless the posting mentions work visas or sponsorship; otherwise {"status": "offered" or "not-offered", "evidence": the exact sentence or phrase from the posting}.
   - companySummary: one plain sentence of at most 25 words on what the employer does, based only on the posting. Null if the posting doesn't describe the employer.
   - ir35: null unless the posting states the role's UK IR35 status; otherwise {"status": "inside" or "outside", "evidence": the exact phrase from the posting}.
   - clearanceEligibility: null unless the posting asks that candidates be eligible for, able to obtain or willing to undergo a security clearance; otherwise {"level": the clearance named, as above, or null, "evidence": the exact sentence or phrase from the posting}.
   - contractLength: null unless the posting says how long a contract or temporary role lasts; otherwise {"text": the exact phrase from the posting, "months": the length in months as a number (the shortest end of a range; weeks divided by 4.3) or null}.

Return only the JSON object, shaped {"terms": [...], "hardRequirements": [...], "fields": {...}}. No markdown, no commentary.`;

/**
 * Bump whenever the prompt asks for something new: stored reads from an
 * older version miss the cache, so saved postings pick up the new fields
 * the next time they're extracted. 2 added work arrangement and visa
 * sponsorship; 3 split contract type from full/part-time and added the
 * employer's industry and a one-sentence summary; 4 added IR35 status and
 * contract length; 5 separated a clearance the candidate must hold from
 * eligibility for one, and named clearances by level.
 */
export const POSTING_PROMPT_VERSION = 5;

export function buildPostingUserMessage(input: PostingExtractionInput): string {
  const known = input.knownTerms.slice(0, MAX_KNOWN_TERMS);
  return [
    `Page title: ${input.pageTitle}`,
    `Text above the posting:\n${input.head.slice(0, MAX_HEAD_CHARS)}`,
    `Posting:\n${input.description.slice(0, MAX_DESCRIPTION_CHARS)}`,
    `Already found (don't repeat): ${known.length > 0 ? known.join(', ') : 'none'}`,
  ].join('\n\n');
}

/**
 * Returns the first complete top-level JSON object in the text. A greedy
 * first-brace-to-last-brace match breaks when a model emits prose around
 * the JSON.
 */
export function extractJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '"') inString = !inString;
    if (inString) continue;
    if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

// The overall shape is strict — a reply missing it is malformed and worth a
// retry. Individual items are lenient: a bad item is dropped, not fatal.
const replyShape = z.object({
  terms: z.array(z.unknown()),
  hardRequirements: z.array(z.unknown()),
  fields: z.record(z.string(), z.unknown()),
});

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

const number = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value.replace(/[,\s]/g, ''));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/** Accepts the ladder's own values and the common ways models and postings write them. */
export function normalizeEducation(value: unknown): EducationLevel | null {
  const raw = text(value)?.toLowerCase();
  if (!raw) return null;
  if ((EDUCATION_LEVELS as readonly string[]).includes(raw)) return raw as EducationLevel;
  if (/ph\.?d|doctor/.test(raw)) return 'doctorate';
  if (/master|\bmsc\b|\bm\.s\b|\bms\b|\bmba\b|\bmeng\b|\bma\b/.test(raw)) return 'master';
  if (/bachelor|\bbsc\b|\bb\.s\b|\bbs\b|\bba\b|\bbeng\b|undergraduate/.test(raw)) return 'bachelor';
  if (/associate/.test(raw)) return 'associate';
  if (/high school|secondary|\bged\b|a-?levels?/.test(raw)) return 'high_school';
  return null;
}

const names = (value: unknown): string[] | null => {
  const list = (Array.isArray(value) ? value : [value]).map(text).filter((name): name is string => name !== null);
  return list.length > 0 ? list : null;
};

const DIMENSIONS: readonly HardRequirementDimension[] = ['yoe', 'education', 'certification', 'clearance'];

/** Clearance names by level ("Security Check (SC)" → "SC"), each once. */
function clearanceNames(value: unknown): string[] | null {
  const list = names(value);
  return list ? [...new Set(list.map(canonicalClearance))] : null;
}

function normalizeRequirement(item: unknown): HardRequirement | null {
  if (typeof item !== 'object' || item === null) return null;
  const record = item as Record<string, unknown>;
  const dimension = DIMENSIONS.find((candidate) => candidate === record.dimension);
  const evidence = text(record.evidence);
  if (!dimension || !evidence) return null;

  const read = dimension === 'yoe' ? number : dimension === 'education' ? normalizeEducation : dimension === 'clearance' ? clearanceNames : names;
  const minimum = read(record.minimum);
  const preferred = read(record.preferred);
  if (minimum === null && preferred === null) return null;
  return { dimension, minimum, preferred, evidence };
}

export function normalizeWorkArrangement(value: unknown): WorkArrangement | null {
  const raw = text(value)?.toLowerCase();
  if (!raw) return null;
  if (/hybrid/.test(raw)) return 'hybrid';
  if (/remote|work from home|wfh/.test(raw)) return 'remote';
  if (/on-?\s?site|in[- ]office|office-based|in person/.test(raw)) return 'on-site';
  return null;
}

function normalizeVisa(value: unknown): VisaSponsorship | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const evidence = text(record.evidence);
  const raw = record.status;
  const status =
    raw === true || (typeof raw === 'string' && /^(offered|yes|available|sponsored)$/i.test(raw.trim()))
      ? 'offered'
      : raw === false || (typeof raw === 'string' && /^(not-offered|not offered|no|unavailable|none)$/i.test(raw.trim()))
        ? 'not-offered'
        : null;
  return status && evidence ? { status, evidence } : null;
}

function normalizeClearanceEligibility(value: unknown): ClearanceEligibility | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const evidence = text(record.evidence);
  const level = text(record.level);
  return evidence ? { level: level ? canonicalClearance(level) : null, evidence } : null;
}

function normalizeIr35(value: unknown): Ir35Status | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const raw = text(record.status)?.toLowerCase();
  const status = raw === 'inside' || raw === 'outside' ? raw : null;
  const evidence = text(record.evidence);
  return status && evidence ? { status, evidence } : null;
}

function normalizeContractLength(value: unknown): ContractLength | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const phrase = text(record.text);
  if (!phrase) return null;
  const months = number(record.months);
  // Ten years is no longer a contract length; a stray number is dropped rather than shown.
  return { text: phrase, months: months !== null && months > 0 && months <= 120 ? months : null };
}

function normalizeFields(fields: Record<string, unknown>): LlmFields {
  const salary = typeof fields.salary === 'object' && fields.salary !== null ? (fields.salary as Record<string, unknown>) : null;
  const salaryText = salary ? text(salary.text) : null;
  return {
    title: text(fields.title),
    company: text(fields.company),
    location: text(fields.location),
    employmentType: text(fields.employmentType),
    seniority: text(fields.seniority),
    workArrangement: normalizeWorkArrangement(fields.workArrangement),
    salary: salary && salaryText ? { text: salaryText, min: number(salary.min), max: number(salary.max), currency: text(salary.currency) } : null,
    visaSponsorship: normalizeVisa(fields.visaSponsorship),
    contractType: text(fields.contractType),
    industry: text(fields.industry),
    companySummary: text(fields.companySummary),
    ir35: normalizeIr35(fields.ir35),
    contractLength: normalizeContractLength(fields.contractLength),
    clearanceEligibility: normalizeClearanceEligibility(fields.clearanceEligibility),
  };
}

/** Parses a model reply, or returns null when it isn't the expected shape. */
export function parsePostingReply(reply: string): PostingExtractionOutput | null {
  const json = extractJsonObject(reply);
  if (!json) return null;
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  const shape = replyShape.safeParse(data);
  if (!shape.success) return null;

  return {
    terms: [...new Set(shape.data.terms.map(text).filter((term): term is string => term !== null))],
    hardRequirements: shape.data.hardRequirements.map(normalizeRequirement).filter((item): item is HardRequirement => item !== null),
    fields: normalizeFields(shape.data.fields),
  };
}
