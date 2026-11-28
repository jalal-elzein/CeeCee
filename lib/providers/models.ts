/**
 * The model is free text because Groq's catalogue changes on its own
 * schedule: whatever the user types is passed through unchanged, so a new
 * model never needs an extension update.
 */
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';

/**
 * Groq's recommended replacements for models it has retired. Upgrades a
 * value saved before the retirement; it is not an allow-list.
 */
const RETIRED_MODELS: Record<string, string> = {
  'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
  'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
  'mixtral-8x7b-32768': 'openai/gpt-oss-120b',
};

/** Blank gives the default and retired IDs are upgraded; anything else is assumed newer than this code, not wrong. */
export function resolveGroqModel(id: string | null | undefined): string {
  const trimmed = (id ?? '').trim();
  if (!trimmed) return DEFAULT_GROQ_MODEL;
  return RETIRED_MODELS[trimmed] ?? trimmed;
}
