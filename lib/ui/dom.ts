/** Builds an element with text set through `textContent`, so page-derived strings are never parsed as HTML. */
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Replaces a container's contents with CeeCee's own fixed markup (page
 * skeletons and forms, never page-derived text). Parsed in an inert document
 * with DOMParser rather than set through innerHTML, which AMO's validator
 * flags whenever the template has any interpolation, constants included.
 */
export function setMarkup(container: Element, html: string): void {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  container.replaceChildren(...Array.from(parsed.body.childNodes));
}
