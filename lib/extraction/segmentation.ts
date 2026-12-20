import type { TermSection } from '@/lib/db';

/**
 * Splitting a posting before extraction is what yields required-vs-preferred
 * for free and stops skill terms being harvested out of benefits blurbs or
 * the platform's own chrome (design doc, "Extraction pipeline", step 1).
 *
 * Two things make this harder than "split on markdown headings":
 *
 * 1. Postings mark their sections with bold lines ("**Minimum
 *    Qualifications:**"), not headings. On LinkedIn captures, real `#`
 *    headings belong exclusively to LinkedIn's own UI, so a heading-only
 *    parser finds zero sections and loses required-vs-preferred entirely.
 * 2. The readable article includes platform chrome around the posting —
 *    applicant-insight widgets, "Set alert for similar jobs", company
 *    promos — all of it full of words that look like skills.
 *
 * Everything here is keyword-driven rather than selector- or site-driven,
 * and degrades to "one `other` section covering the whole text" when
 * nothing matches.
 */

export type SectionKind = TermSection | 'about' | 'benefits';

export interface Section {
  kind: SectionKind;
  /** Heading text this section came from, or null for text before the first heading. */
  heading: string | null;
  text: string;
  /** Offset of `text` within the markdown passed in, so term offsets stay global. */
  offset: number;
}

export interface SegmentedPosting {
  /** The posting itself, with platform chrome trimmed off both ends. */
  description: string;
  /** Offset of `description` within the original markdown. */
  descriptionOffset: number;
  sections: Section[];
  /** Text before the description — where a permalink's title, location and posting date live. */
  head: string;
}

interface Heading {
  text: string;
  /** Offset of the heading line itself. */
  offset: number;
  /** Offset of the content following the heading line. */
  contentOffset: number;
}

/** A markdown heading, or a bold-only line used as one. Trailing colons are dropped: postings write "**Minimum Qualifications:**". */
function matchHeading(line: string): string | null {
  const normalize = (text: string) => text.replace(/\*\*/g, '').replace(/\s*:\s*$/, '').trim() || null;
  const heading = line.match(/^#{1,6}\s+(.+?)\s*$/);
  if (heading?.[1]) return normalize(heading[1]);
  const bold = line.match(/^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*:?\s*$/);
  return bold?.[1] ? normalize(bold[1]) : null;
}

function findHeadings(markdown: string): Heading[] {
  const headings: Heading[] = [];
  let offset = 0;
  for (const line of markdown.split('\n')) {
    const text = matchHeading(line);
    if (text) headings.push({ text, offset, contentOffset: offset + line.length + 1 });
    offset += line.length + 1;
  }
  return headings;
}

/** Headings that mark where the posting itself starts. */
const DESCRIPTION_START = [
  /^about (the|this) (job|role|position|opportunity)$/i,
  /^job description$/i,
  /^(the )?(role|position|opportunity) description$/i,
  /^description$/i,
];

/** Headings that mark the platform's own content resuming after the posting. */
const CHROME_AFTER = [
  /^set (an? )?alert/i,
  /^see how you compare/i,
  /insights? about/i,
  /^about the company$/i,
  /^(more|similar|recommended) jobs/i,
  /^people also viewed/i,
  /^recommended for you/i,
  /powered by bing/i,
  /^chart$/i,
  /^show (more|less)$/i,
  /^report this (job|listing)/i,
  // Company panels boards append after the posting (Jobright: funding rounds, executives, press).
  /^funding$/i,
  /^leadership team$/i,
  /^recent news$/i,
];

/** Chrome that appears before the posting starts. */
const CHROME_BEFORE = [/^use ai to assess/i, /^people you can reach out to$/i, /^meet the hiring team$/i, /^how you match$/i];

const KIND_PATTERNS: [SectionKind, RegExp][] = [
  // Preferred is checked before required: "Preferred Qualifications" also
  // matches the requirements patterns, and the weaker reading wins.
  ['preferred', /preferred|nice[- ]to[- ]have|bonus|desirable|advantageous|a plus|pluses|would be great|beneficial/i],
  ['required', /requirement|qualification|what we(?:’|')?re looking for|who you are|about you|you(?:’|')?ll need|must have|minimum|essential|knowledge,? skills|skills? (and|&) experience|experience required/i],
  ['responsibilities', /responsibilit|what you(?:’|')?ll (do|be doing)|what you will do|day[- ]to[- ]day|duties|your impact|the job|role overview|in this role/i],
  ['benefits', /benefit|perks|what (we|you)(?:’|')?ll? (offer|get)|we offer|compensation|salary|why (work|join)|package/i],
  ['about', /about (the |this )?(company|us|team|opportunity|role)|who we are|our (mission|values|story)/i],
];

function classify(heading: string | null): SectionKind {
  if (!heading) return 'other';
  for (const [kind, pattern] of KIND_PATTERNS) {
    if (pattern.test(heading)) return kind;
  }
  return 'other';
}

function matchesAny(patterns: RegExp[], text: string): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * Trims platform chrome from both ends of the readable markdown. Keeps
 * everything when no markers are recognized — losing the posting would be
 * far worse than carrying some extra text into extraction.
 */
function trimChrome(markdown: string, headings: Heading[]): { description: string; descriptionOffset: number; head: string } {
  const start = headings.find((heading) => matchesAny(DESCRIPTION_START, heading.text));
  const regionStart = start?.contentOffset ?? 0;

  const end = headings.find((heading) => heading.offset >= regionStart && matchesAny(CHROME_AFTER, heading.text));
  const region = markdown.slice(regionStart, end?.offset ?? markdown.length);

  // Offsets must survive trimming: they point into the markdown that gets
  // stored, and term offsets are derived from them.
  const description = region.trim();
  const descriptionOffset = regionStart + (region.length - region.trimStart().length);

  return { description, descriptionOffset, head: markdown.slice(0, regionStart).trim() };
}

export function segmentPosting(markdown: string): SegmentedPosting {
  const allHeadings = findHeadings(markdown);
  const { description, descriptionOffset, head } = trimChrome(markdown, allHeadings);

  const headings = findHeadings(description).filter((heading) => !matchesAny(CHROME_BEFORE, heading.text));
  const sections: Section[] = [];

  const push = (kind: SectionKind, heading: string | null, from: number, to: number) => {
    const raw = description.slice(from, to);
    const text = raw.trim();
    if (!text) return;
    // Offsets stay relative to the markdown passed in, including the leading
    // whitespace trim, so term offsets can point back into the stored copy.
    sections.push({ kind, heading, text, offset: descriptionOffset + from + raw.indexOf(text) });
  };

  const first = headings[0];
  if (!first || first.offset > 0) push('other', null, 0, first?.offset ?? description.length);

  headings.forEach((heading, index) => {
    push(classify(heading.text), heading.text, heading.contentOffset, headings[index + 1]?.offset ?? description.length);
  });

  return { description, descriptionOffset, sections, head };
}
