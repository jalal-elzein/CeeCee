import { EDUCATION_LEVELS, type EducationLevel, type HardRequirement, type JobRecord, type SkillDecision, type TaxonomyEntry } from '@/lib/db';
import { SET_BY_YOU } from '@/lib/extraction/overrides';
import { isScoredCategory } from '@/lib/scoring/taxonomy';
import { element } from '@/lib/ui/dom';

/**
 * The job editor's skills and requirements (design doc, "The user has the
 * last word on a job's facts"): say a skill is required, a nice-to-have, or
 * doesn't apply; add one CeeCee missed; correct the years, degree,
 * certifications and clearance asked for. Both change the score.
 */

type SkillState = SkillDecision['section'];

const STATE_LABELS: [SkillState, string][] = [
  ['required', 'Required'],
  ['preferred', 'Nice to have'],
  ['removed', "Doesn't apply"],
];

interface SkillRow {
  entryId: string;
  name: string;
  state: SkillState;
  edited: boolean;
}

export interface SectionEditor<T> {
  element: HTMLElement;
  /** Whether the user changed anything here. */
  touched(): boolean;
  read(): T;
}

/** The job's skills as they count now, plus any the user marked as not applying. */
function skillRows(job: JobRecord, entries: ReadonlyMap<string, TaxonomyEntry>): SkillRow[] {
  const decisions = job.overrides?.skills ?? {};
  const rows = new Map<string, SkillRow>();
  for (const term of job.extractedTerms) {
    const entry = term.resolvedEntryId ? entries.get(term.resolvedEntryId) : undefined;
    // Only terms that count: candidates and working-style terms don't change the score.
    if (!entry || entry.status !== 'active' || !entry.category || !isScoredCategory(entry.category)) continue;
    const state: SkillState = term.section === 'preferred' ? 'preferred' : 'required';
    const existing = rows.get(entry.id);
    // Required wins, as in scoring: a skill counts in its strongest section.
    if (!existing || (existing.state === 'preferred' && state === 'required')) {
      rows.set(entry.id, { entryId: entry.id, name: entry.canonicalName, state, edited: entry.id in decisions });
    }
  }
  for (const [entryId, decision] of Object.entries(decisions)) {
    if (decision.section === 'removed') rows.set(entryId, { entryId, name: entries.get(entryId)?.canonicalName ?? decision.name, state: 'removed', edited: true });
  }
  const order: Record<SkillState, number> = { required: 0, preferred: 1, removed: 2 };
  return [...rows.values()].sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
}

export function skillsEditor(job: JobRecord, entries: ReadonlyMap<string, TaxonomyEntry>): SectionEditor<Record<string, SkillDecision>> {
  const wrap = element('div', 'skills-editor');
  const list = element('ul', 'skill-rows');
  const changed = new Map<string, SkillDecision>();
  const rows = skillRows(job, entries);

  const drawRow = (row: SkillRow) => {
    const item = element('li', `skill-row state-${row.state}`);
    const name = element('span', 'skill-name', row.name);
    const select = element('select');
    select.setAttribute('aria-label', `How ${row.name} counts for this job`);
    for (const [value, label] of STATE_LABELS) select.append(Object.assign(element('option', undefined, label), { value }));
    select.value = row.state;
    select.addEventListener('change', () => {
      changed.set(row.entryId, { name: row.name, section: select.value as SkillState });
      item.className = `skill-row state-${select.value}`;
    });
    item.append(name);
    if (row.edited) item.append(element('span', 'pill pill-accent edited-tag', 'edited'));
    item.append(select);
    return item;
  };
  for (const row of rows) list.append(drawRow(row));
  if (rows.length === 0) list.append(element('li', 'hint', 'No scored skills found in this posting.'));

  // Adding one CeeCee missed: any scored term in the vocabulary.
  const known = [...entries.values()]
    .filter((entry) => entry.status === 'active' && entry.category && isScoredCategory(entry.category))
    .sort((a, b) => a.canonicalName.localeCompare(b.canonicalName));
  const datalistId = `skill-options-${job.id}`;
  const datalist = element('datalist');
  datalist.id = datalistId;
  for (const entry of known) datalist.append(Object.assign(element('option'), { value: entry.canonicalName }));

  const add = element('div', 'skill-add');
  const input = element('input');
  input.type = 'text';
  input.placeholder = 'Add a skill CeeCee missed';
  input.autocomplete = 'off';
  input.setAttribute('list', datalistId);
  input.setAttribute('aria-label', 'Skill to add to this job');
  const section = element('select');
  section.setAttribute('aria-label', 'Required or nice to have');
  for (const [value, label] of STATE_LABELS.slice(0, 2)) section.append(Object.assign(element('option', undefined, label), { value }));
  const addButton = element('button', 'btn btn-sm', 'Add');
  addButton.type = 'button';
  const hint = element('p', 'hint');
  addButton.addEventListener('click', () => {
    const wanted = input.value.trim().toLowerCase();
    if (!wanted) return;
    const entry = known.find((candidate) => [candidate.canonicalName, ...candidate.aliases].some((name) => name.toLowerCase() === wanted));
    if (!entry) {
      hint.textContent = `“${input.value.trim()}” isn't in the vocabulary yet. Add it under Settings → Vocabulary first, then add it here.`;
      return;
    }
    hint.textContent = '';
    input.value = '';
    const state = section.value as SkillState;
    changed.set(entry.id, { name: entry.canonicalName, section: state });
    const existing = [...list.querySelectorAll<HTMLSelectElement>('select')].find((select) => select.getAttribute('aria-label') === `How ${entry.canonicalName} counts for this job`);
    if (existing) {
      existing.value = state;
      existing.closest('li')!.className = `skill-row state-${state}`;
    } else {
      list.querySelector('li.hint')?.remove();
      list.append(drawRow({ entryId: entry.id, name: entry.canonicalName, state, edited: false }));
    }
  });
  add.append(input, section, addButton, datalist);

  wrap.append(list, add, hint);
  return {
    element: wrap,
    touched: () => changed.size > 0,
    read: () => ({ ...job.overrides?.skills, ...Object.fromEntries(changed) }),
  };
}

const EDUCATION_LABELS: Record<EducationLevel, string> = {
  none: 'No formal education',
  high_school: 'High school',
  associate: 'Associate degree',
  bachelor: "Bachelor's",
  master: "Master's",
  doctorate: 'PhD',
};

const listText = (value: HardRequirement['minimum']) => (Array.isArray(value) ? value.join(', ') : '');
const parseList = (text: string) => {
  const names = text.split(',').map((name) => name.trim()).filter(Boolean);
  return names.length > 0 ? names : null;
};
const parseYears = (text: string) => {
  const number = Number(text);
  return text.trim() && Number.isFinite(number) && number >= 0 ? number : null;
};

export function requirementsEditor(job: JobRecord): SectionEditor<HardRequirement[]> {
  const wrap = element('div', 'requirements-editor editor-grid');
  let touched = false;
  const mark = () => (touched = true);
  const current = (dimension: HardRequirement['dimension']) => job.hardRequirements.find((requirement) => requirement.dimension === dimension);

  const field = (label: string, control: HTMLElement) => {
    const row = element('div', 'editor-field');
    const id = `req-${job.id}-${label.replace(/\W+/g, '-').toLowerCase()}`;
    const name = element('label', undefined, label);
    name.htmlFor = id;
    control.id = id;
    row.append(name, control);
    wrap.append(row);
  };
  const numberInput = (value: unknown) => {
    const node = element('input');
    node.type = 'number';
    node.min = '0';
    node.step = '1';
    node.value = typeof value === 'number' ? String(value) : '';
    node.addEventListener('input', mark);
    return node;
  };
  const educationSelect = (value: unknown) => {
    const node = element('select');
    node.append(Object.assign(element('option', undefined, 'Not asked for'), { value: '' }));
    for (const level of EDUCATION_LEVELS) node.append(Object.assign(element('option', undefined, EDUCATION_LABELS[level]), { value: level }));
    node.value = typeof value === 'string' && (EDUCATION_LEVELS as readonly string[]).includes(value) ? value : '';
    node.addEventListener('change', mark);
    return node;
  };
  const textInput = (value: HardRequirement['minimum'], placeholder: string) => {
    const node = element('input');
    node.type = 'text';
    node.placeholder = placeholder;
    node.value = listText(value);
    node.addEventListener('input', mark);
    return node;
  };

  const yoe = current('yoe');
  const education = current('education');
  const certification = current('certification');
  const clearance = current('clearance');
  const yoeMin = numberInput(yoe?.minimum);
  const yoePreferred = numberInput(yoe?.preferred);
  const educationMin = educationSelect(education?.minimum);
  const educationPreferred = educationSelect(education?.preferred);
  const certificationsRequired = textInput(certification?.minimum ?? null, 'e.g. AWS Solutions Architect');
  const certificationsPreferred = textInput(certification?.preferred ?? null, 'Comma-separated');
  const clearanceRequired = textInput(clearance?.minimum ?? null, 'e.g. SC');
  const clearancePreferred = textInput(clearance?.preferred ?? null, 'Comma-separated');

  field('Years of experience, at least', yoeMin);
  field('Years, preferred', yoePreferred);
  field('Education, at least', educationMin);
  field('Education, preferred', educationPreferred);
  field('Certifications required', certificationsRequired);
  field('Certifications preferred', certificationsPreferred);
  field('Clearance required', clearanceRequired);
  field('Clearance preferred', clearancePreferred);

  return {
    element: wrap,
    touched: () => touched,
    read: () => {
      const requirements: HardRequirement[] = [];
      const push = (dimension: HardRequirement['dimension'], minimum: HardRequirement['minimum'], preferred: HardRequirement['preferred']) => {
        if (minimum !== null || preferred !== null) requirements.push({ dimension, minimum, preferred, evidence: SET_BY_YOU });
      };
      push('yoe', parseYears(yoeMin.value), parseYears(yoePreferred.value));
      push('education', educationMin.value || null, educationPreferred.value || null);
      push('certification', parseList(certificationsRequired.value), parseList(certificationsPreferred.value));
      push('clearance', parseList(clearanceRequired.value), parseList(clearancePreferred.value));
      return requirements;
    },
  };
}
