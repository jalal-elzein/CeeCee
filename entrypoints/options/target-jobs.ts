import type { TargetJob, TargetJobOccupation } from '@/lib/db';
import { loadOnetSeed } from '@/lib/onet/loader';
import type { OnetSeed } from '@/lib/onet/types';
import { getUserProfile, MAX_TARGET_JOBS, saveTargetJobs } from '@/lib/profile';
import { refreshAllJobsInBackground } from '@/lib/jobs/layers';
import { findJobTitleMatches, jobTitleKey, type JobTitleMatch } from '@/lib/taxonomy/title-matching';
import { setMarkup } from '@/lib/ui/dom';

const MIN_QUERY_LENGTH = 2;
const MAX_RESULTS = 8;
const OCCUPATIONS_SHOWN = 2;

/**
 * Secondary line for a job title: the O*NET occupations it's filed under,
 * minus the one it's the name of (repeating that adds nothing). Null when
 * nothing is left to show. Long lists are truncated; the full list goes in
 * `full` for a tooltip.
 */
function describeOccupations(title: string, occupations: TargetJobOccupation[]): { short: string; full: string } | null {
  const others = occupations.map((occupation) => occupation.title).filter((name) => name !== title);
  if (others.length === 0) return null;
  const shown = others.slice(0, OCCUPATIONS_SHOWN).join(', ');
  const hidden = others.length - OCCUPATIONS_SHOWN;
  return { short: hidden > 0 ? `${shown}, +${hidden} more` : shown, full: others.join(', ') };
}

/**
 * Target-jobs form: search O*NET job titles, pick up to MAX_TARGET_JOBS,
 * and save — which seeds the taxonomy with the software of every occupation
 * those titles are filed under (design doc, "Seeding from O*NET").
 *
 * The search box follows the ARIA combobox pattern (listbox popup,
 * aria-activedescendant for the highlighted option) so it works from the
 * keyboard and with screen readers. Picks are deduplicated by title name
 * only: O*NET files ML Engineer, AI Engineer, and Data Scientist-type titles
 * under shared occupations, but they're different jobs, so each gets its
 * own slot.
 */
export async function mountTargetJobs(container: HTMLElement): Promise<void> {
  setMarkup(container, `
    <h2 id="target-jobs-heading">Target jobs</h2>
    <p class="hint">
      Pick up to ${MAX_TARGET_JOBS} jobs you're applying for. Saving adds the software those
      jobs commonly use to the tools CeeCee recognizes in postings.
    </p>

    <label for="target-job-search">Search job titles</label>
    <div class="combobox">
      <input
        id="target-job-search"
        type="text"
        role="combobox"
        autocomplete="off"
        aria-autocomplete="list"
        aria-expanded="false"
        aria-controls="target-job-results"
        aria-describedby="target-job-search-hint"
        placeholder="e.g. Backend Developer"
        disabled
      />
      <ul id="target-job-results" class="combobox-results" role="listbox" aria-label="Matching job titles" hidden></ul>
    </div>
    <p id="target-job-search-hint" class="hint" aria-live="polite"></p>

    <ul id="target-job-selected" class="selected-jobs" aria-label="Selected target jobs" hidden></ul>

    <button id="target-jobs-save" type="button" class="primary">Save target jobs</button>
    <p id="target-jobs-status" class="status" role="status"></p>
  `);

  const searchInput = container.querySelector<HTMLInputElement>('#target-job-search')!;
  const resultsList = container.querySelector<HTMLUListElement>('#target-job-results')!;
  const searchHint = container.querySelector<HTMLParagraphElement>('#target-job-search-hint')!;
  const selectedList = container.querySelector<HTMLUListElement>('#target-job-selected')!;
  const saveButton = container.querySelector<HTMLButtonElement>('#target-jobs-save')!;
  const statusEl = container.querySelector<HTMLParagraphElement>('#target-jobs-status')!;

  let seed: OnetSeed | null = null;
  let seedError: string | null = null;
  let selected: TargetJob[] = [];
  let results: JobTitleMatch[] = [];
  let activeIndex = -1;
  let hasUnsavedChanges = false;

  const isSelected = (title: string) => selected.some((job) => jobTitleKey(job.title) === jobTitleKey(title));

  function occupationLine(title: string, occupations: TargetJobOccupation[], suffix?: string): HTMLSpanElement | null {
    const description = describeOccupations(title, occupations);
    const text = [description?.short, suffix].filter(Boolean).join(' · ');
    if (!text) return null;
    const line = document.createElement('span');
    line.className = 'secondary-text';
    line.textContent = text;
    if (description && description.full !== description.short) line.title = description.full;
    return line;
  }

  function renderHint() {
    const query = searchInput.value.trim();
    if (seedError) {
      searchHint.textContent = `Couldn't load job titles: ${seedError}`;
    } else if (!seed) {
      searchHint.textContent = 'Loading job titles…';
    } else if (selected.length >= MAX_TARGET_JOBS) {
      searchHint.textContent = `${MAX_TARGET_JOBS} of ${MAX_TARGET_JOBS} selected. Remove one to add another.`;
    } else if (query.length >= MIN_QUERY_LENGTH && results.length === 0) {
      searchHint.textContent = `No job titles match "${query}".`;
    } else {
      searchHint.textContent = `${selected.length} of ${MAX_TARGET_JOBS} selected.`;
    }
  }

  function closeResults() {
    resultsList.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.removeAttribute('aria-activedescendant');
  }

  function renderResults() {
    if (results.length === 0) {
      resultsList.replaceChildren();
      closeResults();
      return;
    }

    resultsList.replaceChildren(
      ...results.map((match, index) => {
        const alreadyAdded = isSelected(match.title);
        const option = document.createElement('li');
        option.id = `target-job-option-${index}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(index === activeIndex));
        if (alreadyAdded) option.setAttribute('aria-disabled', 'true');

        const title = document.createElement('span');
        title.textContent = match.title;
        option.append(title);
        const occupations = occupationLine(match.title, match.occupations, alreadyAdded ? 'already added' : undefined);
        if (occupations) option.append(occupations);
        // mousedown, not click: keeps focus in the input so blur doesn't close the list first.
        option.addEventListener('mousedown', (event) => {
          event.preventDefault();
          choose(index);
        });
        return option;
      }),
    );

    resultsList.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
    if (activeIndex >= 0) {
      searchInput.setAttribute('aria-activedescendant', `target-job-option-${activeIndex}`);
      resultsList.querySelector(`#target-job-option-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
    } else {
      searchInput.removeAttribute('aria-activedescendant');
    }
  }

  function runSearch() {
    const query = searchInput.value.trim();
    results = seed && query.length >= MIN_QUERY_LENGTH ? findJobTitleMatches(query, seed, MAX_RESULTS) : [];
    // Always the top result, even if it's already added: skipping ahead would
    // make Enter silently pick a different, lower-ranked job than the one
    // shown first. choose() ignores already-added options.
    activeIndex = results.length > 0 ? 0 : -1;
    renderResults();
    renderHint();
  }

  function renderSelected() {
    selectedList.hidden = selected.length === 0;
    selectedList.replaceChildren(
      ...selected.map((job) => {
        const item = document.createElement('li');

        const text = document.createElement('span');
        text.className = 'selected-job-text';
        const title = document.createElement('span');
        title.textContent = job.title;
        text.append(title);
        const occupations = occupationLine(job.title, job.occupations);
        if (occupations) text.append(occupations);

        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'remove-button';
        removeButton.textContent = 'Remove';
        removeButton.setAttribute('aria-label', `Remove ${job.title}`);
        removeButton.addEventListener('click', () => {
          selected = selected.filter((other) => jobTitleKey(other.title) !== jobTitleKey(job.title));
          markChanged();
          searchInput.focus();
        });

        item.append(text, removeButton);
        return item;
      }),
    );

    searchInput.disabled = !seed || selected.length >= MAX_TARGET_JOBS;
    if (searchInput.disabled) closeResults();
    renderHint();
  }

  function markChanged() {
    hasUnsavedChanges = true;
    statusEl.textContent = 'Unsaved changes.';
    renderSelected();
  }

  function choose(index: number) {
    const match = results[index];
    if (!match || isSelected(match.title) || selected.length >= MAX_TARGET_JOBS) return;

    selected = [
      ...selected,
      { title: match.title, occupations: match.occupations.map(({ code, title }) => ({ code, title })) },
    ];
    searchInput.value = '';
    results = [];
    activeIndex = -1;
    closeResults();
    markChanged();
    if (!searchInput.disabled) searchInput.focus();
  }

  function moveActive(step: 1 | -1) {
    if (results.length === 0) return;
    activeIndex = activeIndex < 0 ? 0 : (activeIndex + step + results.length) % results.length;
    renderResults();
  }

  searchInput.addEventListener('input', runSearch);
  searchInput.addEventListener('focus', () => {
    if (results.length > 0) renderResults();
  });
  searchInput.addEventListener('blur', closeResults);
  searchInput.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveActive(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveActive(-1);
        break;
      case 'Enter':
        if (!resultsList.hidden && activeIndex >= 0) {
          event.preventDefault();
          choose(activeIndex);
        }
        break;
      case 'Escape':
        closeResults();
        break;
    }
  });

  saveButton.addEventListener('click', async () => {
    const saving = selected;
    saveButton.disabled = true;
    statusEl.textContent = 'Saving…';
    try {
      const { insertedCount, alreadyPresentCount } = await saveTargetJobs(saving);
      // New vocabulary is matched into saved jobs, which are then re-scored.
      refreshAllJobsInBackground();
      const changedSince = selected !== saving;
      hasUnsavedChanges = changedSince;

      let message = 'Saved.';
      if (saving.length > 0) {
        message = `Saved. Added ${insertedCount} ${insertedCount === 1 ? 'tool' : 'tools'} to CeeCee's vocabulary`;
        message += alreadyPresentCount > 0 ? ` (${alreadyPresentCount} already known).` : '.';
      }
      if (changedSince) message += " You've made changes since. Save again to keep them.";
      statusEl.textContent = message;
    } catch (error) {
      statusEl.textContent = `Couldn't save target jobs: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      saveButton.disabled = false;
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (hasUnsavedChanges) event.preventDefault();
  });

  renderHint();

  // Started before reading the profile so the two load in parallel, and so
  // nothing that goes wrong with saved picks can stop search from loading.
  // Settled into a value up front so a fast failure isn't an unhandled rejection.
  const seedLoad = loadOnetSeed().then(
    (loaded) => ({ loaded }),
    (error: unknown) => ({ error }),
  );

  try {
    selected = (await getUserProfile()).targetJobs;
    renderSelected();
  } catch (error) {
    selected = [];
    statusEl.textContent = `Couldn't load your saved target jobs: ${error instanceof Error ? error.message : String(error)}`;
  }

  const seedResult = await seedLoad;
  if ('loaded' in seedResult) {
    seed = seedResult.loaded;
  } else {
    seedError = seedResult.error instanceof Error ? seedResult.error.message : String(seedResult.error);
  }
  renderSelected();
}
