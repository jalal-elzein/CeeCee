import type { ExtractResponse, LookupResponse } from '@/entrypoints/background';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import { renderJobCard } from '@/lib/ui/job-card';
import { applyStoredTheme, themeToggle } from '@/lib/ui/theme';
import { renderTrackingBar } from '@/lib/ui/tracking-bar';
import { mountAskPanel } from './ask-panel';
import { setMarkup } from '@/lib/ui/dom';
import '@/lib/ui/theme.css';
import './style.css';

applyStoredTheme();

// Three views: the extract button until a job is read, then its card, and
// the ask form in place of the card. A page already saved shows its card on
// opening, without extracting again. Extraction is always user-triggered:
// these buttons are the only way in (design doc, "Decision — extraction is
// always manually triggered").
setMarkup(document.querySelector<HTMLDivElement>('#app')!, `
  <div class="app">
    <header class="app-header">
      <div class="brand"><span class="brand-mark" aria-hidden="true">C</span>CeeCee</div>
      <nav class="header-links" aria-label="CeeCee pages">
        <a href="#" id="open-jobs">Tracker</a>
        <a href="#" id="open-options">Settings</a>
      </nav>
    </header>

    <section id="start-view" class="start-view" hidden>
      <p class="start-text">Open a job posting, then let CeeCee read it.</p>
      <button id="extract" type="button" class="btn btn-primary extract-button">Extract this job</button>
      <button id="ask" type="button" class="btn btn-ghost btn-sm">Or ask about this job…</button>
    </section>

    <p id="status" class="status" role="status"></p>

    <section id="result-view" class="result-view" hidden>
      <div id="result"></div>
      <div class="card-actions">
        <button id="ask-result" type="button" class="btn btn-primary btn-block">Ask about this job</button>
        <button id="re-extract" type="button" class="btn btn-block">Re-extract</button>
      </div>
    </section>

    <section id="ask-view" class="ask-view" aria-label="Ask about this job" hidden>
      <button id="ask-back" type="button" class="btn btn-ghost btn-sm back-button">← Back to the job</button>
      <div id="ask-section"></div>
    </section>
  </div>
`);

const headerLinks = document.querySelector<HTMLElement>('.header-links')!;
headerLinks.append(themeToggle());

const startView = document.querySelector<HTMLElement>('#start-view')!;
const resultView = document.querySelector<HTMLElement>('#result-view')!;
const askView = document.querySelector<HTMLElement>('#ask-view')!;
const extractButton = document.querySelector<HTMLButtonElement>('#extract')!;
const askButton = document.querySelector<HTMLButtonElement>('#ask')!;
const askResultButton = document.querySelector<HTMLButtonElement>('#ask-result')!;
const reExtractButton = document.querySelector<HTMLButtonElement>('#re-extract')!;
const backButton = document.querySelector<HTMLButtonElement>('#ask-back')!;
const statusEl = document.querySelector<HTMLParagraphElement>('#status')!;
const resultEl = document.querySelector<HTMLDivElement>('#result')!;

const askPanel = mountAskPanel(document.querySelector<HTMLElement>('#ask-section')!);

type View = 'start' | 'result' | 'ask';

function show(view: View): void {
  startView.hidden = view !== 'start';
  resultView.hidden = view !== 'result';
  askView.hidden = view !== 'ask';
  window.scrollTo(0, 0);
}

/** The posting shown in the popup, which "Ask" writes from. */
let current: JobRecordDraft | null = null;

const busyButtons = [extractButton, askButton, askResultButton, reExtractButton];

/** Puts a job's card in the popup and shows it. */
async function showCard(record: JobRecordDraft, context: Parameters<typeof renderJobCard>[1] & { saved: boolean }): Promise<void> {
  // Tracking needs a saved job; an unsaved one's card already says why.
  const tracking = context.saved ? await renderTrackingBar(record.id) : null;
  resultEl.replaceChildren(renderJobCard(record, { ...context, tracking }));
  current = record;
  show('result');
}

/**
 * Reads the page and shows the card. Returns the posting, or null with the
 * reason in the status line. `fresh` re-extracts from scratch, asking the
 * model again rather than reusing what it read last time.
 */
async function extract(fresh = false): Promise<JobRecordDraft | null> {
  for (const button of busyButtons) button.disabled = true;
  const label = extractButton.textContent;
  extractButton.textContent = 'Reading this page…';
  reExtractButton.textContent = 'Reading this page…';
  // One wait for everything (design doc, "Merging the two passes" — Flow).
  statusEl.textContent = 'This can take a few seconds.';
  current = null;
  askPanel.close();

  try {
    const response: ExtractResponse = await browser.runtime.sendMessage({ type: 'ceecee:extract', fresh });
    if (!response?.ok) {
      statusEl.textContent = response?.error ?? 'Extraction failed.';
      show('start');
      return null;
    }
    statusEl.textContent = '';
    await showCard(response.record, {
      outcome: response.outcome,
      score: response.score,
      llm: response.llm,
      learned: response.learned,
      saved: response.outcome !== 'unsaved',
    });
    return response.record;
  } catch (error) {
    statusEl.textContent = `Extraction failed: ${error instanceof Error ? error.message : String(error)}`;
    show('start');
    return null;
  } finally {
    for (const button of busyButtons) button.disabled = false;
    extractButton.textContent = label;
    reExtractButton.textContent = 'Re-extract';
  }
}

async function openAsk(record: JobRecordDraft): Promise<void> {
  await askPanel.open(record);
  show('ask');
}

extractButton.addEventListener('click', async () => {
  const record = await extract();
  // Picks up where the user left off if they were writing for this job.
  if (record && (await askPanel.hasDraftFor(record.id))) await openAsk(record);
});

reExtractButton.addEventListener('click', () => void extract(true));

// Asking needs the posting, so it reads the page first if that hasn't happened yet.
askButton.addEventListener('click', async () => {
  const record = current ?? (await extract());
  if (record) await openAsk(record);
});
askResultButton.addEventListener('click', () => {
  if (current) void openAsk(current);
});
backButton.addEventListener('click', () => show(current ? 'result' : 'start'));

document.querySelector<HTMLAnchorElement>('#open-options')!.addEventListener('click', (event) => {
  event.preventDefault();
  browser.runtime.openOptionsPage();
});

/** The tracker opens in its own tab: it's a page to work in, not a popup. */
document.querySelector<HTMLAnchorElement>('#open-jobs')!.addEventListener('click', (event) => {
  event.preventDefault();
  void browser.tabs.create({ url: browser.runtime.getURL('/jobs.html') });
  window.close();
});

/**
 * On opening: if this page's job is already saved, show its card straight
 * away from what's stored, picking up an unfinished answer if there is one.
 * Otherwise, the extract button.
 */
async function showSavedJob(): Promise<void> {
  try {
    const response: LookupResponse = await browser.runtime.sendMessage({ type: 'ceecee:lookup' });
    if (response?.found) {
      await showCard(response.record, { outcome: 'unchanged', score: response.score, fromStore: true, saved: true });
      if (await askPanel.hasDraftFor(response.record.id)) await openAsk(response.record);
      return;
    }
  } catch (error) {
    console.error('[ceecee] looking up this page failed', error);
  }
  show('start');
}

void showSavedJob();
