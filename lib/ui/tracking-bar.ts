import { clearApplication, getApplication, markApplied, STAGE_LABELS } from '@/lib/tracking/applications';
import { isSaved, setSaved } from '@/lib/tracking/collections';
import { element } from './dom';

/**
 * Save and mark-applied for the job on the card (design doc, MVP: "save a
 * job I like, mark a job as applied"). Later stages, collections and the
 * full list live on the jobs page, linked from here.
 */
export async function renderTrackingBar(jobId: string, openJobsPage: () => void): Promise<HTMLElement> {
  const bar = element('div', 'tracking-bar');

  async function render(): Promise<void> {
    const [saved, application] = await Promise.all([isSaved(jobId), getApplication(jobId)]);
    bar.replaceChildren();

    const save = element('button', saved ? 'toggle on' : 'toggle', saved ? '★ Saved' : '☆ Save');
    save.type = 'button';
    save.setAttribute('aria-pressed', String(saved));
    save.addEventListener('click', () => void setSaved(jobId, !saved).then(render));
    bar.append(save);

    if (!application) {
      const apply = element('button', 'toggle', 'Mark applied');
      apply.type = 'button';
      apply.addEventListener('click', () => void markApplied(jobId).then(render));
      bar.append(apply);
    } else if (application.currentStage === 'applied') {
      // Undo only while nothing later has happened: it removes the history too.
      const undo = element('button', 'toggle on', '✓ Applied');
      undo.type = 'button';
      undo.title = 'Undo: mark as not applied';
      undo.setAttribute('aria-pressed', 'true');
      undo.addEventListener('click', () => void clearApplication(jobId).then(render));
      bar.append(undo);
    } else {
      bar.append(element('span', 'stage-label', STAGE_LABELS[application.currentStage]));
    }

    const link = element('a', 'jobs-link', 'Your jobs');
    link.href = '#';
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openJobsPage();
    });
    bar.append(link);
  }

  await render();
  return bar;
}
