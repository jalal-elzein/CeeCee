import type { ExtractResponse } from '@/entrypoints/background';
import { renderJobCard } from '@/lib/ui/job-card';
import './style.css';

// Extraction is always user-triggered: this button is the only way in
// (design doc, "Decision — extraction is always manually triggered").
document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <div class="app">
    <header class="app-header">
      <h1>CeeCee</h1>
      <a href="#" id="open-options" class="options-link">Settings</a>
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
      resultEl.append(
        renderJobCard(response.record, { outcome: response.outcome, score: response.score, llm: response.llm, learned: response.learned }),
      );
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
