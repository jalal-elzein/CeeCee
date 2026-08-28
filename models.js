// Model handling. The model is a free-text field because Groq's catalogue changes
// on its own schedule — whatever the user types is passed through to the API
// unchanged, so a new model never needs an extension update.

const DEFAULT_MODEL = 'openai/gpt-oss-120b';

// Groq's own recommended replacements for models it has retired. Used once, to
// migrate a value saved before the retirement; it is not an allow-list.
const RETIRED_MODELS = {
  'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
  'llama-3.1-8b-instant':    'openai/gpt-oss-20b',
  'mixtral-8x7b-32768':      'openai/gpt-oss-120b',
};

// Empty falls back to the default and known-retired IDs are upgraded. Anything
// else is returned as typed — an unrecognised ID is assumed to be newer than
// this code, not wrong.
function resolveModel(id) {
  const trimmed = (id || '').trim();
  if (!trimmed) return DEFAULT_MODEL;
  return RETIRED_MODELS[trimmed] || trimmed;
}

// Chat-capable models from GET /openai/v1/models. The endpoint also returns
// whisper, TTS and guard models, which would fail as a chat completion.
const NON_CHAT_MODEL_PATTERN = /whisper|orpheus|tts|prompt-guard|safeguard|embed/i;

function isChatModel(id) {
  return !NON_CHAT_MODEL_PATTERN.test(id);
}
