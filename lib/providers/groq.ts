import { groqApiKey, groqModel } from '@/lib/settings';
import {
  ANSWER_SYSTEM_PROMPT,
  buildAnswerUserMessage,
  buildShortenUserMessage,
  cleanAnswer,
  measure,
  SHORTEN_SYSTEM_PROMPT,
  type AnswerInput,
  type AnswerOutput,
} from './answer-writing';
import { resolveGroqModel } from './models';
import { buildPostingUserMessage, parsePostingReply, POSTING_SYSTEM_PROMPT } from './posting-extraction';
import { buildPromotionUserMessage, parsePromotionReply, PROMOTION_SYSTEM_PROMPT } from './term-promotion';
import {
  LlmError,
  type LlmCallOptions,
  type LlmProvider,
  type PostingExtractionInput,
  type PostingExtractionOutput,
  type PromotionDecision,
  type PromotionInput,
} from './types';

// Default provider for MVP (design doc, Tech Stack & Tool Choices). Plain
// `fetch` against Groq's OpenAI-compatible endpoint rather than an SDK, to
// keep the provider layer dependency-free and easy to mirror for Ollama /
// Claude / OpenAI later.
export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';

// Groq counts max_completion_tokens as *reserved* tokens against the
// per-minute limit, so this isn't free headroom: request size is input plus
// this. A reply is ~500–900 tokens of JSON; the rest is reasoning slack for
// reasoning models, which spend completion tokens before answering.
const MAX_COMPLETION_TOKENS = 2048;

/** Writing: a long cover letter is ~600 tokens, plus the same reasoning slack. */
const WRITING_MAX_COMPLETION_TOKENS = 2560;
/** Some variety in wording, so "write another version" gives one. */
const WRITING_TEMPERATURE = 0.7;

/** Longest wait honoured from a 429's Retry-After before giving up instead. */
const MAX_RATE_LIMIT_WAIT_MS = 5_000;

interface GroqDependencies {
  fetch?: typeof fetch;
  getApiKey?: () => Promise<string>;
  getModel?: () => Promise<string>;
}

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

interface Sampling {
  temperature: number;
  maxTokens: number;
}

const JSON_SAMPLING: Sampling = { temperature: 0, maxTokens: MAX_COMPLETION_TOKENS };
const WRITING_SAMPLING: Sampling = { temperature: WRITING_TEMPERATURE, maxTokens: WRITING_MAX_COMPLETION_TOKENS };

type ChatResult = { ok: true; content: string } | { ok: false; status: number; message: string; retryAfterMs: number | null };

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });
}

/**
 * The key's first and last four characters: enough to compare against the
 * Groq console, and the first four show what kind of key it is ("gsk_" for
 * Groq), without showing the secret part.
 */
export const keyHint = (apiKey: string) => {
  const key = apiKey.trim();
  return key.length <= 8 ? '…' : `${key.slice(0, 4)}…${key.slice(-4)}`;
};

/** Groq keys are "gsk_" followed by letters and digits. Anything else is likely another provider's key or an autofilled password. */
export const looksLikeGroqKey = (apiKey: string) => /^gsk_[A-Za-z0-9]+$/.test(apiKey.trim());

const NOT_A_GROQ_KEY = "This doesn't look like a Groq key: those start with gsk_ and contain only letters and digits.";

/**
 * Keeps Groq's own message, adding advice only where it helps. Matching
 * loosely on "model" would mislabel rate-limit errors, whose text names
 * the model.
 */
function describeApiError(status: number, message: string, model: string, apiKey: string): LlmError {
  if (status === 401) {
    const hint = looksLikeGroqKey(apiKey) ? '' : ` ${NOT_A_GROQ_KEY}`;
    return new LlmError('auth', `Groq says the API key is invalid: "${message}". The saved key is ${keyHint(apiKey)}; check it in Settings.${hint}`);
  }
  if (status === 403) return new LlmError('auth', `Groq refused the request (403: "${message}")`);
  if (status === 404 || /does not (exist|support)|no such model|decommissioned|invalid model/i.test(message)) {
    return new LlmError('api', `${message} (model "${model}": check the model ID in Settings)`);
  }
  if (status === 413 || status === 429 || /tokens per minute|rate limit|request too large/i.test(message)) {
    return new LlmError('rate-limit', `${message} (a smaller model such as openai/gpt-oss-20b has more headroom)`);
  }
  return new LlmError('api', message);
}

export class GroqProvider implements LlmProvider {
  readonly name = 'groq';
  private readonly fetch: typeof fetch;
  private readonly getApiKey: () => Promise<string>;
  private readonly getModel: () => Promise<string>;

  constructor(dependencies: GroqDependencies = {}) {
    this.fetch = dependencies.fetch ?? ((...args) => globalThis.fetch(...args));
    this.getApiKey = dependencies.getApiKey ?? (() => groqApiKey.getValue());
    this.getModel = dependencies.getModel ?? (() => groqModel.getValue());
  }

  async extractJobPosting(input: PostingExtractionInput, options: LlmCallOptions = {}): Promise<PostingExtractionOutput & { model: string }> {
    const { value, model } = await this.requestJson(POSTING_SYSTEM_PROMPT, buildPostingUserMessage(input), parsePostingReply, options);
    return { ...value, model };
  }

  async promoteTerms(input: PromotionInput, options: LlmCallOptions = {}): Promise<PromotionDecision[]> {
    const { value } = await this.requestJson(PROMOTION_SYSTEM_PROMPT, buildPromotionUserMessage(input), parsePromotionReply, options);
    return value;
  }

  /**
   * Writes what the user asked for from the posting. A limit is checked,
   * not trusted: an answer over it gets one request to shorten it (the
   * text alone, not the posting again, to stay inside Groq's per-minute
   * token budget), and one still over is returned flagged, never cut.
   */
  async writeAnswer(input: AnswerInput, options: LlmCallOptions = {}): Promise<AnswerOutput> {
    const { apiKey, model } = await this.credentials();
    const unit = input.limit?.unit ?? 'words';
    const write = async (messages: ChatMessage[]) => {
      for (let attempt = 0; ; attempt++) {
        const text = cleanAnswer(await this.send(apiKey, model, messages, WRITING_SAMPLING, options));
        if (text) return text;
        if (attempt >= 1) throw new LlmError('malformed', 'Groq sent back an empty answer.');
      }
    };

    let answer = await write([
      { role: 'system', content: ANSWER_SYSTEM_PROMPT },
      { role: 'user', content: buildAnswerUserMessage(input) },
    ]);
    let length = measure(answer, unit);
    if (input.limit && length > input.limit.amount) {
      const shorter = await write([
        { role: 'system', content: SHORTEN_SYSTEM_PROMPT },
        { role: 'user', content: buildShortenUserMessage(answer, input.limit, length) },
      ]);
      const shorterLength = measure(shorter, unit);
      if (shorterLength < length) {
        answer = shorter;
        length = shorterLength;
      }
    }
    return { answer, length, overLimit: input.limit !== null && length > input.limit.amount, model };
  }

  private async credentials(): Promise<{ apiKey: string; model: string }> {
    const apiKey = (await this.getApiKey()).trim();
    if (!apiKey) throw new LlmError('no-key', 'No Groq API key is set.');
    return { apiKey, model: resolveGroqModel(await this.getModel()) };
  }

  /** One JSON request; a malformed reply is asked for once more. */
  private async requestJson<T>(
    system: string,
    user: string,
    parse: (reply: string) => T | null,
    options: LlmCallOptions,
  ): Promise<{ value: T; model: string }> {
    const { apiKey, model } = await this.credentials();
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
    for (let attempt = 0; ; attempt++) {
      const parsed = parse(await this.send(apiKey, model, messages, JSON_SAMPLING, options));
      if (parsed) return { value: parsed, model };
      if (attempt >= 1) throw new LlmError('malformed', "Groq's reply wasn't in the expected format.");
    }
  }

  /** One completion's text. A rate limit is waited out once if Groq says it will clear soon. */
  private async send(apiKey: string, model: string, messages: ChatMessage[], sampling: Sampling, options: LlmCallOptions): Promise<string> {
    let rateLimitRetries = 1;
    for (;;) {
      const result = await this.complete(apiKey, model, messages, sampling, options.signal);
      if (result.ok) return result.content;
      const canWait = result.status === 429 && rateLimitRetries > 0 && result.retryAfterMs !== null && result.retryAfterMs <= MAX_RATE_LIMIT_WAIT_MS;
      if (!canWait) throw describeApiError(result.status, result.message, model, apiKey);
      rateLimitRetries -= 1;
      await this.wait(result.retryAfterMs!, options.signal);
    }
  }

  private async wait(ms: number, signal?: AbortSignal): Promise<void> {
    try {
      await sleep(ms, signal);
    } catch {
      throw new LlmError('timeout', 'Groq took too long to reply.');
    }
  }

  /**
   * One chat completion. Reasoning parameters keep chain-of-thought out of
   * the content so it can't corrupt the JSON; the model is free text, so
   * whether it reasons isn't known in advance — they're sent, and dropped if
   * Groq rejects them.
   */
  private async complete(apiKey: string, model: string, messages: ChatMessage[], sampling: Sampling, signal?: AbortSignal): Promise<ChatResult> {
    const body = { model, messages, temperature: sampling.temperature, max_completion_tokens: sampling.maxTokens };
    const result = await this.post(apiKey, { ...body, reasoning_format: 'hidden', reasoning_effort: 'low' }, signal);
    if (!result.ok && result.status === 400 && /reasoning/i.test(result.message)) return this.post(apiKey, body, signal);
    return result;
  }

  private async post(apiKey: string, body: object, signal?: AbortSignal): Promise<ChatResult> {
    let response: Response;
    try {
      response = await this.fetch(GROQ_CHAT_COMPLETIONS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError'))) {
        throw new LlmError('timeout', 'Groq took too long to reply.');
      }
      throw new LlmError('network', "Couldn't reach Groq. Check your connection.");
    }

    if (response.ok) {
      const json = (await response.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null;
      return { ok: true, content: json?.choices?.[0]?.message?.content ?? '' };
    }

    let message = `Groq API error ${response.status}`;
    try {
      const error = (await response.json()) as { error?: { message?: string } };
      message = error.error?.message || message;
    } catch {
      // Keep the status-only message.
    }
    const retryAfter = Number.parseFloat(response.headers.get('retry-after') ?? '');
    return { ok: false, status: response.status, message, retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : null };
  }

  /**
   * Checks a key and model without spending completion tokens: lists the
   * models the key can use. For the Settings page, with whatever is typed
   * there, before it's saved.
   */
  async testConnection(apiKey: string, modelId: string): Promise<{ ok: boolean; message: string }> {
    const key = apiKey.trim();
    if (!key) return { ok: false, message: 'Enter an API key first.' };
    const model = resolveGroqModel(modelId);

    let response: Response;
    try {
      response = await this.fetch(GROQ_MODELS_URL, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    } catch {
      return { ok: false, message: "Couldn't reach Groq. Check your connection." };
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      return { ok: false, message: describeApiError(response.status, body?.error?.message ?? `HTTP ${response.status}`, model, key).message };
    }

    const body = (await response.json().catch(() => null)) as { data?: { id?: string }[] } | null;
    const available = new Set((body?.data ?? []).map((entry) => entry.id));
    return available.has(model)
      ? { ok: true, message: `The key works, and ${model} is available.` }
      : { ok: false, message: `The key works, but ${model} isn't in Groq's model list for this key. Check the model ID.` };
  }
}
