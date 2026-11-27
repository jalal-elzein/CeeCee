import type { Score } from '@/lib/db';
import type { JobRecordDraft } from '@/lib/extraction/pipeline';
import type { ReadablePage } from '@/lib/extraction/readable-page';
import { extractPosting, type LlmStatus } from '@/lib/jobs/extract';
import { refreshAllJobs } from '@/lib/jobs/layers';
import { getActiveProvider, LlmError, type LengthLimit } from '@/lib/providers';
import { applicantContextOf, postingContextOf } from '@/lib/providers/answer-writing';
import { getUserProfile } from '@/lib/profile';
import { findJobByUrl, type ExtractOutcome } from '@/lib/jobs/store';
import { scoreJob } from '@/lib/scoring/score';
import { getScore, loadScoringContext, scoreAndStoreJob } from '@/lib/scoring/store';
import { ensureCuratedSeed } from '@/lib/taxonomy/curated-seeding';
import type { PromotionSummary } from '@/lib/taxonomy/promotion';

/** Seeding problems are logged, never surfaced: extraction still works on whatever taxonomy exists. */
async function ensureCuratedSeedSafely(): Promise<void> {
  try {
    const result = await ensureCuratedSeed();
    if (!result) return;
    console.info('[ceecee] curated taxonomy applied', result);
    // New entries, groups and links change what saved jobs contain and score.
    await refreshAllJobs();
  } catch (error) {
    console.error('[ceecee] applying the curated taxonomy failed', error);
  }
}

/** How long to wait for the injected script to report back before giving up. */
const PAGE_READ_TIMEOUT_MS = 15_000;

/** Writing a long cover letter, and shortening it once, can take a while on a busy model. */
const WRITING_TIMEOUT_MS = 60_000;

export interface AnswerRequest {
  type: 'ceecee:answer';
  record: JobRecordDraft;
  request: string;
  limit: LengthLimit | null;
}

export type AnswerResponse = { ok: true; answer: string; length: number; overLimit: boolean } | { ok: false; error: string };

async function handleAnswerRequest({ record, request, limit }: AnswerRequest): Promise<AnswerResponse> {
  if (!request.trim()) return { ok: false, error: 'Say what CeeCee should write first.' };
  try {
    const { answer, length, overLimit } = await getActiveProvider().writeAnswer(
      { request, posting: postingContextOf(record), applicant: applicantContextOf(await getUserProfile()), limit },
      { signal: AbortSignal.timeout(WRITING_TIMEOUT_MS) },
    );
    return { ok: true, answer, length, overLimit };
  } catch (error) {
    if (error instanceof LlmError && error.kind === 'no-key') return { ok: false, error: 'Add a Groq API key in Settings to have CeeCee write answers.' };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** What the popup shows on opening: the saved job for the current tab, if there is one. */
export type LookupResponse = { found: true; record: JobRecordDraft; score: Score | null } | { found: false };

export type ExtractResponse =
  | { ok: true; record: JobRecordDraft; outcome: ExtractOutcome; score: Score | null; llm: LlmStatus; learned: PromotionSummary | null }
  | { ok: false; error: string };

// Background service worker: orchestrates extraction. Owns the only call
// site for injecting the extractor script and (from the LLM pass on) the
// only call site for the provider layer. See design doc, "Flow" under
// Architecture & Key Design Decisions.
export default defineBackground(() => {
  /** Injected scripts report back by message, so requests are matched to the tab they came from. */
  const pendingReads = new Map<number, (page: ReadablePage | null) => void>();

  // Install and every update, so a new seed version reaches existing installs.
  browser.runtime.onInstalled.addListener(() => void ensureCuratedSeedSafely());

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'ceecee:extract') {
      handleExtractRequest(message.fresh === true)
        .then(sendResponse)
        .catch((error: unknown) => {
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        });
      return true; // keep the message channel open for the async response
    }

    if (message?.type === 'ceecee:answer') {
      void handleAnswerRequest(message as AnswerRequest).then(sendResponse);
      return true;
    }

    if (message?.type === 'ceecee:lookup') {
      handleLookupRequest()
        .then(sendResponse)
        .catch((error: unknown) => {
          console.error('[ceecee] looking up the current tab failed', error);
          sendResponse({ found: false });
        });
      return true;
    }

    if (message?.type === 'ceecee:page-read') {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) pendingReads.get(tabId)?.(message.page ?? null);
    }
    return undefined;
  });

  async function readActiveTab(tabId: number): Promise<ReadablePage | null> {
    const page = new Promise<ReadablePage | null>((resolve) => pendingReads.set(tabId, resolve));
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("The page didn't respond in time. Try reloading it and extracting again.")), PAGE_READ_TIMEOUT_MS),
    );

    try {
      await browser.scripting.executeScript({ target: { tabId }, files: ['/extractor.js'] });
      return await Promise.race([page, timeout]);
    } finally {
      pendingReads.delete(tabId);
    }
  }

  /**
   * Finds the current tab's saved job without reading the page. The popup
   * was just opened, so activeTab grants the tab's URL.
   */
  async function handleLookupRequest(): Promise<LookupResponse> {
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.url) return { found: false };
    const record = await findJobByUrl(activeTab.url);
    if (!record) return { found: false };
    // Scores are rebuilt whenever the profile or vocabulary changes, so a stored one is current.
    return { found: true, record, score: (await getScore(record.id)) ?? (await scoreSafely(record, true)) };
  }

  /** `fresh` re-extracts from scratch, ignoring the stored full read. */
  async function handleExtractRequest(fresh: boolean): Promise<ExtractResponse> {
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) return { ok: false, error: 'No active tab to extract from.' };

    let page: ReadablePage | null;
    try {
      page = await readActiveTab(activeTab.id);
    } catch (error) {
      // Browser-internal pages and the extension gallery can't be injected into.
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: /cannot access|chrome:\/\/|extension/i.test(message) ? "CeeCee can't read this kind of page." : message };
    }

    if (!page) return { ok: false, error: "Couldn't find a job posting on this page." };

    // A no-op once applied; covers an install-time apply that failed or never ran.
    await ensureCuratedSeedSafely();
    const { record, outcome, llm, learned } = await extractPosting(page, undefined, { fresh });
    return { ok: true, record, outcome, llm, learned, score: await scoreSafely(record, outcome !== 'unsaved') };
  }

  /** A scoring failure leaves the card without a score rather than failing the extraction. */
  async function scoreSafely(record: JobRecordDraft, saved: boolean): Promise<Score | null> {
    try {
      if (saved) return await scoreAndStoreJob(record);
      const { profile, taxonomy } = await loadScoringContext();
      return scoreJob(record, profile, taxonomy);
    } catch (error) {
      console.error('[ceecee] scoring the extraction failed', error);
      return null;
    }
  }
});
