/**
 * Build-time only. Converts the raw page captures in
 * tests/fixtures/pages/raw (gitignored — they come from a logged-in session
 * and carry personal data) into the markdown fixtures the segmentation and
 * matching tests run against.
 *
 * It runs lib/extraction/readable-page.ts itself, inside a real browser, so
 * fixtures reflect what the extension actually produces rather than a
 * reimplementation that can drift.
 *
 * Usage: npm run fixtures:build
 */
import { chromium } from '@playwright/test';
import * as esbuild from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RAW_DIR = join(ROOT, 'tests/fixtures/pages/raw');
const OUT_DIR = join(ROOT, 'tests/fixtures/markdown');

/**
 * Scripts and stylesheets are removed before loading: Readability ignores
 * them, and captured pages ship Trusted-Types policies that block
 * instrumentation. Keeps JSON-LD, which is a metadata source where sites
 * provide it.
 */
function scrub(html: string): string {
  return html
    .replace(/<script\b(?![^>]*application\/ld\+json)[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv=["']?Content-Security-Policy[^>]*>/gi, '');
}

/**
 * Captures come from a logged-in session, so the platform's chrome names
 * people in the user's network. The surrounding structure is kept — chrome
 * trimming is tested against it — but the names are not committed.
 */
const PERSONAL_BLOCK_HEADINGS = [/^people you can reach out to$/i, /^meet the hiring team$/i, /^your network$/i];

function redactPersonalData(markdown: string): string {
  let inPersonalBlock = false;
  return markdown
    .split('\n')
    .map((line) => {
      const heading = line.match(/^#{1,6}\s+(.+?)\s*$/) ?? line.match(/^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*:?\s*$/);
      if (heading?.[1]) {
        inPersonalBlock = PERSONAL_BLOCK_HEADINGS.some((pattern) => pattern.test(heading[1]!.trim()));
        return line;
      }
      return inPersonalBlock && line.trim() ? '[redacted]' : line;
    })
    .join('\n');
}

/** Stable, readable fixture name derived from the captured URL. */
function fixtureName(url: string): string {
  const linkedInView = url.match(/linkedin\.com\/jobs\/view\/(\d+)/);
  if (linkedInView) return `linkedin-view-${linkedInView[1]}`;
  const linkedInSearch = url.match(/linkedin\.com\/jobs\/search[^?]*\?.*?currentJobId=(\d+)/);
  if (linkedInSearch) return `linkedin-search-${linkedInSearch[1]}`;
  const { hostname, pathname } = new URL(url);
  return `${hostname.replace(/^www\./, '')}${pathname}`.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
}

const bundle = await esbuild.build({
  stdin: {
    contents: `
      import { readPage } from '${join(ROOT, 'lib/extraction/readable-page.ts').replace(/\\/g, '/')}';
      window.__ceeceeReadPage = readPage;
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  write: false,
  // The module imports through the "@/lib/..." alias in other files; map it
  // the same way WXT does.
  alias: { '@': ROOT },
});
const bundlePath = join(ROOT, 'node_modules/.cache/ceecee-fixture-bundle.js');
mkdirSync(dirname(bundlePath), { recursive: true });
writeFileSync(bundlePath, bundle.outputFiles![0]!.text);

mkdirSync(OUT_DIR, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium', headless: true });
const page = await browser.newPage();

for (const file of readdirSync(RAW_DIR).filter((name) => name.endsWith('.html'))) {
  const html = readFileSync(join(RAW_DIR, file), 'utf8');
  const url = html.match(/ceecee-fixture (\S+) captured/)?.[1];
  if (!url) {
    console.warn(`skipped ${file}: no capture comment, so the original URL is unknown`);
    continue;
  }

  await page.setContent(scrub(html), { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ path: bundlePath });
  const result = await page.evaluate((pageUrl) => (window as any).__ceeceeReadPage(document, pageUrl), url);

  if (!result) {
    console.warn(`skipped ${file}: Readability found no article`);
    continue;
  }

  const name = fixtureName(url);
  const contents = [
    '---',
    `url: ${result.url}`,
    `pageTitle: ${JSON.stringify(result.pageTitle)}`,
    `articleTitle: ${JSON.stringify(result.articleTitle)}`,
    `header: ${JSON.stringify(result.header ?? null)}`,
    `structured: ${JSON.stringify(result.structured ?? null)}`,
    '---',
    '',
    redactPersonalData(result.markdown),
    '',
  ].join('\n');
  writeFileSync(join(OUT_DIR, `${name}.md`), contents);
  console.log(`${file} -> ${name}.md (${result.markdown.length} chars)`);
}

await browser.close();
