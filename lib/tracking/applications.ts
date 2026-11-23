import { db, type Application, type ApplicationStage } from '@/lib/db';

/**
 * Applications are separate from jobs, zero or one per job, and their stage
 * is an event log with `currentStage` as a convenience copy (design doc,
 * "Applications are separate from jobs" and "Stage is an event log").
 * The log is what lets a later retrospective ask how long each stage took
 * and whether higher scores reach later stages.
 */

export const APPLICATION_STAGES: readonly ApplicationStage[] = ['applied', 'phone_screen', 'onsite', 'offer', 'rejected'];

export const STAGE_LABELS: Record<ApplicationStage, string> = {
  applied: 'Applied',
  phone_screen: 'Phone screen',
  onsite: 'Onsite',
  offer: 'Offer',
  rejected: 'Rejected',
};

export async function getApplication(jobId: string): Promise<Application | undefined> {
  return db.applications.where('jobId').equals(jobId).first();
}

/**
 * Moves a job to a stage, creating its application on first use. Every
 * change is logged; setting the stage it's already at logs nothing.
 */
export async function setStage(jobId: string, stage: ApplicationStage, at = Date.now()): Promise<Application> {
  return db.transaction('rw', db.applications, db.applicationEvents, async () => {
    const existing = await getApplication(jobId);
    if (existing?.currentStage === stage) return existing;

    const application: Application = existing
      ? { ...existing, currentStage: stage }
      : { jobId, currentStage: stage, appliedAt: at };
    const id = (await db.applications.put(application)) as number;
    await db.applicationEvents.add({ applicationId: id, stage, occurredAt: at });
    return { ...application, id };
  });
}

export const markApplied = (jobId: string, at?: number) => setStage(jobId, 'applied', at);

/** For a job marked applied by mistake: removes the application and its history entirely. */
export async function clearApplication(jobId: string): Promise<void> {
  await db.transaction('rw', db.applications, db.applicationEvents, db.applicationQuestions, async () => {
    const application = await getApplication(jobId);
    if (!application?.id) return;
    await db.applicationEvents.where('applicationId').equals(application.id).delete();
    await db.applicationQuestions.where('applicationId').equals(application.id).delete();
    await db.applications.delete(application.id);
  });
}

export async function stageHistory(jobId: string): Promise<{ stage: ApplicationStage; occurredAt: number }[]> {
  const application = await getApplication(jobId);
  if (!application?.id) return [];
  const events = await db.applicationEvents.where('applicationId').equals(application.id).toArray();
  return events.sort((a, b) => a.occurredAt - b.occurredAt).map(({ stage, occurredAt }) => ({ stage, occurredAt }));
}
