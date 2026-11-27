import type { ApplicationStage } from '@/lib/db';
import { APPLICATION_STAGES, clearApplication, getApplication, setStage, STAGE_LABELS } from './applications';
import type { StageFilter } from './filters';
import type { JobListRow } from './list';

/**
 * The Kanban board for interview stages (design doc, Phase 2): the jobs
 * list's rows grouped into one column per stage, with "Not applied" first as
 * the queue of jobs still to apply to. Moving a card is the same change as
 * picking a stage in the list, so it lands in the stage event log.
 */

export type BoardColumn = StageFilter;

export const BOARD_COLUMNS: readonly BoardColumn[] = ['not-applied', ...APPLICATION_STAGES];

export const COLUMN_LABELS: Record<BoardColumn, string> = { 'not-applied': 'Not applied', ...STAGE_LABELS };

export const columnOf = (row: Pick<JobListRow, 'application'>): BoardColumn => row.application?.currentStage ?? 'not-applied';

/** Every column, in board order, each keeping the rows' existing sort order. */
export function groupByColumn<T extends Pick<JobListRow, 'application'>>(rows: readonly T[]): Map<BoardColumn, T[]> {
  const columns = new Map<BoardColumn, T[]>(BOARD_COLUMNS.map((column) => [column, []]));
  for (const row of rows) columns.get(columnOf(row))!.push(row);
  return columns;
}

/**
 * Moving to "Not applied" deletes the application and its history, so it's
 * worth a confirmation once there's more history than "applied".
 */
export const moveLosesHistory = (row: Pick<JobListRow, 'application'>, to: BoardColumn) =>
  to === 'not-applied' && row.application !== null && row.application.currentStage !== 'applied';

/** Moves a job to a column. Returns false when it was already there. */
export async function moveToColumn(jobId: string, to: BoardColumn, at = Date.now()): Promise<boolean> {
  const current: BoardColumn = (await getApplication(jobId))?.currentStage ?? 'not-applied';
  if (current === to) return false;
  if (to === 'not-applied') await clearApplication(jobId);
  else await setStage(jobId, to as ApplicationStage, at);
  return true;
}

const DAY_MS = 86_400_000;

/**
 * How long a card has sat where it is: since its last stage change, or
 * since it was first seen if it hasn't been applied to.
 */
export function timeInColumn(row: Pick<JobListRow, 'application' | 'lastActivityAt'>, now = Date.now()): string {
  const days = Math.floor(Math.max(0, now - row.lastActivityAt) / DAY_MS);
  const when = days === 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`;
  return row.application ? `Moved here ${when}` : `First seen ${when}`;
}
