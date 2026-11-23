/**
 * The URL half of dedup (design doc, "Dedup is deliberately minimal"):
 * strip tracking params, lowercase the host, drop the fragment and trailing
 * slash. Two URLs that canonicalize the same are the same job source.
 *
 * Parameters are removed by denylist, never kept by allowlist. A missed
 * tracking param only costs a duplicate, which the description hash usually
 * catches anyway; a wrongly-dropped param (Indeed's `jk` is the job itself)
 * would merge two different jobs.
 */

const TRACKING_PARAMS = new Set([
  // Generic campaign and click IDs
  'gclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
  'dclid',
  'yclid',
  'mc_cid',
  'mc_eid',
  '_hsenc',
  '_hsmi',
  'ref',
  'referrer',
  'src',
  // LinkedIn
  'trackingid',
  'refid',
  'trk',
  'trkinfo',
  'lipi',
  'alternatechannel',
  'originalsubdomain',
  'ebp',
  'origin',
  // Indeed
  'from',
  'tk',
  'vjs',
  'advn',
  'xkcb',
  // Greenhouse, Lever
  'gh_src',
  'lever-source',
  'lever-origin',
]);

function isTrackingParam(name: string): boolean {
  const key = name.toLowerCase();
  return key.startsWith('utm_') || TRACKING_PARAMS.has(key);
}

/** Returns the input unchanged if it isn't a parseable URL, so callers never lose a source. */
export function canonicalizeUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.trim();
  }

  parsed.hash = '';
  for (const name of [...parsed.searchParams.keys()]) {
    if (isTrackingParam(name)) parsed.searchParams.delete(name);
  }
  // Param order carries no meaning but differs between links to the same page.
  parsed.searchParams.sort();

  if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '');

  // URL already lowercases the host; the empty query is dropped so "?" alone doesn't make a new source.
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.search}`;
}
