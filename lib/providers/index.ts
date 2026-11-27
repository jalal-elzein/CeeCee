import { GroqProvider } from './groq';
import type { LlmProvider } from './types';

// Single seam the rest of the app calls through. Swapping in Ollama/Claude/
// OpenAI later means adding a class here, not touching callers (design doc,
// "Decision — pluggable LLM provider layer").
export function getActiveProvider(): LlmProvider {
  return new GroqProvider();
}

export { LlmError } from './types';
export type {
  AnswerInput,
  AnswerOutput,
  LengthLimit,
  LengthUnit,
  LlmCallOptions,
  LlmErrorKind,
  LlmProvider,
  PostingExtractionInput,
  PostingExtractionOutput,
  PromotionCandidate,
  PromotionDecision,
  PromotionInput,
} from './types';
