import { groqApiKey } from '@/lib/settings';
import type { ExtractionResult, LlmProvider, TermCategorization } from './types';

// Default provider for MVP (design doc, Tech Stack & Tool Choices). Plain
// `fetch` against Groq's OpenAI-compatible endpoint rather than an SDK, to
// keep the provider layer dependency-free and easy to mirror for Ollama /
// Claude / OpenAI later.
const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';

export class GroqProvider implements LlmProvider {
  readonly name = 'groq';

  async extractJobPosting(_markdown: string): Promise<ExtractionResult> {
    await this.requireApiKey();
    // TODO(Phase 1): segmentation-aware prompt, schema validation, and span
    // grounding (design doc, "Extraction pipeline").
    throw new Error('GroqProvider.extractJobPosting is not implemented yet (Phase 1).');
  }

  async categorizeTerm(_term: string, _postingContext: string): Promise<TermCategorization> {
    await this.requireApiKey();
    // TODO(Phase 1): categorize-at-promotion prompt (design doc, "Extraction
    // pipeline" step 5).
    throw new Error('GroqProvider.categorizeTerm is not implemented yet (Phase 1).');
  }

  async generateCoverLetter(_jobId: string): Promise<string> {
    await this.requireApiKey();
    throw new Error('GroqProvider.generateCoverLetter is not implemented yet (Phase 2).');
  }

  private async requireApiKey(): Promise<string> {
    const apiKey = await groqApiKey.getValue();
    if (!apiKey) {
      // Design doc, "Decision — every failure degrades to something
      // actionable": no API key is a setup step surfaced on first use, not
      // an error mid-extraction. Callers are expected to check for this
      // before invoking the provider and route the user to Options instead
      // of letting this throw surface as a raw error.
      throw new Error('No Groq API key configured. Set one in the CeeCee options page.');
    }
    return apiKey;
  }
}

/** Reserved for when a real request is wired up in Phase 1. */
export { GROQ_CHAT_COMPLETIONS_URL };
