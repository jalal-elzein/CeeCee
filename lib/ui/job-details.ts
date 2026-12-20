import type { ApplicationStage, Collection, ExtractedTerm, JobRecord, JobSource, Score, TaxonomyEntry, TermSection } from '@/lib/db';
import { POSTING_PROMPT_VERSION } from '@/lib/providers/posting-extraction';
import { isScoredCategory } from '@/lib/scoring/taxonomy';
import { STAGE_LABELS } from '@/lib/tracking/applications';
import { SAVED_COLLECTION_ID } from '@/lib/tracking/collections';
import { element } from './dom';
import { overriddenFields, type EditableField } from '@/lib/extraction/overrides';
import { contractLengthLabel, mergeNotes } from './job-card';
import { describeHardRequirement, renderScorePanel } from './score-panel';

/**
 * Everything stored about one job, for the jobs page's Details panel:
 * the fields, the match, the requirements in the posting's own words, every
 * term found, the application's history, and the posting itself.
 */

export interface JobDetailsContext {
  job: JobRecord;
  score: Score | null;
  /** All taxonomy entries by ID, to say how each term counts. */
  entries: ReadonlyMap<string, TaxonomyEntry>;
  sources: JobSource[];
  history: { stage: ApplicationStage; occurredAt: number }[];
  collectionIds: string[];
  collections: Collection[];
}

const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

const SECTION_ORDER: [TermSection, string][] = [
  ['required', 'Required'],
  ['responsibilities', 'Responsibilities'],
  ['other', 'Elsewhere in the posting'],
  ['preferred', 'Nice to have'],
];

/** For fields only the full read provides: say whether it said nothing, or never ran with this question. */
function notStated(job: JobRecord, what: string): string {
  if (!job.llm) return `Not checked: needs the full read (add a Groq key in Settings)`;
  if ((job.llm.promptVersion ?? 1) < POSTING_PROMPT_VERSION) return `Not checked yet: extract the posting again to check ${what}`;
  return 'Not mentioned';
}

function salaryValue(job: JobRecord): string | null {
  if (!job.salaryText) return null;
  const { min, max, currency } = job.salaryRange ?? {};
  const format = (value: number) => value.toLocaleString();
  const range = min !== undefined && max !== undefined ? `${format(min)}–${format(max)}` : min !== undefined ? `from ${format(min)}` : max !== undefined ? `up to ${format(max)}` : null;
  return range ? `${job.salaryText} (${range}${currency ? ` ${currency}` : ''})` : job.salaryText;
}

/** Detail labels for the fields the user can correct, so an edited one can say so. */
const EDITED_LABELS: Partial<Record<string, EditableField>> = {
  Title: 'title',
  Company: 'company',
  Location: 'location',
  'Work arrangement': 'workArrangement',
  Salary: 'salary',
  'Employment type': 'employmentType',
  Contract: 'contractType',
  'Contract length': 'contractLength',
  IR35: 'ir35',
  Seniority: 'seniority',
  Industry: 'industry',
  'About the company': 'companySummary',
  'Visa sponsorship': 'visaSponsorship',
  Posted: 'postedDate',
};

function overview(context: JobDetailsContext): HTMLElement {
  const { job } = context;
  const list = element('dl', 'detail-list');
  const edited = new Set(overriddenFields(job.overrides));
  const add = (label: string, value: string | Node | null | undefined) => {
    const field = EDITED_LABELS[label];
    list.append(element('dt', undefined, field && edited.has(field) ? `${label} (edited)` : label));
    const cell = element('dd');
    if (value instanceof Node) cell.append(value);
    else cell.textContent = value || '—';
    list.append(cell);
  };

  const visa = (() => {
    if (!job.visaSponsorship) return notStated(job, 'visa sponsorship');
    const wrap = element('span');
    wrap.append(
      element('strong', undefined, job.visaSponsorship.status === 'offered' ? 'Offered' : 'Not offered'),
      element('span', 'quote', ` “${job.visaSponsorship.evidence}”`),
    );
    return wrap;
  })();

  const sources = element('span', 'source-links');
  for (const source of context.sources.length > 0 ? context.sources : [{ canonicalUrl: job.sourceUrl } as JobSource]) {
    const link = element('a', undefined, source.canonicalUrl);
    link.href = source.canonicalUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    sources.append(link);
  }

  add('Company', job.company);
  add('Location', job.location);
  add('Work arrangement', job.workArrangement ?? notStated(job, 'the work arrangement'));
  add('Salary', salaryValue(job) ?? (job.llm ? 'Not stated' : notStated(job, 'salary')));
  add('Employment type', job.employmentType);
  add('Contract', job.contractType);
  // IR35 and length only mean something for contracts; a permanent role's Details doesn't list them.
  const contractLike = Boolean(job.ir35 || job.contractLength || /contract|freelance|temporary|fixed[- ]term/i.test(`${job.contractType ?? ''} ${job.employmentType ?? ''}`));
  if (contractLike) {
    add('Contract length', job.contractLength ? `${contractLengthLabel(job.contractLength)} (“${job.contractLength.text}”)` : notStated(job, 'the contract length'));
    add('IR35', job.ir35 ? `${job.ir35.status === 'outside' ? 'Outside' : 'Inside'} IR35 (“${job.ir35.evidence}”)` : notStated(job, 'the IR35 status'));
  }
  add('Seniority', job.seniority);
  add('Industry', job.industry ?? notStated(job, 'the industry'));
  add('About the company', job.companySummary ?? notStated(job, 'what the company does'));
  add('Visa sponsorship', visa);
  if (job.clearanceEligibility) {
    const { level, evidence } = job.clearanceEligibility;
    add('Clearance eligibility', `${level ? `Eligible for ${level}` : 'Eligible for clearance'} (“${evidence}”)`);
  }
  add('Posted', job.postedDate);
  add('First seen', date(job.firstSeenAt));
  add('Last read', date(job.extractionTimestamp));
  add('Read by', job.llm ? `${job.llm.model}, with CeeCee's rules` : "CeeCee's rules only");
  add('Confidence', `${Math.round(job.extractionConfidence * 100)}%`);
  add(context.sources.length > 1 ? 'Seen at' : 'Source', sources);
  return list;
}

function requirementsInWords(job: JobRecord): HTMLElement[] {
  if (job.hardRequirements.length === 0) return [];
  const list = element('ul', 'quote-list');
  for (const requirement of job.hardRequirements) {
    const item = element('li');
    item.append(element('strong', undefined, describeHardRequirement(requirement)));
    if (requirement.evidence) item.append(element('span', 'quote', ` “${requirement.evidence}”`));
    list.append(item);
  }
  return [element('h3', undefined, "Requirements, in the posting's words"), list];
}

type TermStatus = 'counted' | 'learning' | 'unscored';

function statusOf(term: ExtractedTerm, entries: ReadonlyMap<string, TaxonomyEntry>): { status: TermStatus; entry: TaxonomyEntry | undefined } {
  const entry = term.resolvedEntryId ? entries.get(term.resolvedEntryId) : undefined;
  if (!entry || entry.status === 'candidate') return { status: 'learning', entry };
  return { status: isScoredCategory(entry.category) ? 'counted' : 'unscored', entry };
}

/** Every term found, grouped by section, each saying whether it counts toward the score. */
function allTerms(job: JobRecord, entries: ReadonlyMap<string, TaxonomyEntry>): HTMLElement[] {
  if (job.extractedTerms.length === 0) return [element('h3', undefined, 'Terms found'), element('p', 'hint', 'None.')];

  const nodes: HTMLElement[] = [element('h3', undefined, `Terms found (${new Set(job.extractedTerms.map((term) => term.surfaceForm.toLowerCase())).size})`)];
  nodes.push(
    element('p', 'hint', 'Solid: counts toward the score. Dashed: CeeCee is still learning it. Faded: noted, but not scored (working style).'),
  );
  for (const [section, label] of SECTION_ORDER) {
    const inSection = job.extractedTerms.filter((term) => term.section === section);
    if (inSection.length === 0) continue;

    const distinct = new Map<string, { term: ExtractedTerm; count: number }>();
    for (const term of inSection) {
      const key = term.surfaceForm.toLowerCase();
      const existing = distinct.get(key);
      if (existing) existing.count += 1;
      else distinct.set(key, { term, count: 1 });
    }

    const chips = element('ul', 'term-chips');
    for (const { term, count } of distinct.values()) {
      const { status, entry } = statusOf(term, entries);
      const chip = element('li', `term-${status}`);
      chip.append(element('span', undefined, term.surfaceForm));
      if (count > 1) chip.append(element('span', 'secondary-text', `×${count}`));
      const how = term.source === 'llm' ? 'found by the full read' : 'matched from the vocabulary';
      const known =
        status === 'learning'
          ? `not learned yet${entry ? `, seen in ${entry.occurrenceCount} ${entry.occurrenceCount === 1 ? 'posting' : 'postings'}` : ''}`
          : `${entry!.canonicalName} (${entry!.category})`;
      chip.title = `${known}; ${how}`;
      chips.append(chip);
    }
    nodes.push(element('h4', undefined, label), chips);
  }
  return nodes;
}

function application(context: JobDetailsContext): HTMLElement[] {
  const nodes: HTMLElement[] = [element('h3', undefined, 'Application')];
  if (context.history.length === 0) nodes.push(element('p', 'hint', 'Not applied.'));
  else {
    const list = element('ol', 'stage-history');
    for (const event of context.history) list.append(element('li', undefined, `${STAGE_LABELS[event.stage]} · ${date(event.occurredAt)}`));
    nodes.push(list);
  }

  const names = context.collections
    .filter((collection) => context.collectionIds.includes(collection.id) && collection.id !== SAVED_COLLECTION_ID)
    .map((collection) => collection.name);
  const saved = context.collectionIds.includes(SAVED_COLLECTION_ID) ? 'Saved' : 'Not saved';
  nodes.push(element('p', 'secondary-text', names.length > 0 ? `${saved} · in ${names.join(', ')}` : saved));
  return nodes;
}

export function renderJobDetails(context: JobDetailsContext): HTMLElement {
  const { job } = context;
  const panel = element('div', 'job-details');

  panel.append(element('h3', undefined, 'Overview'), overview(context));
  panel.append(element('h3', undefined, 'Match'), renderScorePanel(job, context.score));
  panel.append(...requirementsInWords(job));
  panel.append(...allTerms(job, context.entries));
  panel.append(...application(context));

  const notes = mergeNotes(job);
  if (notes.length > 1) panel.append(...notes);

  const posting = element('details', 'posting-text');
  posting.append(element('summary', undefined, 'Posting text'), element('pre', undefined, job.rawDescription));
  panel.append(posting);
  return panel;
}
