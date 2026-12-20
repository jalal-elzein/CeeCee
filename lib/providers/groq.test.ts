import { describe, expect, it, vi } from 'vitest';
import { GroqProvider } from './groq';
import { resolveGroqModel } from './models';
import { normalizeEducation, parsePostingReply } from './posting-extraction';
import { LlmError } from './types';

const INPUT = { pageTitle: 'Data Engineer | Acme', head: '', description: 'We need Python.', knownTerms: ['Python'] };

const reply = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const failure = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { message } }), { status, headers });

const GOOD = JSON.stringify({ terms: ['dbt'], hardRequirements: [], fields: {} });

function provider(responses: (Response | Error)[], options: { apiKey?: string; model?: string } = {}) {
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  });
  const groq = new GroqProvider({
    fetch: fetch as unknown as typeof globalThis.fetch,
    getApiKey: async () => options.apiKey ?? 'gsk_test',
    getModel: async () => options.model ?? '',
  });
  const bodies = () => fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  return { groq, fetch, bodies };
}

const kindOf = (promise: Promise<unknown>) => promise.then(() => 'resolved', (error: unknown) => (error instanceof LlmError ? error.kind : 'other'));

describe('parsePostingReply', () => {
  it('names clearances by level, and keeps eligibility for one apart from holding one', () => {
    const parsed = parsePostingReply(
      JSON.stringify({
        terms: [],
        hardRequirements: [{ dimension: 'clearance', minimum: ['Security Check (SC) clearance', 'SC'], preferred: ['Developed Vetting'], evidence: 'SC clearance' }],
        fields: { clearanceEligibility: { level: 'security check', evidence: 'Must be eligible for SC clearance' } },
      }),
    );
    expect(parsed?.hardRequirements).toEqual([{ dimension: 'clearance', minimum: ['SC'], preferred: ['DV'], evidence: 'SC clearance' }]);
    expect(parsed?.fields.clearanceEligibility).toEqual({ level: 'SC', evidence: 'Must be eligible for SC clearance' });
    const noEvidence = parsePostingReply(JSON.stringify({ terms: [], hardRequirements: [], fields: { clearanceEligibility: { level: 'SC' } } }));
    expect(noEvidence?.fields.clearanceEligibility).toBeNull();
  });

  it('reads IR35 and the contract length, dropping malformed ones', () => {
    const parse = (fields: object) => parsePostingReply(JSON.stringify({ terms: [], hardRequirements: [], fields }))?.fields;
    expect(parse({ ir35: { status: 'Outside', evidence: 'Outside IR35' }, contractLength: { text: '6-month contract', months: '6' } })).toMatchObject({
      ir35: { status: 'outside', evidence: 'Outside IR35' },
      contractLength: { text: '6-month contract', months: 6 },
    });
    expect(parse({ ir35: { status: 'maybe', evidence: 'IR35 TBC' }, contractLength: { text: 'ongoing', months: 999 } })).toMatchObject({
      ir35: null,
      contractLength: { text: 'ongoing', months: null },
    });
    expect(parse({ ir35: { status: 'inside' }, contractLength: { months: 3 } })).toMatchObject({ ir35: null, contractLength: null });
  });

  it('reads the contract type, industry and company summary', () => {
    const parsed = parsePostingReply(
      JSON.stringify({
        terms: [],
        hardRequirements: [],
        fields: { employmentType: 'Full-time', contractType: 'Permanent', industry: ' Fintech ', companySummary: 'Acme builds payment software for small shops.' },
      }),
    );
    expect(parsed?.fields).toMatchObject({
      employmentType: 'Full-time',
      contractType: 'Permanent',
      industry: 'Fintech',
      companySummary: 'Acme builds payment software for small shops.',
    });
    expect(parsePostingReply(GOOD)?.fields).toMatchObject({ contractType: null, industry: null, companySummary: null });
  });

  it('reads the JSON object even with prose around it', () => {
    expect(parsePostingReply(`Here you go:\n${GOOD}\nHope that helps {}`)?.terms).toEqual(['dbt']);
  });

  it('rejects replies without the expected shape', () => {
    expect(parsePostingReply('no json here')).toBeNull();
    expect(parsePostingReply('{"terms": "dbt"}')).toBeNull();
  });

  it('drops malformed items rather than the whole reply', () => {
    const parsed = parsePostingReply(
      JSON.stringify({
        terms: ['dbt', '', 42, 'dbt'],
        hardRequirements: [
          { dimension: 'yoe', minimum: '3+', preferred: null, evidence: '3+ years' },
          { dimension: 'yoe', minimum: 3 },
          { dimension: 'salary', minimum: 1, evidence: 'x' },
        ],
        fields: { title: ' Data Engineer ', salary: { text: '£60k', min: '60,000', max: null, currency: 'GBP' } },
      }),
    );
    expect(parsed?.terms).toEqual(['dbt']);
    expect(parsed?.hardRequirements).toEqual([{ dimension: 'yoe', minimum: 3, preferred: null, evidence: '3+ years' }]);
    expect(parsed?.fields).toMatchObject({ title: 'Data Engineer', salary: { text: '£60k', min: 60000, max: null, currency: 'GBP' } });
  });

  it('reads work arrangement and visa sponsorship', () => {
    const parsed = parsePostingReply(
      JSON.stringify({
        terms: [],
        hardRequirements: [],
        fields: { workArrangement: 'Hybrid (3 days in office)', visaSponsorship: { status: 'not-offered', evidence: 'We cannot sponsor visas' } },
      }),
    );
    expect(parsed?.fields).toMatchObject({ workArrangement: 'hybrid', visaSponsorship: { status: 'not-offered', evidence: 'We cannot sponsor visas' } });
  });

  it('drops visa sponsorship without evidence or a clear answer', () => {
    const fields = (visaSponsorship: unknown) =>
      parsePostingReply(JSON.stringify({ terms: [], hardRequirements: [], fields: { visaSponsorship } }))?.fields.visaSponsorship;
    expect(fields({ status: 'offered' })).toBeNull();
    expect(fields({ status: 'maybe', evidence: 'Visa support may be available' })).toBeNull();
    expect(fields({ status: true, evidence: 'Visa sponsorship available' })).toEqual({ status: 'offered', evidence: 'Visa sponsorship available' });
  });

  it('reads education however it is written', () => {
    expect(['bachelor', "Bachelor's degree", 'BSc', 'MSc', 'PhD', 'high school', 'astrophysics'].map(normalizeEducation)).toEqual([
      'bachelor',
      'bachelor',
      'bachelor',
      'master',
      'doctorate',
      'high_school',
      null,
    ]);
  });
});

describe('resolveGroqModel', () => {
  it('defaults when blank, upgrades retired IDs, and passes anything else through', () => {
    expect(resolveGroqModel('  ')).toBe('openai/gpt-oss-120b');
    expect(resolveGroqModel('llama-3.3-70b-versatile')).toBe('openai/gpt-oss-120b');
    expect(resolveGroqModel('some/new-model')).toBe('some/new-model');
  });
});

describe('GroqProvider.extractJobPosting', () => {
  it('returns the parsed reply and the model used', async () => {
    const { groq, bodies } = provider([reply(GOOD)], { model: 'llama-3.1-8b-instant' });
    expect(await groq.extractJobPosting(INPUT)).toMatchObject({ terms: ['dbt'], model: 'openai/gpt-oss-20b' });
    expect(bodies()[0]).toMatchObject({ model: 'openai/gpt-oss-20b', temperature: 0, reasoning_format: 'hidden' });
  });

  it('sends the posting and the terms already found', () => {
    const { groq, bodies } = provider([reply(GOOD)]);
    return groq.extractJobPosting(INPUT).then(() => {
      const user = bodies()[0].messages[1].content as string;
      expect(user).toContain('We need Python.');
      expect(user).toContain("Already found (don't repeat): Python");
    });
  });

  it('retries without reasoning parameters when the model rejects them', async () => {
    const { groq, bodies } = provider([failure(400, 'reasoning_format is not supported'), reply(GOOD)]);
    await groq.extractJobPosting(INPUT);
    expect(bodies()[1]).not.toHaveProperty('reasoning_format');
  });

  it('asks again once after a malformed reply', async () => {
    const { groq, fetch } = provider([reply('sorry, no'), reply(GOOD)]);
    expect((await groq.extractJobPosting(INPUT)).terms).toEqual(['dbt']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('gives up after a second malformed reply', async () => {
    const { groq } = provider([reply('nope'), reply('still nope')]);
    expect(await kindOf(groq.extractJobPosting(INPUT))).toBe('malformed');
  });

  it('waits out a short rate limit once', async () => {
    const { groq, fetch } = provider([failure(429, 'Rate limit reached', { 'retry-after': '0.01' }), reply(GOOD)]);
    expect((await groq.extractJobPosting(INPUT)).terms).toEqual(['dbt']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reports a long rate limit rather than waiting', async () => {
    const { groq, fetch } = provider([failure(429, 'Rate limit reached', { 'retry-after': '60' })]);
    expect(await kindOf(groq.extractJobPosting(INPUT))).toBe('rate-limit');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps Groq's message and the key's ends on an invalid key", async () => {
    const { groq } = provider([failure(401, 'Invalid API Key')], { apiKey: 'gsk_abcdWXYZ' });
    await expect(groq.extractJobPosting(INPUT)).rejects.toThrow(/Invalid API Key.*gsk_…WXYZ/);
  });

  it("says so when the key can't be a Groq key", async () => {
    const { groq } = provider([failure(401, 'Invalid API Key')], { apiKey: 'sk-ant-api03-abc-WXYZ' });
    await expect(groq.extractJobPosting(INPUT)).rejects.toThrow(/sk-a…WXYZ.*doesn't look like a Groq key/);
  });

  it('tells a refused request apart from an invalid key', async () => {
    const { groq } = provider([failure(403, 'Organization restricted')]);
    await expect(groq.extractJobPosting(INPUT)).rejects.toThrow(/403.*Organization restricted/);
  });

  it('classifies other failures', async () => {
    expect(await kindOf(provider([], { apiKey: ' ' }).groq.extractJobPosting(INPUT))).toBe('no-key');
    expect(await kindOf(provider([failure(401, 'Invalid API Key')]).groq.extractJobPosting(INPUT))).toBe('auth');
    expect(await kindOf(provider([failure(404, 'The model `x` does not exist')]).groq.extractJobPosting(INPUT))).toBe('api');
    expect(await kindOf(provider([new TypeError('Failed to fetch')]).groq.extractJobPosting(INPUT))).toBe('network');
  });

  describe('testConnection', () => {
    const models = (...ids: string[]) => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });

    it('confirms a working key and an available model', async () => {
      const result = await provider([models('openai/gpt-oss-120b')]).groq.testConnection('gsk_x', '');
      expect(result).toEqual({ ok: true, message: 'The key works, and openai/gpt-oss-120b is available.' });
    });

    it('flags a model the key cannot use', async () => {
      expect((await provider([models('openai/gpt-oss-120b')]).groq.testConnection('gsk_x', 'made/up')).ok).toBe(false);
    });

    it("reports Groq's reason for an invalid key", async () => {
      const result = await provider([failure(401, 'Invalid API Key')]).groq.testConnection('gsk_abcdef1234', '');
      expect(result.message).toMatch(/Invalid API Key.*gsk_…1234/);
    });
  });

  it('reports a timeout when the signal aborts', async () => {
    const { groq } = provider([reply(GOOD)]);
    expect(await kindOf(groq.extractJobPosting(INPUT, { signal: AbortSignal.abort() }))).toBe('timeout');
  });
});
