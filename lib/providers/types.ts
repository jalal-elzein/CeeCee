// One interface for extraction, categorization, and (Phase 2) cover-letter
// generation. See design doc, "Decision — pluggable LLM provider layer."
// Groq is the only implementation for MVP; Ollama/Claude/OpenAI are meant to
// satisfy this same interface later without touching call sites.
import type { AnswerInput, AnswerOutput } from './answer-writing';
import type { PostingExtractionInput, PostingExtractionOutput } from './posting-extraction';
import type { PromotionDecision, PromotionInput } from './term-promotion';

export type { AnswerInput, AnswerOutput, ApplicantContext, LengthLimit, LengthUnit, PostingContext } from './answer-writing';
export type { PostingExtractionInput, PostingExtractionOutput } from './posting-extraction';
export type { PromotionCandidate, PromotionDecision, PromotionInput } from './term-promotion';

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

  /**
   * Decides how candidates seen in enough postings enter the vocabulary, in
   * one call for all of them — once per term, never per posting (design
   * doc, Extraction pipeline step 5). Throws `LlmError`.
   */
  promoteTerms(input: PromotionInput, options?: LlmCallOptions): Promise<PromotionDecision[]>;

  /**
   * Writes what the user asked for — a cover letter, an answer to an
   * application question — from the posting and the profile's keywords,
   * within an optional length limit (design doc, "Writing help is a request box"). Throws `LlmError`.
   */
  writeAnswer(input: AnswerInput, options?: LlmCallOptions): Promise<AnswerOutput>;
}
