import { EDUCATION_LEVELS, type EducationLevel } from '@/lib/db';
import {
  getUserProfile,
  LIST_FIELD_CATEGORIES,
  MAX_YEARS_OF_EXPERIENCE,
  saveProfileDetails,
  type ProfileDetails,
} from '@/lib/profile';
import { rescoreAllJobsInBackground } from '@/lib/scoring/store';
import { loadActiveEntries } from '@/lib/taxonomy/profile-terms';
import { createTermListField, type TermListField } from './term-list-field';
import { setMarkup } from '@/lib/ui/dom';

type ListField = keyof typeof LIST_FIELD_CATEGORIES;

const EDUCATION_LABELS: Record<EducationLevel, string> = {
  none: 'No formal qualifications',
  high_school: 'High school',
  associate: 'Associate degree',
  bachelor: "Bachelor's degree",
  master: "Master's degree",
  doctorate: 'Doctorate',
};

const LIST_FIELDS: Record<ListField, { label: string; hint: string; placeholder: string }> = {
  skillsAndTools: {
    label: 'Tools and software',
    hint: 'Software, platforms, languages, and equipment you use.',
    placeholder: 'e.g. Python, Kubernetes, AutoCAD',
  },
  methods: {
    label: 'Methods and practices',
    hint: 'Ways of working you know.',
    placeholder: 'e.g. Agile, Six Sigma, HACCP',
  },
  domainKnowledge: {
    label: 'Domain knowledge',
    hint: 'Areas you have expertise in.',
    placeholder: 'e.g. machine learning, tax law',
  },
  fieldsOfStudy: {
    label: 'Fields of study',
    hint: 'What you studied. Counts toward your match score; your education level is what\'s checked against requirements.',
    placeholder: 'e.g. Computer Science',
  },
  credentials: {
    label: 'Certifications and licences',
    hint: 'Credentials you currently hold.',
    placeholder: 'e.g. AWS Solutions Architect, CPA',
  },
  clearances: {
    label: 'Security clearances',
    hint: 'Clearances you currently hold.',
    placeholder: 'e.g. SC clearance',
  },
  targetIndustries: {
    label: 'Target industries',
    hint: 'Industries you want to work in.',
    placeholder: 'e.g. healthcare, fintech',
  },
};

/**
 * Profile form for everything except target jobs (design doc, "User
 * profile"): skills, qualifications, experience, and industries. Every
 * field is optional, and the copy says so — a blank field makes the
 * matching requirement unevaluable, never failed.
 */
export async function mountProfileDetails(container: HTMLElement): Promise<void> {
  setMarkup(container, `
    <h2 id="profile-heading">User profile</h2>
    <p class="hint">
      Everything here is optional. If a job asks for something you've left blank, CeeCee tells you it
      couldn't check it rather than counting it against you.
    </p>
    <p id="profile-list-instructions" class="hint">In list fields, press Enter after each entry.</p>

    <div class="field-group" role="group" aria-labelledby="profile-skills-heading">
      <h3 id="profile-skills-heading">Skills</h3>
      <div data-list-field="skillsAndTools"></div>
      <div data-list-field="methods"></div>
      <div data-list-field="domainKnowledge"></div>
    </div>

    <div class="field-group" role="group" aria-labelledby="profile-qualifications-heading">
      <h3 id="profile-qualifications-heading">Qualifications</h3>
      <div class="field">
        <label for="profile-education-level">Highest education level</label>
        <select id="profile-education-level">
          <option value="">Prefer not to say</option>
          ${EDUCATION_LEVELS.map((level) => `<option value="${level}">${EDUCATION_LABELS[level]}</option>`).join('')}
        </select>
      </div>
      <div data-list-field="fieldsOfStudy"></div>
      <div data-list-field="credentials"></div>
      <div data-list-field="clearances"></div>
      <label class="check">
        <input type="checkbox" id="profile-no-clearance" />
        I don't hold any security clearance
      </label>
      <p class="hint">Tick this rather than leaving clearances blank: blank means CeeCee can't check clearance requirements, while this lets a job that requires one count against you.</p>
      <div class="field">
        <label for="profile-years-of-experience">Years of professional experience</label>
        <p id="profile-years-hint" class="hint">Your total across all roles.</p>
        <input
          id="profile-years-of-experience"
          type="number"
          inputmode="decimal"
          min="0"
          max="${MAX_YEARS_OF_EXPERIENCE}"
          step="0.5"
          aria-describedby="profile-years-hint profile-years-error"
        />
        <p id="profile-years-error" class="field-error" hidden></p>
      </div>
    </div>

    <div class="field-group" role="group" aria-labelledby="profile-preferences-heading">
      <h3 id="profile-preferences-heading">Preferences</h3>
      <div data-list-field="targetIndustries"></div>
    </div>

    <button id="profile-save" type="button" class="primary" disabled>Save profile</button>
    <p id="profile-status" class="status" role="status"></p>
  `);

  const educationSelect = container.querySelector<HTMLSelectElement>('#profile-education-level')!;
  const yearsInput = container.querySelector<HTMLInputElement>('#profile-years-of-experience')!;
  const noClearance = container.querySelector<HTMLInputElement>('#profile-no-clearance')!;
  const yearsError = container.querySelector<HTMLParagraphElement>('#profile-years-error')!;
  const saveButton = container.querySelector<HTMLButtonElement>('#profile-save')!;
  const statusEl = container.querySelector<HTMLParagraphElement>('#profile-status')!;

  let hasUnsavedChanges = false;
  const markChanged = () => {
    hasUnsavedChanges = true;
    statusEl.textContent = 'Unsaved changes.';
  };

  let details: ProfileDetails;
  try {
    const { id: _id, targetJobs: _targetJobs, ...rest } = await getUserProfile();
    details = rest;
  } catch (error) {
    statusEl.textContent = `Couldn't load your profile: ${error instanceof Error ? error.message : String(error)}`;
    return;
  }

  const listFields = {} as Record<ListField, TermListField>;
  for (const [field, copy] of Object.entries(LIST_FIELDS) as [ListField, (typeof LIST_FIELDS)[ListField]][]) {
    const category = LIST_FIELD_CATEGORIES[field];
    const listField = createTermListField({
      id: `profile-${field}`,
      ...copy,
      initialTerms: details[field],
      instructionsId: 'profile-list-instructions',
      loadSuggestions: category ? () => loadActiveEntries(category) : undefined,
      onChange: markChanged,
    });
    container.querySelector(`[data-list-field="${field}"]`)!.replaceWith(listField.element);
    listFields[field] = listField;
  }

  educationSelect.value = details.educationLevel ?? '';
  noClearance.checked = details.holdsNoClearance === true;
  noClearance.addEventListener('change', markChanged);
  yearsInput.value = details.yearsOfExperience === undefined ? '' : String(details.yearsOfExperience);
  educationSelect.addEventListener('change', markChanged);
  yearsInput.addEventListener('input', () => {
    markChanged();
    setYearsError(null);
  });

  function setYearsError(message: string | null) {
    yearsError.hidden = message === null;
    yearsError.textContent = message ?? '';
    if (message === null) yearsInput.removeAttribute('aria-invalid');
    else yearsInput.setAttribute('aria-invalid', 'true');
  }

  /** undefined for blank; null when what's typed isn't a valid number of years. */
  function readYears(): number | undefined | null {
    // A non-numeric entry in a number input reports an empty value but a bad-input validity state.
    if (yearsInput.validity.badInput) return null;
    const raw = yearsInput.value.trim();
    if (raw === '') return undefined;
    const years = Number(raw);
    return Number.isFinite(years) && years >= 0 && years <= MAX_YEARS_OF_EXPERIENCE ? years : null;
  }

  saveButton.addEventListener('click', async () => {
    const years = readYears();
    if (years === null) {
      setYearsError(`Enter a number from 0 to ${MAX_YEARS_OF_EXPERIENCE}, or leave it blank.`);
      statusEl.textContent = "Couldn't save: check years of experience.";
      yearsInput.focus();
      return;
    }

    for (const listField of Object.values(listFields)) listField.commitPending();

    const toSave: ProfileDetails = {
      ...(Object.fromEntries(
        Object.entries(listFields).map(([field, listField]) => [field, listField.getTerms()]),
      ) as Pick<ProfileDetails, ListField>),
      educationLevel: (educationSelect.value || undefined) as EducationLevel | undefined,
      yearsOfExperience: years,
      holdsNoClearance: noClearance.checked,
    };

    saveButton.disabled = true;
    statusEl.textContent = 'Saving…';
    try {
      await saveProfileDetails(toSave);
      // Scores depend on the profile, so every saved job is re-scored against the new one.
      rescoreAllJobsInBackground();
      hasUnsavedChanges = false;
      statusEl.textContent = 'Saved.';
    } catch (error) {
      statusEl.textContent = `Couldn't save your profile: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      saveButton.disabled = false;
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (hasUnsavedChanges) event.preventDefault();
  });

  saveButton.disabled = false;
}
