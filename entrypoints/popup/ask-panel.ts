import { storage } from '#imports';
import type { AnswerRequest, AnswerResponse } from '@/entrypoints/background';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import { measure, type LengthLimit, type LengthUnit } from '@/lib/providers/answer-writing';
import { element, setMarkup } from '@/lib/ui/dom';

/**
 * "Ask about this job": a request box for anything an application asks
 * for — a cover letter, "Why do you want to join us?" — written from the
 * extracted posting, with an optional length limit.
 *
 * The popup closes as soon as the user clicks the page, which is exactly
 * when they go to paste, so the request and answer are kept for the job
 * and come back when the popup is opened on it again.
 */

interface AskDraft {
  jobId: string;
  request: string;
  limitAmount: string;
  limitUnit: LengthUnit;
  answer: string;
}

const askDraft = storage.defineItem<AskDraft | null>('local:askDraft', { fallback: null });

const PRESETS: { label: string; request: (record: JobRecordDraft) => string }[] = [
  { label: 'Cover letter', request: () => 'Write a cover letter for this role.' },
  { label: 'Why this company?', request: (record) => `Answer: Why do you want to work at ${record.company ?? 'this company'}?` },
  { label: 'Why this role?', request: () => 'Answer: Why are you interested in this role?' },
];

export interface AskPanel {
  /** Shows the panel for this job, restoring what was written for it last time. */
  open(record: JobRecordDraft): Promise<void>;
  close(): void;
  /** Whether a request was in progress for this job when the popup last closed. */
  hasDraftFor(jobId: string): Promise<boolean>;
}

export function mountAskPanel(container: HTMLElement): AskPanel {
  setMarkup(container, `
    <form class="ask-panel" novalidate>
      <h2 class="ask-heading">Ask about this job</h2>
      <div class="ask-presets pills" role="group" aria-label="Common requests"></div>
      <label for="ask-request" class="visually-hidden">What should CeeCee write?</label>
      <textarea id="ask-request" rows="3" spellcheck="true"
        placeholder="e.g. Write a cover letter, or paste a question from the application form"></textarea>
      <div class="ask-limit">
        <label for="ask-limit-amount">Length limit</label>
        <input id="ask-limit-amount" type="number" min="1" step="1" inputmode="numeric" placeholder="none" />
        <label for="ask-limit-unit" class="visually-hidden">Limit unit</label>
        <select id="ask-limit-unit">
          <option value="words">words</option>
          <option value="characters">characters</option>
        </select>
        <span class="secondary-text">optional</span>
      </div>
      <p class="hint">
        Sends your request, this posting and the keywords from your profile (skills, credentials,
        target roles…) to Groq. CeeCee leaves [notes in brackets] where details like projects and
        employers belong.
      </p>
      <button type="submit" id="ask-submit" class="btn btn-primary btn-block">Write it</button>
      <p id="ask-status" class="status" role="status"></p>
      <div id="ask-result" class="ask-result" hidden>
        <label for="ask-answer" class="visually-hidden">Answer</label>
        <textarea id="ask-answer" rows="12"></textarea>
        <p id="ask-count" class="secondary-text"></p>
        <div class="ask-actions">
          <button type="button" id="ask-copy" class="btn btn-primary">Copy</button>
          <button type="submit" id="ask-again" class="btn">Write another version</button>
        </div>
      </div>
    </form>
  `);

  const form = container.querySelector<HTMLFormElement>('form')!;
  const presets = container.querySelector<HTMLDivElement>('.ask-presets')!;
  const requestInput = container.querySelector<HTMLTextAreaElement>('#ask-request')!;
  const amountInput = container.querySelector<HTMLInputElement>('#ask-limit-amount')!;
  const unitSelect = container.querySelector<HTMLSelectElement>('#ask-limit-unit')!;
  const submitButton = container.querySelector<HTMLButtonElement>('#ask-submit')!;
  const againButton = container.querySelector<HTMLButtonElement>('#ask-again')!;
  const status = container.querySelector<HTMLParagraphElement>('#ask-status')!;
  const result = container.querySelector<HTMLDivElement>('#ask-result')!;
  const answerInput = container.querySelector<HTMLTextAreaElement>('#ask-answer')!;
  const count = container.querySelector<HTMLParagraphElement>('#ask-count')!;
  const copyButton = container.querySelector<HTMLButtonElement>('#ask-copy')!;

  let record: JobRecordDraft | null = null;
  container.hidden = true;

  /** A blank or unusable amount means no limit, rather than an error to fix. */
  function currentLimit(): LengthLimit | null {
    const amount = Math.floor(Number(amountInput.value));
    return amountInput.value.trim() && Number.isFinite(amount) && amount > 0 ? { amount, unit: unitSelect.value as LengthUnit } : null;
  }

  /** Counted live, since the user may edit the answer before pasting it. */
  function updateCount(): void {
    const limit = currentLimit();
    const unit = limit?.unit ?? 'words';
    const length = measure(answerInput.value, unit);
    const over = limit !== null && length > limit.amount;
    count.textContent = limit
      ? `${length} / ${limit.amount} ${unit}${over ? ': over the limit, so trim it before pasting' : ''}`
      : `${length} ${length === 1 ? 'word' : 'words'}, ${measure(answerInput.value, 'characters')} characters`;
    count.classList.toggle('over-limit', over);
  }

  function saveDraft(): void {
    if (!record) return;
    void askDraft.setValue({
      jobId: record.id,
      request: requestInput.value,
      limitAmount: amountInput.value,
      limitUnit: unitSelect.value as LengthUnit,
      answer: result.hidden ? '' : answerInput.value,
    });
  }

  function showAnswer(answer: string): void {
    answerInput.value = answer;
    result.hidden = answer === '';
    updateCount();
  }

  for (const preset of PRESETS) {
    const button = element('button', 'preset btn btn-sm', preset.label);
    button.type = 'button';
    button.addEventListener('click', () => {
      if (!record) return;
      requestInput.value = preset.request(record);
      requestInput.focus();
      saveDraft();
    });
    presets.append(button);
  }

  requestInput.addEventListener('input', saveDraft);
  amountInput.addEventListener('input', () => (updateCount(), saveDraft()));
  unitSelect.addEventListener('change', () => (updateCount(), saveDraft()));
  answerInput.addEventListener('input', () => (updateCount(), saveDraft()));

  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(answerInput.value);
      status.textContent = 'Copied.';
    } catch {
      answerInput.select();
      status.textContent = document.execCommand('copy') ? 'Copied.' : 'Couldn’t copy: select the text and copy it yourself.';
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!record) return;
    if (!requestInput.value.trim()) {
      status.textContent = 'Say what CeeCee should write first, or pick one of the suggestions.';
      requestInput.focus();
      return;
    }
    submitButton.disabled = againButton.disabled = true;
    status.textContent = 'Writing… this can take up to a minute.';
    try {
      const message: AnswerRequest = { type: 'ceecee:answer', record, request: requestInput.value, limit: currentLimit() };
      const response: AnswerResponse = await browser.runtime.sendMessage(message);
      if (response?.ok) {
        showAnswer(response.answer);
        saveDraft();
        status.textContent = response.overLimit ? 'CeeCee couldn’t get this under the limit, even on a second try. Trim it before pasting.' : '';
      } else {
        status.textContent = response?.error ?? 'Couldn’t write an answer.';
      }
    } catch (error) {
      status.textContent = `Couldn’t write an answer: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      submitButton.disabled = againButton.disabled = false;
    }
  });

  return {
    async open(next) {
      const isNewJob = record?.id !== next.id;
      record = next;
      container.hidden = false;
      if (isNewJob) {
        const draft = await askDraft.getValue();
        const restored = draft?.jobId === next.id ? draft : null;
        requestInput.value = restored?.request ?? '';
        amountInput.value = restored?.limitAmount ?? '';
        unitSelect.value = restored?.limitUnit ?? 'words';
        showAnswer(restored?.answer ?? '');
        status.textContent = '';
      }
      requestInput.focus();
    },
    close() {
      container.hidden = true;
    },
    async hasDraftFor(jobId) {
      const draft = await askDraft.getValue();
      return draft?.jobId === jobId && (draft.request.trim() !== '' || draft.answer !== '');
    },
  };
}
