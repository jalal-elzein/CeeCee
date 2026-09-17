import { groqApiKey } from '@/lib/settings';
import './style.css';

// Phase 0 deliverable: paste a Groq API key, stored locally (design doc,
// MVP feature scope). The user profile form (tools, credentials, YOE,
// target titles, etc.) is Phase 1, added to this same page once the
// taxonomy layer exists to autocomplete against.
document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <form id="settings-form" class="settings">
    <h1>CeeCee Settings</h1>

    <label for="groq-api-key">Groq API key</label>
    <input id="groq-api-key" type="password" autocomplete="off" placeholder="gsk_…" />
    <p class="hint">
      Stored locally in your browser only — never sent anywhere but Groq.
      Get a key at
      <a href="https://console.groq.com/keys" target="_blank" rel="noopener">console.groq.com/keys</a>.
    </p>

    <button type="submit">Save</button>
    <p id="status" class="status" role="status"></p>
  </form>
`;

const form = document.querySelector<HTMLFormElement>('#settings-form')!;
const apiKeyInput = document.querySelector<HTMLInputElement>('#groq-api-key')!;
const statusEl = document.querySelector<HTMLParagraphElement>('#status')!;

apiKeyInput.value = await groqApiKey.getValue();

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  await groqApiKey.setValue(apiKeyInput.value.trim());
  statusEl.textContent = 'Saved.';
});
