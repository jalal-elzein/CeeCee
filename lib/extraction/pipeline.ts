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

export interface JobRecordDraft extends Omit<JobRecord, 'company' | 'title'> {
  /** Null until something identifies it — never guessed, so the card can say it's missing. */
  title: string | null;
  company: string | null;
}

function toTermSection(kind: SectionKind): TermSection {
  return TERM_BEARING_SECTIONS.includes(kind) && kind !== 'about' && kind !== 'benefits' ? (kind as TermSection) : 'other';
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
  const metadata = parseJobMetadata({
    url: page.url,
    pageTitle: page.pageTitle,
    articleTitle: page.articleTitle,
    head,
    extractedAt,
  });

  const matcher = buildTermMatcher(entries);
  const extractedTerms: ExtractedTerm[] = [];
  const jobSections: JobSection[] = [];

  for (const section of sections) {
    // Offsets are rebased onto the description, which is what gets stored.
    const offset = section.offset - descriptionOffset;
    jobSections.push({ kind: section.kind, heading: section.heading, offset, length: section.text.length });

    if (!TERM_BEARING_SECTIONS.includes(section.kind)) continue;
    for (const match of matcher.find(section.text, offset)) {
      extractedTerms.push({
        surfaceForm: match.surfaceForm,
        charOffset: match.charOffset,
        section: toTermSection(section.kind),
        resolvedEntryId: match.entryId,
      });
    }
  }

  const draft = {
    id: nanoid(),
    title: metadata.title,
    company: metadata.company,
    location: metadata.location ?? undefined,
    sourceUrl: page.url,
    sourcePlatform: metadata.sourcePlatform,
    postedDate: metadata.postedDate ?? undefined,
    rawDescription: description,
    sections: jobSections,
    hardRequirements: [],
    extractedTerms,
    resolvedEntryIds: [...new Set(extractedTerms.flatMap((term) => (term.resolvedEntryId ? [term.resolvedEntryId] : [])))],
    extractionConfidence: 0,
    extractionTimestamp: extractedAt,
    firstSeenAt: extractedAt,
  };

  return { ...draft, extractionConfidence: scoreConfidence({ ...draft, location: metadata.location }) };
}
