/**
 * Security clearances as levels (design doc, "Clearances are levels within
 * a country"). Within one country's scheme they're ordered, and holding a
 * higher level meets a lower one: DV meets SC, Top Secret meets Secret.
 * Across schemes nothing is comparable, so a UK clearance never meets a US
 * requirement. Names outside the known schemes are compared as names.
 */

export interface ClearanceLevel {
  scheme: 'uk' | 'us' | 'nato' | 'uk-police';
  rank: number;
  /** The usual short name, used to show and compare it. */
  label: string;
}

/** Most specific first: NATO's before the US levels they share words with, "Top Secret" before "Secret", "eDV" before "DV". */
const LEVELS: [RegExp, ClearanceLevel][] = [
  [/\bcosmic top secret\b/i, { scheme: 'nato', rank: 3, label: 'COSMIC Top Secret' }],
  [/\bnato secret\b/i, { scheme: 'nato', rank: 2, label: 'NATO Secret' }],
  [/\bnato confidential\b/i, { scheme: 'nato', rank: 1, label: 'NATO Confidential' }],
  [/\bnato restricted\b/i, { scheme: 'nato', rank: 0, label: 'NATO Restricted' }],
  [/\bts\s*\/\s*sci\b|\btop secret\s*\/\s*sci\b|\bsci\b/i, { scheme: 'us', rank: 4, label: 'TS/SCI' }],
  [/\btop[- ]secret\b|\bts\b/i, { scheme: 'us', rank: 3, label: 'Top Secret' }],
  [/\bsecret\b/i, { scheme: 'us', rank: 2, label: 'Secret' }],
  [/\bconfidential\b/i, { scheme: 'us', rank: 1, label: 'Confidential' }],
  [/\bpublic trust\b/i, { scheme: 'us', rank: 0, label: 'Public Trust' }],
  [/\bedv\b|\benhanced (?:developed vetting|dv)\b/i, { scheme: 'uk', rank: 4, label: 'eDV' }],
  [/\bdv\b|\bdeveloped vetting\b/i, { scheme: 'uk', rank: 3, label: 'DV' }],
  [/\besc\b|\benhanced (?:security check|sc)\b/i, { scheme: 'uk', rank: 2.5, label: 'eSC' }],
  [/\bsc\b|\bsecurity check\b/i, { scheme: 'uk', rank: 2, label: 'SC' }],
  [/\bctc\b|\bcounter[- ]terroris[mt]\w* check\b/i, { scheme: 'uk', rank: 1, label: 'CTC' }],
  [/\bbpss\b|\bbaseline personnel security\b/i, { scheme: 'uk', rank: 0, label: 'BPSS' }],
  [/\bnppv\s*3\b/i, { scheme: 'uk-police', rank: 3, label: 'NPPV3' }],
  [/\bnppv\s*2\b/i, { scheme: 'uk-police', rank: 2, label: 'NPPV2' }],
  [/\bnppv\s*1\b/i, { scheme: 'uk-police', rank: 1, label: 'NPPV1' }],
];

export function clearanceLevel(name: string): ClearanceLevel | null {
  return LEVELS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** "Security Check (SC) clearance" → "SC"; a name outside the known schemes is kept as written. */
export function canonicalClearance(name: string): string {
  return clearanceLevel(name)?.label ?? name.trim().replace(/\s+/g, ' ');
}

/**
 * Whether holding `held` meets a requirement for `required`: the same or a
 * higher level in the same scheme, or otherwise the same name.
 */
export function meetsClearance(held: string, required: string, sameName: (a: string, b: string) => boolean): boolean {
  const own = clearanceLevel(held);
  const wanted = clearanceLevel(required);
  if (own && wanted) return own.scheme === wanted.scheme && own.rank >= wanted.rank;
  return sameName(held, required);
}
