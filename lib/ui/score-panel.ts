import type { HardRequirement, HardRequirementDimension, Score, TermRequirementResult } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import { MIN_REQUIREMENTS_FOR_VERDICT, VERDICT_THRESHOLD } from '@/lib/scoring/score';
import { element } from './dom';

/**
 * The match score and verdict, with what earned and lost points (design
 * doc: "The UI shows both: the score … and the verdict"). Two rings — the
 * required score and the score with nice-to-haves — then the posting's
 * skills as pills: matched, equivalent (met by a substitute or by a product
 * that includes it, never folded into "matched"), and missing.
 */

const DIMENSION_LABELS: Record<HardRequirementDimension, string> = {
  yoe: 'years of experience',
  education: 'education level',
  certification: 'certifications',
  clearance: 'clearances',
};

export type Tone = 'good' | 'warn' | 'bad' | 'none';

/** Green at the verdict threshold and above, amber within 20 points of it, red below. */
export function scoreTone(value: number | null | undefined): Tone {
  if (value == null) return 'none';
  if (value >= VERDICT_THRESHOLD) return 'good';
  if (value >= VERDICT_THRESHOLD - 0.2) return 'warn';
  return 'bad';
}

export const percent = (value: number) => `${Math.round(value * 100)}%`;

const SVG = 'http://www.w3.org/2000/svg';

function circle(className: string): SVGCircleElement {
  const node = document.createElementNS(SVG, 'circle');
  node.setAttribute('class', className);
  node.setAttribute('cx', '18');
  node.setAttribute('cy', '18');
  node.setAttribute('r', '15.5');
  node.setAttribute('pathLength', '100');
  return node;
}

/** A ring filled to the score, coloured by `scoreTone`, with the caption under it. */
export function renderScoreRing(value: number | null, caption: string): HTMLElement {
  const figure = element('figure', 'score-ring');
  const ring = element('div', `ring ring-${scoreTone(value)}`);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.setAttribute('aria-hidden', 'true');
  const fill = circle('ring-value');
  const amount = value === null ? 0 : Math.max(0, Math.min(100, Math.round(value * 100)));
  fill.setAttribute('stroke-dasharray', `${amount} 100`);
  if (amount === 0) fill.setAttribute('stroke-opacity', '0');
  svg.append(circle('ring-track'), fill);
  ring.append(svg, element('span', 'ring-label', value === null ? '—' : percent(value)));
  figure.append(ring, element('figcaption', 'ring-caption', caption));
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

/** Both rings and the verdict, or a note saying why there's no score. */
export function renderScoreSummary(score: Score | null): HTMLElement {
  const summary = element('section', 'score-summary');

  if (!score) {
    summary.append(element('p', 'notice', "Couldn't work out a match score for this job."));
    return summary;
  }
  if (score.unavailable === 'empty-profile') {
    summary.append(element('p', 'notice', 'Add your skills and tools in Settings to see how well you match each posting.'));
    return summary;
  }
  if (score.unavailable === 'no-job-terms' || score.overallScore === null) {
    summary.append(element('p', 'notice', "No match score: CeeCee didn't recognize any skills this posting asks for. Its vocabulary grows as you extract more postings."));
    return summary;
  }

  const rings = element('div', 'score-rings');
  rings.append(renderScoreRing(score.requiredScore, 'Required'), renderScoreRing(score.overallScore, 'With nice-to-haves'));
  summary.append(rings);

  if (score.verdict !== null) {
    summary.append(element('p', `verdict pill ${score.verdict ? 'pill-good' : 'pill-bad'}`, verdictText(score)));
  } else {
    const required = score.requirements.filter((requirement) => requirement.section !== 'preferred');
    if (score.requiredScore === null) summary.append(element('p', 'hint', 'This posting only lists nice-to-haves.'));
    else if (required.length < MIN_REQUIREMENTS_FOR_VERDICT) {
      const count = required.length === 1 ? 'one required skill' : `${required.length} required skills`;
      summary.append(element('p', 'hint', `Only ${count} recognized, too few to judge whether it's worth applying.`));
    }
  }
  return summary;
}

type Group = 'matched' | 'equivalent' | 'missing';

interface PillSpec {
  text: string;
  detail: string | null;
  optional: boolean;
  title: string | null;
}

const GROUP_TONE: Record<Group, string> = { matched: 'pill-good', equivalent: 'pill-warn', missing: 'pill-bad' };
const GROUP_TITLE: Record<Group, string> = { matched: 'Matched', equivalent: 'Equivalent experience', missing: 'Missing' };

/** "AWS / GCP / Azure" when the posting listed alternatives. */
const label = (requirement: TermRequirementResult) => requirement.named.join(' / ');

function groupOf(requirement: TermRequirementResult): Group {
  if (requirement.match === 'exact') return 'matched';
  if (requirement.match === 'missing') return 'missing';
  return 'equivalent';
}

function termPill(requirement: TermRequirementResult): PillSpec {
  const optional = requirement.section === 'preferred';
  const detail = requirement.match === 'satisfied' ? `via ${requirement.via}` : requirement.match === 'substitute' ? `≈ ${requirement.via}` : null;
  const notes = [optional ? 'Nice to have' : null, requirement.group ? `Group: ${requirement.group}` : null].filter(Boolean);
  return { text: label(requirement), detail, optional, title: notes.length > 0 ? notes.join(' · ') : null };
}

function pillList(pills: PillSpec[], tone: string): HTMLUListElement {
  const list = element('ul', 'pills');
  for (const pill of pills) {
    const item = element('li', `pill ${tone}${pill.optional ? ' pill-optional' : ''}`);
    item.append(element('span', undefined, pill.text));
    if (pill.detail) item.append(element('span', 'pill-detail', pill.detail));
    if (pill.title) item.title = pill.title;
    list.append(item);
  }
  return list;
}

/** Shown when there's no score to sort skills by: just what was recognized. */
function recognizedTerms(record: JobRecordDraft): HTMLElement[] {
  const seen = new Map<string, string>();
  for (const term of record.extractedTerms) if (!seen.has(term.surfaceForm.toLowerCase())) seen.set(term.surfaceForm.toLowerCase(), term.surfaceForm);
  if (seen.size === 0) return [element('p', 'hint', 'No skills recognized yet. The vocabulary grows as you add target jobs and extract more postings.')];
  return [
    element('h3', 'group-title', `Skills in this posting (${seen.size})`),
    pillList(
      [...seen.values()].map((text) => ({ text, detail: null, optional: false, title: null })),
      '',
    ),
  ];
}

/**
 * The posting's skills and hard requirements, sorted into matched,
 * equivalent and missing. Nice-to-haves sit in the same groups, outlined.
 */
export function renderMatchGroups(record: JobRecordDraft, score: Score | null): HTMLElement {
  const section = element('section', 'match-groups');
  if (!score || score.unavailable !== null || score.overallScore === null) {
    section.append(...recognizedTerms(record));
    return section;
  }

  const groups: Record<Group, PillSpec[]> = { matched: [], equivalent: [], missing: [] };
  // Required first within each group, then nice-to-haves.
  const ordered = [...score.requirements].sort((a, b) => Number(a.section === 'preferred') - Number(b.section === 'preferred'));
  for (const requirement of ordered) groups[groupOf(requirement)].push(termPill(requirement));

  const unchecked: string[] = [];
  record.hardRequirements.forEach((requirement, index) => {
    const outcome = score.hardRequirements[index]?.outcome ?? 'unevaluated';
    const pill: PillSpec = { text: describeHardRequirement(requirement), detail: null, optional: requirement.minimum === null, title: requirement.evidence ?? null };
    if (outcome === 'pass') groups.matched.unshift(pill);
    else if (outcome === 'exceeds') groups.matched.unshift({ ...pill, detail: 'exceeds' });
    // "Short" is a preferred level the user lacks: missing, though it doesn't gate.
    else if (outcome === 'fail' || outcome === 'short') groups.missing.unshift(pill);
    else unchecked.push(pill.text);
  });

  for (const group of ['matched', 'equivalent', 'missing'] as const) {
    if (groups[group].length === 0) continue;
    const block = element('div', `match-group group-${group}`);
    block.append(element('h3', 'group-title', `${GROUP_TITLE[group]} (${groups[group].length})`), pillList(groups[group], GROUP_TONE[group]));
    section.append(block);
  }

  // Without a full read, no hard requirements means "not checked", not "none stated".
  if (!record.llm) section.append(element('p', 'hint', "Experience, degree and clearance requirements aren't checked without the full read."));
  if (score.unevaluated.length > 0 && unchecked.length > 0) {
    const missing = score.unevaluated.map((dimension) => DIMENSION_LABELS[dimension]).join(' and ');
    section.append(element('p', 'hint', `Not checked: ${unchecked.join(', ')}. Add your ${missing} in Settings to check ${unchecked.length === 1 ? 'it' : 'them'}.`));
  }
  if (ordered.some((requirement) => requirement.section === 'preferred')) {
    section.append(element('p', 'hint legend', 'Outlined pills are nice-to-haves.'));
  }
  return section;
}

/** Rings, verdict and skills together, for the jobs page's Details panel. */
export function renderScorePanel(record: JobRecordDraft, score: Score | null): HTMLElement {
  const panel = element('section', 'score-panel');
  panel.append(renderScoreSummary(score), renderMatchGroups(record, score));
  return panel;
}
