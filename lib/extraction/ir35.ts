import type { Ir35Status } from '@/lib/db';

/**
 * IR35 status from the posting's own words, without the model. UK contract
 * postings state it in a handful of fixed phrasings ("outside IR35",
 * "Inside of IR35", "IR35 status: outside"), so a rule catches it reliably
 * even with no API key. The full read's answer wins when it has one; this
 * fills in when it doesn't.
 *
 * A posting that says both ("whether inside or outside IR35") states no
 * status, so this returns null rather than guess.
 */

const STATUS_FIRST = /\b(inside|outside)\s+(?:of\s+)?(?:the\s+)?IR\s?35\b/gi;
const IR35_FIRST = /\bIR\s?35(?:\s+(?:status|determination))?\s*(?::|-|–|—|=|\bis\b|\bdetermined\b|\bdetermination\b)?\s*(inside|outside)\b/gi;

/** "inside or outside IR35", "inside/outside of IR35": naming both states neither. */
const BOTH = /\b(?:inside|outside)\s*(?:or|and|\/)\s*(?:inside|outside)\s+(?:of\s+)?(?:the\s+)?IR\s?35\b/i;

export function detectIr35(text: string): Ir35Status | null {
  if (BOTH.test(text)) return null;
  const found = [...text.matchAll(STATUS_FIRST), ...text.matchAll(IR35_FIRST)].sort((a, b) => a.index - b.index);
  if (found.length === 0) return null;
  const statuses = new Set(found.map((match) => match[1]!.toLowerCase()));
  if (statuses.size > 1) return null;
  return { status: [...statuses][0] as Ir35Status['status'], evidence: found[0]![0] };
}
