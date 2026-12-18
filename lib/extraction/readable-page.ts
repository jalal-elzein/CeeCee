import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';
import { withoutPersonalContent, withoutPersonalLines } from './personal-content';
import { structuredJobFrom, type StructuredJob } from './structured-data';

/**
 * Turns the page the user is looking at into markdown, site-agnostically
 * (design doc, "Decision — extraction is content-agnostic, not per-site
 * scrapers"). Runs in the page, not the background worker: MV3 service
 * workers have no DOM, so Readability can't run there on Chromium.
 */
export interface ReadablePage {
  url: string;
  /** document.title — on sites that render everything client-side this is often the only reliable source of the company name. */
  pageTitle: string;
  articleTitle: string | null;
  siteName: string | null;
  markdown: string;
  /**
   * The visible text of the block around the page's main heading, where
   * boards list the job's facts (location, hours, hybrid, seniority, pay).
   * Readability drops it as navigation-like, so it's read separately.
   * Absent on pages read before it existed.
   */
  header?: string | null;
  /** The page's schema.org JobPosting, if it has one. Absent on pages read before it existed. */
  structured?: StructuredJob | null;
}

export function createTurndown(): TurndownService {
  const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });
  // Keep link text, drop the URL: job boards wrap every link in long
  // tracking redirects that cost tokens and can't contain skill terms.
  turndown.addRule('stripLinkUrls', { filter: 'a', replacement: (content) => content });
  turndown.remove(['img', 'style', 'script', 'noscript', 'iframe']);
  turndown.addRule('dropSvg', { filter: (node) => node.nodeName.toLowerCase() === 'svg', replacement: () => '' });
  return turndown;
}

/** Long enough for a title, company and a row of facts; short enough to stop before the posting or a sidebar. */
const HEADER_MAX_CHARS = 700;

function visibleText(element: Element): string {
  const raw = (element as HTMLElement).innerText ?? element.textContent ?? '';
  return raw.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

/**
 * The page's main heading and what sits around it: climbs from the first
 * non-empty <h1> while the enclosing block stays header-sized. A page with
 * no <h1> has no header, and the rest of the pipeline works as before.
 */
export function readHeader(document: Document): string | null {
  const heading = [...document.querySelectorAll('h1')].find((element) => visibleText(element));
  if (!heading) return null;
  let block: Element = heading;
  while (block.parentElement && block.parentElement !== document.body && visibleText(block.parentElement).length <= HEADER_MAX_CHARS) {
    block = block.parentElement;
  }
  return withoutPersonalLines(visibleText(block)).trim() || null;
}

/**
 * Readability mutates the document it parses, so it always gets a clone —
 * otherwise it would visibly dismantle the page the user is reading.
 * Returns null when there's no article-like content to extract.
 */
export function readPage(document: Document, url: string): ReadablePage | null {
  // Read before Readability runs: it works on a clone, but the header and
  // the JSON-LD are read from the page as the user sees it.
  const header = readHeader(document);
  const structured = structuredJobFrom([...document.querySelectorAll('script[type="application/ld+json"]')].map((script) => script.textContent ?? ''));

  const article = new Readability(document.cloneNode(true) as Document).parse();
  if (!article?.content) return null;

  return {
    url,
    pageTitle: document.title,
    articleTitle: article.title ?? null,
    siteName: article.siteName ?? null,
    // What the board says about the reader (their network, its match analysis of them) is never part of the posting.
    markdown: withoutPersonalContent(createTurndown().turndown(article.content).trim()),
    header,
    structured,
  };
}
