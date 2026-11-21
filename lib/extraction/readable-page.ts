import { Readability } from '@mozilla/readability';
import TurndownService from 'turndown';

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

/**
 * Readability mutates the document it parses, so it always gets a clone —
 * otherwise it would visibly dismantle the page the user is reading.
 * Returns null when there's no article-like content to extract.
 */
export function readPage(document: Document, url: string): ReadablePage | null {
  const article = new Readability(document.cloneNode(true) as Document).parse();
  if (!article?.content) return null;

  return {
    url,
    pageTitle: document.title,
    articleTitle: article.title ?? null,
    siteName: article.siteName ?? null,
    markdown: createTurndown().turndown(article.content).trim(),
  };
}
