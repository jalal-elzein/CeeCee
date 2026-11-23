import type { JobSection, Score } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import type { ExtractOutcome } from '@/lib/jobs/store';
import { element } from './dom';
import { renderScorePanel } from './score-panel';

/**
 * Renders an extracted posting. Built as a pure function so it can be
 * tested and screenshotted without a browser extension around it.
 *
 * Nothing is invented: fields the extraction couldn't find are shown as
 * missing, and the confidence the record carries is displayed rather than
 * hidden (design doc, "partial extraction is never written as though
 * complete").
 */

const SECTION_LABELS: Record<JobSection['kind'], string> = {
  required: 'Required',
  preferred: 'Preferred',
  responsibilities: 'Responsibilities',
  about: 'About',
  benefits: 'Benefits',
  other: 'Other',
};


/** One entry per distinct term, with how many times it appeared. */
function countTerms(record: JobRecordDraft): { surfaceForm: string; count: number }[] {
  const counts = new Map<string, { surfaceForm: string; count: number }>();
  for (const term of record.extractedTerms) {
    const key = term.surfaceForm.toLowerCase();
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { surfaceForm: term.surfaceForm, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.surfaceForm.localeCompare(b.surfaceForm));
}

/** What the card says about this posting's history; nothing for a first sighting. */
function historyNote(record: JobRecordDraft, outcome: ExtractOutcome): string | null {
  const firstSeen = new Date(record.firstSeenAt).toISOString().slice(0, 10);
  if (outcome === 'unchanged') return `seen before · ${firstSeen}`;
  if (outcome === 'updated') return `seen ${firstSeen} · edited since`;
  return null;
}

export function renderJobCard(record: JobRecordDraft, outcome: ExtractOutcome = 'new', score: Score | null = null): HTMLElement {
  const card = element('article', 'job-card');

  card.append(element('h2', 'job-title', record.title ?? 'Untitled posting'));

  const subtitle = [record.company, record.location].filter(Boolean).join(' · ');
  card.append(element('p', 'job-subtitle', subtitle || 'Company not identified'));

  const meta = element('ul', 'job-meta');
  const metaItems = [
    record.sourcePlatform,
    record.postedDate ? `posted ${record.postedDate}` : null,
    `${Math.round(record.extractionConfidence * 100)}% confidence`,
    historyNote(record, outcome),
  ].filter((item): item is string => Boolean(item));
  for (const item of metaItems) meta.append(element('li', undefined, item));
  card.append(meta);

  if (outcome === 'unsaved') {
    card.append(element('p', 'job-warning', "Couldn't save this job, so it won't appear in your list. Try extracting again."));
  }

  // Low-confidence extractions stay visible and labelled rather than being
  // quietly presented as complete.
  if (record.extractionConfidence < 0.6) {
    card.append(element('p', 'job-warning', "CeeCee only partly understood this page — check the details before relying on them."));
  }

  card.append(renderScorePanel(record, score));

  // How the page was read: useful when a score looks wrong, noise otherwise.
  const details = element('details', 'extraction-details');
  details.append(element('summary', undefined, 'How CeeCee read this page'));

  const sections = record.sections.filter((section) => section.length > 0);
  if (sections.length > 0) {
    const list = element('ul', 'job-sections');
    for (const section of sections) {
      const item = element('li');
      item.append(element('span', 'section-kind', SECTION_LABELS[section.kind]));
      item.append(element('span', 'secondary-text', section.heading ?? `${section.length} chars`));
      list.append(item);
    }
    details.append(element('h3', undefined, 'Sections'), list);
  }

  const terms = countTerms(record);
  details.append(element('h3', undefined, `Terms recognized (${terms.length})`));
  if (terms.length === 0) {
    details.append(element('p', 'hint', 'None yet. The vocabulary grows as you add target jobs and extract more postings.'));
  } else {
    const list = element('ul', 'term-chips');
    for (const { surfaceForm, count } of terms) {
      const chip = element('li');
      chip.append(element('span', undefined, surfaceForm));
      if (count > 1) chip.append(element('span', 'secondary-text', `×${count}`));
      list.append(chip);
    }
    details.append(list);
  }
  card.append(details);

  return card;
}
