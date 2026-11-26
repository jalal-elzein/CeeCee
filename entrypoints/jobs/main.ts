import { db, type ApplicationStage, type Collection, type Score, type TaxonomyEntry } from '@/lib/db';
import { APPLICATION_STAGES, clearApplication, setStage, stageHistory, STAGE_LABELS } from '@/lib/tracking/applications';
import {
  addToCollection,
  createCollection,
  deleteCollection,
  listCollections,
  removeFromCollection,
  renameCollection,
  SAVED_COLLECTION_ID,
  setSaved,
} from '@/lib/tracking/collections';
import { storage } from '#imports';
import { isScoredCategory } from '@/lib/scoring/taxonomy';
import { isFilterActive, type JobFilter } from '@/lib/tracking/filters';
import { deleteJob, listJobs, SORT_LABELS, type JobListRow, type JobListSort, type JobListView } from '@/lib/tracking/list';
import { createFiltersPanel } from './filters-panel';
import { element } from '@/lib/ui/dom';
import { renderJobDetails } from '@/lib/ui/job-details';
import { verdictText } from '@/lib/ui/score-panel';
import './style.css';

// The tracked-jobs list (design doc, MVP: "a single list view of tracked
// jobs with the match score and application verdict visible", plus
// collections). Everything here is local and re-reads the database on every
// change, so it never drifts from what the popup or Settings wrote.

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="jobs">
    <header class="jobs-header">
      <h1>Your jobs</h1>
      <a href="#" id="open-options">Settings</a>
    </header>

    <input id="job-search" class="job-search" type="search" autocomplete="off" spellcheck="false"
      placeholder='Search: words, "exact phrases", -exclude' aria-label="Search jobs" />

    <div class="toolbar">
      <div class="view-tabs" role="group" aria-label="Show">
        <button type="button" data-view="saved">Saved</button>
        <button type="button" data-view="applied">Applied</button>
        <button type="button" data-view="all">All extracted</button>
      </div>
      <label>Collection <select id="collection-filter"></select></label>
      <label>Sort <select id="sort"></select></label>
    </div>

    <details id="filters" class="filters-panel">
      <summary>Filters <span id="filter-count" class="filter-count"></span></summary>
    </details>

    <details class="collections-panel">
      <summary>Manage collections</summary>
      <ul id="collection-list" class="collection-list"></ul>
      <form id="new-collection" class="inline-form">
        <label for="new-collection-name" class="visually-hidden">New collection name</label>
        <input id="new-collection-name" type="text" autocomplete="off" placeholder="New collection, e.g. MLOps jobs" />
        <button type="submit">Create</button>
      </form>
    </details>

    <p id="status" class="status" role="status"></p>
    <p id="result-count" class="result-count" aria-live="polite"></p>
    <ul id="job-list" class="job-list"></ul>
  </main>
`;

const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
const collectionFilter = document.querySelector<HTMLSelectElement>('#collection-filter')!;
const sortSelect = document.querySelector<HTMLSelectElement>('#sort')!;
const collectionList = document.querySelector<HTMLUListElement>('#collection-list')!;
const newCollectionForm = document.querySelector<HTMLFormElement>('#new-collection')!;
const newCollectionName = document.querySelector<HTMLInputElement>('#new-collection-name')!;
const statusEl = document.querySelector<HTMLParagraphElement>('#status')!;
const jobList = document.querySelector<HTMLUListElement>('#job-list')!;
const searchInput = document.querySelector<HTMLInputElement>('#job-search')!;
const filtersEl = document.querySelector<HTMLDetailsElement>('#filters')!;
const filterCount = document.querySelector<HTMLSpanElement>('#filter-count')!;
const resultCount = document.querySelector<HTMLParagraphElement>('#result-count')!;

for (const [value, label] of Object.entries(SORT_LABELS)) sortSelect.append(Object.assign(element('option', undefined, label), { value }));

interface PageState {
  view: JobListView;
  collectionId: string | null;
  sort: JobListSort;
  filter: JobFilter;
}

/** What the page shows, remembered between visits: a per-browser convenience, not job data. */
const pageState = storage.defineItem<PageState>('local:jobsPageState', {
  fallback: { view: 'saved', collectionId: null, sort: 'best-match', filter: {} },
});
const state: PageState = await pageState.getValue();
if (!(state.sort in SORT_LABELS)) state.sort = 'best-match';
searchInput.value = state.filter.search ?? '';
sortSelect.value = state.sort;

const filtersPanel = createFiltersPanel(filtersEl, (filter) => {
  state.filter = filter;
  void render();
});

/** How many filter fields are narrowing the list, for the panel's summary. Search is counted separately, as it has its own box. */
function activeFilterCount(filter: JobFilter): number {
  const { search: _search, ...rest } = filter;
  return Object.entries(rest).filter(([key, value]) => isFilterActive({ [key]: value })).length;
}

const EMPTY: Record<JobListView, string> = {
  saved: 'No saved jobs yet. Extract a posting and press Save, or look under All extracted.',
  applied: 'Nothing marked as applied yet.',
  all: 'Nothing extracted yet. Open a job posting and click the CeeCee icon.',
};

/** Runs a change, reports failure, and redraws from the database. */
async function change(action: () => Promise<unknown>, message = ''): Promise<void> {
  try {
    await action();
    statusEl.textContent = message;
  } catch (error) {
    statusEl.textContent = error instanceof Error ? error.message : String(error);
  }
  await render();
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

function scoreLine(score: Score | null): HTMLElement {
  const line = element('div', 'job-score');
  if (!score) {
    line.append(element('span', 'secondary-text', 'Not scored yet'));
    return line;
  }
  if (score.unavailable === 'empty-profile') line.append(element('span', 'secondary-text', 'No score: add your skills in Settings'));
  else if (score.overallScore === null) line.append(element('span', 'secondary-text', 'No recognized skills to score'));
  else {
    if (score.requiredScore !== null) line.append(element('strong', 'score-value', percent(score.requiredScore)), element('span', 'secondary-text', 'required'));
    const hasNiceToHaves = score.requirements.some((requirement) => requirement.section === 'preferred');
    if (hasNiceToHaves || score.requiredScore === null) {
      line.append(element('span', 'score-secondary', percent(score.overallScore)), element('span', 'secondary-text', 'with nice-to-haves'));
    }
  }
  if (score.verdict !== null) line.append(element('span', `verdict ${score.verdict ? 'verdict-yes' : 'verdict-no'}`, verdictText(score)));
  return line;
}

function stageSelect(row: JobListRow): HTMLSelectElement {
  const select = element('select', 'stage-select');
  select.setAttribute('aria-label', `Application stage for ${row.job.title ?? 'this job'}`);
  const none = element('option', undefined, 'Not applied');
  none.value = '';
  select.append(none);
  for (const stage of APPLICATION_STAGES) {
    const option = element('option', undefined, STAGE_LABELS[stage]);
    option.value = stage;
    select.append(option);
  }
  select.value = row.application?.currentStage ?? '';
  select.addEventListener('change', () => {
    const stage = select.value as ApplicationStage | '';
    if (stage) {
      void change(() => setStage(row.job.id, stage));
      return;
    }
    // Clearing removes the stage history too, so confirm once it's more than "applied".
    if (row.application && row.application.currentStage !== 'applied' && !confirm('Mark as not applied? This deletes its stage history.')) {
      select.value = row.application.currentStage;
      return;
    }
    void change(() => clearApplication(row.job.id));
  });
  return select;
}

function collectionControls(row: JobListRow, collections: Collection[]): HTMLElement {
  const wrap = element('div', 'job-collections');
  const own = collections.filter((collection) => collection.id !== SAVED_COLLECTION_ID);
  const chips = element('ul', 'chips');
  for (const collection of own.filter((item) => row.collectionIds.includes(item.id))) {
    const chip = element('li');
    const remove = element('button', 'chip-remove', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove from ${collection.name}`);
    remove.addEventListener('click', () => void change(() => removeFromCollection(row.job.id, collection.id)));
    chip.append(element('span', undefined, collection.name), remove);
    chips.append(chip);
  }
  wrap.append(chips);

  const available = own.filter((collection) => !row.collectionIds.includes(collection.id));
  if (available.length > 0) {
    const add = element('select', 'add-to-collection');
    add.setAttribute('aria-label', 'Add to a collection');
    const prompt = element('option', undefined, 'Add to collection…');
    prompt.value = '';
    add.append(prompt, ...available.map((collection) => Object.assign(element('option', undefined, collection.name), { value: collection.id })));
    add.addEventListener('change', () => {
      if (add.value) void change(() => addToCollection(row.job.id, add.value));
    });
    wrap.append(add);
  }
  return wrap;
}

function jobRow(row: JobListRow, collections: Collection[], entries: ReadonlyMap<string, TaxonomyEntry>): HTMLLIElement {
  const { job } = row;
  const item = element('li', 'job-row');

  const heading = element('div', 'job-heading');
  const title = element('a', 'job-title', job.title ?? 'Untitled posting');
  title.href = job.sourceUrl;
  title.target = '_blank';
  title.rel = 'noopener';
  heading.append(title, element('span', 'secondary-text', [job.company, job.location].filter(Boolean).join(' · ') || 'Company not identified'));

  const visa = job.visaSponsorship && (job.visaSponsorship.status === 'offered' ? 'visa sponsorship' : 'no visa sponsorship');
  const meta = [
    job.salaryText,
    job.employmentType,
    job.workArrangement,
    job.seniority,
    visa,
    job.sourcePlatform,
    `first seen ${new Date(job.firstSeenAt).toISOString().slice(0, 10)}`,
  ]
    .filter(Boolean)
    .join(' · ');

  const controls = element('div', 'job-controls');
  const save = element('button', row.saved ? 'toggle on' : 'toggle', row.saved ? '★ Saved' : '☆ Save');
  save.type = 'button';
  save.setAttribute('aria-pressed', String(row.saved));
  save.addEventListener('click', () => void change(() => setSaved(job.id, !row.saved)));

  const remove = element('button', 'delete-job', 'Delete');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (confirm(`Delete “${job.title ?? 'this job'}” and everything tracked about it?`)) void change(() => deleteJob(job.id), 'Deleted.');
  });

  controls.append(save, stageSelect(row), collectionControls(row, collections), remove);
  item.append(heading, scoreLine(row.score), element('div', 'secondary-text', meta), controls, detailsPanel(row, collections, entries));
  return item;
}

/** Job IDs whose Details are open, so a redraw after any change keeps them open. */
const openDetails = new Set<string>();

/** Everything stored about the job, loaded the first time it's opened. */
function detailsPanel(row: JobListRow, collections: Collection[], entries: ReadonlyMap<string, TaxonomyEntry>): HTMLDetailsElement {
  const details = element('details', 'job-more');
  details.append(element('summary', undefined, 'Details'));
  let filled = false;

  details.addEventListener('toggle', () => {
    if (!details.open) {
      openDetails.delete(row.job.id);
      return;
    }
    openDetails.add(row.job.id);
    if (filled) return;
    filled = true;
    void (async () => {
      const [sources, history] = await Promise.all([db.jobSources.where('jobId').equals(row.job.id).toArray(), stageHistory(row.job.id)]);
      details.append(
        renderJobDetails({ job: row.job, score: row.score, entries, sources, history, collectionIds: row.collectionIds, collections }),
      );
    })();
  });
  // Setting `open` fires the toggle event, which fills it.
  if (openDetails.has(row.job.id)) details.open = true;
  return details;
}

function renderCollections(collections: Collection[]): void {
  // From the state, not the dropdown: on the first draw the dropdown is still empty.
  const current = state.collectionId ?? '';
  collectionFilter.replaceChildren(Object.assign(element('option', undefined, 'All'), { value: '' }));
  for (const collection of collections.filter((item) => item.id !== SAVED_COLLECTION_ID)) {
    collectionFilter.append(Object.assign(element('option', undefined, collection.name), { value: collection.id }));
  }
  collectionFilter.value = collections.some((collection) => collection.id === current) ? current : '';
  state.collectionId = collectionFilter.value || null;

  collectionList.replaceChildren();
  const own = collections.filter((collection) => collection.id !== SAVED_COLLECTION_ID);
  if (own.length === 0) collectionList.append(element('li', 'secondary-text', 'No collections yet.'));
  for (const collection of own) {
    const item = element('li');
    const rename = element('button', 'link-button', 'Rename');
    rename.type = 'button';
    rename.addEventListener('click', () => {
      const name = prompt('Rename collection', collection.name);
      if (name !== null) void change(() => renameCollection(collection.id, name));
    });
    const remove = element('button', 'link-button', 'Delete');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      if (confirm(`Delete the collection “${collection.name}”? The jobs in it stay.`)) void change(() => deleteCollection(collection.id));
    });
    item.append(element('span', undefined, collection.name), rename, remove);
    collectionList.append(item);
  }
}

async function render(): Promise<void> {
  const collections = await listCollections();
  renderCollections(collections);
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.view === state.view));
  void pageState.setValue(state);

  const [{ rows, totalInView }, allEntries] = await Promise.all([listJobs(state), db.taxonomyEntries.toArray()]);
  const entries = new Map(allEntries.map((entry) => [entry.id, entry]));

  // "Mentions" offers the vocabulary terms that count toward scores.
  const skills = allEntries
    .filter((entry) => entry.status === 'active' && isScoredCategory(entry.category))
    .map((entry) => ({ id: entry.id, name: entry.canonicalName }))
    .sort((a, b) => a.name.localeCompare(b.name));
  filtersPanel.render(state.filter, skills);
  const active = activeFilterCount(state.filter);
  filterCount.textContent = active > 0 ? `(${active} on)` : '';

  const narrowed = isFilterActive(state.filter);
  resultCount.textContent =
    totalInView === 0 ? '' : narrowed ? `Showing ${rows.length} of ${totalInView} ${totalInView === 1 ? 'job' : 'jobs'}` : `${totalInView} ${totalInView === 1 ? 'job' : 'jobs'}`;

  jobList.replaceChildren(...rows.map((row) => jobRow(row, collections, entries)));
  if (rows.length === 0) {
    const message = narrowed && totalInView > 0 ? 'No jobs match this search and these filters.' : state.collectionId ? 'No jobs in this collection here.' : EMPTY[state.view];
    jobList.append(element('li', 'empty', message));
  }
}

// Typing narrows as you go, without redrawing on every keystroke.
let searchTimer: ReturnType<typeof setTimeout> | undefined;
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.filter = { ...state.filter, search: searchInput.value };
    void render();
  }, 150);
});

for (const button of viewButtons) {
  button.addEventListener('click', () => {
    state.view = button.dataset.view as JobListView;
    void render();
  });
}
collectionFilter.addEventListener('change', () => {
  state.collectionId = collectionFilter.value || null;
  void render();
});
sortSelect.addEventListener('change', () => {
  state.sort = sortSelect.value as JobListSort;
  void render();
});
newCollectionForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = newCollectionName.value;
  void change(async () => {
    const collection = await createCollection(name);
    newCollectionName.value = '';
    return collection;
  }, 'Collection created.');
});
document.querySelector<HTMLAnchorElement>('#open-options')!.addEventListener('click', (event) => {
  event.preventDefault();
  void browser.runtime.openOptionsPage();
});

// Another tab (the popup, Settings) may change jobs or scores meanwhile.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void render();
});

void render();
