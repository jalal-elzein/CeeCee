import { readPage } from '@/lib/extraction/readable-page';

// Unlisted script: NOT declared with static `matches`, so it never appears in
// the manifest's content_scripts and never runs on its own. The background
// worker injects it on demand via `browser.scripting.executeScript` after the
// user clicks the extension icon — see design doc, "Decision — extraction is
// always manually triggered."
//
// Readability runs here rather than in the background because MV3 service
// workers have no DOM. The result goes back over runtime messaging; the
// background owns everything after this point.
export default defineUnlistedScript(() => {
  browser.runtime.sendMessage({
    type: 'ceecee:page-read',
    page: readPage(document, window.location.href),
  });
});
