import { defineConfig } from 'wxt';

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
      },
    }),
  }),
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
