// One interface for extraction, categorization, and (Phase 2) cover-letter
// generation. See design doc, "Decision — pluggable LLM provider layer."
// Groq is the only implementation for MVP; Ollama/Claude/OpenAI are meant to
// satisfy this same interface later without touching call sites.

/**
 * Phase 1 will replace this with the full extraction schema (job fields,
 * hard requirements, extracted terms with span-grounded offsets — see
 * design doc, "Extraction pipeline" and "Schema sketch"). Left minimal here
 * because the provider *interface* is the Phase 0 deliverable, not the
 * schema itself.
 */
export interface ExtractionResult {
  raw: unknown;
}

export interface TermCategorization {
  category: 'tool' | 'credential' | 'method' | 'domain' | 'interpersonal';
  aliases: string[];
}

export interface LlmProvider {
  readonly name: string;

  /** Segmented posting markdown in, span-grounded extraction out (design doc, Extraction pipeline steps 3-4). */
  extractJobPosting(markdown: string): Promise<ExtractionResult>;

  /** Runs once per promoted candidate, not per posting (design doc, Extraction pipeline step 5). */
  categorizeTerm(term: string, postingContext: string): Promise<TermCategorization>;

  /** Phase 2. */
  generateCoverLetter(jobId: string): Promise<string>;
}
