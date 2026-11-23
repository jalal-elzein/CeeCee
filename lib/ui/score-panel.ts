import type { HardRequirementDimension, Score, TermRequirementResult } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import { MIN_REQUIREMENTS_FOR_VERDICT, VERDICT_THRESHOLD } from '@/lib/scoring/score';
import { element } from './dom';

/**
 * The match score and verdict, with what earned and lost points (design
 * doc: "The UI shows both: the score … and the verdict"). Requirements met
 * only by a substitute are listed separately, never folded into "matched".
 */

const DIMENSION_LABELS: Record<HardRequirementDimension, string> = {
  yoe: 'years of experience',
  education: 'education level',
  certification: 'certifications',
  clearance: 'clearances',
};

/** "AWS / GCP / Azure" when the posting listed alternatives. */
const label = (requirement: TermRequirementResult) => requirement.named.join(' / ');

function chipList(requirements: TermRequirementResult[], describe: (requirement: TermRequirementResult) => [string, string | null]): HTMLElement {
  const list = element('ul', 'term-chips');
  for (const requirement of requirements) {
    const [text, detail] = describe(requirement);
    const chip = element('li', `match-${requirement.match}`);
    chip.append(element('span', undefined, text));
    if (detail) chip.append(element('span', 'secondary-text', detail));
    if (requirement.group) chip.title = requirement.group;
    list.append(chip);
  }
  return list;
}

function section(title: string, requirements: TermRequirementResult[], describe: Parameters<typeof chipList>[1]): HTMLElement[] {
  return requirements.length === 0 ? [] : [element('h3', undefined, `${title} (${requirements.length})`), chipList(requirements, describe)];
}

const describeMatch = (requirement: TermRequirementResult): [string, string | null] => {
  if (requirement.match === 'satisfied') return [label(requirement), `via ${requirement.via}`];
  if (requirement.match === 'substitute') return [label(requirement), `≈ ${requirement.via}`];
  return [label(requirement), null];
};

function scoreFigure(value: string, caption: string, variant?: 'secondary'): HTMLElement {
  const figure = element('span', variant ? `score-figure score-figure-${variant}` : 'score-figure');
  figure.append(element('span', 'score-value', value), element('span', 'score-caption', caption));
  return figure;
}

function verdictText(score: Score): string {
  if (score.verdict) return 'Worth applying';
  if (score.hardRequirements.some((result) => result.outcome === 'fail')) return 'Fails a hard requirement';
  return `Below ${Math.round(VERDICT_THRESHOLD * 100)}%`;
}

function hardRequirementNotes(record: JobRecordDraft, score: Score): HTMLElement[] {
  // Until the model pass extracts them, an empty list means "not checked", not "none stated".
  if (record.hardRequirements.length === 0) {
    return [element('p', 'hint', "Years of experience, degree and clearance requirements aren't checked yet.")];
  }
  const notes: HTMLElement[] = [];
  const failed = score.hardRequirements.filter((result) => result.outcome === 'fail').map((result) => DIMENSION_LABELS[result.dimension]);
  if (failed.length > 0) notes.push(element('p', 'job-warning', `Below the stated minimum for ${failed.join(' and ')}.`));
  if (score.unevaluated.length > 0) {
    const missing = score.unevaluated.map((dimension) => DIMENSION_LABELS[dimension]).join(' and ');
    notes.push(element('p', 'hint', `Add your ${missing} in Settings to check ${score.unevaluated.length === 1 ? 'this requirement' : 'these requirements'}.`));
  }
  return notes;
}

export function renderScorePanel(record: JobRecordDraft, score: Score | null): HTMLElement {
  const panel = element('section', 'score-panel');

  if (!score) {
    panel.append(element('p', 'hint', "Couldn't work out a match score for this job."));
    return panel;
  }
  if (score.unavailable === 'empty-profile') {
    panel.append(
      element('p', 'score-headline', 'No match score yet'),
      element('p', 'hint', 'Add your skills and tools in Settings to see how well you match each posting.'),
    );
    return panel;
  }
  if (score.unavailable === 'no-job-terms' || score.overallScore === null) {
    panel.append(
      element('p', 'score-headline', 'No match score'),
      element('p', 'hint', "CeeCee didn't recognize any skills this posting asks for. Its vocabulary grows as you extract more postings."),
    );
    return panel;
  }

  const scored = score.requirements.filter((requirement) => requirement.section !== 'preferred');
  const preferred = score.requirements.filter((requirement) => requirement.section === 'preferred');
  const percent = (value: number) => `${Math.round(value * 100)}%`;

  const headline = element('div', 'score-headline');
  if (score.requiredScore !== null) {
    headline.append(scoreFigure(percent(score.requiredScore), 'required'));
    if (score.verdict !== null) {
      headline.append(element('span', `verdict ${score.verdict ? 'verdict-yes' : 'verdict-no'}`, verdictText(score)));
    }
  }
  // The overall score only says something new when there are nice-to-haves.
  if (preferred.length > 0 || score.requiredScore === null) {
    headline.append(scoreFigure(percent(score.overallScore), score.requiredScore === null ? 'nice-to-haves only' : 'with nice-to-haves', 'secondary'));
  }
  panel.append(headline);
  if (score.requiredScore !== null && score.verdict === null && scored.length < MIN_REQUIREMENTS_FOR_VERDICT) {
    const count = scored.length === 1 ? 'one required skill' : `${scored.length} required skills`;
    panel.append(element('p', 'hint', `Only ${count} recognized, too few to judge whether it's worth applying.`));
  }
  panel.append(...hardRequirementNotes(record, score));

  const by = (match: TermRequirementResult['match'][]) => scored.filter((requirement) => match.includes(requirement.match));

  panel.append(
    ...section('Matched', by(['exact', 'satisfied']), describeMatch),
    ...section('Close matches', by(['substitute']), describeMatch),
    ...section('Missing', by(['missing']), (requirement) => [label(requirement), null]),
    ...section('Nice to have', preferred, (requirement) =>
      requirement.match === 'missing' ? [label(requirement), null] : [`✓ ${label(requirement)}`, describeMatch(requirement)[1]],
    ),
  );
  return panel;
}
