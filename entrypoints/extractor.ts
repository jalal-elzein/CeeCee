// Unlisted script: NOT declared with static `matches`, so it never appears in
// the manifest's content_scripts and never runs on its own. The background
// worker injects it on demand via `browser.scripting.executeScript` after the
// user clicks the extension icon — see design doc, "Decision — extraction is
// always manually triggered." Because it's an unlisted script rather than a
// content script, it reports back over `runtime.sendMessage` instead of
// relying on executeScript's return-value plumbing.
//
// Phase 0 stub: proves the popup -> background -> tab -> background round
// trip works end-to-end. Phase 1 replaces the body with Readability +
// Turndown segmentation (design doc, "Extraction pipeline", step 1) feeding
// the deterministic + LLM discovery passes.
export default defineUnlistedScript(() => {
  browser.runtime.sendMessage({
    type: 'ceecee:page-content',
    payload: {
      url: window.location.href,
      title: document.title,
    },
  });
});
