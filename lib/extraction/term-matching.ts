import type { TaxonomyEntry } from '@/lib/db';

/**
 * Step 2 of the pipeline: find every taxonomy term that appears in the
 * posting, by exact string match, longest match wins (design doc,
 * "Deterministic pass"). No model call, fully repeatable — and the share of
 * a posting resolved here grows as the taxonomy does.
 */

export type MatchableEntry = Pick<TaxonomyEntry, 'id' | 'canonicalName' | 'aliases'> & Partial<Pick<TaxonomyEntry, 'caseSensitive'>>;

export interface TermMatch {
  entryId: string;
  /** Verbatim text as it appeared, never the canonical form (design doc, "Lossless extraction"). */
  surfaceForm: string;
  /** Offset into the text passed to `findTerms`. */
  charOffset: number;
}

interface IndexedTerm {
  entryId: string;
  /**
   * The exact spellings allowed to match, or null when any capitalization
   * does. Short names are always exact — "R", "C" and "Go" otherwise match
   * "r" in a bullet, the "c" in a word, and every "go" — as are entries
   * marked case-sensitive ("Spark", "React"), which can have several
   * allowed spellings ("Llama", "LLaMA").
   */
  exactForms: Set<string> | null;
}

export interface TermMatcher {
  find(text: string, baseOffset?: number): TermMatch[];
  readonly size: number;
}

/**
 * Tokens keep the punctuation that belongs to names — "C++", "C#",
 * "Node.js", ".NET", "CI/CD", "W&B", "Bachelor's" — and drop it when it's
 * just sentence punctuation trailing the word.
 */
const TOKEN_PATTERN = /[\p{L}\p{N}#.+][\p{L}\p{N}#.+_/&'’-]*/gu;

function normalize(text: string): string {
  // Postings mix straight and curly apostrophes, sometimes in the same
  // sentence; both sides are folded so they compare equal.
  return text.replace(/’/g, "'").replace(/\s+/g, ' ').trim();
}

/** Letters only, so "C++" and "C#" count as one-letter names rather than three. */
function isShortName(term: string): boolean {
  return term.replace(/[^\p{L}]/gu, '').length <= 2;
}

interface Token {
  text: string;
  offset: number;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    // Trim punctuation that ends a sentence rather than the name itself.
    const trimmed = match[0].replace(/[.,;:)\]'’-]+$/, '');
    if (trimmed) tokens.push({ text: trimmed, offset: match.index });
  }
  return tokens;
}

/**
 * A term's tokens joined by single spaces, capitalization kept. Built by
 * tokenizing, exactly as posting text is, so whatever the tokenizer skips
 * or trims is treated the same on both sides: "Weights & Biases" in the
 * taxonomy matches "Weights & Biases" in a posting even though the lone
 * "&" is never a token.
 */
function exactForm(surface: string): string {
  return normalize(
    tokenize(surface)
      .map((token) => token.text)
      .join(' '),
  );
}

/** The case-insensitive lookup key for a term. */
export function termMatchKey(surface: string): string {
  return exactForm(surface).toLowerCase();
}

export function buildTermMatcher(entries: readonly MatchableEntry[]): TermMatcher {
  // Several entries can share a key when some are case-sensitive: "Spark"
  // the tool and a case-insensitive "spark" would both live under "spark".
  // Earlier entries take precedence, so an entry never shadows itself
  // through an alias.
  const index = new Map<string, IndexedTerm[]>();
  let maxWords = 1;

  for (const entry of entries) {
    for (const surface of [entry.canonicalName, ...entry.aliases]) {
      const form = exactForm(surface);
      const key = form.toLowerCase();
      if (!key) continue;
      maxWords = Math.max(maxWords, key.split(' ').length);

      const exact = Boolean(entry.caseSensitive) || isShortName(surface);
      const candidates = index.get(key) ?? [];
      let term = candidates.find((candidate) => candidate.entryId === entry.id);
      if (!term) {
        term = { entryId: entry.id, exactForms: exact ? new Set() : null };
        candidates.push(term);
        index.set(key, candidates);
      }
      // One case-insensitive spelling makes every capitalization acceptable.
      if (!exact) term.exactForms = null;
      else term.exactForms?.add(form);
    }
  }

  return {
    size: index.size,
    find(text, baseOffset = 0) {
      const tokens = tokenize(text);
      const matches: TermMatch[] = [];

      for (let i = 0; i < tokens.length; i++) {
        const longest = Math.min(maxWords, tokens.length - i);
        for (let n = longest; n >= 1; n--) {
          const span = tokens.slice(i, i + n);
          const first = span[0]!;
          const last = span[n - 1]!;
          const form = normalize(span.map((token) => token.text).join(' '));
          const candidate = index.get(form.toLowerCase())?.find((term) => !term.exactForms || term.exactForms.has(form));
          if (!candidate) continue;

          const surfaceForm = text.slice(first.offset, last.offset + last.text.length);
          matches.push({ entryId: candidate.entryId, surfaceForm, charOffset: baseOffset + first.offset });
          i += n - 1; // longest match wins: don't rematch inside what was just consumed
          break;
        }
      }

      return matches;
    },
  };
}
