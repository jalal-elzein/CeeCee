import { APPLICATION_STAGES, STAGE_LABELS } from '@/lib/tracking/applications';
import type { JobFilter } from '@/lib/tracking/filters';
import { element } from '@/lib/ui/dom';

/**
 * The jobs page's filter controls. Built once and kept in sync with the
 * filter on each render, so ticking a box doesn't rebuild the panel and
 * lose keyboard focus.
 */

export interface SkillOption {
  id: string;
  name: string;
}

type ListKey = 'verdicts' | 'stages' | 'workArrangements' | 'visa' | 'ir35';
type NumberKey = 'minRequiredScore' | 'minOverallScore' | 'seenWithinDays';

const CHECKBOX_GROUPS: { key: ListKey; legend: string; options: [string, string][] }[] = [
  {
    key: 'verdicts',
    legend: 'Verdict',
    options: [
      ['worth-applying', 'Worth applying'],
      ['not-a-match', 'Not a match'],
      ['no-verdict', 'No verdict'],
    ],
  },
  {
    key: 'stages',
    legend: 'Stage',
    options: [['not-applied', 'Not applied'], ...APPLICATION_STAGES.map((stage): [string, string] => [stage, STAGE_LABELS[stage]])],
  },
  {
    key: 'workArrangements',
    legend: 'Work arrangement',
    options: [
      ['remote', 'Remote'],
      ['hybrid', 'Hybrid'],
      ['on-site', 'On-site'],
      ['unknown', 'Not stated'],
    ],
  },
  {
    key: 'visa',
    legend: 'Visa sponsorship',
    options: [
      ['offered', 'Sponsors visas'],
      ['not-offered', "Doesn't sponsor"],
      ['unknown', 'Not stated'],
    ],
  },
  {
    key: 'ir35',
    legend: 'IR35',
    options: [
      ['outside', 'Outside IR35'],
      ['inside', 'Inside IR35'],
      ['unknown', 'Not stated'],
    ],
  },
];

const SCORE_OPTIONS: [string, string][] = [['', 'Any'], ...[0.5, 0.6, 0.7, 0.8, 0.9].map((value): [string, string] => [String(value), `${value * 100}%+`])];

const SELECTS: { key: NumberKey; label: string; options: [string, string][] }[] = [
  { key: 'minRequiredScore', label: 'Required match', options: SCORE_OPTIONS },
  { key: 'minOverallScore', label: 'With nice-to-haves', options: SCORE_OPTIONS },
  {
    key: 'seenWithinDays',
    label: 'First seen',
    options: [
      ['', 'Any time'],
      ['1', 'Last day'],
      ['7', 'Last week'],
      ['30', 'Last month'],
      ['90', 'Last 3 months'],
    ],
  },
];

export interface FiltersPanel {
  /** Syncs the controls to `filter` and refreshes the skill suggestions. */
  render(filter: JobFilter, skills: readonly SkillOption[]): void;
}

export function createFiltersPanel(container: HTMLElement, onChange: (filter: JobFilter) => void): FiltersPanel {
  let current: JobFilter = {};
  let skillsById = new Map<string, string>();
  const update = (patch: Partial<JobFilter>) => onChange({ ...current, ...patch });

  const grid = element('div', 'filter-grid');
  const checkboxes = new Map<ListKey, Map<string, HTMLInputElement>>();
  for (const group of CHECKBOX_GROUPS) {
    const fieldset = element('fieldset');
    fieldset.append(element('legend', undefined, group.legend));
    const inputs = new Map<string, HTMLInputElement>();
    for (const [value, label] of group.options) {
      const wrap = element('label', 'check');
      const input = element('input');
      input.type = 'checkbox';
      input.value = value;
      input.addEventListener('change', () => {
        const selected = [...inputs.values()].filter((box) => box.checked).map((box) => box.value);
        update({ [group.key]: selected } as Partial<JobFilter>);
      });
      wrap.append(input, document.createTextNode(` ${label}`));
      fieldset.append(wrap);
      inputs.set(value, input);
    }
    checkboxes.set(group.key, inputs);
    grid.append(fieldset);
  }

  const other = element('fieldset');
  other.append(element('legend', undefined, 'Match and dates'));
  const selects = new Map<NumberKey, HTMLSelectElement>();
  for (const { key, label, options } of SELECTS) {
    const wrap = element('label', 'select-field');
    const select = element('select');
    for (const [value, text] of options) select.append(Object.assign(element('option', undefined, text), { value }));
    select.addEventListener('change', () => update({ [key]: select.value === '' ? null : Number(select.value) } as Partial<JobFilter>));
    wrap.append(document.createTextNode(`${label} `), select);
    other.append(wrap);
    selects.set(key, select);
  }
  const salaryWrap = element('label', 'check');
  const salary = element('input');
  salary.type = 'checkbox';
  salary.addEventListener('change', () => update({ salaryStated: salary.checked }));
  salaryWrap.append(salary, document.createTextNode(' Salary stated'));
  other.append(salaryWrap);
  grid.append(other);

  // "Mentions": pick vocabulary terms; jobs must mention all of them.
  const mentions = element('fieldset', 'mentions');
  mentions.append(element('legend', undefined, 'Mentions'));
  const chips = element('ul', 'chips');
  const form = element('form', 'inline-form');
  const input = element('input');
  input.type = 'text';
  input.placeholder = 'A skill, e.g. PyTorch';
  input.autocomplete = 'off';
  input.setAttribute('list', 'filter-skill-options');
  input.setAttribute('aria-label', 'Only jobs mentioning this skill');
  const datalist = element('datalist');
  datalist.id = 'filter-skill-options';
  const add = element('button', 'btn btn-sm', 'Add');
  add.type = 'submit';
  const hint = element('p', 'hint');
  form.append(input, add, datalist);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const wanted = input.value.trim().toLowerCase();
    const match = [...skillsById].find(([, name]) => name.toLowerCase() === wanted);
    if (!match) {
      hint.textContent = input.value.trim() ? `“${input.value.trim()}” isn't in the vocabulary. Pick one from the suggestions, or use search.` : '';
      return;
    }
    hint.textContent = '';
    input.value = '';
    update({ mentions: [...new Set([...(current.mentions ?? []), match[0]])] });
  });
  mentions.append(chips, form, hint);
  grid.append(mentions);

  const clear = element('button', 'link-button', 'Clear filters');
  clear.type = 'button';
  // Search lives outside the panel and is kept: clearing filters shouldn't wipe what was typed.
  clear.addEventListener('click', () => onChange({ search: current.search }));

  container.append(grid, clear);

  return {
    render(filter, skills) {
      current = filter;
      skillsById = new Map(skills.map((skill) => [skill.id, skill.name]));

      for (const group of CHECKBOX_GROUPS) {
        const selected = new Set<string>((filter[group.key] as string[] | undefined) ?? []);
        for (const [value, box] of checkboxes.get(group.key)!) box.checked = selected.has(value);
      }
      for (const [key, select] of selects) select.value = filter[key] == null ? '' : String(filter[key]);
      salary.checked = Boolean(filter.salaryStated);

      datalist.replaceChildren(...skills.map((skill) => Object.assign(element('option'), { value: skill.name })));
      chips.replaceChildren();
      for (const id of filter.mentions ?? []) {
        const name = skillsById.get(id) ?? id;
        const chip = element('li');
        const remove = element('button', 'chip-remove', '×');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Stop requiring ${name}`);
        remove.addEventListener('click', () => update({ mentions: (current.mentions ?? []).filter((other) => other !== id) }));
        chip.append(element('span', undefined, name), remove);
        chips.append(chip);
      }
    },
  };
}
