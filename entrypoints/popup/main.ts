import type { ExtractResponse } from '@/entrypoints/background';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import { renderJobCard } from '@/lib/ui/job-card';
import { renderTrackingBar } from '@/lib/ui/tracking-bar';
import { mountAskPanel } from './ask-panel';
import './style.css';

// Extraction is always user-triggered: these buttons are the only way in
// (design doc, "Decision — extraction is always manually triggered").
document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <div class="app">
    <header class="app-header">
      <h1>CeeCee</h1>
      <nav class="header-links">
        <a href="#" id="open-jobs" class="options-link">Your jobs</a>
        <a href="#" id="open-options" class="options-link">Settings</a>
      </nav>
    </header>
    <div class="main-actions">
      <button id="extract" type="button">Extract this job</button>
      <button id="ask" type="button" class="secondary-button" aria-expanded="false" aria-controls="ask-section">Ask about this job…</button>
    </div>
    <p id="status" class="status" role="status"></p>
    <section id="ask-section" aria-label="Ask about this job"></section>
    <div id="result"></div>
  </div>
`;

const extractButton = document.querySelector<HTMLButtonElement>('#extract')!;
const askButton = document.querySelector<HTMLButtonElement>('#ask')!;
const statusEl = document.querySelector<HTMLParagraphElement>('#status')!;
const resultEl = document.querySelector<HTMLDivElement>('#result')!;
const askSection = document.querySelector<HTMLElement>('#ask-section')!;

const askPanel = mountAskPanel(askSection);

/** The posting shown in the popup, which "Ask" writes from. */
let current: JobRecordDraft | null = null;

/** Reads the page and shows the card. Returns the posting, or null with the reason in the status line. */
async function extract(): Promise<JobRecordDraft | null> {
  extractButton.disabled = askButton.disabled = true;
  current = null;
  askPanel.close();
  askButton.setAttribute('aria-expanded', 'false');
  // One wait for everything (design doc, "Merging the two passes" — Flow).
  statusEl.textContent = 'Reading this page… this can take a few seconds.';
  resultEl.replaceChildren();

  try {
    const response: ExtractResponse = await browser.runtime.sendMessage({ type: 'ceecee:extract' });
    if (!response?.ok) {
      statusEl.textContent = response?.error ?? 'Extraction failed.';
      return null;
    }
    statusEl.textContent = '';
    const card = renderJobCard(response.record, { outcome: response.outcome, score: response.score, llm: response.llm, learned: response.learned });
    // Tracking needs a saved job; an unsaved one's card already says why.
    if (response.outcome !== 'unsaved') card.prepend(await renderTrackingBar(response.record.id, openJobsPage));
    resultEl.append(card);
    current = response.record;
    return current;
  } catch (error) {
    statusEl.textContent = `Extraction failed: ${error instanceof Error ? error.message : String(error)}`;
    return null;
  } finally {
    extractButton.disabled = askButton.disabled = false;
  }
}

async function openAsk(record: JobRecordDraft): Promise<void> {
  await askPanel.open(record);
  askButton.setAttribute('aria-expanded', 'true');
}

extractButton.addEventListener('click', async () => {
  const record = await extract();
  // Picks up where the user left off if they were writing for this job.
  if (record && (await askPanel.hasDraftFor(record.id))) await openAsk(record);
});

// Asking needs the posting, so it reads the page first if that hasn't happened yet.
askButton.addEventListener('click', async () => {
  const record = current ?? (await extract());
  if (record) await openAsk(record);
});

document.querySelector<HTMLAnchorElement>('#open-options')!.addEventListener('click', (event) => {
  event.preventDefault();
  browser.runtime.openOptionsPage();
});

/** The tracked-jobs list opens in its own tab: it's a page to work in, not a popup. */
function openJobsPage(): void {
  void browser.tabs.create({ url: browser.runtime.getURL('/jobs.html') });
  window.close();
}

document.querySelector<HTMLAnchorElement>('#open-jobs')!.addEventListener('click', (event) => {
  event.preventDefault();
  openJobsPage();
});
