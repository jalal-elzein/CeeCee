import type { TaxonomyEntry } from '@/lib/db';

/**
 * Step 2 of the pipeline: find every taxonomy term that appears in the
 * posting, by exact string match, longest match wins (design doc,
 * "Deterministic pass"). No model call, fully repeatable — and the share of
 * a posting resolved here grows as the taxonomy does.
 */

export type MatchableEntry = Pick<TaxonomyEntry, 'id' | 'canonicalName' | 'aliases'>;

export interface TermMatch {
  entryId: string;
  /** Verbatim text as it appeared, never the canonical form (design doc, "Lossless extraction"). */
  surfaceForm: string;
  /** Offset into the text passed to `findTerms`. */
  charOffset: number;
}

interface IndexedTerm {
  entryId: string;
  wordCount: number;
  /**
   * Short terms must match the source's capitalization: "R", "C" and "Go"
   * otherwise match "r" in a bullet, the "c" in a word, and every "go".
   */
  caseSensitiveSurface: string | null;
}

export interface TermMatcher {
  find(text: string, baseOffset?: number): TermMatch[];
  readonly size: number;
}

/**
 * Tokens keep the punctuation that belongs to names — "C++", "C#",
 * "Node.js", ".NET", "CI/CD", "Bachelor's" — and drop it when it's just
 * sentence punctuation trailing the word.
 */
const TOKEN_PATTERN = /[\p{L}\p{N}#.+][\p{L}\p{N}#.+_/'’-]*/gu;

function normalize(text: string): string {
  // Postings mix straight and curly apostrophes, sometimes in the same
  // sentence; both sides are folded so they compare equal.
  return text.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim();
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

export function buildTermMatcher(entries: readonly MatchableEntry[]): TermMatcher {
  const index = new Map<string, IndexedTerm>();
  let maxWords = 1;

  for (const entry of entries) {
    for (const surface of [entry.canonicalName, ...entry.aliases]) {
      const key = normalize(surface);
      if (!key) continue;
      const wordCount = key.split(' ').length;
      maxWords = Math.max(maxWords, wordCount);
      // First writer wins, so an entry never shadows itself through an alias.
      if (!index.has(key)) {
        index.set(key, { entryId: entry.id, wordCount, caseSensitiveSurface: isShortName(surface) ? surface : null });
      }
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
          const candidate = index.get(normalize(span.map((token) => token.text).join(' ')));
          if (!candidate) continue;

          const surfaceForm = text.slice(first.offset, last.offset + last.text.length);
          if (candidate.caseSensitiveSurface && candidate.caseSensitiveSurface !== surfaceForm) continue;

          matches.push({ entryId: candidate.entryId, surfaceForm, charOffset: baseOffset + first.offset });
          i += n - 1; // longest match wins: don't rematch inside what was just consumed
          break;
        }
      }

      return matches;
    },
  };
}
