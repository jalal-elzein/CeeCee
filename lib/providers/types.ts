// One interface for extraction, categorization, and (Phase 2) cover-letter
// generation. See design doc, "Decision — pluggable LLM provider layer."
// Groq is the only implementation for MVP; Ollama/Claude/OpenAI are meant to
// satisfy this same interface later without touching call sites.
import type { PostingExtractionInput, PostingExtractionOutput } from './posting-extraction';

export type { PostingExtractionInput, PostingExtractionOutput } from './posting-extraction';

export interface TermCategorization {
  category: 'tool' | 'credential' | 'method' | 'domain' | 'interpersonal';
  aliases: string[];
}

/**
 * Why a provider call failed, each with its own response (design doc,
 * "Decision — every failure degrades to something actionable"):
 * `no-key` is a setup step, not an error; the rest leave the rule-based
 * result showing, with `message` saying what went wrong.
 */
export type LlmErrorKind = 'no-key' | 'auth' | 'rate-limit' | 'timeout' | 'network' | 'malformed' | 'api';

export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export interface LlmCallOptions {
  /** Aborts the call, including any retry wait. */
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly name: string;

  /** Posting in, validated reply out — terms and requirements not yet grounded (design doc, Extraction pipeline steps 3–4). Throws `LlmError`. */
  extractJobPosting(input: PostingExtractionInput, options?: LlmCallOptions): Promise<PostingExtractionOutput & { model: string }>;

  /** Runs once per promoted candidate, not per posting (design doc, Extraction pipeline step 5). */
  categorizeTerm(term: string, postingContext: string): Promise<TermCategorization>;

  /** Phase 2. */
  generateCoverLetter(jobId: string): Promise<string>;
}
