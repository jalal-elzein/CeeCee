import { db, type JobRecord, type LlmExtraction, type LlmFields } from '@/lib/db';
import { locateAll, mergeExtraction } from '@/lib/extraction/merge';
import { buildJobRecord, type JobRecordDraft } from '@/lib/extraction/pipeline';
import type { ReadablePage } from '@/lib/extraction/readable-page';
import { segmentPosting } from '@/lib/extraction/segmentation';
import { getActiveProvider, LlmError, type LlmErrorKind, type LlmProvider } from '@/lib/providers';
import { POSTING_PROMPT_VERSION } from '@/lib/providers/posting-extraction';
import { changedTaxonomy, promoteCandidates, type PromotionSummary } from '@/lib/taxonomy/promotion';
import { mergeAndStore, refreshAllJobs, ruleBasedLayer, TermResolver } from './layers';
import { saveExtractedJob, type ExtractOutcome } from './store';

/** How long the popup waits on the model before showing the rule-based result alone. */
export const LLM_TIMEOUT_MS = 20_000;

/** What happened to the LLM pass, so the card can say so (design doc, "every failure degrades to something actionable"). */
export type LlmStatus =
  | { state: 'done' }
  /** The posting is unchanged since its last read; the stored layer was reused. */
  | { state: 'cached' }
  | { state: 'no-key' }
  | { state: 'failed'; kind: LlmErrorKind; message: string };

export interface ExtractResult {
  record: JobRecordDraft;
  outcome: ExtractOutcome;
  llm: LlmStatus;
  /** What the vocabulary learned during this extraction, if anything was due for promotion. */
  learned: PromotionSummary | null;
}

/** Promotion's own budget, on top of the extraction's: it only runs when a candidate reaches the threshold. */
export const PROMOTION_TIMEOUT_MS = 15_000;

/** Concurrent requests for the same version of a job share one call. */
const inFlight = new Map<string, Promise<LlmExtraction>>();

/**
 * Fields the model claims the page states must actually appear on it —
 * the same grounding as terms, done here because the page isn't stored.
 * Employment type, seniority and industry may be inferred, and the
 * company summary is written by the model, so they pass through.
 */
function groundFields(fields: LlmFields, page: ReadablePage, head: string, description: string): LlmFields {
  const pageText = [page.pageTitle, head, description].join('\n');
  const onPage = (value: string | null) => (value && locateAll(pageText, value).length > 0 ? value : null);
  // Boards state pay and contract terms in the header as often as in the text.
  const postingText = [page.header ?? '', description].join('\n');
  return {
    ...fields,
    title: onPage(fields.title),
    company: onPage(fields.company),
    location: onPage(fields.location),
    salary: fields.salary && locateAll(postingText, fields.salary.text).length > 0 ? fields.salary : null,
    contractLength: fields.contractLength && locateAll(postingText, fields.contractLength.text).length > 0 ? fields.contractLength : null,
  };
}

async function readWithLlm(provider: LlmProvider, draft: JobRecordDraft, contentHash: string, page: ReadablePage): Promise<LlmExtraction> {
  const key = `${draft.id}:${contentHash}`;
  const pending = inFlight.get(key);
  if (pending) return pending;

  // The page header carries the facts boards list beside the title (hybrid, seniority, pay).
  const head = [page.header, segmentPosting(page.markdown).head].filter(Boolean).join('\n\n');
  const call = provider
    .extractJobPosting(
      {
        pageTitle: page.pageTitle,
        head,
        description: draft.rawDescription,
        knownTerms: [...new Set(draft.extractedTerms.map((term) => term.surfaceForm))],
      },
      { signal: AbortSignal.timeout(LLM_TIMEOUT_MS) },
    )
    .then(
      (reply): LlmExtraction => ({
        contentHash,
        promptVersion: POSTING_PROMPT_VERSION,
        model: reply.model,
        extractedAt: Date.now(),
        terms: reply.terms,
        hardRequirements: reply.hardRequirements,
        fields: groundFields(reply.fields, page, head, draft.rawDescription),
      }),
    )
    .finally(() => inFlight.delete(key));
  inFlight.set(key, call);
  return call;
}

function statusOf(error: unknown): LlmStatus {
  if (error instanceof LlmError) return error.kind === 'no-key' ? { state: 'no-key' } : { state: 'failed', kind: error.kind, message: error.message };
  return { state: 'failed', kind: 'api', message: error instanceof Error ? error.message : String(error) };
}

/**
 * One click of "Extract": the rule-based pass, save, the LLM pass (unless
 * the posting is unchanged since its last read), merge, store. Returns once,
 * with everything (design doc, "Merging the two passes" — Flow).
 */
export interface ExtractOptions {
  /** Re-extract from scratch: ignore the stored full read and ask the model again. */
  fresh?: boolean;
}

export async function extractPosting(
  page: ReadablePage,
  provider: LlmProvider = getActiveProvider(),
  { fresh = false }: ExtractOptions = {},
): Promise<ExtractResult> {
  const active = await db.taxonomyEntries.where('status').equals('active').toArray();
  const draft = buildJobRecord({ page, entries: active });

  let saved: JobRecord | null = null;
  let outcome: ExtractOutcome = 'unsaved';
  try {
    ({ record: saved, outcome } = await saveExtractedJob(draft, { fresh }));
  } catch (error) {
    // Storage failing shouldn't cost the user the extraction they're looking at.
    console.error('[ceecee] saving the extraction failed', error);
  }

  let llm: LlmExtraction | null = null;
  let status: LlmStatus;
  // A cache hit needs the same text and the same prompt: a read from an older
  // prompt lacks fields added since (visa sponsorship, say), so it's redone.
  if (saved?.llm && saved.llm.contentHash === saved.contentHash && (saved.llm.promptVersion ?? 1) === POSTING_PROMPT_VERSION) {
    llm = saved.llm;
    status = { state: 'cached' };
  } else {
    try {
      llm = await readWithLlm(provider, saved ?? draft, saved?.contentHash ?? 'unsaved', page);
      status = { state: 'done' };
    } catch (error) {
      status = statusOf(error);
      if (status.state === 'failed') console.warn('[ceecee] the LLM pass failed', error);
    }
  }

  if (!saved) {
    const resolver = new TermResolver(await db.taxonomyEntries.toArray().catch(() => active));
    return { record: mergeExtraction({ ruleBased: draft, llm, resolve: resolver.resolve }), outcome, llm: status, learned: null };
  }

  let record = await db.transaction('rw', db.jobs, db.taxonomyEntries, async () => {
    const current = await db.jobs.get(saved.id);
    // Re-extracted with different text while the model was reading: this
    // result describes old text, and the newer run makes its own call.
    const fresh = current?.contentHash === saved.contentHash;
    const base = fresh ? current : saved;
    const entries = await db.taxonomyEntries.toArray();
    const resolver = new TermResolver(entries);
    const ruleBased = ruleBasedLayer(base, entries.filter((entry) => entry.status === 'active'));
    if (!fresh) return mergeExtraction({ ruleBased, llm: current?.llm ?? null, resolve: resolver.resolve }) as JobRecord;
    return mergeAndStore(ruleBased, llm, resolver);
  });

  // This posting may have taken a candidate to the promotion threshold.
  // Promoting now means the card already reflects what was learned.
  const learned = status.state === 'no-key' ? null : await promoteSafely(provider);
  if (changedTaxonomy(learned)) {
    await refreshAllJobs();
    record = (await db.jobs.get(record.id)) ?? record;
  }

  return { record, outcome, llm: status, learned };
}

/** Promotion failing is logged, not shown: candidates stay candidates and are retried on the next extraction. */
async function promoteSafely(provider: LlmProvider): Promise<PromotionSummary | null> {
  try {
    return await promoteCandidates(provider, { signal: AbortSignal.timeout(PROMOTION_TIMEOUT_MS) });
  } catch (error) {
    console.warn('[ceecee] promoting candidate terms failed', error);
    return null;
  }
}
