import { resolveCanonical, suggestTerms, termKey, type SuggestableEntry, type TermSuggestion } from '@/lib/taxonomy/term-suggestions';

const MAX_SUGGESTIONS = 8;

export interface TermListFieldOptions {
  /** Base for element ids; must be unique on the page. */
  id: string;
  label: string;
  hint: string;
  placeholder: string;
  initialTerms: readonly string[];
  /** id of a shared element explaining how to add entries, read out with the input. */
  instructionsId: string;
  /** Source for autocomplete. Called on each focus so newly added taxonomy entries show up. Omit for plain free-text fields. */
  loadSuggestions?: () => Promise<SuggestableEntry[]>;
  onChange: () => void;
}

export interface TermListField {
  element: HTMLElement;
  getTerms(): string[];
  /** Adds whatever is still typed in the input, so clicking Save doesn't silently drop it. */
  commitPending(): void;
}

/**
 * A free-text list input: type an entry, press Enter, it becomes a
 * removable chip. Anything is accepted (design doc, "Profile entry is
 * free-text, not pool-picking"); when autocomplete is available it nudges
 * toward canonical taxonomy forms in two ways — picking a suggestion, or
 * typing a known name/alias exactly, stores the canonical spelling.
 *
 * Nothing is highlighted in the suggestion list until the user arrows into
 * it, so Enter adds exactly what was typed. Otherwise typing "React" and
 * pressing Enter could add "React Native".
 */
export function createTermListField(options: TermListFieldOptions): TermListField {
  const { id, label, hint, placeholder, instructionsId, loadSuggestions, onChange } = options;
  const inputId = `${id}-input`;
  const hintId = `${id}-hint`;
  const listboxId = `${id}-suggestions`;

  const element = document.createElement('div');
  element.className = 'field';

  const labelEl = document.createElement('label');
  labelEl.htmlFor = inputId;
  labelEl.textContent = label;

  const hintEl = document.createElement('p');
  hintEl.className = 'hint';
  hintEl.id = hintId;
  hintEl.textContent = hint;

  const chips = document.createElement('ul');
  chips.className = 'term-chips';
  chips.setAttribute('aria-label', label);

  const combobox = document.createElement('div');
  combobox.className = 'combobox';
  const input = document.createElement('input');
  input.id = inputId;
  input.type = 'text';
  input.autocomplete = 'off';
  input.placeholder = placeholder;
  input.setAttribute('aria-describedby', `${hintId} ${instructionsId}`);
  combobox.append(input);

  const listbox = document.createElement('ul');
  listbox.id = listboxId;
  listbox.className = 'combobox-results';
  listbox.setAttribute('role', 'listbox');
  listbox.setAttribute('aria-label', `Suggestions for ${label}`);
  listbox.hidden = true;
  if (loadSuggestions) {
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', listboxId);
    combobox.append(listbox);
  }

  element.append(labelEl, hintEl, chips, combobox);

  let terms: string[] = [];
  let entries: SuggestableEntry[] = [];
  let suggestions: TermSuggestion[] = [];
  let activeIndex = -1;

  function renderChips() {
    chips.hidden = terms.length === 0;
    chips.replaceChildren(
      ...terms.map((term) => {
        const chip = document.createElement('li');
        const text = document.createElement('span');
        text.textContent = term;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'chip-remove';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `Remove ${term}`);
        remove.addEventListener('click', () => {
          terms = terms.filter((other) => termKey(other) !== termKey(term));
          renderChips();
          onChange();
          input.focus();
        });
        chip.append(text, remove);
        return chip;
      }),
    );
  }

  function closeSuggestions() {
    listbox.hidden = true;
    if (!loadSuggestions) return;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function renderSuggestions() {
    if (!loadSuggestions || suggestions.length === 0) {
      listbox.replaceChildren();
      closeSuggestions();
      return;
    }
    listbox.replaceChildren(
      ...suggestions.map((suggestion, index) => {
        const option = document.createElement('li');
        option.id = `${listboxId}-${index}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', String(index === activeIndex));
        const name = document.createElement('span');
        name.textContent = suggestion.name;
        option.append(name);
        if (suggestion.matchedAlias) {
          const alias = document.createElement('span');
          alias.className = 'secondary-text';
          alias.textContent = `matches "${suggestion.matchedAlias}"`;
          option.append(alias);
        }
        // mousedown, not click: keeps focus in the input so blur doesn't close the list first.
        option.addEventListener('mousedown', (event) => {
          event.preventDefault();
          add(suggestion.name);
        });
        return option;
      }),
    );
    listbox.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (activeIndex >= 0) {
      input.setAttribute('aria-activedescendant', `${listboxId}-${activeIndex}`);
      listbox.querySelector(`#${CSS.escape(`${listboxId}-${activeIndex}`)}`)?.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function updateSuggestions() {
    suggestions = loadSuggestions ? suggestTerms(input.value, entries, { exclude: terms, limit: MAX_SUGGESTIONS }) : [];
    activeIndex = -1;
    renderSuggestions();
  }

  /** Returns false (and adds nothing) for blank or duplicate entries. */
  function add(raw: string): boolean {
    const typed = raw.trim().replace(/\s+/g, ' ');
    if (!typed) return false;
    const term = resolveCanonical(typed, entries) ?? typed;
    input.value = '';
    suggestions = [];
    activeIndex = -1;
    closeSuggestions();
    if (terms.some((existing) => termKey(existing) === termKey(term))) return false;
    terms = [...terms, term];
    renderChips();
    onChange();
    return true;
  }

  input.addEventListener('input', updateSuggestions);
  input.addEventListener('blur', closeSuggestions);
  input.addEventListener('focus', async () => {
    if (!loadSuggestions) return;
    try {
      entries = await loadSuggestions();
    } catch {
      // Autocomplete is a convenience; free-text entry still works without it.
      entries = [];
    }
    if (document.activeElement === input && input.value.trim()) updateSuggestions();
  });
  input.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'Enter':
        event.preventDefault();
        add(suggestions[activeIndex]?.name ?? input.value);
        break;
      case 'ArrowDown':
      case 'ArrowUp':
        if (suggestions.length === 0) break;
        event.preventDefault();
        if (event.key === 'ArrowDown') {
          activeIndex = activeIndex < suggestions.length - 1 ? activeIndex + 1 : 0;
        } else {
          activeIndex = activeIndex > 0 ? activeIndex - 1 : suggestions.length - 1;
        }
        renderSuggestions();
        break;
      case 'Escape':
        if (activeIndex >= 0 || !listbox.hidden) {
          event.preventDefault();
          closeSuggestions();
          activeIndex = -1;
        }
        break;
    }
  });

  terms = [...options.initialTerms];
  renderChips();

  return {
    element,
    getTerms: () => [...terms],
    commitPending: () => {
      add(input.value);
    },
  };
}
