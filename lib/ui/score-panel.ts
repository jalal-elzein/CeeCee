import type { HardRequirement, HardRequirementDimension, HardRequirementOutcome, Score, TermRequirementResult } from '@/lib/db';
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

export function verdictText(score: Score): string {
  if (score.verdict) return 'Worth applying';
  if (score.hardRequirements.some((result) => result.outcome === 'fail')) return 'Fails a hard requirement';
  return `Below ${Math.round(VERDICT_THRESHOLD * 100)}%`;
}

const EDUCATION_LABELS: Record<string, string> = {
  none: 'No formal education',
  high_school: 'High school',
  associate: 'Associate degree',
  bachelor: "Bachelor's",
  master: "Master's",
  doctorate: 'PhD',
};

/** "3–5 years", "Bachelor's (Master's preferred)", "Clearance: SC". */
export function describeHardRequirement(requirement: HardRequirement): string {
  const { dimension, minimum, preferred } = requirement;
  if (dimension === 'yoe') {
    if (minimum !== null && preferred !== null) return `${minimum}–${preferred} years`;
    return minimum !== null ? `${minimum}+ years` : `${preferred}+ years preferred`;
  }
  if (dimension === 'education') {
    const label = (value: unknown) => EDUCATION_LABELS[String(value)] ?? String(value);
    if (minimum !== null && preferred !== null) return `${label(minimum)} (${label(preferred)} preferred)`;
    return minimum !== null ? label(minimum) : `${label(preferred)} preferred`;
  }
  const list = (value: unknown) => (Array.isArray(value) ? value.join(', ') : String(value));
  const name = dimension === 'certification' ? 'Certifications' : 'Clearance';
  if (minimum !== null && preferred !== null) return `${name}: ${list(minimum)} (${list(preferred)} preferred)`;
  return minimum !== null ? `${name}: ${list(minimum)}` : `${name} preferred: ${list(preferred)}`;
}

const OUTCOME_MATCH: Record<HardRequirementOutcome, TermRequirementResult['match']> = {
  pass: 'exact',
  exceeds: 'exact',
  fail: 'missing',
  unevaluated: 'substitute',
};

const OUTCOME_DETAIL: Record<HardRequirementOutcome, string | null> = {
  pass: null,
  exceeds: 'exceeds',
  fail: 'below',
  unevaluated: 'not checked',
};

function hardRequirementNotes(record: JobRecordDraft, score: Score): HTMLElement[] {
  // Without a full read, an empty list means "not checked", not "none stated".
  if (!record.llm) return [element('p', 'hint', "Years of experience, degree and clearance requirements aren't checked without the full read.")];
  if (record.hardRequirements.length === 0) return [element('p', 'hint', 'No experience, degree or clearance requirements stated.')];

  const list = element('ul', 'term-chips');
  record.hardRequirements.forEach((requirement, index) => {
    const outcome = score.hardRequirements[index]?.outcome ?? 'unevaluated';
    const chip = element('li', `match-${OUTCOME_MATCH[outcome]}`);
    chip.append(element('span', undefined, describeHardRequirement(requirement)));
    const detail = OUTCOME_DETAIL[outcome];
    if (detail) chip.append(element('span', 'secondary-text', detail));
    if (requirement.evidence) chip.title = requirement.evidence;
    list.append(chip);
  });

  const notes: HTMLElement[] = [element('h3', undefined, 'Requirements'), list];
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
