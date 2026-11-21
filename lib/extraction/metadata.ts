/**
 * Best-effort job metadata without a model call: page title, the text above
 * the posting, and the URL. Every field is allowed to come back null — the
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
  /^(linkedin|indeed(\.com)?|glassdoor|greenhouse|lever|workday|ziprecruiter|monster|totaljobs|reed(\.co\.uk)?|seek|welcome to the jungle|otta|hacker news)$/i;

const PLATFORMS: [RegExp, string][] = [
  [/(^|\.)linkedin\.com$/i, 'linkedin'],
  [/(^|\.)indeed\.[a-z.]+$/i, 'indeed'],
  [/(^|\.)glassdoor\.[a-z.]+$/i, 'glassdoor'],
  [/(^|\.)greenhouse\.io$/i, 'greenhouse'],
  [/(^|\.)lever\.co$/i, 'lever'],
  [/(^|\.)ashbyhq\.com$/i, 'ashby'],
  [/(^|\.)workable\.com$/i, 'workable'],
  [/(^|\.)myworkdayjobs\.com$/i, 'workday'],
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
 * Splits the conventional "Role | Company | Site" or "Role - Company" page
 * title. Prefers the article title, which usually has less site chrome.
 */
export function parseTitleAndCompany(pageTitle: string, articleTitle: string | null): { title: string | null; company: string | null } {
  const source = (articleTitle ?? pageTitle ?? '').trim();
  if (!source) return { title: null, company: null };

  const parts = source
    .split(/\s+[|–—]\s+|\s+-\s+/)
    .map((part) => part.trim())
    .filter((part) => part && !SITE_SUFFIXES.test(part));

  const [title, ...rest] = parts;
  return {
    title: title ?? null,
    // With three or more parts the last is usually the site's own tagline, so
    // the company is the one straight after the role.
    company: rest[0] ?? null,
  };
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

export function parseJobMetadata({ url, pageTitle, articleTitle, head, extractedAt }: PageMetadataInput): JobMetadata {
  const { title, company } = parseTitleAndCompany(pageTitle, articleTitle);
  return {
    title,
    company,
    location: parseLocation(head),
    postedDate: parsePostedDate(head, extractedAt),
    sourcePlatform: detectPlatform(url),
  };
}
