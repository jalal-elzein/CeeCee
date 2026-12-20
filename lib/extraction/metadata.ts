import type { StructuredJob } from './structured-data';

/**
 * Best-effort job metadata without a model call: the page's structured
 * JobPosting when it has one, then the page title, the text above the
 * posting, and the URL. Every field is allowed to come back null — the
 * LLM pass fills the gaps, and low confidence is shown on the card rather
 * than hidden (design doc, "partial extraction is never written as though
 * complete").
 */

export interface PageMetadataInput {
  url: string;
  pageTitle: string;
  articleTitle: string | null;
  /** Text above the posting, where boards put location and posting date. */
  head: string;
  /** Used to turn "2 hours ago" into a date. */
  extractedAt: number;
  /** The page's schema.org JobPosting: the site's own statement, preferred to anything parsed. */
  structured?: StructuredJob | null;
}

export interface JobMetadata {
  title: string | null;
  company: string | null;
  location: string | null;
  /** ISO date, derived from a relative age like "2 hours ago" when that's all the page gives. */
  postedDate: string | null;
  sourcePlatform: string;
}

/** Site names that trail a page title; dropped so they're never read as the company. */
const SITE_SUFFIXES =
  /^(linkedin|indeed(\.com)?|glassdoor|greenhouse|lever|workday|ziprecruiter|monster|totaljobs|reed(\.co\.uk)?|seek|welcome to the jungle|otta|hacker news|jobright(\.ai)?)$/i;

const PLATFORMS: [RegExp, string][] = [
  [/(^|\.)linkedin\.com$/i, 'linkedin'],
  [/(^|\.)indeed\.[a-z.]+$/i, 'indeed'],
  [/(^|\.)glassdoor\.[a-z.]+$/i, 'glassdoor'],
  [/(^|\.)greenhouse\.io$/i, 'greenhouse'],
  [/(^|\.)lever\.co$/i, 'lever'],
  [/(^|\.)ashbyhq\.com$/i, 'ashby'],
  [/(^|\.)workable\.com$/i, 'workable'],
  [/(^|\.)myworkdayjobs\.com$/i, 'workday'],
  [/(^|\.)jobright\.ai$/i, 'jobright'],
];

export function detectPlatform(url: string): string {
  try {
    const { hostname } = new URL(url);
    return PLATFORMS.find(([pattern]) => pattern.test(hostname))?.[1] ?? hostname.replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

/**
 * The parts of a "Role | Company | Site" title, without the site's name or
 * a "(3)" unread-count prefix. "Role @ Company" (Jobright's form) is the
 * same split: an "@" between spaces only ever means "at".
 */
function titleParts(text: string | null): string[] {
  return (text ?? '')
    .replace(/^\(\d+\)\s*/, '')
    .split(/\s+\|\s+/)
    .flatMap((part, index) => (index === 0 ? part.split(/\s+@\s+/) : [part]))
    .map((part) => part.trim())
    .filter((part) => part && !SITE_SUFFIXES.test(part));
}

const looselyEqual = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, ' ') === b.toLowerCase().replace(/\s+/g, ' ');

/**
 * Reads the role and company from the conventional "Role | Company | Site"
 * title. Only a pipe separates them: dashes are part of job titles ("Machine
 * Learning Engineer - Computer Vision") as often as they separate anything,
 * and boards that do use one disagree on the order ("Acme - Data Scientist"),
 * so a dash never splits off a company. A company the title doesn't give is
 * left null for the full read to fill.
 *
 * The article title (the posting's heading) is preferred for the role, since
 * it carries less site chrome; it's usually the role alone, so the company
 * comes from the page title, but only when that title is about the same role.
 */
export function parseTitleAndCompany(pageTitle: string, articleTitle: string | null): { title: string | null; company: string | null } {
  const article = titleParts(articleTitle);
  const page = titleParts(pageTitle);
  const title = article[0] ?? page[0] ?? null;
  // With three or more parts the last is usually the site's own tagline, so
  // the company is the one straight after the role.
  const fromPage = page.length > 1 && (!article[0] || looselyEqual(page[0]!, article[0])) ? page[1]! : null;
  return { title, company: article[1] ?? fromPage };
}

const RELATIVE_AGE = /(\d+)\s+(minute|hour|day|week|month)s?\s+ago/i;
const AGE_IN_MS: Record<string, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
  month: 2_592_000_000,
};

/** "2 hours ago" relative to when the page was read; null if no age is stated. */
export function parsePostedDate(text: string, extractedAt: number): string | null {
  const match = text.match(RELATIVE_AGE);
  const unit = match?.[2]?.toLowerCase();
  if (!match || !unit) return null;
  const posted = new Date(extractedAt - Number(match[1]) * (AGE_IN_MS[unit] ?? 0));
  return posted.toISOString().slice(0, 10);
}

/**
 * Location sits on a line of its own above the posting, usually alongside
 * the posting age and applicant count, separated by middots.
 */
export function parseLocation(head: string): string | null {
  for (const line of head.split('\n')) {
    const plain = line.replace(/\*\*/g, '').trim();
    if (!plain || plain.startsWith('#')) continue;
    const [first, ...rest] = plain.split('·').map((part) => part.trim());
    // A location line has other facts after the middot, and reads like a place.
    if (!first || rest.length === 0) continue;
    if (/\d/.test(first) || first.length > 80) continue;
    if (/^(promoted|reposted|easy apply|apply)/i.test(first)) continue;
    return first;
  }
  return null;
}

export function parseJobMetadata({ url, pageTitle, articleTitle, head, extractedAt, structured = null }: PageMetadataInput): JobMetadata {
  const { title, company } = parseTitleAndCompany(pageTitle, articleTitle);
  return {
    title: structured?.title ?? title,
    company: structured?.company ?? company,
    location: structured?.location ?? parseLocation(head),
    postedDate: structured?.postedDate ?? parsePostedDate(head, extractedAt),
    sourcePlatform: detectPlatform(url),
  };
}
