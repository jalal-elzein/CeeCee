import { describe, expect, it, vi } from 'vitest';
import type { UserProfile } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import { applicantContextOf, buildAnswerUserMessage, cleanAnswer, measure, postingContextOf, type AnswerInput } from './answer-writing';
import { GroqProvider } from './groq';
import { LlmError } from './types';

const RECORD = {
  id: 'job',
  title: 'Machine Learning Engineer',
  company: 'Acme',
  location: 'Zürich',
  workArrangement: 'hybrid',
  salaryText: 'CHF 120k–140k',
  visaSponsorship: { status: 'offered', evidence: 'We sponsor visas' },
  rawDescription: 'Build recommender systems with PyTorch. Kubernetes is a plus.',
  hardRequirements: [
    { dimension: 'yoe', minimum: 3, preferred: null, evidence: '3+ years of experience' },
    { dimension: 'education', minimum: 'bachelor', preferred: null },
  ],
  extractedTerms: [
    { surfaceForm: 'PyTorch', charOffset: 0, section: 'required' },
    { surfaceForm: 'pytorch', charOffset: 10, section: 'required' },
    { surfaceForm: 'Kubernetes', charOffset: 20, section: 'preferred' },
  ],
} as unknown as JobRecordDraft;

const PROFILE: UserProfile = {
  id: 'singleton',
  skillsAndTools: ['Python', 'PyTorch', 'python', ' '],
  credentials: [],
  methods: ['A/B testing'],
  domainKnowledge: ['recommender systems'],
  educationLevel: 'master',
  fieldsOfStudy: ['Computer Science'],
  yearsOfExperience: 4,
  clearances: [],
  targetJobs: [{ title: 'Machine Learning Engineer', occupations: [{ code: '15-2051.00', title: 'Data Scientists' }] }],
  targetIndustries: [],
};

const input = (overrides: Partial<AnswerInput> = {}): AnswerInput => ({
  request: 'Why do you want to work here?',
  posting: postingContextOf(RECORD),
  applicant: applicantContextOf(PROFILE),
  limit: null,
  ...overrides,
});

describe('postingContextOf', () => {
  it('flattens what was extracted, keeping the posting’s own words for requirements', () => {
    const context = postingContextOf(RECORD);
    expect(context).toMatchObject({ title: 'Machine Learning Engineer', company: 'Acme', requiredSkills: ['PyTorch'], preferredSkills: ['Kubernetes'] });
    expect(context.requiredSkills).toHaveLength(1);
    expect(context.requirements).toEqual(['3+ years of experience']);
    expect(context.details).toEqual([
      { label: 'Location', value: 'Zürich' },
      { label: 'Work arrangement', value: 'hybrid' },
      { label: 'Salary', value: 'CHF 120k–140k' },
      { label: 'Visa sponsorship', value: 'offered' },
    ]);
  });
});

describe('applicantContextOf', () => {
  it('takes the profile’s keyword lists, labelled, dropping empty ones and duplicates', () => {
    expect(applicantContextOf(PROFILE).keywords).toEqual([
      { label: 'Target roles', terms: ['Machine Learning Engineer'] },
      { label: 'Skills and tools', terms: ['Python', 'PyTorch'] },
      { label: 'Methods', terms: ['A/B testing'] },
      { label: 'Domain knowledge', terms: ['recommender systems'] },
      { label: 'Fields of study', terms: ['Computer Science'] },
    ]);
  });

  it('sends nothing but keywords: not years of experience, education level or occupation codes', () => {
    const sent = JSON.stringify(applicantContextOf(PROFILE));
    expect(sent).not.toMatch(/master|15-2051|"4"|Data Scientists/);
  });
});

describe('buildAnswerUserMessage', () => {
  it('carries the request, the extracted details and the posting', () => {
    const message = buildAnswerUserMessage(input());
    expect(message).toContain('Request: Why do you want to work here?');
    expect(message).toContain('- Company: Acme');
    expect(message).toContain('- Stated requirements: 3+ years of experience');
    expect(message).toContain('- Nice-to-have skills: Kubernetes');
    expect(message).toContain('Build recommender systems with PyTorch.');
    expect(message).toContain('Length: none given');
  });

  it('lists the applicant’s keywords, or says there are none', () => {
    expect(buildAnswerUserMessage(input())).toContain(
      'Applicant’s profile keywords:\n- Target roles: Machine Learning Engineer\n- Skills and tools: Python, PyTorch',
    );
    expect(buildAnswerUserMessage(input({ applicant: { keywords: [] } }))).toContain('Applicant’s profile keywords:\n- none listed');
  });

  it('states a limit as a maximum and aims under it', () => {
    expect(buildAnswerUserMessage(input({ limit: { amount: 150, unit: 'words' } }))).toContain('at most 150 words, counting everything. Aim for about 135.');
    expect(buildAnswerUserMessage(input({ limit: { amount: 650, unit: 'characters' } }))).toContain('at most 650 characters, about 100 words');
  });

  it('says so when the title or company wasn’t found', () => {
    const message = buildAnswerUserMessage(input({ posting: { ...postingContextOf(RECORD), title: null, company: null } }));
    expect(message).toContain('- Title: not identified');
    expect(message).toContain('- Company: not identified');
  });
});

describe('measure', () => {
  it('counts words and characters as form fields do', () => {
    expect(measure('  I build   things.\nDaily. ', 'words')).toBe(4);
    expect(measure('', 'words')).toBe(0);
    expect(measure('Zürich ✓', 'characters')).toBe(8);
  });
});

describe('cleanAnswer', () => {
  it('unwraps code fences and enclosing quotes', () => {
    expect(cleanAnswer('```text\nDear team,\n\nHello.\n```')).toBe('Dear team,\n\nHello.');
    expect(cleanAnswer('"I want to join because…"')).toBe('I want to join because…');
  });

  it('leaves quotes that belong to the text', () => {
    expect(cleanAnswer('"Ship fast" is your motto, and "learn fast" is mine.')).toBe('"Ship fast" is your motto, and "learn fast" is mine.');
  });
});

const reply = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });

function provider(responses: Response[], apiKey = 'gsk_test') {
  const fetch = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    return next;
  });
  const groq = new GroqProvider({ fetch: fetch as unknown as typeof globalThis.fetch, getApiKey: async () => apiKey, getModel: async () => '' });
  const bodies = () => fetch.mock.calls.map((call) => JSON.parse(String((call as unknown as [unknown, RequestInit])[1].body)));
  return { groq, fetch, bodies };
}

const words = (count: number) => Array.from({ length: count }, (_, index) => `word${index}`).join(' ');

describe('GroqProvider.writeAnswer', () => {
  it('writes from the posting with some variety in wording', async () => {
    const { groq, bodies } = provider([reply('Because Acme builds recommender systems at scale.')]);
    const output = await groq.writeAnswer(input());
    expect(output).toMatchObject({ answer: 'Because Acme builds recommender systems at scale.', length: 7, overLimit: false });
    expect(bodies()[0]).toMatchObject({ temperature: 0.7 });
    expect(bodies()[0].messages[1].content).toContain('Build recommender systems with PyTorch.');
  });

  it('asks once for a shorter version when over the limit, sending the text but not the posting again', async () => {
    const { groq, bodies } = provider([reply(words(130)), reply(words(95))]);
    const output = await groq.writeAnswer(input({ limit: { amount: 100, unit: 'words' } }));
    expect(output).toMatchObject({ length: 95, overLimit: false });
    expect(bodies()).toHaveLength(2);
    const shorten = bodies()[1].messages[1].content as string;
    expect(shorten).toContain('This text is 130 words. Rewrite it to at most 100 words');
    expect(shorten).not.toContain('Build recommender systems');
  });

  it('flags an answer still over the limit rather than cutting it, keeping the shorter of the two', async () => {
    const { groq } = provider([reply(words(130)), reply(words(110))]);
    const output = await groq.writeAnswer(input({ limit: { amount: 100, unit: 'words' } }));
    expect(output).toMatchObject({ length: 110, overLimit: true });
    expect(output.answer).toBe(words(110));

    const longer = provider([reply(words(130)), reply(words(140))]);
    expect((await longer.groq.writeAnswer(input({ limit: { amount: 100, unit: 'words' } }))).length).toBe(130);
  });

  it('doesn’t shorten an answer already within the limit', async () => {
    const { groq, fetch } = provider([reply(words(80))]);
    await groq.writeAnswer(input({ limit: { amount: 100, unit: 'words' } }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('asks again after an empty reply, then gives up', async () => {
    expect((await provider([reply(''), reply('An answer.')]).groq.writeAnswer(input())).answer).toBe('An answer.');
    await expect(provider([reply('  '), reply('```\n```')]).groq.writeAnswer(input())).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('needs a key', async () => {
    await expect(provider([], '').groq.writeAnswer(input())).rejects.toBeInstanceOf(LlmError);
  });
});
