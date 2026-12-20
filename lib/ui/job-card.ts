import type { Score } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import type { LlmStatus } from '@/lib/jobs/extract';
import type { ExtractOutcome } from '@/lib/jobs/store';
import type { PromotionSummary } from '@/lib/taxonomy/promotion';
import { element } from './dom';
import { renderMatchGroups, renderScoreSummary } from './score-panel';

/**
 * The popup's card for an extracted posting: title and company, the
 * job's facts as pills, the two match rings, what the company does, and
 * the posting's skills sorted into matched, equivalent and missing.
 *
 * Nothing is invented: fields the extraction couldn't find are left out
 * or said to be missing, and a low-confidence read is labelled rather than
 * presented as complete (design doc, "partial extraction is never written
 * as though complete").
 */

const day = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

/** What the card says about this posting's history; nothing for a first sighting. */
function historyNote(record: JobRecordDraft, outcome: ExtractOutcome, fromStore: boolean): string | null {
  if (fromStore) return `Read on ${day(record.extractionTimestamp)}. Re-extract to read the page again.`;
  const firstSeen = day(record.firstSeenAt);
  if (outcome === 'unchanged') return `Seen before, on ${firstSeen}`;
  if (outcome === 'updated') return `First seen ${firstSeen}, edited since`;
  return null;
}

/** Says what the LLM pass added or why it's missing; nothing when it ran. */
function llmNote(llm: LlmStatus | null): HTMLElement | null {
  if (!llm || llm.state === 'done' || llm.state === 'cached') return null;
  if (llm.state === 'no-key') {
    return element(
      'p',
      'notice',
      "Add a Groq API key in Settings for the full read: experience and degree requirements, salary, the company, and skills CeeCee doesn't know yet.",
    );
  }
  return element('p', 'notice notice-warn', `Couldn't complete the full read (${llm.message}). Showing what CeeCee found on its own; try again in a moment.`);
}

/** Tells the user when the vocabulary changed, since it changes their scores too. */
function learnedNote(learned: PromotionSummary | null): HTMLElement | null {
  if (!learned) return null;
  const names = [...learned.promoted, ...learned.merged.map((merge) => `${merge.term} (as ${merge.into})`)];
  if (names.length === 0 && learned.proposedGroups.length === 0) return null;
  const parts: string[] = [];
  if (names.length > 0) parts.push(`CeeCee learned ${names.length === 1 ? 'a new term' : `${names.length} new terms`} from your postings: ${names.join(', ')}.`);
  if (learned.proposedGroups.length > 0) {
    parts.push(`${learned.proposedGroups.length === 1 ? 'A new group is' : `${learned.proposedGroups.length} new groups are`} waiting for your review.`);
  }
  parts.push('Review them in Settings.');
  return element('p', 'notice', parts.join(' '));
}

const titleCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "6 months", "1 year", "18 months"; the posting's own words when it can't be put in months. */
export function contractLengthLabel(length: NonNullable<JobRecordDraft['contractLength']>): string {
  const { months, text } = length;
  if (months === null) return text;
  if (months < 1) {
    const weeks = Math.max(1, Math.round(months * 4.3));
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
  }
  const rounded = Math.round(months * 10) / 10;
  if (rounded % 12 === 0) return `${rounded / 12} ${rounded === 12 ? 'year' : 'years'}`;
  return `${rounded} ${rounded === 1 ? 'month' : 'months'}`;
}

type FactFields =
  | 'seniority'
  | 'contractType'
  | 'contractLength'
  | 'employmentType'
  | 'workArrangement'
  | 'location'
  | 'salaryText'
  | 'visaSponsorship'
  | 'ir35'
  | 'clearanceEligibility';

/** The job's facts as pills: the kind of role first, then pay, IR35 and sponsorship, which stand out. */
export function factPills(record: Pick<JobRecordDraft, FactFields>): HTMLElement[] {
  const role = element('ul', 'pills job-facts');
  for (const value of [record.seniority, record.contractType, record.employmentType, record.workArrangement && titleCase(record.workArrangement), record.location]) {
    if (value) role.append(element('li', 'pill', value));
  }
  if (record.contractLength) {
    const length = element('li', 'pill', contractLengthLabel(record.contractLength));
    length.title = record.contractLength.text;
    // Right after the contract type, where it reads as "Contract · 6 months".
    const after = record.contractType ? [...role.children].find((pill) => pill.textContent === record.contractType) : null;
    if (after) after.after(length);
    else role.append(length);
  }
  const money = element('ul', 'pills job-facts');
  if (record.salaryText) money.append(element('li', 'pill pill-accent', record.salaryText));
  if (record.ir35) {
    const ir35 = element('li', 'pill pill-accent', record.ir35.status === 'outside' ? 'Outside IR35' : 'Inside IR35');
    ir35.title = record.ir35.evidence;
    money.append(ir35);
  }
  if (record.visaSponsorship) {
    const offered = record.visaSponsorship.status === 'offered';
    const visa = element('li', `pill ${offered ? 'pill-good' : 'pill-bad'}`, offered ? 'Visa sponsorship' : 'No visa sponsorship');
    visa.title = record.visaSponsorship.evidence;
    money.append(visa);
  }
  if (record.clearanceEligibility) {
    const level = record.clearanceEligibility.level;
    const eligible = element('li', 'pill pill-warn', level ? `Must be eligible for ${level} clearance` : 'Must be eligible for clearance');
    eligible.title = record.clearanceEligibility.evidence;
    money.append(eligible);
  }
  return [role, money].filter((list) => list.childElementCount > 0);
}

/** Industry and a sentence on what the company does, or why they're missing. */
function aboutCompany(record: JobRecordDraft): HTMLElement {
  const section = element('section', 'about-company');
  section.append(element('h3', 'section-title', 'About the company'));
  if (record.industry) section.append(element('p', 'industry', record.industry));
  if (record.companySummary) section.append(element('p', 'company-summary', record.companySummary));
  if (!record.industry && !record.companySummary) {
    section.append(element('p', 'hint', record.llm ? "The posting doesn't say much about the company." : 'Needs the full read: add a Groq API key in Settings.'));
  }
  return section;
}

export interface JobCardContext {
  outcome?: ExtractOutcome;
  score?: Score | null;
  llm?: LlmStatus | null;
  learned?: PromotionSummary | null;
  /** Save and mark-applied controls, placed under the title. */
  tracking?: HTMLElement | null;
  /** Shown from storage when the popup opened, rather than just extracted. */
  fromStore?: boolean;
}

export function renderJobCard(
  record: JobRecordDraft,
  { outcome = 'new', score = null, llm = null, learned = null, tracking = null, fromStore = false }: JobCardContext = {},
): HTMLElement {
  const card = element('article', 'job-card');

  const head = element('header', 'job-head');
  head.append(element('h2', 'job-title', record.title ?? 'Untitled posting'), element('p', 'job-company', record.company ?? 'Company not identified'));
  const history = historyNote(record, outcome, fromStore);
  if (history) head.append(element('p', 'secondary-text', history));
  card.append(head);
  if (tracking) card.append(tracking);
  card.append(...factPills(record));

  const notices = [
    outcome === 'unsaved' ? element('p', 'notice notice-bad', "Couldn't save this job, so it won't appear in your tracker. Try extracting again.") : null,
    llmNote(llm),
    learnedNote(learned),
    // Low-confidence reads stay visible and labelled rather than quietly presented as complete.
    record.extractionConfidence < 0.6 ? element('p', 'notice notice-warn', 'CeeCee only partly understood this page. Check the details before relying on them.') : null,
  ].filter((notice): notice is HTMLElement => notice !== null);
  card.append(...notices);

  card.append(element('hr', 'divider'), renderScoreSummary(score), element('hr', 'divider'), aboutCompany(record), element('hr', 'divider'), renderMatchGroups(record, score));
  return card;
}

const FIELD_LABELS = { title: 'Title', company: 'Company', location: 'Location' } as const;

/** What reconciling the page and the full read involved (design doc, "Clash rules"). */
export function mergeNotes(record: JobRecordDraft): HTMLElement[] {
  const notes = record.extractionNotes;
  if (!record.llm || !notes) return [element('p', 'hint', 'Read by CeeCee’s own rules only.')];

  const items = [
    `Full read by ${record.llm.model}.`,
    ...notes.disagreements.map(
      (disagreement) => `${FIELD_LABELS[disagreement.field]}: the page says “${disagreement.page}”, the full read says “${disagreement.llm}”. Kept the page’s.`,
    ),
    notes.ungroundedTerms > 0
      ? `${notes.ungroundedTerms} ${notes.ungroundedTerms === 1 ? 'term' : 'terms'} from the full read weren’t in the posting word for word, so ${notes.ungroundedTerms === 1 ? 'it was' : 'they were'} dropped.`
      : null,
    notes.ungroundedRequirements > 0
      ? `${notes.ungroundedRequirements} ${notes.ungroundedRequirements === 1 ? 'requirement' : 'requirements'} couldn’t be traced to the posting’s wording and ${notes.ungroundedRequirements === 1 ? 'was' : 'were'} dropped.`
      : null,
  ].filter((item): item is string => item !== null);

  const list = element('ul', 'merge-notes');
  for (const item of items) list.append(element('li', undefined, item));
  return [element('h3', undefined, 'Notes'), list];
}
