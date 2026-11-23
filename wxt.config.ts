import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifest: {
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
  },
  zip: {
    // The Firefox sources ZIP doesn't read .gitignore, so anything kept out
    // of git for a reason must be kept out of it here too:
    //   - raw page captures come from a logged-in session and carry
    //     personal data (see .gitignore);
    //   - raw O*NET exports are large and only rebuild public/onet/seed.json.
    excludeSources: ['tests/fixtures/pages/raw/**', 'lib/onet/*.json'],
  },
});
