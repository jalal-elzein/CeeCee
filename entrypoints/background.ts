// Background service worker: orchestrates extraction. Owns the only call
// site for injecting the extractor script and (from Phase 1 on) the only
// call site for the LLM provider layer. See design doc, "Flow" under
// Architecture & Key Design Decisions.
export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'ceecee:extract') {
      handleExtractRequest()
        .then((result) => sendResponse(result))
        .catch((error: unknown) => {
          sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
        });
      return true; // keep the message channel open for the async response
    }

    if (message?.type === 'ceecee:page-content') {
      // Phase 1 hands this off to segmentation and the deterministic/LLM
      // extraction pipeline instead of just logging it.
      console.log('[ceecee] page content received', message.payload);
    }
  });

  async function handleExtractRequest(): Promise<{ ok: true } | { ok: false; error: string }> {
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) {
      return { ok: false, error: 'No active tab to extract from.' };
    }

    await browser.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: ['/extractor.js'],
    });

    return { ok: true };
  }
});
