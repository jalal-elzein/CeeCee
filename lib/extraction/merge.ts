import {
  EDUCATION_LEVELS,
  type EducationLevel,
  type ExtractedTerm,
  type ExtractionNotes,
  type HardRequirement,
  type HardRequirementDimension,
  type JobSection,
  type LlmExtraction,
  type PageFields,
} from '@/lib/db';
import { detectIr35 } from './ir35';
import { applyOverrides } from './overrides';
import { salaryRangeOf } from './pipeline';
import { isTermBearing, resolvedEntryIdsOf, scoreConfidence, termSectionOf, type JobRecordDraft } from './pipeline';

/**
 * Merges the rule-based and LLM layers into the record shown everywhere
 * (design doc, "Merging the two passes"). Pure, so it re-runs whenever the
 * taxonomy changes without another model call. Each clash rule in the
 * design doc's table is marked where it's applied.
 */

export interface MergeInput {
  /** The rule-based layer: page fields, sections, and taxonomy terms matched against the current taxonomy. */
  ruleBased: JobRecordDraft;
  llm: LlmExtraction | null;
  /** Resolves an LLM-found term to a taxonomy entry by name, ignoring case; null when the taxonomy doesn't know it. */
  resolve: (surface: string) => string | null;
}

interface Span {
  start: number;
  end: number;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every place `needle` appears in `haystack` as a whole term, tolerating
 * whitespace runs and straight-vs-curly apostrophes — the ways a faithful
 * copy can still differ. Exact-case occurrences are preferred; only when
 * there are none is case ignored, so a model returning "Spark" for the tool
 * doesn't also claim "spark curiosity". The span is always the posting's own text.
 */
export function locateAll(haystack: string, needle: string): Span[] {
  const trimmed = needle.trim();
  if (!trimmed) return [];
  const body = trimmed
    .split(/\s+/)
    .map((word) => escapeRegExp(word).replace(/['’]/g, "['’]"))
    .join('\\s+');
  const before = /^[\p{L}\p{N}]/u.test(trimmed) ? '(?<![\\p{L}\\p{N}])' : '';
  const after = /[\p{L}\p{N}]$/u.test(trimmed) ? '(?![\\p{L}\\p{N}])' : '';
  const find = (flags: string) =>
    [...haystack.matchAll(new RegExp(`${before}${body}${after}`, flags))].map((match) => ({ start: match.index, end: match.index + match[0].length }));
  const exact = find('gu');
  return exact.length > 0 ? exact : find('giu');
}

function sectionAt(sections: readonly JobSection[], offset: number): JobSection | null {
  return sections.find((section) => offset >= section.offset && offset < section.offset + section.length) ?? null;
}

const sameSpan = (a: Span, b: Span) => a.start === b.start && a.end === b.end;
const inside = (inner: Span, outer: Span) => inner.start >= outer.start && inner.end <= outer.end;
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

/** Rule-based terms first; LLM terms only where they add something. */
function mergeTerms(input: MergeInput): { terms: ExtractedTerm[]; ungrounded: number } {
  const { ruleBased, llm, resolve } = input;
  const terms = [...ruleBased.extractedTerms];
  if (!llm) return { terms, ungrounded: 0 };

  const description = ruleBased.rawDescription;
  const taken: Span[] = terms.map((term) => ({ start: term.charOffset, end: term.charOffset + term.surfaceForm.length }));
  let ungrounded = 0;

  // Longest first, so a longer LLM term claims its span before a shorter one nested in it.
  for (const candidate of [...llm.terms].sort((a, b) => b.length - a.length)) {
    const spans = locateAll(description, candidate);
    // Not found verbatim: dropped (span grounding).
    if (spans.length === 0) {
      ungrounded += 1;
      continue;
    }
    for (const span of spans) {
      const section = sectionAt(ruleBased.sections, span.start);
      // Benefits and company blurbs never contribute terms, from either pass.
      if (!section || !isTermBearing(section.kind)) continue;
      // Same span, inside an existing term, or crossing one partially: dropped.
      // Containing an existing term is fine: both are kept.
      const clashes = taken.some((existing) => sameSpan(span, existing) || inside(span, existing) || (overlaps(span, existing) && !inside(existing, span)));
      if (clashes) continue;

      const surfaceForm = description.slice(span.start, span.end);
      taken.push(span);
      terms.push({
        surfaceForm,
        charOffset: span.start,
        // Always from segmentation, never from the model.
        section: termSectionOf(section.kind),
        // Resolved ignoring case: the model's context stands in for the matcher's case rules.
        resolvedEntryId: resolve(surfaceForm),
        source: 'llm',
      });
    }
  }

  return { terms: terms.sort((a, b) => a.charOffset - b.charOffset), ungrounded };
}

const ORDINAL: Partial<Record<HardRequirementDimension, (value: unknown) => number | null>> = {
  yoe: (value) => (typeof value === 'number' ? value : null),
  education: (value) => {
    const index = EDUCATION_LEVELS.indexOf(value as EducationLevel);
    return index === -1 ? null : index;
  },
};

const asList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

function unionNames(...lists: string[][]): string[] {
  const seen = new Map<string, string>();
  for (const name of lists.flat()) if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  return [...seen.values()];
}

/**
 * Grounds each requirement by its evidence quote, demotes minimums stated in
 * a preferred section, and combines several statements of one dimension.
 */
function mergeHardRequirements(ruleBased: JobRecordDraft, llm: LlmExtraction | null): { requirements: HardRequirement[]; ungrounded: number } {
  if (!llm) return { requirements: [], ungrounded: 0 };
  let ungrounded = 0;
  const grounded: HardRequirement[] = [];

  for (const requirement of llm.hardRequirements) {
    const [evidence] = requirement.evidence ? locateAll(ruleBased.rawDescription, requirement.evidence) : [];
    if (!evidence) {
      ungrounded += 1;
      continue;
    }
    // A minimum whose evidence sits in a preferred section is a preference.
    const inPreferred = sectionAt(ruleBased.sections, evidence.start)?.kind === 'preferred';
    if (inPreferred && requirement.minimum !== null) {
      grounded.push({ ...demote(requirement), evidence: requirement.evidence });
    } else {
      grounded.push(requirement);
    }
  }

  const combined: HardRequirement[] = [];
  for (const dimension of ['yoe', 'education', 'certification', 'clearance'] as const) {
    const statements = grounded.filter((requirement) => requirement.dimension === dimension);
    if (statements.length === 0) continue;
    combined.push(combine(dimension, statements));
  }
  return { requirements: combined, ungrounded };
}

function demote(requirement: HardRequirement): HardRequirement {
  const rank = ORDINAL[requirement.dimension];
  if (rank) {
    const higher = [requirement.minimum, requirement.preferred].filter((value) => rank(value) !== null).sort((a, b) => rank(b)! - rank(a)!)[0];
    return { ...requirement, minimum: null, preferred: higher ?? null };
  }
  return { ...requirement, minimum: null, preferred: unionNames(asList(requirement.minimum), asList(requirement.preferred)) };
}

/** Several statements of one dimension ("3+ years… 5+ for senior"): the most lenient minimum wins; sets are unioned. */
function combine(dimension: HardRequirementDimension, statements: HardRequirement[]): HardRequirement {
  const evidence = statements.map((statement) => statement.evidence).find(Boolean);
  const rank = ORDINAL[dimension];
  if (rank) {
    const minimums = statements.map((statement) => statement.minimum).filter((value) => rank(value) !== null);
    const preferreds = statements.map((statement) => statement.preferred).filter((value) => rank(value) !== null);
    const minimum = minimums.sort((a, b) => rank(a)! - rank(b)!)[0] ?? null;
    let preferred = preferreds.sort((a, b) => rank(b)! - rank(a)!)[0] ?? null;
    if (minimum !== null && preferred !== null && rank(preferred)! <= rank(minimum)!) preferred = null;
    return { dimension, minimum, preferred, evidence };
  }
  const minimum = unionNames(...statements.map((statement) => asList(statement.minimum)));
  const preferred = unionNames(...statements.map((statement) => asList(statement.preferred))).filter(
    (name) => !minimum.some((required) => required.toLowerCase() === name.toLowerCase()),
  );
  return { dimension, minimum: minimum.length > 0 ? minimum : null, preferred: preferred.length > 0 ? preferred : null, evidence };
}

/** Loosely equal: same words ignoring case and punctuation, or one contained in the other ("Snap" vs "Snap Inc."). */
function sameValue(a: string, b: string): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const left = normalize(a);
  const right = normalize(b);
  return left === right || left.includes(right) || right.includes(left);
}

export function pageFieldsOf(record: Pick<JobRecordDraft, 'pageFields' | 'title' | 'company' | 'location' | 'postedDate'>): PageFields {
  return record.pageFields ?? { title: record.title, company: record.company, location: record.location ?? null, postedDate: record.postedDate ?? null };
}

/**
 * A title with the company still attached ("Data Scientist - Acme", "Acme –
 * Data Scientist", "Data Scientist at Acme"), as some boards title their
 * pages, loses it once the company is known. A dash inside the role stays.
 */
export function withoutCompany(title: string, company: string | null): string {
  if (!company) return title;
  const name = escapeRegExp(company.trim()).replace(/\s+/g, '\\s+');
  const trailing = new RegExp(`^(.+?)\\s+(?:[-–—|:]|at|@)\\s+${name}\\.?$`, 'iu');
  const leading = new RegExp(`^${name}\\s*[-–—|:]\\s+(.+)$`, 'iu');
  return (trailing.exec(title)?.[1] ?? leading.exec(title)?.[1] ?? title).trim();
}

export function mergeExtraction(input: MergeInput): JobRecordDraft {
  const { ruleBased, llm } = input;
  const page = pageFieldsOf(ruleBased);
  const disagreements: ExtractionNotes['disagreements'] = [];

  // The page's value wins; the LLM fills blanks; a disagreement is recorded.
  const field = (name: 'title' | 'company' | 'location'): string | null => {
    const fromPage = page[name];
    const fromLlm = llm?.fields[name] ?? null;
    if (fromPage && fromLlm && !sameValue(fromPage, fromLlm)) disagreements.push({ field: name, page: fromPage, llm: fromLlm });
    return fromPage ?? fromLlm;
  };
  const company = field('company');
  const fullTitle = field('title');
  const title = fullTitle && withoutCompany(fullTitle, company);
  const location = field('location');

  const { terms, ungrounded: ungroundedTerms } = mergeTerms(input);
  const { requirements, ungrounded: ungroundedRequirements } = mergeHardRequirements(ruleBased, llm);

  // The page's structured data is the site's own statement, so it comes before the full read's reading.
  const salary = page.salary ?? llm?.fields.salary ?? null;
  // Like a hard requirement, visa sponsorship stands only if its evidence is in the posting.
  const visa = llm?.fields.visaSponsorship ?? null;
  const visaSponsorship = visa && locateAll(ruleBased.rawDescription, visa.evidence).length > 0 ? visa : undefined;
  // IR35 the same way; when the full read has nothing grounded, CeeCee's own rule reads the standard phrasings.
  const llmIr35 = llm?.fields.ir35 ?? null;
  const eligibility = llm?.fields.clearanceEligibility ?? null;
  const ir35 = (llmIr35 && locateAll(ruleBased.rawDescription, llmIr35.evidence).length > 0 ? llmIr35 : null) ?? detectIr35(ruleBased.rawDescription);
  const merged: JobRecordDraft = {
    ...ruleBased,
    title,
    company,
    location: location ?? undefined,
    postedDate: page.postedDate ?? undefined,
    employmentType: page.employmentType ?? llm?.fields.employmentType ?? undefined,
    seniority: llm?.fields.seniority ?? undefined,
    contractType: page.contractType ?? llm?.fields.contractType ?? undefined,
    industry: llm?.fields.industry ?? undefined,
    companySummary: llm?.fields.companySummary ?? undefined,
    workArrangement: page.workArrangement ?? llm?.fields.workArrangement ?? undefined,
    visaSponsorship,
    ir35: ir35 ?? undefined,
    contractLength: llm?.fields.contractLength ?? undefined,
    clearanceEligibility: eligibility && locateAll(ruleBased.rawDescription, eligibility.evidence).length > 0 ? eligibility : undefined,
    salaryText: salary?.text,
    salaryRange: salaryRangeOf(salary),
    hardRequirements: requirements,
    extractedTerms: terms,
    resolvedEntryIds: resolvedEntryIdsOf(terms),
    pageFields: page,
    llm: llm ?? undefined,
    extractionNotes: llm ? { disagreements, ungroundedTerms, ungroundedRequirements } : undefined,
  };

  // Disagreements and a mostly-ungrounded term list are visible signs of a shaky read.
  let confidence = scoreConfidence({ title, company, location, sections: merged.sections, rawDescription: merged.rawDescription });
  confidence -= 0.1 * disagreements.length;
  if (llm && llm.terms.length > 0 && ungroundedTerms / llm.terms.length > 0.5) confidence -= 0.1;
  // The user's corrections come last: whatever the page and the full read say, theirs stands.
  return applyOverrides({ ...merged, extractionConfidence: Number(Math.min(1, Math.max(0, confidence)).toFixed(2)) });
}
