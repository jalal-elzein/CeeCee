import type { JobOverrides, JobRecord, TaxonomyEntry } from '@/lib/db';
import { EDITABLE_FIELDS, editedRequirements, editedSkills, overriddenFields, type EditableField } from '@/lib/extraction/overrides';
import { setJobOverrides } from '@/lib/jobs/overrides';
import { element } from '@/lib/ui/dom';
import { requirementsEditor, skillsEditor } from './skills-editor';

/**
 * The jobs page's editor for a job's facts (design doc, "The user has the
 * last word on a job's facts"). Only the fields the user touches are saved
 * as corrections; the rest keep following the extraction. A field emptied
 * is saved as "not stated", and Reset hands a field back to the extraction.
 */

const LABELS: Record<EditableField, string> = {
  title: 'Title',
  company: 'Company',
  location: 'Location',
  seniority: 'Seniority',
  employmentType: 'Hours',
  contractType: 'Contract',
  contractLength: 'Contract length (months)',
  workArrangement: 'Work arrangement',
  salary: 'Salary',
  visaSponsorship: 'Visa sponsorship',
  ir35: 'IR35',
  industry: 'Industry',
  companySummary: 'About the company',
  postedDate: 'Posted',
};

/** Choices for the fields with a fixed set of values; '' is "not stated". */
const CHOICES: Partial<Record<EditableField, [string, string][]>> = {
  employmentType: [
    ['', 'Not stated'],
    ['Full-time', 'Full-time'],
    ['Part-time', 'Part-time'],
  ],
  contractType: [
    ['', 'Not stated'],
    ['Permanent', 'Permanent'],
    ['Contract', 'Contract'],
    ['Temporary', 'Temporary'],
    ['Internship', 'Internship'],
    ['Freelance', 'Freelance'],
  ],
  workArrangement: [
    ['', 'Not stated'],
    ['remote', 'Remote'],
    ['hybrid', 'Hybrid'],
    ['on-site', 'On-site'],
  ],
  visaSponsorship: [
    ['', 'Not stated'],
    ['offered', 'Sponsors visas'],
    ['not-offered', "Doesn't sponsor"],
  ],
  ir35: [
    ['', 'Not stated'],
    ['outside', 'Outside IR35'],
    ['inside', 'Inside IR35'],
  ],
};

const blankToNull = (value: string) => (value.trim() ? value.trim().replace(/\s+/g, ' ') : null);
const numberOrNull = (value: string) => {
  const number = Number(value.replace(/[^\d.]/g, ''));
  return value.trim() && Number.isFinite(number) && number > 0 ? number : null;
};

interface FieldControl {
  element: HTMLElement;
  /** The value to save, read from the inputs. */
  read(): JobOverrides[EditableField];
}

function select(field: EditableField, current: string | undefined, onInput: () => void): { node: HTMLSelectElement; read: () => string | null } {
  const node = element('select');
  const choices = [...CHOICES[field]!];
  // A value the extraction found that isn't one of the choices ("Contract-to-hire") stays selectable.
  if (current && !choices.some(([value]) => value === current)) choices.push([current, current]);
  for (const [value, label] of choices) node.append(Object.assign(element('option', undefined, label), { value }));
  node.value = current ?? '';
  node.addEventListener('change', onInput);
  return { node, read: () => node.value || null };
}

function input(type: string, value: string, onInput: () => void, placeholder = ''): HTMLInputElement {
  const node = element('input');
  node.type = type;
  node.value = value;
  node.placeholder = placeholder;
  node.autocomplete = 'off';
  node.addEventListener('input', onInput);
  return node;
}

/** A field stored on the job under the same name, as plain text. */
const plainField = (job: JobRecord, field: EditableField) => {
  const value = (job as unknown as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
};

function controlFor(field: EditableField, job: JobRecord, onInput: () => void): FieldControl {
  if (CHOICES[field]) {
    const current = field === 'visaSponsorship' ? job.visaSponsorship?.status : field === 'ir35' ? job.ir35?.status : plainField(job, field);
    const { node, read } = select(field, current, onInput);
    return { element: node, read };
  }
  if (field === 'companySummary') {
    const node = element('textarea');
    node.rows = 2;
    node.value = job.companySummary ?? '';
    node.addEventListener('input', onInput);
    return { element: node, read: () => blankToNull(node.value) };
  }
  if (field === 'postedDate') {
    const node = input('date', job.postedDate ?? '', onInput);
    return { element: node, read: () => node.value || null };
  }
  if (field === 'contractLength') {
    const node = input('number', job.contractLength?.months?.toString() ?? '', onInput, 'e.g. 6');
    node.min = '0';
    node.step = '0.5';
    return {
      element: node,
      read: () => {
        const months = numberOrNull(node.value);
        return months === null ? null : { text: `${months} ${months === 1 ? 'month' : 'months'}`, months };
      },
    };
  }
  if (field === 'salary') {
    const wrap = element('div', 'salary-inputs');
    const text = input('text', job.salaryText ?? '', onInput, 'As written, e.g. £60k–£70k');
    const min = input('text', job.salaryRange?.min?.toString() ?? '', onInput, 'Min');
    const max = input('text', job.salaryRange?.max?.toString() ?? '', onInput, 'Max');
    const currency = input('text', job.salaryRange?.currency ?? '', onInput, 'GBP');
    text.setAttribute('aria-label', 'Salary as written');
    min.setAttribute('aria-label', 'Lowest salary, as a number');
    max.setAttribute('aria-label', 'Highest salary, as a number');
    currency.setAttribute('aria-label', 'Currency code');
    currency.maxLength = 3;
    wrap.append(text, min, max, currency);
    return {
      element: wrap,
      read: () => {
        const minimum = numberOrNull(min.value);
        const maximum = numberOrNull(max.value);
        const written = blankToNull(text.value);
        if (!written && minimum === null && maximum === null) return null;
        const label = written ?? [minimum, maximum].filter((value) => value !== null).map((value) => value!.toLocaleString()).join('–');
        return { text: label, min: minimum, max: maximum, currency: blankToNull(currency.value)?.toUpperCase() ?? null };
      },
    };
  }
  const node = input('text', plainField(job, field) ?? '', onInput);
  return { element: node, read: () => blankToNull(node.value) };
}

/**
 * The editor for one job. `onSaved` runs after a save or reset, with a
 * message to show; the caller redraws the list from the database.
 */
export function renderJobEditor(
  job: JobRecord,
  entries: ReadonlyMap<string, TaxonomyEntry>,
  onSaved: (message: string) => void,
  onCancel: () => void,
): HTMLFormElement {
  const form = element('form', 'job-editor');
  const edited = new Set(overriddenFields(job.overrides));
  const touched = new Set<EditableField>();
  const status = element('p', 'status');
  status.setAttribute('role', 'status');

  const save = async (overrides: JobOverrides, message: string) => {
    try {
      await setJobOverrides(job.id, overrides);
      onSaved(message);
    } catch (error) {
      status.textContent = `Couldn't save: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const grid = element('div', 'editor-grid');
  const controls = new Map<EditableField, FieldControl>();
  for (const field of EDITABLE_FIELDS) {
    const control = controlFor(field, job, () => touched.add(field));
    controls.set(field, control);

    const row = element('div', `editor-field field-${field}`);
    const label = element('label', undefined, LABELS[field]);
    const id = `edit-${job.id}-${field}`;
    label.htmlFor = id;
    (control.element.matches('input, select, textarea') ? control.element : control.element.querySelector('input'))!.id = id;
    const head = element('div', 'editor-label');
    head.append(label);
    if (edited.has(field)) {
      head.append(element('span', 'pill pill-accent edited-tag', 'edited'));
      const reset = element('button', 'link-button', 'Reset');
      reset.type = 'button';
      reset.title = 'Go back to what was extracted';
      reset.addEventListener('click', () => {
        const next = { ...job.overrides };
        delete next[field];
        void save(next, `${LABELS[field]} is back to what was extracted.`);
      });
      head.append(reset);
    }
    row.append(head, control.element);
    grid.append(row);
  }

  // Skills and requirements change the score; each section resets on its own.
  const section = (title: string, isEdited: boolean, onReset: () => void, hint: string, body: HTMLElement) => {
    const head = element('div', 'editor-section-head');
    head.append(element('h4', undefined, title));
    if (isEdited) {
      head.append(element('span', 'pill pill-accent edited-tag', 'edited'));
      const reset = element('button', 'link-button', 'Reset');
      reset.type = 'button';
      reset.title = 'Go back to what was extracted';
      reset.addEventListener('click', onReset);
      head.append(reset);
    }
    const block = element('section', 'editor-section');
    block.append(head, element('p', 'hint', hint), body);
    return block;
  };
  const skills = skillsEditor(job, entries);
  const requirements = requirementsEditor(job);
  const without = (key: 'skills' | 'hardRequirements') => {
    const next = { ...job.overrides };
    delete next[key];
    return next;
  };

  const actions = element('div', 'button-row');
  const submit = element('button', 'btn btn-sm btn-primary', 'Save changes');
  submit.type = 'submit';
  const cancel = element('button', 'btn btn-sm', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', onCancel);
  actions.append(submit, cancel);
  if (edited.size > 0 || editedSkills(job.overrides) || editedRequirements(job.overrides)) {
    const resetAll = element('button', 'btn btn-sm btn-ghost', 'Reset all to extracted');
    resetAll.type = 'button';
    resetAll.addEventListener('click', () => void save({}, 'Every field is back to what was extracted.'));
    actions.append(resetAll);
  }

  form.append(
    element('p', 'hint', 'Your changes are kept when the posting is extracted again. Empty a field to mark it as not stated; Reset hands it back to the extraction.'),
    grid,
    section(
      'Skills',
      editedSkills(job.overrides),
      () => void save(without('skills'), 'Skills are back to what was extracted.'),
      'How each skill counts toward the match for this job. Only skills CeeCee scores are listed.',
      skills.element,
    ),
    section(
      'Requirements',
      editedRequirements(job.overrides),
      () => void save(without('hardRequirements'), 'Requirements are back to what was extracted.'),
      'Experience, education, certifications and clearance this job asks for. A minimum you don’t meet fails the verdict.',
      requirements.element,
    ),
    actions,
    status,
  );

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (touched.size === 0 && !skills.touched() && !requirements.touched()) {
      onCancel();
      return;
    }
    const next: JobOverrides = { ...job.overrides };
    for (const field of touched) (next as Record<EditableField, unknown>)[field] = controls.get(field)!.read();
    if (skills.touched()) next.skills = skills.read();
    if (requirements.touched()) next.hardRequirements = requirements.read();
    void save(next, `Saved your changes to “${job.title ?? 'this job'}”.`);
  });
  return form;
}
