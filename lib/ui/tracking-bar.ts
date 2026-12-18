import { clearApplication, getApplication, markApplied, STAGE_LABELS } from '@/lib/tracking/applications';
import {
  addToCollection,
  collectionIdsOf,
  createCollection,
  isSmart,
  listCollections,
  removeFromCollection,
  SAVED_COLLECTION_ID,
  setSaved,
} from '@/lib/tracking/collections';
import { element } from './dom';

/**
 * Save, mark-applied and collections for the job on the card (design doc,
 * MVP: "save a job I like, mark a job as applied"). Later stages and smart
 * collections live on the jobs page, which the popup's header links to.
 * Collections and Saved are independent: adding a job to one doesn't save it.
 */

const NEW_COLLECTION = '__new__';

export async function renderTrackingBar(jobId: string): Promise<HTMLElement> {
  const wrap = element('div', 'tracking');
  const bar = element('div', 'tracking-bar');
  const collectionsRow = element('div', 'collection-bar');
  const message = element('p', 'collection-message hint');
  message.setAttribute('role', 'status');
  wrap.append(bar, collectionsRow, message);

  /** Runs a change, then redraws; a failure (a duplicate name, say) is shown rather than lost. */
  const change = (action: () => Promise<unknown>, done = '') =>
    void action()
      .then(() => {
        message.textContent = done;
      })
      .catch((error: unknown) => {
        message.textContent = error instanceof Error ? error.message : String(error);
      })
      .then(render);

  /** Whether the inline "new collection" field is showing, and what's typed in it, kept across redraws. */
  let naming = false;
  let draftName = '';

  async function render(): Promise<void> {
    const [memberOf, application, collections] = await Promise.all([collectionIdsOf(jobId), getApplication(jobId), listCollections()]);
    const saved = memberOf.includes(SAVED_COLLECTION_ID);

    bar.replaceChildren();
    const save = element('button', 'btn btn-sm', saved ? '★ Saved' : '☆ Save');
    save.type = 'button';
    save.setAttribute('aria-pressed', String(saved));
    save.addEventListener('click', () => change(() => setSaved(jobId, !saved)));
    bar.append(save);

    if (!application) {
      const apply = element('button', 'btn btn-sm', 'Mark applied');
      apply.type = 'button';
      apply.setAttribute('aria-pressed', 'false');
      apply.addEventListener('click', () => change(() => markApplied(jobId)));
      bar.append(apply);
    } else if (application.currentStage === 'applied') {
      // Undo only while nothing later has happened: it removes the history too.
      const undo = element('button', 'btn btn-sm', '✓ Applied');
      undo.type = 'button';
      undo.title = 'Undo: mark as not applied';
      undo.setAttribute('aria-pressed', 'true');
      undo.addEventListener('click', () => change(() => clearApplication(jobId)));
      bar.append(undo);
    } else {
      bar.append(element('span', 'pill pill-accent', STAGE_LABELS[application.currentStage]));
    }

    // Collections filled by hand; smart ones choose their own jobs.
    const own = collections.filter((collection) => collection.id !== SAVED_COLLECTION_ID && !isSmart(collection));
    collectionsRow.replaceChildren();

    const chips = element('ul', 'pills');
    for (const collection of own.filter((item) => memberOf.includes(item.id))) {
      const chip = element('li', 'pill pill-accent');
      const remove = element('button', 'pill-remove', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Remove from ${collection.name}`);
      remove.addEventListener('click', () => change(() => removeFromCollection(jobId, collection.id)));
      chip.append(element('span', undefined, collection.name), remove);
      chips.append(chip);
    }
    if (chips.childElementCount > 0) collectionsRow.append(chips);

    if (naming) {
      collectionsRow.append(newCollectionForm());
      return;
    }

    const add = element('select', 'collection-add');
    add.setAttribute('aria-label', 'Add to a collection');
    const prompt = Object.assign(element('option', undefined, 'Add to collection…'), { value: '' });
    add.append(prompt);
    for (const collection of own.filter((item) => !memberOf.includes(item.id))) {
      add.append(Object.assign(element('option', undefined, collection.name), { value: collection.id }));
    }
    add.append(Object.assign(element('option', undefined, 'New collection…'), { value: NEW_COLLECTION }));
    add.addEventListener('change', () => {
      const chosen = own.find((collection) => collection.id === add.value);
      if (add.value === NEW_COLLECTION) {
        naming = true;
        message.textContent = '';
        void render();
      } else if (chosen) {
        change(() => addToCollection(jobId, chosen.id), `Added to ${chosen.name}.`);
      }
    });
    collectionsRow.append(add);
  }

  /** Popups can't use prompt(), so a new collection is named here, in place. */
  function newCollectionForm(): HTMLFormElement {
    const form = element('form', 'new-collection');
    const input = element('input');
    input.type = 'text';
    input.placeholder = 'Name, e.g. MLOps jobs';
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'New collection name');
    input.value = draftName;
    input.addEventListener('input', () => (draftName = input.value));
    const create = element('button', 'btn btn-sm btn-primary', 'Add');
    create.type = 'submit';
    const cancel = element('button', 'btn btn-sm btn-ghost', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      naming = false;
      draftName = '';
      message.textContent = '';
      void render();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = input.value;
      change(async () => {
        const collection = await createCollection(name);
        await addToCollection(jobId, collection.id);
        naming = false;
        draftName = '';
      }, 'Created the collection and added this job.');
    });
    form.append(input, create, cancel);
    queueMicrotask(() => input.focus());
    return form;
  }

  await render();
  return wrap;
}
