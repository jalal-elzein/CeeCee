import type { TermCategory } from '@/lib/db';
import { PROMOTION_TIMEOUT_MS } from '@/lib/jobs/extract';
import { refreshAllJobsInBackground } from '@/lib/jobs/layers';
import { getActiveProvider, LlmError } from '@/lib/providers';
import { changedTaxonomy, promoteCandidates, PROMOTION_THRESHOLD } from '@/lib/taxonomy/promotion';
import {
  acceptGroup,
  addTermNow,
  addToNeverPromote,
  getNeverPromote,
  listCandidates,
  listLearnedTerms,
  listProposedGroups,
  rejectGroup,
  removeFromNeverPromote,
  unlearnTerm,
} from '@/lib/taxonomy/vocabulary';

/**
 * What CeeCee learned from postings, and the user's say over it (design
 * doc, "Groups are user-editable"): proposed groups score nothing until
 * accepted, learned terms can be removed, and the never-promote list stops
 * terms from being learned at all. Every change re-matches and re-scores
 * saved jobs.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, onClick: () => Promise<void>, ariaLabel?: string): HTMLButtonElement {
  const node = el('button', 'small-button', label);
  node.type = 'button';
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  node.addEventListener('click', async () => {
    node.disabled = true;
    try {
      await onClick();
    } finally {
      node.disabled = false;
    }
  });
  return node;
}

export async function mountVocabulary(container: HTMLElement): Promise<void> {
  container.innerHTML = `
    <h2 id="vocabulary-heading">Vocabulary</h2>
    <p class="hint">
      Terms CeeCee learns from the postings you extract. A term that turns up in ${PROMOTION_THRESHOLD} saved postings is
      added automatically; new groups of interchangeable terms wait for your review, since they change scores.
    </p>
    <h3>Add a term</h3>
    <p class="hint">Adds it right away. Postings that mention it count from now on, including ones you've already saved.</p>
    <form id="vocabulary-add-form" class="vocabulary-add">
      <label for="vocabulary-add-name">Term</label>
      <input id="vocabulary-add-name" type="text" autocomplete="off" placeholder="e.g. LanceDB" required />
      <label for="vocabulary-add-category">Kind</label>
      <select id="vocabulary-add-category">
        <option value="tool">Tool, software or language</option>
        <option value="domain">Knowledge area</option>
        <option value="method">Way of working (e.g. Scrum)</option>
        <option value="credential">Certification or clearance</option>
        <option value="interpersonal">Working style (not scored)</option>
      </select>
      <label for="vocabulary-add-aliases">Other spellings <span class="secondary-text">(optional, comma-separated)</span></label>
      <input id="vocabulary-add-aliases" type="text" autocomplete="off" placeholder="e.g. Lance DB, lancedb" />
      <button type="submit" class="primary">Add term</button>
    </form>
    <h3>Groups to review</h3>
    <div id="vocabulary-groups"></div>
    <h3>Learned terms</h3>
    <div id="vocabulary-learned"></div>
    <h3>Seen in postings</h3>
    <p class="hint">Terms CeeCee has found but not learned yet. Learn now skips the wait; it needs your Groq key.</p>
    <div id="vocabulary-candidates"></div>
    <h3>Never learn</h3>
    <p class="hint">Terms CeeCee won't add to the vocabulary however often they appear.</p>
    <div id="vocabulary-blocked"></div>
    <form id="vocabulary-block-form" class="inline-form">
      <label for="vocabulary-block-input" class="visually-hidden">Term to never learn</label>
      <input id="vocabulary-block-input" type="text" autocomplete="off" placeholder="Add a term" />
      <button type="submit" class="small-button">Add</button>
    </form>
    <p id="vocabulary-status" class="status" role="status"></p>
  `;

  const addForm = container.querySelector<HTMLFormElement>('#vocabulary-add-form')!;
  const addName = container.querySelector<HTMLInputElement>('#vocabulary-add-name')!;
  const addCategory = container.querySelector<HTMLSelectElement>('#vocabulary-add-category')!;
  const addAliases = container.querySelector<HTMLInputElement>('#vocabulary-add-aliases')!;
  const groupsEl = container.querySelector<HTMLDivElement>('#vocabulary-groups')!;
  const learnedEl = container.querySelector<HTMLDivElement>('#vocabulary-learned')!;
  const candidatesEl = container.querySelector<HTMLDivElement>('#vocabulary-candidates')!;
  const blockedEl = container.querySelector<HTMLDivElement>('#vocabulary-blocked')!;
  const blockForm = container.querySelector<HTMLFormElement>('#vocabulary-block-form')!;
  const blockInput = container.querySelector<HTMLInputElement>('#vocabulary-block-input')!;
  const statusEl = container.querySelector<HTMLParagraphElement>('#vocabulary-status')!;

  /** Runs a change, re-matches saved jobs in the background, and redraws. */
  const change = async (action: () => Promise<void>, message: string) => {
    try {
      await action();
      refreshAllJobsInBackground();
      statusEl.textContent = message;
    } catch (error) {
      statusEl.textContent = `Couldn't save that: ${error instanceof Error ? error.message : String(error)}`;
    }
    await render();
  };

  async function render(): Promise<void> {
    const [groups, learned, candidates, blocked] = await Promise.all([listProposedGroups(), listLearnedTerms(), listCandidates(), getNeverPromote()]);

    groupsEl.replaceChildren();
    if (groups.length === 0) groupsEl.append(el('p', 'hint', 'None waiting.'));
    else {
      const list = el('ul', 'vocabulary-list');
      for (const group of groups) {
        const item = el('li');
        const text = el('div');
        text.append(el('strong', undefined, group.name), el('span', 'secondary-text', ` · ${group.category} · ${group.members.join(', ')}`));
        const actions = el('div', 'button-row');
        actions.append(
          button('Accept', () => change(() => acceptGroup(group.id), `Accepted “${group.name}”. Scores are being updated.`)),
          button('Reject', () => change(() => rejectGroup(group.id), `Rejected “${group.name}”.`)),
        );
        item.append(text, actions);
        list.append(item);
      }
      groupsEl.append(list);
    }

    learnedEl.replaceChildren();
    if (learned.length === 0) learnedEl.append(el('p', 'hint', 'Nothing yet.'));
    else {
      const list = el('ul', 'vocabulary-list');
      for (const term of learned) {
        const item = el('li');
        const text = el('div');
        const details = [
          term.addedByUser ? `${term.category}, added by you` : term.category,
          term.aliases.length > 0 ? `also “${term.aliases.join('”, “')}”` : null,
          term.groups.length > 0 ? `interchangeable with: ${term.groups.join(', ')}` : null,
          term.satisfies.length > 0 ? `counts as ${term.satisfies.join(', ')}` : null,
        ].filter(Boolean);
        text.append(el('strong', undefined, term.name), el('span', 'secondary-text', ` · ${details.join(' · ')}`));
        item.append(
          text,
          button('Remove', () => change(() => unlearnTerm(term.id), `Removed “${term.name}”; it won't be learned again.`), `Remove ${term.name}`),
        );
        list.append(item);
      }
      learnedEl.append(list);
    }

    candidatesEl.replaceChildren();
    if (candidates.length === 0) candidatesEl.append(el('p', 'hint', 'Nothing yet.'));
    else {
      const list = el('ul', 'vocabulary-list');
      for (const candidate of candidates) {
        const item = el('li');
        const postings = `seen in ${candidate.postings} ${candidate.postings === 1 ? 'posting' : 'postings'}`;
        const text = el('div');
        text.append(el('strong', undefined, candidate.name), el('span', 'secondary-text', ` · ${postings}${candidate.blocked ? ' · never learn' : ''}`));
        const actions = el('div', 'button-row');
        actions.append(button('Learn now', () => learnNow(candidate.id, candidate.name), `Learn ${candidate.name} now`));
        if (!candidate.blocked) {
          actions.append(
            button('Never learn', () => change(() => addToNeverPromote([candidate.name]), `“${candidate.name}” won't be learned.`), `Never learn ${candidate.name}`),
          );
        }
        item.append(text, actions);
        list.append(item);
      }
      candidatesEl.append(list);
    }

    blockedEl.replaceChildren();
    const chips = el('ul', 'term-chips');
    for (const name of blocked) {
      const chip = el('li');
      const remove = el('button', 'chip-remove', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Allow ${name} to be learned`);
      remove.addEventListener('click', () => void change(() => removeFromNeverPromote(name), `“${name}” can be learned again.`));
      chip.append(el('span', undefined, name), remove);
      chips.append(chip);
    }
    blockedEl.append(blocked.length > 0 ? chips : el('p', 'hint', 'Empty.'));
  }

  /** The model decides category, groups and links, as automatic promotion would, just without waiting. */
  async function learnNow(id: string, name: string): Promise<void> {
    statusEl.textContent = `Learning “${name}”…`;
    try {
      const summary = await promoteCandidates(getActiveProvider(), { signal: AbortSignal.timeout(PROMOTION_TIMEOUT_MS) }, [id]);
      if (changedTaxonomy(summary)) refreshAllJobsInBackground();
      // An explicit "learn this" overrides an earlier "never learn".
      if (summary?.promoted.length || summary?.merged.length) await removeFromNeverPromote(name);
      if (summary?.promoted.length) statusEl.textContent = `Learned “${summary.promoted[0]}”. Saved jobs are being updated.`;
      else if (summary?.merged.length) statusEl.textContent = `“${name}” is another name for “${summary.merged[0]!.into}”, so it was added to that.`;
      else if (summary?.rejected.length) statusEl.textContent = `CeeCee doesn't think “${name}” is a skill, so it won't be learned. Use Add a term to add it anyway.`;
      else statusEl.textContent = `Couldn't decide about “${name}”. Try again, or use Add a term.`;
    } catch (error) {
      const message = error instanceof LlmError && error.kind === 'no-key' ? 'Learn now needs a Groq API key; add one above, or use Add a term.' : String((error as Error)?.message ?? error);
      statusEl.textContent = `Couldn't learn “${name}”: ${message}`;
    }
    await render();
  }

  addForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = addName.value;
    const aliases = addAliases.value.split(',');
    void (async () => {
      try {
        const result = await addTermNow(name, addCategory.value as TermCategory, aliases);
        if (!result.added) {
          statusEl.textContent =
            result.name.toLowerCase() === result.existing.toLowerCase()
              ? `“${result.existing}” is already in the vocabulary.`
              : `“${result.name}” already belongs to “${result.existing}”.`;
          return;
        }
        addName.value = '';
        addAliases.value = '';
        refreshAllJobsInBackground();
        statusEl.textContent = `Added “${result.name}”. Saved jobs are being updated.`;
        await render();
      } catch (error) {
        statusEl.textContent = `Couldn't add that: ${error instanceof Error ? error.message : String(error)}`;
      }
    })();
  });

  blockForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = blockInput.value.trim();
    if (!name) return;
    blockInput.value = '';
    void change(() => addToNeverPromote([name]), `“${name}” won't be learned.`);
  });

  await render();
}
