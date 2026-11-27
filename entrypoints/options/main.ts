import { GroqProvider, keyHint, looksLikeGroqKey } from '@/lib/providers/groq';
import { DEFAULT_GROQ_MODEL } from '@/lib/providers/models';
import { groqApiKey, groqModel } from '@/lib/settings';
import { mountProfileDetails } from './profile-details';
import { mountTargetJobs } from './target-jobs';
import { mountDataSection } from './data';
import { mountVocabulary } from './vocabulary';
import './style.css';

// Settings: the Groq API key (design doc, MVP feature scope), target jobs
// (which seed the taxonomy), and the rest of the user profile. Each section
// saves on its own.
document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="settings">
    <h1>CeeCee Settings</h1>

    <form id="api-key-form" class="settings-section" aria-labelledby="api-key-heading">
      <h2 id="api-key-heading">Groq</h2>
      <label for="groq-api-key">API key</label>
      <!-- "new-password", not "off": Firefox ignores "off" on password fields and may autofill a saved login here. -->
      <input id="groq-api-key" type="password" autocomplete="new-password" spellcheck="false" placeholder="gsk_…" />
      <p class="hint">
        Stored locally in your browser only — never sent anywhere but Groq.
        Get a key at
        <a href="https://console.groq.com/keys" target="_blank" rel="noopener">console.groq.com/keys</a>.
        Extracting a job sends only the posting. “Ask about this job” also sends the keywords
        from your profile (skills, credentials, target roles and so on), never anything else.
      </p>
      <label for="groq-model">Model</label>
      <input id="groq-model" type="text" autocomplete="off" spellcheck="false" placeholder="${DEFAULT_GROQ_MODEL}" />
      <p class="hint">
        Any chat model ID from
        <a href="https://console.groq.com/docs/models" target="_blank" rel="noopener">Groq's model list</a>.
        Leave blank for ${DEFAULT_GROQ_MODEL}.
      </p>
      <div class="button-row">
        <button type="submit">Save</button>
        <button type="button" id="test-groq">Test connection</button>
      </div>
      <p id="api-key-status" class="status" role="status"></p>
    </form>

    <section id="target-jobs" class="settings-section" aria-labelledby="target-jobs-heading"></section>

    <section id="profile" class="settings-section" aria-labelledby="profile-heading"></section>

    <section id="vocabulary" class="settings-section" aria-labelledby="vocabulary-heading"></section>

    <section id="data" class="settings-section" aria-labelledby="data-heading"></section>
  </main>
`;

const apiKeyForm = document.querySelector<HTMLFormElement>('#api-key-form')!;
const apiKeyInput = document.querySelector<HTMLInputElement>('#groq-api-key')!;
const apiKeyStatus = document.querySelector<HTMLParagraphElement>('#api-key-status')!;

void mountTargetJobs(document.querySelector<HTMLElement>('#target-jobs')!);
void mountProfileDetails(document.querySelector<HTMLElement>('#profile')!);
void mountVocabulary(document.querySelector<HTMLElement>('#vocabulary')!);
mountDataSection(document.querySelector<HTMLElement>('#data')!);

const modelInput = document.querySelector<HTMLInputElement>('#groq-model')!;
const testButton = document.querySelector<HTMLButtonElement>('#test-groq')!;

/** Lets the user compare against the Groq console without revealing the key, and flags keys that can't be Groq's. */
const describeKey = (key: string) =>
  looksLikeGroqKey(key)
    ? `The key is ${keyHint(key)}.`
    : `The key is ${keyHint(key)}. That doesn't look like a Groq key: those start with gsk_ and contain only letters and digits.`;

const savedKey = await groqApiKey.getValue();
apiKeyInput.value = savedKey;
modelInput.value = await groqModel.getValue();
if (savedKey) apiKeyStatus.textContent = `Saved. ${describeKey(savedKey)}`;

apiKeyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = apiKeyInput.value.trim();
  await Promise.all([groqApiKey.setValue(key), groqModel.setValue(modelInput.value.trim())]);
  apiKeyStatus.textContent = key ? `Saved. ${describeKey(key)}` : 'Saved, without a key.';
});

// Tests what's typed, saved or not, so a bad key is caught before it's used.
testButton.addEventListener('click', async () => {
  testButton.disabled = true;
  apiKeyStatus.textContent = 'Testing…';
  try {
    const { message } = await new GroqProvider().testConnection(apiKeyInput.value, modelInput.value);
    apiKeyStatus.textContent = message;
  } finally {
    testButton.disabled = false;
  }
});
