import { db, type ApplicationStage, type Collection, type Score, type TaxonomyEntry } from '@/lib/db';
import { APPLICATION_STAGES, clearApplication, setStage, stageHistory, STAGE_LABELS } from '@/lib/tracking/applications';
import {
  addToCollection,
  createCollection,
  createSmartCollection,
  deleteCollection,
  isSmart,
  listCollections,
  removeFromCollection,
  renameCollection,
  SAVED_COLLECTION_ID,
  setSaved,
  smartFilterOf,
  updateSmartFilter,
} from '@/lib/tracking/collections';
import { COLUMN_LABELS, moveLosesHistory, moveToColumn } from '@/lib/tracking/board';
import { describeFilter } from '@/lib/tracking/describe-filter';
import { storage } from '#imports';
import { isScoredCategory } from '@/lib/scoring/taxonomy';
import { isFilterActive, type JobFilter } from '@/lib/tracking/filters';
import {
  deleteJob,
  filterForView,
  listJobs,
  SORT_LABELS,
  viewForFilter,
  type JobListRow,
  type JobListSort,
  type JobListView,
} from '@/lib/tracking/list';
import { renderBoard } from './board-view';
import { createFiltersPanel } from './filters-panel';
import { renderJobEditor } from './job-editor';
import { element, setMarkup } from '@/lib/ui/dom';
import { renderJobDetails } from '@/lib/ui/job-details';
import { factPills } from '@/lib/ui/job-card';
import { percent, scoreTone, verdictText } from '@/lib/ui/score-panel';
import { applyStoredTheme, themeToggle } from '@/lib/ui/theme';
import '@/lib/ui/theme.css';
import './style.css';

applyStoredTheme();

// The tracked-jobs list (design doc, MVP: "a single list view of tracked
// jobs with the match score and application verdict visible", plus
// collections). Everything here is local and re-reads the database on every
// change, so it never drifts from what the popup or Settings wrote.

setMarkup(document.querySelector<HTMLDivElement>('#app')!, `
  <main class="jobs">
    <header class="app-header page-header">
      <h1 class="brand"><span class="brand-mark" aria-hidden="true">C</span>CeeCee <span class="brand-page">Your jobs</span></h1>
      <nav class="header-links" aria-label="CeeCee pages">
        <a href="#" id="open-options">Settings</a>
      </nav>
    </header>

    <input id="job-search" class="job-search" type="search" autocomplete="off" spellcheck="false"
      placeholder='Search: words, "exact phrases", -exclude' aria-label="Search jobs" />

    <div class="toolbar">
      <div class="segmented view-tabs" role="group" aria-label="Show">
        <button type="button" data-view="saved">Saved</button>
        <button type="button" data-view="applied">Applied</button>
        <button type="button" data-view="all">All extracted</button>
      </div>
      <label>Collection <select id="collection-filter"></select></label>
      <label>Sort <select id="sort"></select></label>
      <div class="segmented layout-tabs" role="group" aria-label="Layout">
        <button type="button" data-layout="list">List</button>
        <button type="button" data-layout="board">Board</button>
      </div>
    </div>

    <div id="smart-banner" class="smart-banner" hidden></div>

    <details id="filters" class="filters-panel">
      <summary>Filters <span id="filter-count" class="filter-count"></span></summary>
    </details>

    <details class="collections-panel">
      <summary>Manage collections</summary>
      <ul id="collection-list" class="collection-list"></ul>
      <form id="new-collection" class="inline-form">
        <label for="new-collection-name" class="visually-hidden">New collection name</label>
        <input id="new-collection-name" type="text" autocomplete="off" placeholder="New collection, e.g. MLOps jobs" />
        <button type="submit" class="btn btn-sm">Create</button>
      </form>
      <p class="hint">
        For a smart collection, which fills itself, search or filter the list and choose
        “Save as a smart collection…” under the filters.
      </p>
    </details>

    <p id="status" class="status" role="status"></p>
    <div class="list-actions">
      <p id="result-count" class="result-count" aria-live="polite"></p>
      <button type="button" id="save-smart" class="link-button" hidden>Save as a smart collection…</button>
    </div>
    <ul id="job-list" class="job-list"></ul>
    <div id="job-board" class="board-wrap" hidden></div>
  </main>
`);

const pageEl = document.querySelector<HTMLElement>('main.jobs')!;
document.querySelector<HTMLElement>('.header-links')!.append(themeToggle());
const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
const layoutButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-layout]')];
const boardEl = document.querySelector<HTMLDivElement>('#job-board')!;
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
const smartBanner = document.querySelector<HTMLDivElement>('#smart-banner')!;
const saveSmartButton = document.querySelector<HTMLButtonElement>('#save-smart')!;

for (const [value, label] of Object.entries(SORT_LABELS)) sortSelect.append(Object.assign(element('option', undefined, label), { value }));

type Layout = 'list' | 'board';

interface PageState {
  view: JobListView;
  layout: Layout;
  collectionId: string | null;
  sort: JobListSort;
  filter: JobFilter;
}

/** What the page shows, remembered between visits: a per-browser convenience, not job data. */
const pageState = storage.defineItem<PageState>('local:jobsPageState', {
  fallback: { view: 'saved', layout: 'list', collectionId: null, sort: 'best-match', filter: {} },
});
const state: PageState = await pageState.getValue();
if (!(state.sort in SORT_LABELS)) state.sort = 'best-match';
// Remembered from before the board existed, or damaged.
if (state.layout !== 'board') state.layout = 'list';
searchInput.value = state.filter.search ?? '';
sortSelect.value = state.sort;

/** Replaces the page state and syncs the controls that aren't redrawn on render. */
function setState(next: PageState): void {
  Object.assign(state, structuredClone(next));
  searchInput.value = state.filter.search ?? '';
  sortSelect.value = state.sort;
}

/**
 * Set while a smart collection's filters are loaded into the page to be
 * changed; `restore` is what the page showed before. Not remembered between
 * visits: leaving mid-edit just leaves the filters on the page.
 */
let editing: { collection: Collection; restore: PageState } | null = null;

function startEditing(collection: Collection): void {
  const restore = structuredClone(state);
  const { view, filter } = viewForFilter(smartFilterOf(collection) ?? {});
  editing = { collection, restore };
  setState({ ...state, view, collectionId: null, filter });
  filtersEl.open = true;
  statusEl.textContent = '';
  void render();
}

function stopEditing(): void {
  if (!editing) return;
  const { restore } = editing;
  editing = null;
  setState(restore);
}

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


function scoreBadge(value: number, caption: string): HTMLElement {
  const badge = element('span', `score-badge pill-${scoreTone(value)}`);
  badge.append(document.createTextNode(percent(value)), element('span', 'pill-detail', caption));
  return badge;
}

function scoreLine(score: Score | null): HTMLElement {
  const line = element('div', 'job-score');
  if (!score) {
    line.append(element('span', 'secondary-text', 'Not scored yet'));
    return line;
  }
  if (score.unavailable === 'empty-profile') line.append(element('span', 'secondary-text', 'No score: add your skills in Settings'));
  else if (score.overallScore === null) line.append(element('span', 'secondary-text', 'No recognized skills to score'));
  else {
    if (score.requiredScore !== null) line.append(scoreBadge(score.requiredScore, 'required'));
    const hasNiceToHaves = score.requirements.some((requirement) => requirement.section === 'preferred');
    if (hasNiceToHaves || score.requiredScore === null) line.append(scoreBadge(score.overallScore, 'with nice-to-haves'));
  }
  if (score.verdict !== null) line.append(element('span', `pill verdict ${score.verdict ? 'pill-good' : 'pill-bad'}`, verdictText(score)));
  return line;
}

const CLEAR_QUESTION = 'Mark as not applied? This deletes its stage history.';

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
    if (moveLosesHistory(row, 'not-applied') && !confirm(CLEAR_QUESTION)) {
      select.value = row.application!.currentStage;
      return;
    }
    void change(() => clearApplication(row.job.id));
  });
  return select;
}

function collectionControls(row: JobListRow, collections: Collection[]): HTMLElement {
  const wrap = element('div', 'job-collections');
  // Only collections filled by hand: smart ones choose their own jobs.
  const own = collections.filter((collection) => collection.id !== SAVED_COLLECTION_ID && !isSmart(collection));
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
  heading.append(title, element('span', 'job-company', job.company ?? 'Company not identified'));

  const facts = element('div', 'job-fact-rows');
  facts.append(...factPills(job));
  const meta = [job.industry, job.sourcePlatform, `first seen ${new Date(job.firstSeenAt).toISOString().slice(0, 10)}`].filter(Boolean).join(' · ');

  const controls = element('div', 'job-controls');
  const save = element('button', 'btn btn-sm', row.saved ? '★ Saved' : '☆ Save');
  save.type = 'button';
  save.setAttribute('aria-pressed', String(row.saved));
  save.addEventListener('click', () => void change(() => setSaved(job.id, !row.saved)));

  const editing = editingJobs.has(job.id);
  const editButton = element('button', 'btn btn-sm', editing ? 'Close editor' : 'Edit details');
  editButton.type = 'button';
  editButton.setAttribute('aria-expanded', String(editing));
  editButton.addEventListener('click', () => {
    if (editing) editingJobs.delete(job.id);
    else editingJobs.add(job.id);
    void render();
  });

  const remove = element('button', 'btn btn-sm btn-ghost btn-danger delete-job', 'Delete');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (confirm(`Delete “${job.title ?? 'this job'}” and everything tracked about it?`)) void change(() => deleteJob(job.id), 'Deleted.');
  });

  controls.append(save, stageSelect(row), collectionControls(row, collections), editButton, remove);
  const top = element('div', 'job-top');
  top.append(heading, scoreLine(row.score));
  item.append(top, facts, element('div', 'secondary-text', meta), controls);
  if (editing) {
    item.append(
      renderJobEditor(
        job,
        entries,
        (message) => {
          editingJobs.delete(job.id);
          void change(async () => undefined, message);
        },
        () => {
          editingJobs.delete(job.id);
          void render();
        },
      ),
    );
  }
  item.append(detailsPanel(row, collections, entries));
  return item;
}

/** Job IDs whose editor is open, so a redraw keeps it open. */
const editingJobs = new Set<string>();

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
        renderJobDetails({
          job: row.job,
          score: row.score,
          entries,
          sources,
          history,
          collectionIds: [...row.collectionIds, ...row.smartCollectionIds],
          collections,
        }),
      );
    })();
  });
  // Setting `open` fires the toggle event, which fills it.
  if (openDetails.has(row.job.id)) details.open = true;
  return details;
}

function renderCollections(collections: Collection[]): void {
  const own = collections.filter((collection) => collection.id !== SAVED_COLLECTION_ID);
  const manual = own.filter((collection) => !isSmart(collection));
  const smart = own.filter(isSmart);

  // From the state, not the dropdown: on the first draw the dropdown is still empty.
  const current = state.collectionId ?? '';
  collectionFilter.replaceChildren(Object.assign(element('option', undefined, 'All'), { value: '' }));
  for (const collection of manual) collectionFilter.append(Object.assign(element('option', undefined, collection.name), { value: collection.id }));
  if (smart.length > 0) {
    const group = Object.assign(element('optgroup'), { label: 'Smart collections' });
    for (const collection of smart) group.append(Object.assign(element('option', undefined, collection.name), { value: collection.id }));
    collectionFilter.append(group);
  }
  collectionFilter.value = own.some((collection) => collection.id === current) ? current : '';
  state.collectionId = collectionFilter.value || null;
  collectionFilter.disabled = editing !== null;

  collectionList.replaceChildren();
  if (own.length === 0) collectionList.append(element('li', 'secondary-text', 'No collections yet.'));
  for (const collection of [...manual, ...smart]) {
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
      const question = isSmart(collection)
        ? `Delete the smart collection “${collection.name}”? No jobs are deleted.`
        : `Delete the collection “${collection.name}”? The jobs in it stay.`;
      if (!confirm(question)) return;
      if (editing?.collection.id === collection.id) stopEditing();
      void change(() => deleteCollection(collection.id));
    });
    item.append(element('span', undefined, collection.name));
    if (isSmart(collection)) {
      const edit = element('button', 'link-button', 'Edit filters');
      edit.type = 'button';
      edit.addEventListener('click', () => startEditing(collection));
      item.append(element('span', 'smart-tag', 'smart'), rename, edit, remove);
    } else {
      item.append(rename, remove);
    }
    collectionList.append(item);
  }
}

function bannerButton(label: string, onClick: () => void): HTMLButtonElement {
  const node = element('button', 'btn btn-sm', label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/** Above the list: what the chosen smart collection holds, or the controls for editing one. */
function renderSmartBanner(collections: Collection[], nameOf: (entryId: string) => string | undefined): void {
  smartBanner.replaceChildren();

  if (editing) {
    const { collection } = editing;
    const buttons = element('div', 'button-row');
    buttons.append(
      bannerButton('Save changes', () => {
        void change(async () => {
          await updateSmartFilter(collection.id, filterForView(state.view, state.filter));
          stopEditing();
          state.collectionId = collection.id;
        }, `Saved the changes to “${collection.name}”.`);
      }),
      bannerButton('Cancel', () => {
        stopEditing();
        statusEl.textContent = 'Nothing was changed.';
        void render();
      }),
    );
    smartBanner.hidden = false;
    smartBanner.append(
      element('p', undefined, `Editing the smart collection “${collection.name}”. Change the search, tab and filters until the list is right, then save.`),
      buttons,
    );
    return;
  }

  const chosen = collections.find((collection) => collection.id === state.collectionId);
  if (!chosen || !isSmart(chosen)) {
    smartBanner.hidden = true;
    return;
  }
  const filter = smartFilterOf(chosen);
  smartBanner.hidden = false;
  smartBanner.append(
    element(
      'p',
      undefined,
      filter
        ? `Smart collection: ${describeFilter(filter, nameOf).join(' · ')}. Jobs join and leave it as they match.`
        : 'This smart collection’s filters couldn’t be read, so it shows nothing. Edit its filters to set them again.',
    ),
    bannerButton('Edit filters', () => startEditing(chosen)),
  );
}

async function render(): Promise<void> {
  const collections = await listCollections();
  renderCollections(collections);
  const smartChosen = collections.some((collection) => collection.id === state.collectionId && isSmart(collection));
  for (const button of viewButtons) {
    button.setAttribute('aria-pressed', String(!smartChosen && button.dataset.view === state.view));
    // A smart collection's own filters say whether its jobs are saved or applied.
    button.disabled = smartChosen;
    button.title = smartChosen ? 'A smart collection chooses its own jobs. Pick “All” under Collection to use these.' : '';
  }
  for (const button of layoutButtons) button.setAttribute('aria-pressed', String(button.dataset.layout === state.layout));
  void pageState.setValue(state);

  const [{ rows, totalInView, unreadableSmartCollection }, allEntries] = await Promise.all([listJobs(state), db.taxonomyEntries.toArray()]);
  const entries = new Map(allEntries.map((entry) => [entry.id, entry]));
  renderSmartBanner(collections, (id) => entries.get(id)?.canonicalName);
  saveSmartButton.hidden = editing !== null || state.collectionId !== null || !isFilterActive(state.filter);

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

  const showBoard = state.layout === 'board' && rows.length > 0;
  pageEl.classList.toggle('wide', state.layout === 'board');
  jobList.hidden = showBoard;
  boardEl.hidden = !showBoard;
  boardEl.replaceChildren();
  jobList.replaceChildren();
  if (showBoard) {
    boardEl.append(
      renderBoard(rows, {
        // Every job on the Applied tab has a stage; a smart collection may hold either.
        hideNotApplied: state.view === 'applied' && !smartChosen,
        cardParts: (row) => [scoreLine(row.score), stageSelect(row)],
        onMove: (row, to) => {
          if (moveLosesHistory(row, to) && !confirm(CLEAR_QUESTION)) return;
          void change(() => moveToColumn(row.job.id, to), `Moved “${row.job.title ?? 'the job'}” to ${COLUMN_LABELS[to]}.`);
        },
      }),
    );
  } else {
    jobList.append(...rows.map((row) => jobRow(row, collections, entries)));
  }
  if (rows.length === 0) {
    const message = unreadableSmartCollection
      ? 'Nothing to show until this smart collection’s filters are set again.'
      : narrowed && totalInView > 0
        ? 'No jobs match this search and these filters.'
        : smartChosen
          ? 'No jobs match this smart collection yet. New extractions that match will appear here.'
          : state.collectionId
            ? 'No jobs in this collection here.'
            : EMPTY[state.view];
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
for (const button of layoutButtons) {
  button.addEventListener('click', () => {
    state.layout = button.dataset.layout as Layout;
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
saveSmartButton.addEventListener('click', () => {
  const name = prompt('Name this smart collection. It will hold every job matching the current tab, search and filters, now and later.');
  if (name === null) return;
  void change(async () => {
    const collection = await createSmartCollection(name, filterForView(state.view, state.filter));
    // The list now comes from the collection itself, so the page's own filters start empty.
    setState({ ...state, collectionId: collection.id, filter: {} });
  }, 'Smart collection created. New jobs that match will appear in it on their own.');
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
