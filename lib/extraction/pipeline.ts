import { nanoid } from 'nanoid';
import type { ExtractedTerm, JobRecord, JobSection, TermSection } from '@/lib/db';
import { parseJobMetadata } from './metadata';
import type { ReadablePage } from './readable-page';
import { segmentPosting, type SectionKind } from './segmentation';
import { buildTermMatcher, type MatchableEntry } from './term-matching';

/**
 * Assembles a job record from a page the user is looking at, using only
 * deterministic passes: segmentation, taxonomy matching, and metadata
 * parsed from the title and the text above the posting.
 *
 * The LLM pass fills what's missing — hard requirements, fields no board
 * spells out, and skill terms the taxonomy doesn't know yet — and is added
 * on top of this rather than replacing it.
 */

/** Sections whose text describes the job. Benefits and company blurbs are excluded from term discovery so their wording can't inflate the match score (design doc, "Scoring uses categories"). */
const TERM_BEARING_SECTIONS: SectionKind[] = ['required', 'preferred', 'responsibilities', 'other'];

export interface BuildJobRecordInput {
  page: ReadablePage;
  /** Active taxonomy entries to match against. */
  entries: readonly MatchableEntry[];
  extractedAt?: number;
}

/** A job record as extracted, before it's saved. The content hash is assigned at save time (lib/jobs/store.ts). */
export type JobRecordDraft = Omit<JobRecord, 'contentHash'>;

function toTermSection(kind: SectionKind): TermSection {
  return kind === 'about' || kind === 'benefits' ? 'other' : kind;
}

/**
 * How much of the posting we actually understood, shown on the card rather
 * than hidden. Deliberately simple and observable: which fields were found,
 * how much text there is, and whether the posting was split into labelled
 * sections. The threshold for warning the user is still open (design doc,
 * Open Questions).
 *
 * Deliberately not a signal: how many taxonomy terms matched. That measures
 * the size of the user's vocabulary, not how well this page was read — an
 * early user with an empty taxonomy would see every posting reported as
 * badly extracted.
 */
export function scoreConfidence(draft: {
  title: string | null;
  company: string | null;
  location: string | null;
  sections: JobSection[];
  rawDescription: string;
}): number {
  const signals = [
    draft.title !== null,
    draft.company !== null,
    draft.location !== null,
    draft.rawDescription.length >= 400,
    draft.sections.some((section) => section.kind === 'required' || section.kind === 'preferred'),
  ];
  return Number((signals.filter(Boolean).length / signals.length).toFixed(2));
}

export function buildJobRecord({ page, entries, extractedAt = Date.now() }: BuildJobRecordInput): JobRecordDraft {
  const { description, descriptionOffset, sections, head } = segmentPosting(page.markdown);
  const structured = page.structured ?? null;
  const metadata = parseJobMetadata({
    url: page.url,
    pageTitle: page.pageTitle,
    articleTitle: page.articleTitle,
    head,
    extractedAt,
    structured,
  });
  // Facts only the structured data states without a model; the full read fills the rest.
  const stated = {
    employmentType: structured?.employmentType ?? null,
    contractType: structured?.contractType ?? null,
    workArrangement: structured?.workArrangement ?? null,
    salary: structured?.salary ?? null,
  };

  // Offsets are rebased onto the description, which is what gets stored.
  const jobSections: JobSection[] = sections.map((section) => ({
    kind: section.kind,
    heading: section.heading,
    offset: section.offset - descriptionOffset,
    length: section.text.length,
  }));
  const extractedTerms = matchSectionTerms(description, jobSections, entries);

  const draft = {
    id: nanoid(),
    title: metadata.title,
    company: metadata.company,
    location: metadata.location ?? undefined,
    sourceUrl: page.url,
    sourcePlatform: metadata.sourcePlatform,
    postedDate: metadata.postedDate ?? undefined,
    employmentType: stated.employmentType ?? undefined,
    contractType: stated.contractType ?? undefined,
    workArrangement: stated.workArrangement ?? undefined,
    salaryText: stated.salary?.text,
    salaryRange: salaryRangeOf(stated.salary),
    rawDescription: description,
    sections: jobSections,
    hardRequirements: [],
    extractedTerms,
    resolvedEntryIds: resolvedEntryIdsOf(extractedTerms),
    extractionConfidence: 0,
    extractionTimestamp: extractedAt,
    firstSeenAt: extractedAt,
    pageFields: { title: metadata.title, company: metadata.company, location: metadata.location, postedDate: metadata.postedDate, ...stated },
  };

  return { ...draft, extractionConfidence: scoreConfidence({ ...draft, location: metadata.location }) };
}

/** A salary's numbers as stored, leaving out the parts it doesn't state. */
export function salaryRangeOf(salary: { min: number | null; max: number | null; currency: string | null } | null | undefined): JobRecordDraft['salaryRange'] {
  if (!salary) return undefined;
  return {
    ...(salary.min !== null && { min: salary.min }),
    ...(salary.max !== null && { max: salary.max }),
    ...(salary.currency !== null && { currency: salary.currency }),
  };
}

/**
 * The rule-based term pass over a stored description: every taxonomy term
 * in the sections that describe the job. Re-run whenever the taxonomy
 * changes, so terms it learns later are found in postings saved earlier.
 */
export function matchSectionTerms(description: string, sections: readonly JobSection[], entries: readonly MatchableEntry[]): ExtractedTerm[] {
  const matcher = buildTermMatcher(entries);
  const terms: ExtractedTerm[] = [];
  for (const section of sections) {
    if (!TERM_BEARING_SECTIONS.includes(section.kind)) continue;
    const text = description.slice(section.offset, section.offset + section.length);
    for (const match of matcher.find(text, section.offset)) {
      terms.push({
        surfaceForm: match.surfaceForm,
        charOffset: match.charOffset,
        section: toTermSection(section.kind),
        resolvedEntryId: match.entryId,
        source: 'taxonomy',
      });
    }
  }
  return terms;
}

/** The flat list the multiEntry index needs; see `JobRecord.resolvedEntryIds`. */
export function resolvedEntryIdsOf(terms: readonly ExtractedTerm[]): string[] {
  return [...new Set(terms.flatMap((term) => (term.resolvedEntryId ? [term.resolvedEntryId] : [])))];
}

/** Sections whose terms count; benefits and company blurbs don't (see TERM_BEARING_SECTIONS). */
export function isTermBearing(kind: SectionKind): boolean {
  return TERM_BEARING_SECTIONS.includes(kind);
}

export function termSectionOf(kind: SectionKind): TermSection {
  return toTermSection(kind);
}
