import './style.css';

// Phase 0 shell: proves the extraction round trip and gives Options
// somewhere to be linked from. The job card, match score, and tracker
// (design doc, "Flow") land in Phase 1 once there's a job to show.
document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <div class="app">
    <h1>CeeCee</h1>
    <button id="extract" type="button">Extract this job</button>
    <p id="status" class="status"></p>
    <a href="#" id="open-options" class="options-link">Settings</a>
  </div>
`;

const statusEl = document.querySelector<HTMLParagraphElement>('#status')!;

document.querySelector<HTMLButtonElement>('#extract')!.addEventListener('click', async () => {
  statusEl.textContent = 'Extracting…';
  const response = await browser.runtime.sendMessage({ type: 'ceecee:extract' });
  statusEl.textContent = response?.ok
    ? 'Triggered. Check the background console for now — Phase 1 renders the job card here.'
    : `Couldn't extract: ${response?.error ?? 'unknown error'}`;
});

document.querySelector<HTMLAnchorElement>('#open-options')!.addEventListener('click', (event) => {
  event.preventDefault();
  browser.runtime.openOptionsPage();
});
