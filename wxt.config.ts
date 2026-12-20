import { defineConfig } from 'wxt';
import type { Plugin } from 'vite';

/**
 * Zod probes whether it may compile validators to code by calling
 * `Function("")`. Extension pages forbid that (their CSP blocks eval), so the
 * probe always fails and zod validates without it. AMO's validator still
 * flags the call, so the build replaces the probe with its known answer.
 * Fails the build if a zod upgrade changes the probe, rather than quietly
 * shipping it again.
 */
function zodWithoutEvalProbe(): Plugin {
  const probe = /try\s*\{\s*const F = Function;\s*new F\(""\);\s*return true;\s*\}\s*catch\s*\(_\)\s*\{\s*return false;\s*\}/;
  return {
    name: 'ceecee:zod-without-eval-probe',
    transform(code, id) {
      if (!/[\\/]zod[\\/]v4[\\/]core[\\/]util\.js$/.test(id.replace(/\?.*$/, ''))) return;
      if (!probe.test(code)) this.error("zod's eval probe changed; update zodWithoutEvalProbe in wxt.config.ts");
      return { code: code.replace(probe, 'return false;'), map: null };
    },
  };
}

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifest: ({ browser }) => ({
    name: 'CeeCee',
    description:
      'Job-acquisition assistant: extracts, scores, and tracks job postings as you browse.',
    // Deliberately minimal. Extraction is always manually triggered (user
    // clicks the extension icon), so the manifest never needs broad host
    // permissions or a "which sites does this run on" justification for
    // store review. See design doc, "Decision — extraction is always
    // manually triggered."
    //   - activeTab: temporary access to the current tab, granted only on
    //     that user click.
    //   - scripting: lets the background worker inject the extractor script
    //     into that tab on demand, instead of a statically-declared
    //     content script that would run on every page matching a pattern.
    //   - storage: local settings (API key, user profile) via WXT's storage
    //     wrapper; job data itself lives in IndexedDB, not this API.
    permissions: ['activeTab', 'scripting', 'storage'],
    // The LLM provider's API only — not a page CeeCee reads, so it leaves
    // the "no broad host permissions" decision above intact. Needed for the
    // background worker's cross-origin request to Groq.
    host_permissions: ['https://api.groq.com/*'],
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          // Fixed for good once signed: Firefox ties the extension's storage
          // and IndexedDB to it, and AMO ties its signing history. Changing
          // it makes a different extension with empty data.
          id: 'ceecee-job-assistant@ceecee',
          // Firefox's built-in data consent (required for new AMO
          // submissions from November 2025) arrived in 140.
          strict_min_version: '140.0',
          // What leaves the browser: the text of the posting being read is
          // sent to Groq (with the user's own key) for the full read and for
          // "Ask about this job". The page's address is never sent, and the
          // profile keywords sent with a writing request are skills and
          // roles, none of the identifying categories.
          data_collection_permissions: { required: ['websiteContent'] },
        },
        // Firefox for Android only gained data_collection_permissions in
        // 142, so the desktop minimum above is too low for it.
        gecko_android: { strict_min_version: '142.0' },
      },
    }),
  }),
  vite: () => ({ plugins: [zodWithoutEvalProbe()] }),
  zip: {
    // The Firefox sources ZIP doesn't read .gitignore, so anything kept out
    // of git for a reason must be kept out of it here too:
    //   - raw page captures come from a logged-in session and carry
    //     personal data (see .gitignore);
    //   - raw O*NET exports are large and only rebuild public/onet/seed.json.
    //   - test fixtures are captures of real postings from the author's
    //     own browsing (search terms included), and the build needs
    //     neither them nor the scripts that make them.
    excludeSources: ['tests/**', 'scripts/fixtures/**', 'lib/onet/*.json'],
  },
});
