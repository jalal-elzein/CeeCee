import { clearApplication, getApplication, markApplied, STAGE_LABELS } from '@/lib/tracking/applications';
import { isSaved, setSaved } from '@/lib/tracking/collections';
import { element } from './dom';

/**
 * Save and mark-applied for the job on the card (design doc, MVP: "save a
 * job I like, mark a job as applied"). Later stages and collections live
 * on the jobs page, which the popup's header links to.
 */
export async function renderTrackingBar(jobId: string): Promise<HTMLElement> {
  const bar = element('div', 'tracking-bar');

  async function render(): Promise<void> {
    const [saved, application] = await Promise.all([isSaved(jobId), getApplication(jobId)]);
    bar.replaceChildren();

    const save = element('button', 'btn btn-sm', saved ? '★ Saved' : '☆ Save');
    save.type = 'button';
    save.setAttribute('aria-pressed', String(saved));
    save.addEventListener('click', () => void setSaved(jobId, !saved).then(render));
    bar.append(save);

    if (!application) {
      const apply = element('button', 'btn btn-sm', 'Mark applied');
      apply.type = 'button';
      apply.setAttribute('aria-pressed', 'false');
      apply.addEventListener('click', () => void markApplied(jobId).then(render));
      bar.append(apply);
    } else if (application.currentStage === 'applied') {
      // Undo only while nothing later has happened: it removes the history too.
      const undo = element('button', 'btn btn-sm', '✓ Applied');
      undo.type = 'button';
      undo.title = 'Undo: mark as not applied';
      undo.setAttribute('aria-pressed', 'true');
      undo.addEventListener('click', () => void clearApplication(jobId).then(render));
      bar.append(undo);
    } else {
      bar.append(element('span', 'pill pill-accent', STAGE_LABELS[application.currentStage]));
    }
  }

  await render();
  return bar;
}
