// Small, per-browser-profile settings — the API key, provider choice, and
// (from Phase 1) the user profile form. Distinct from job data, which lives
// in IndexedDB (see lib/db): this is config, not corpus. See design doc,
// "Decision — the user supplies their own API key."
import { storage } from '#imports';

export const groqApiKey = storage.defineItem<string>('local:groqApiKey', {
  fallback: '',
});

/** Free text, passed to Groq as typed; blank means the default (see lib/providers/models.ts). */
export const groqModel = storage.defineItem<string>('local:groqModel', {
  fallback: '',
});
