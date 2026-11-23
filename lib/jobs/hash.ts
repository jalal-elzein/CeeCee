/** SHA-256 as hex. Web Crypto is available in extension background contexts and in Node, so one implementation serves both. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The description half of dedup and the cache key for re-extraction.
 * Whitespace is the only thing normalized: it varies with how a page
 * happens to render, while any wording change is a real edit to the posting.
 */
export function hashDescription(description: string): Promise<string> {
  return sha256Hex(description.replace(/\s+/g, ' ').trim());
}
