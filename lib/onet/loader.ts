import { browser } from '#imports';
import type { OnetSeed } from './types';

let cached: Promise<OnetSeed> | null = null;

/**
 * Fetches and parses the bundled O*NET seed (public/onet/seed.json, built by
 * scripts/onet/build-seed.ts) via the extension's own runtime URL — an
 * ordinary same-origin fetch of a file shipped inside the extension, not a
 * network call, so it needs no host permission and works offline. Cached in
 * memory for the life of the calling context (background worker, popup,
 * etc.) since the bundle never changes without a new extension version.
 */
export function loadOnetSeed(): Promise<OnetSeed> {
  cached ??= fetch(browser.runtime.getURL('/onet/seed.json')).then((response) => {
    if (!response.ok) {
      throw new Error(`Failed to load bundled O*NET seed data (HTTP ${response.status}).`);
    }
    return response.json() as Promise<OnetSeed>;
  });
  return cached;
}
