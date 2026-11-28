import { browser } from '#imports';
import type { OnetSeed } from './types';

let cached: Promise<OnetSeed> | null = null;

/**
 * Fetches, decompresses and parses the bundled O*NET seed
 * (public/onet/seed.json.gz, built by scripts/onet/build-seed.ts; gzipped
 * because the JSON is over the size addons.mozilla.org's validator will
 * parse) via the extension's own runtime URL — an
 * ordinary same-origin fetch of a file shipped inside the extension, not a
 * network call, so it needs no host permission and works offline. Cached in
 * memory for the life of the calling context (background worker, popup,
 * etc.) since the bundle never changes without a new extension version.
 */
export function loadOnetSeed(): Promise<OnetSeed> {
  cached ??= fetch(browser.runtime.getURL('/onet/seed.json.gz')).then((response) => {
    if (!response.ok || !response.body) {
      throw new Error(`Failed to load bundled O*NET seed data (HTTP ${response.status}).`);
    }
    return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json() as Promise<OnetSeed>;
  });
  return cached;
}
