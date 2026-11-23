import { db, type Score } from '@/lib/db';
import { buildJobRecord, type JobRecordDraft } from '@/lib/extraction/pipeline';
import type { ReadablePage } from '@/lib/extraction/readable-page';
import { saveExtractedJob, type ExtractOutcome } from '@/lib/jobs/store';
import { scoreJob } from '@/lib/scoring/score';
import { loadScoringContext, rescoreAllJobs, scoreAndStoreJob } from '@/lib/scoring/store';
import { ensureCuratedSeed } from '@/lib/taxonomy/curated-seeding';

/** Seeding problems are logged, never surfaced: extraction still works on whatever taxonomy exists. */
async function ensureCuratedSeedSafely(): Promise<void> {
  try {
    const result = await ensureCuratedSeed();
    if (!result) return;
    console.info('[ceecee] curated taxonomy applied', result);
    // New groups and links change what saved jobs score.
    await rescoreAllJobs();
  } catch (error) {
    console.error('[ceecee] applying the curated taxonomy failed', error);
  }
}

/** How long to wait for the injected script to report back before giving up. */
const PAGE_READ_TIMEOUT_MS = 15_000;

export type ExtractResponse =
  | { ok: true; record: JobRecordDraft; outcome: ExtractOutcome; score: Score | null }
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
      handleExtractRequest()
        .then(sendResponse)
        .catch((error: unknown) => {
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        });
      return true; // keep the message channel open for the async response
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

  async function handleExtractRequest(): Promise<ExtractResponse> {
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
    const entries = await db.taxonomyEntries.where('status').equals('active').toArray();
    const draft = buildJobRecord({ page, entries });

    // A storage failure shouldn't cost the user the extraction they're
    // looking at (design doc, "every failure degrades to something actionable").
    let record: JobRecordDraft = draft;
    let outcome: ExtractOutcome = 'unsaved';
    try {
      ({ record, outcome } = await saveExtractedJob(draft));
    } catch (error) {
      console.error('[ceecee] saving the extraction failed', error);
    }

    return { ok: true, record, outcome, score: await scoreSafely(record, outcome !== 'unsaved') };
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
