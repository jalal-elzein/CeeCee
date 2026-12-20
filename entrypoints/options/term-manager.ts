import type { TermCategory } from '@/lib/db';
import { listAllTerms, removeTerm, renameTerm, restoreTerm, setTermAliases, setTermCategory, type TermState, type TermView } from '@/lib/taxonomy/vocabulary';
import { setMarkup } from '@/lib/ui/dom';

/**
 * Every term CeeCee knows, whatever its source, with the user's full say
 * over each (design doc, "The user has the last word on the vocabulary"):
 * rename it, change its kind and other spellings, remove or restore it.
 * Edits stick: re-applying the built-in vocabulary leaves an edited term
 * as the user left it.
 */

const KIND_LABELS: Record<TermCategory, string> = {
  tool: 'Tool, software or language',
  domain: 'Knowledge area',
  method: 'Way of working',
  credential: 'Certification or clearance',
  interpersonal: 'Working style (not scored)',
};

const SHORT_KIND: Record<TermCategory, string> = {
  tool: 'tool',
  domain: 'knowledge area',
  method: 'way of working',
  credential: 'certification',
  interpersonal: 'working style',
};

const SOURCE_LABELS: Record<TermView['source'], string> = {
  curated: 'built in',
  onet: 'from O*NET',
  promoted: 'learned from postings',
  user: 'added by you',
};

const STATE_LABELS: Record<TermState, string> = {
  active: 'In the vocabulary',
  candidate: 'Seen in postings, not learned',
  removed: 'Removed by you',
};

const PAGE_SIZE = 50;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function kindSelect(current: TermCategory | null, label: string): HTMLSelectElement {
  const select = el('select');
  select.setAttribute('aria-label', label);
  if (!current) select.append(Object.assign(el('option', undefined, 'Choose a kind…'), { value: '' }));
  for (const [value, text] of Object.entries(KIND_LABELS)) select.append(Object.assign(el('option', undefined, text), { value }));
  select.value = current ?? '';
  return select;
}

export interface TermManager {
  render(): Promise<void>;
}

/**
 * `onChanged` runs after every successful edit, with a message: the caller
 * re-matches saved jobs and redraws the rest of the vocabulary section.
 */
export function mountTermManager(container: HTMLElement, onChanged: (message: string) => Promise<void>): TermManager {
  setMarkup(container, `
    <div class="term-filters">
      <label class="visually-hidden" for="term-search">Search terms</label>
      <input id="term-search" type="search" autocomplete="off" placeholder="Search terms and spellings" />
      <label class="visually-hidden" for="term-kind">Kind</label>
      <select id="term-kind">
        <option value="">Every kind</option>
        ${Object.entries(KIND_LABELS).map(([value, text]) => `<option value="${value}">${text}</option>`).join('')}
        <option value="none">Kind not set</option>
      </select>
      <label class="visually-hidden" for="term-state">Status</label>
      <select id="term-state">
        <option value="active">In the vocabulary</option>
        <option value="candidate">Seen in postings, not learned</option>
        <option value="removed">Removed by you</option>
        <option value="">Everything</option>
      </select>
    </div>
    <p id="term-count" class="hint"></p>
    <ul id="term-list" class="vocabulary-list term-list"></ul>
    <button type="button" id="term-more" class="small-button" hidden>Show more</button>
  `);

  const search = container.querySelector<HTMLInputElement>('#term-search')!;
  const kind = container.querySelector<HTMLSelectElement>('#term-kind')!;
  const state = container.querySelector<HTMLSelectElement>('#term-state')!;
  const count = container.querySelector<HTMLParagraphElement>('#term-count')!;
  const list = container.querySelector<HTMLUListElement>('#term-list')!;
  const more = container.querySelector<HTMLButtonElement>('#term-more')!;

  let terms: TermView[] = [];
  let shown = PAGE_SIZE;
  let editingId: string | null = null;

  function matching(): TermView[] {
    const query = search.value.trim().toLowerCase();
    return terms.filter(
      (term) =>
        (!state.value || term.state === state.value) &&
        (!kind.value || (kind.value === 'none' ? term.category === null : term.category === kind.value)) &&
        (!query || [term.name, ...term.aliases].some((name) => name.toLowerCase().includes(query))),
    );
  }

  function summary(term: TermView): HTMLElement {
    const text = el('div', 'term-summary');
    const details = [
      term.category ? SHORT_KIND[term.category] : 'kind not set',
      SOURCE_LABELS[term.source],
      term.edited ? 'edited' : null,
      term.state !== 'active' && term.postings > 0 ? `seen in ${term.postings} ${term.postings === 1 ? 'posting' : 'postings'}` : null,
      term.aliases.length > 0 ? `also “${term.aliases.slice(0, 4).join('”, “')}”${term.aliases.length > 4 ? ` +${term.aliases.length - 4}` : ''}` : null,
      term.groups.length > 0 ? `interchangeable: ${term.groups.join(', ')}` : null,
      term.satisfies.length > 0 ? `counts as ${term.satisfies.join(', ')}` : null,
    ].filter(Boolean);
    text.append(el('strong', undefined, term.name), el('span', 'secondary-text', ` · ${details.join(' · ')}`));
    return text;
  }

  function editor(term: TermView): HTMLFormElement {
    const form = el('form', 'term-editor');
    const message = el('p', 'field-error');
    message.setAttribute('role', 'alert');

    const nameLabel = el('label', undefined, 'Name');
    const name = el('input');
    name.type = 'text';
    name.value = term.name;
    name.id = `term-name-${term.id}`;
    nameLabel.htmlFor = name.id;

    const kindLabel = el('label', undefined, 'Kind');
    const kindChoice = kindSelect(term.category, `Kind of ${term.name}`);
    kindChoice.id = `term-kind-${term.id}`;
    kindLabel.htmlFor = kindChoice.id;

    // Spellings are edited as chips, saved with everything else.
    let aliases = [...term.aliases];
    const chips = el('ul', 'term-chips');
    const drawChips = () => {
      chips.replaceChildren();
      for (const alias of aliases) {
        const chip = el('li');
        const remove = el('button', 'chip-remove', '×');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove the spelling ${alias}`);
        remove.addEventListener('click', () => {
          aliases = aliases.filter((other) => other !== alias);
          drawChips();
        });
        chip.append(el('span', undefined, alias), remove);
        chips.append(chip);
      }
      if (aliases.length === 0) chips.append(el('li', 'hint', 'None'));
    };
    drawChips();
    const aliasInput = el('input');
    aliasInput.type = 'text';
    aliasInput.placeholder = 'Add a spelling, then press Enter';
    aliasInput.setAttribute('aria-label', `Add another spelling of ${term.name}`);
    aliasInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const value = aliasInput.value.trim();
      if (value && !aliases.some((alias) => alias.toLowerCase() === value.toLowerCase())) aliases.push(value);
      aliasInput.value = '';
      drawChips();
    });

    const actions = el('div', 'button-row');
    const save = el('button', 'primary', term.state === 'active' ? 'Save' : 'Save and add to the vocabulary');
    save.type = 'submit';
    const cancel = el('button', undefined, 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      editingId = null;
      draw();
    });
    actions.append(save, cancel);
    if (term.state === 'active') {
      const remove = el('button', 'danger', 'Remove from the vocabulary');
      remove.type = 'button';
      remove.addEventListener('click', () => {
        if (!confirm(`Remove “${term.name}”? It stops matching in postings and won't be learned again. You can restore it later.`)) return;
        void apply(() => removeTerm(term.id), `Removed “${term.name}”. Saved jobs are being updated.`);
      });
      actions.append(remove);
    }

    const apply = async (action: () => Promise<void>, done: string) => {
      save.disabled = true;
      try {
        await action();
        editingId = null;
        await onChanged(done);
      } catch (error) {
        message.textContent = error instanceof Error ? error.message : String(error);
        save.disabled = false;
      }
    };

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const chosenKind = (kindChoice.value || null) as TermCategory | null;
      const newName = name.value.trim().replace(/\s+/g, ' ');
      const renamed = newName !== term.name;
      // Renaming keeps the old name as a spelling, so it joins the chips' list.
      const spellings = renamed ? [...aliases, term.name] : aliases;
      const spellingsChanged = renamed || spellings.join('\n') !== term.aliases.join('\n');
      void apply(
        async () => {
          if (term.state !== 'active') await restoreTerm(term.id, chosenKind ?? undefined);
          if (renamed) await renameTerm(term.id, newName);
          if (spellingsChanged) await setTermAliases(term.id, spellings);
          if (chosenKind && chosenKind !== term.category) await setTermCategory(term.id, chosenKind);
        },
        term.state === 'active' ? `Saved “${newName}”. Saved jobs are being updated.` : `Added “${newName}” to the vocabulary. Saved jobs are being updated.`,
      );
    });

    const nameRow = el('div', 'field');
    nameRow.append(nameLabel, name);
    const kindRow = el('div', 'field');
    kindRow.append(kindLabel, kindChoice);
    const aliasRow = el('div', 'field');
    aliasRow.append(el('label', undefined, 'Other spellings'), chips, aliasInput);
    form.append(nameRow, kindRow, aliasRow);
    form.append(
      el('p', 'hint', 'Renaming keeps the old name as another spelling, so postings written that way still match; remove it here if you don’t want that.'),
      actions,
      message,
    );
    return form;
  }

  function draw(): void {
    const found = matching();
    count.textContent = found.length > shown ? `Showing ${shown} of ${found.length}.` : `${found.length} ${found.length === 1 ? 'term' : 'terms'}.`;
    list.replaceChildren();
    for (const term of found.slice(0, shown)) {
      const item = el('li', term.id === editingId ? 'editing' : undefined);
      if (term.id === editingId) {
        item.append(editor(term));
      } else {
        const edit = el('button', 'small-button', term.state === 'active' ? 'Edit' : term.state === 'removed' ? 'Restore…' : 'Add…');
        edit.type = 'button';
        edit.setAttribute('aria-label', `${edit.textContent} ${term.name}`);
        edit.addEventListener('click', () => {
          editingId = term.id;
          draw();
        });
        item.append(summary(term), edit);
      }
      list.append(item);
    }
    if (found.length === 0) list.append(el('li', 'hint', `Nothing ${STATE_LABELS[(state.value || 'active') as TermState].toLowerCase()} matches.`));
    more.hidden = found.length <= shown;
  }

  const redraw = () => {
    shown = PAGE_SIZE;
    draw();
  };
  search.addEventListener('input', redraw);
  kind.addEventListener('change', redraw);
  state.addEventListener('change', redraw);
  more.addEventListener('click', () => {
    shown += PAGE_SIZE;
    draw();
  });

  return {
    async render() {
      terms = await listAllTerms();
      draw();
    },
  };
}
