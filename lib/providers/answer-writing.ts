import type { UserProfile } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';

/**
 * The writing call's contract (design doc, Phase 2: "job-tailored cover
 * letters and personal statements", built as a general request box): the
 * user asks for something — a cover letter, an answer to an application
 * question — and the model writes it from the posting and the keywords in
 * the user's profile.
 *
 * Only the profile's keyword lists are sent (skills, credentials, fields of
 * study, target roles…): they say what the applicant knows, not where or
 * how they used it, so the model is told to leave bracketed placeholders
 * for those details rather than invent them.
 */

export type LengthUnit = 'words' | 'characters';

export interface LengthLimit {
  amount: number;
  unit: LengthUnit;
}

/** What was extracted from the page, flattened into what a writer needs. */
export interface PostingContext {
  title: string | null;
  company: string | null;
  details: { label: string; value: string }[];
  /** The posting's own words for its experience, education, certification and clearance requirements. */
  requirements: string[];
  requiredSkills: string[];
  preferredSkills: string[];
  /** The posting as markdown. */
  description: string;
}

/** The profile's keyword lists, labelled, with empty lists left out. */
export interface ApplicantContext {
  keywords: { label: string; terms: string[] }[];
}

export interface AnswerInput {
  request: string;
  posting: PostingContext;
  applicant: ApplicantContext;
  limit: LengthLimit | null;
}

export interface AnswerOutput {
  answer: string;
  /** In the limit's unit, or words when there's no limit. */
  length: number;
  /** Still over the limit after asking for a shorter version; the text is never cut to fit. */
  overLimit: boolean;
  model: string;
}

const MAX_DESCRIPTION_CHARS = 10_000;

/** Case-insensitively distinct, keeping the first spelling seen. */
function unique(values: string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of values) if (!seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
  return [...seen.values()];
}

export function postingContextOf(record: JobRecordDraft): PostingContext {
  const visa = record.visaSponsorship && (record.visaSponsorship.status === 'offered' ? 'offered' : 'not offered');
  const details = [
    ['Location', record.location],
    ['Employment type', record.employmentType],
    ['Contract', record.contractType],
    ['Contract length', record.contractLength?.text],
    ['IR35', record.ir35 && `${record.ir35.status} IR35`],
    ['Clearance eligibility', record.clearanceEligibility && (record.clearanceEligibility.level ? `must be eligible for ${record.clearanceEligibility.level}` : 'must be eligible for clearance')],
    ['Seniority', record.seniority],
    ['Industry', record.industry],
    ['About the company', record.companySummary],
    ['Work arrangement', record.workArrangement],
    ['Salary', record.salaryText],
    ['Visa sponsorship', visa],
    ['Posted', record.postedDate],
  ]
    .filter((pair): pair is [string, string] => typeof pair[1] === 'string' && pair[1].trim() !== '')
    .map(([label, value]) => ({ label, value }));

  const termsIn = (section: string) => unique(record.extractedTerms.filter((term) => term.section === section).map((term) => term.surfaceForm));
  return {
    title: record.title,
    company: record.company,
    details,
    requirements: unique(record.hardRequirements.map((requirement) => requirement.evidence ?? '').filter(Boolean)),
    requiredSkills: termsIn('required'),
    preferredSkills: termsIn('preferred'),
    description: record.rawDescription,
  };
}

/**
 * The keyword lists only, which is what Settings says is shared. Years of
 * experience and education level stay in the browser.
 */
export function applicantContextOf(profile: UserProfile): ApplicantContext {
  const lists: [string, string[]][] = [
    ['Target roles', profile.targetJobs.map((job) => job.title)],
    ['Skills and tools', profile.skillsAndTools],
    ['Methods', profile.methods],
    ['Domain knowledge', profile.domainKnowledge],
    ['Credentials', profile.credentials],
    ['Fields of study', profile.fieldsOfStudy],
    ['Security clearances', profile.clearances],
    ['Target industries', profile.targetIndustries],
  ];
  return {
    keywords: lists.map(([label, terms]) => ({ label, terms: unique(terms.filter((term) => term.trim())) })).filter((list) => list.terms.length > 0),
  };
}

export const ANSWER_SYSTEM_PROMPT = `You help a job applicant write for one job application: cover letters, personal statements, answers to application-form questions, short notes to recruiters. You get the applicant's request, the keywords from their profile, and the job posting, with details already extracted from it.

Rules:
- Reply with only the text itself, ready to paste: no preamble, no notes about what you did, no title, no markdown (no headings, bold or bullet symbols unless the request asks for a list).
- Write in the first person as the applicant. Be specific to this role and company, plain and confident. Avoid stock phrases such as "I am writing to express my interest" and "I am excited to apply".
- Ground every claim about the job and the company in the posting. Don't invent facts about the company.
- What you know about the applicant is their profile keywords and anything the request says. You may say they have the skills, credentials and knowledge listed, and should favour the ones the posting asks for. Never claim one they don't list, even if the posting requires it.
- The keywords say what the applicant knows, not where, when or how well. Never invent their name, employers, projects, achievements, years of experience or results. Where the text needs such a detail, write a short placeholder in square brackets saying what belongs there, e.g. [a project where you used PyTorch in production]. Use as few placeholders as the text allows.
- If the request is a question from an application form, answer that question directly.
- A length limit is a hard maximum.`;

const plural = (amount: number, unit: LengthUnit) => (amount === 1 ? unit.slice(0, -1) : unit);

function limitLine(limit: LengthLimit | null): string {
  if (!limit) return 'Length: none given. Use the length that suits the request: a cover letter is usually 250–400 words, a form answer 80–200.';
  const target = Math.max(1, Math.floor(limit.amount * 0.9));
  const hint = limit.unit === 'characters' ? `, about ${Math.max(1, Math.round(limit.amount / 6.5))} words` : '';
  return `Length limit: at most ${limit.amount} ${plural(limit.amount, limit.unit)}${hint}, counting everything. Aim for about ${target}.`;
}

export function buildAnswerUserMessage(input: AnswerInput): string {
  const { posting } = input;
  const lines = [`Request: ${input.request.trim()}`, limitLine(input.limit), '', 'Job:'];
  lines.push(`- Title: ${posting.title ?? 'not identified'}`, `- Company: ${posting.company ?? 'not identified'}`);
  for (const { label, value } of posting.details) lines.push(`- ${label}: ${value}`);
  if (posting.requirements.length > 0) lines.push(`- Stated requirements: ${posting.requirements.join('; ')}`);
  if (posting.requiredSkills.length > 0) lines.push(`- Required skills: ${posting.requiredSkills.join(', ')}`);
  if (posting.preferredSkills.length > 0) lines.push(`- Nice-to-have skills: ${posting.preferredSkills.join(', ')}`);
  lines.push('', 'Applicant’s profile keywords:');
  if (input.applicant.keywords.length === 0) lines.push('- none listed');
  for (const { label, terms } of input.applicant.keywords) lines.push(`- ${label}: ${terms.join(', ')}`);
  lines.push('', `Posting:\n${posting.description.slice(0, MAX_DESCRIPTION_CHARS)}`);
  return lines.join('\n');
}

export const SHORTEN_SYSTEM_PROMPT =
  'You shorten text for a job application. Keep its meaning, its first-person voice and any [bracketed placeholders]. Reply with only the shortened text.';

export function buildShortenUserMessage(text: string, limit: LengthLimit, length: number): string {
  return `This text is ${length} ${plural(length, limit.unit)}. Rewrite it to at most ${limit.amount} ${plural(limit.amount, limit.unit)}, aiming for about ${Math.max(1, Math.floor(limit.amount * 0.85))}.\n\n${text}`;
}

/** Words are runs of non-space; characters are Unicode characters, as most form fields count them. */
export function measure(text: string, unit: LengthUnit): number {
  if (unit === 'characters') return [...text].length;
  return text.split(/\s+/).filter(Boolean).length;
}

/** Strips what models wrap answers in despite being asked not to: code fences and enclosing quotes. */
export function cleanAnswer(reply: string): string {
  let text = reply.trim();
  const fenced = /^```[\w-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1]!.trim();
  const quoted = /^["“]([\s\S]*)["”]$/.exec(text);
  if (quoted && !/["“”]/.test(quoted[1]!)) text = quoted[1]!.trim();
  return text;
}
