import type { WorkArrangement } from '@/lib/db';

/**
 * schema.org JobPosting: the structured description many job sites embed
 * for search engines (Jobright, Greenhouse, Lever, Workday, Indeed…). It's
 * the site's own statement of the job, so its fields are page facts like
 * the title, not guesses, and they win a clash with the full read. Still
 * content-agnostic: it's one public standard, not a per-site scraper.
 *
 * Sites fill it unevenly (a London job with addressCountry "US", an empty
 * baseSalary), so each field is taken only when it's well formed, and a
 * field missing here is left to the rest of the pipeline.
 */

export interface StructuredJob {
  title: string | null;
  company: string | null;
  location: string | null;
  /** "Full-time" or "Part-time". */
  employmentType: string | null;
  /** "Contract", "Temporary" or "Internship". */
  contractType: string | null;
  /** Only "remote" is ever stated (jobLocationType TELECOMMUTE); hybrid and on-site aren't in the schema. */
  workArrangement: WorkArrangement | null;
  /** ISO date. */
  postedDate: string | null;
  salary: { text: string; min: number | null; max: number | null; currency: string | null } | null;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().replace(/\s+/g, ' ') : null);

function typesOf(node: Json): string[] {
  return asList(node['@type']).filter((type): type is string => typeof type === 'string');
}

/** The first JobPosting in the page's JSON-LD blocks, looking inside arrays and @graph. */
export function findJobPosting(blocks: readonly unknown[]): Json | null {
  const queue = [...blocks];
  while (queue.length > 0) {
    const node = queue.shift();
    if (Array.isArray(node)) queue.push(...node);
    else if (isObject(node)) {
      if (typesOf(node).includes('JobPosting')) return node;
      if (node['@graph']) queue.push(node['@graph']);
    }
  }
  return null;
}

/** Boards prefix titles with tags the heading doesn't show: "[Remote] AI Developer". */
const cleanTitle = (title: string | null) => title?.replace(/^(?:\[[^\]]+\]\s*)+/, '').trim() || null;

function placeName(place: unknown): string | null {
  if (!isObject(place)) return text(place);
  const address = isObject(place.address) ? place.address : null;
  if (!address) return text(place.name);
  const parts = [text(address.addressLocality), text(address.addressRegion)].filter((part): part is string => part !== null);
  // The country is used only when there's nothing more specific: sites fill it carelessly.
  return parts.length > 0 ? [...new Set(parts)].join(', ') : text(isObject(address.addressCountry) ? address.addressCountry.name : address.addressCountry);
}

function locationOf(posting: Json): string | null {
  const places = [...new Set(asList(posting.jobLocation).map(placeName).filter((place): place is string => place !== null))];
  if (places.length === 0) return null;
  return places.length === 1 ? places[0]! : `${places[0]} (+${places.length - 1} more)`;
}

const EMPLOYMENT: Record<string, { employmentType?: string; contractType?: string }> = {
  FULL_TIME: { employmentType: 'Full-time' },
  PART_TIME: { employmentType: 'Part-time' },
  CONTRACTOR: { contractType: 'Contract' },
  TEMPORARY: { contractType: 'Temporary' },
  INTERN: { contractType: 'Internship' },
};

const CURRENCY_SYMBOLS: Record<string, string> = { GBP: '£', USD: '$', EUR: '€', CAD: 'CA$', AUD: 'A$', INR: '₹', JPY: '¥' };
const UNITS: Record<string, string> = { YEAR: 'a year', MONTH: 'a month', WEEK: 'a week', DAY: 'a day', HOUR: 'an hour' };

const amount = (value: unknown): number | null => {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(/[^\d.]/g, '')) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
};

function salaryOf(posting: Json): StructuredJob['salary'] {
  const salary = isObject(posting.baseSalary) ? posting.baseSalary : null;
  if (!salary) return null;
  const value = isObject(salary.value) ? salary.value : { value: salary.value };
  const single = amount(value.value);
  const min = amount(value.minValue) ?? single;
  const max = amount(value.maxValue) ?? single;
  if (min === null && max === null) return null;
  const currency = text(salary.currency)?.toUpperCase() ?? null;
  const symbol = currency ? (CURRENCY_SYMBOLS[currency] ?? `${currency} `) : '';
  const format = (number: number) => `${symbol}${number.toLocaleString('en-GB')}`;
  const range = min !== null && max !== null && min !== max ? `${format(min)}–${format(max)}` : format((min ?? max)!);
  const unit = UNITS[text(value.unitText)?.toUpperCase() ?? ''];
  return { text: unit ? `${range} ${unit}` : range, min, max, currency };
}

function postedDateOf(posting: Json): string | null {
  const raw = text(posting.datePosted);
  const date = raw?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  return date && !Number.isNaN(Date.parse(date)) ? date : null;
}

export function normalizeJobPosting(posting: Json): StructuredJob {
  const kinds = asList(posting.employmentType)
    .map((kind) => text(kind)?.toUpperCase().replace(/[\s-]+/g, '_'))
    .map((kind) => (kind ? EMPLOYMENT[kind] : undefined));
  const organization = isObject(posting.hiringOrganization) ? text(posting.hiringOrganization.name) : text(posting.hiringOrganization);
  return {
    title: cleanTitle(text(posting.title)),
    company: organization,
    location: locationOf(posting),
    employmentType: kinds.find((kind) => kind?.employmentType)?.employmentType ?? null,
    contractType: kinds.find((kind) => kind?.contractType)?.contractType ?? null,
    workArrangement: asList(posting.jobLocationType).some((type) => text(type)?.toUpperCase() === 'TELECOMMUTE') ? 'remote' : null,
    postedDate: postedDateOf(posting),
    salary: salaryOf(posting),
  };
}

/** From the raw text of a page's JSON-LD scripts: a malformed block is skipped, not fatal. */
export function structuredJobFrom(scripts: readonly string[]): StructuredJob | null {
  const blocks = scripts.flatMap((script) => {
    try {
      return [JSON.parse(script) as unknown];
    } catch {
      return [];
    }
  });
  const posting = findJobPosting(blocks);
  return posting ? normalizeJobPosting(posting) : null;
}
