import type { ExtractResponse } from '@/entrypoints/background';
import { renderJobCard } from '@/lib/ui/job-card';
import { renderTrackingBar } from '@/lib/ui/tracking-bar';
import './style.css';

// Extraction is always user-triggered: this button is the only way in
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
    <button id="extract" type="button">Extract this job</button>
    <p id="status" class="status" role="status"></p>
    <div id="result"></div>
  </div>
`;

const extractButton = document.querySelector<HTMLButtonElement>('#extract')!;
const statusEl = document.querySelector<HTMLParagraphElement>('#status')!;
const resultEl = document.querySelector<HTMLDivElement>('#result')!;

extractButton.addEventListener('click', async () => {
  extractButton.disabled = true;
  // One wait for everything (design doc, "Merging the two passes" — Flow).
  statusEl.textContent = 'Reading this page… this can take a few seconds.';
  resultEl.replaceChildren();

  try {
    const response: ExtractResponse = await browser.runtime.sendMessage({ type: 'ceecee:extract' });
    if (response?.ok) {
      statusEl.textContent = '';
      const card = renderJobCard(response.record, { outcome: response.outcome, score: response.score, llm: response.llm, learned: response.learned });
      // Tracking needs a saved job; an unsaved one's card already says why.
      if (response.outcome !== 'unsaved') card.prepend(await renderTrackingBar(response.record.id, openJobsPage));
      resultEl.append(card);
    } else {
      statusEl.textContent = response?.error ?? 'Extraction failed.';
    }
  } catch (error) {
    statusEl.textContent = `Extraction failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    extractButton.disabled = false;
  }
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
