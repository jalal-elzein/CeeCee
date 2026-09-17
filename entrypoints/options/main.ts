import { groqApiKey } from '@/lib/settings';
import { mountProfileDetails } from './profile-details';
import { mountTargetJobs } from './target-jobs';
import './style.css';

// Settings: the Groq API key (design doc, MVP feature scope), target jobs
// (which seed the taxonomy), and the rest of the user profile. Each section
// saves on its own.
document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="settings">
    <h1>CeeCee Settings</h1>

    <form id="api-key-form" class="settings-section" aria-labelledby="api-key-heading">
      <h2 id="api-key-heading">API key</h2>
      <label for="groq-api-key">Groq API key</label>
      <input id="groq-api-key" type="password" autocomplete="off" placeholder="gsk_…" />
      <p class="hint">
        Stored locally in your browser only — never sent anywhere but Groq.
        Get a key at
        <a href="https://console.groq.com/keys" target="_blank" rel="noopener">console.groq.com/keys</a>.
      </p>
      <button type="submit">Save API key</button>
      <p id="api-key-status" class="status" role="status"></p>
    </form>

    <section id="target-jobs" class="settings-section" aria-labelledby="target-jobs-heading"></section>

    <section id="profile" class="settings-section" aria-labelledby="profile-heading"></section>
  </main>
`;

const apiKeyForm = document.querySelector<HTMLFormElement>('#api-key-form')!;
const apiKeyInput = document.querySelector<HTMLInputElement>('#groq-api-key')!;
const apiKeyStatus = document.querySelector<HTMLParagraphElement>('#api-key-status')!;

void mountTargetJobs(document.querySelector<HTMLElement>('#target-jobs')!);
void mountProfileDetails(document.querySelector<HTMLElement>('#profile')!);

apiKeyInput.value = await groqApiKey.getValue();

apiKeyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await groqApiKey.setValue(apiKeyInput.value.trim());
  apiKeyStatus.textContent = 'Saved.';
});
