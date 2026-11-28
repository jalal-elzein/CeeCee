import { BOARD_COLUMNS, COLUMN_LABELS, columnOf, groupByColumn, timeInColumn, type BoardColumn } from '@/lib/tracking/board';
import type { JobListRow } from '@/lib/tracking/list';
import { element } from '@/lib/ui/dom';

/**
 * The jobs page's board layout: one column per stage. Cards are dragged
 * between columns with the mouse; each card also carries the same stage
 * control as the list, which is how keyboard and touch users move them,
 * since HTML drag and drop does neither.
 */

export interface BoardOptions {
  /** On the Applied tab every job has a stage, so the "Not applied" column would always be empty. */
  hideNotApplied: boolean;
  /** The parts of a card the page already knows how to build: the score line and the stage control. */
  cardParts: (row: JobListRow) => HTMLElement[];
  onMove: (row: JobListRow, to: BoardColumn) => void;
  now?: number;
}

const DRAG_TYPE = 'application/x-ceecee-job';

export function renderBoard(rows: readonly JobListRow[], options: BoardOptions): HTMLElement {
  const board = element('div', 'board');
  const byId = new Map(rows.map((row) => [row.job.id, row]));
  const grouped = groupByColumn(rows);

  for (const column of BOARD_COLUMNS) {
    if (column === 'not-applied' && options.hideNotApplied) continue;
    const cards = grouped.get(column)!;

    const section = element('section', `board-column column-${column}`);
    const headingId = `board-heading-${column}`;
    section.setAttribute('aria-labelledby', headingId);
    const heading = element('h2', 'board-heading');
    heading.id = headingId;
    heading.append(element('span', undefined, COLUMN_LABELS[column]), element('span', 'board-count', String(cards.length)));

    const list = element('ul', 'board-cards');
    for (const row of cards) list.append(card(row, options));
    if (cards.length === 0) list.append(element('li', 'board-empty', 'Nothing here'));

    // Only CeeCee's own cards can be dropped, not text or links dragged in from elsewhere.
    const carriesCard = (event: DragEvent) => event.dataTransfer?.types.includes(DRAG_TYPE) ?? false;
    section.addEventListener('dragover', (event) => {
      if (!carriesCard(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'move';
      section.classList.add('drop-target');
    });
    section.addEventListener('dragleave', (event) => {
      if (!section.contains(event.relatedTarget as Node | null)) section.classList.remove('drop-target');
    });
    section.addEventListener('drop', (event) => {
      section.classList.remove('drop-target');
      if (!carriesCard(event)) return;
      event.preventDefault();
      const row = byId.get(event.dataTransfer!.getData(DRAG_TYPE));
      if (row && columnOf(row) !== column) options.onMove(row, column);
    });

    section.append(heading, list);
    board.append(section);
  }
  return board;
}

function card(row: JobListRow, options: BoardOptions): HTMLLIElement {
  const { job } = row;
  const item = element('li', 'board-card');
  item.draggable = true;
  item.addEventListener('dragstart', (event) => {
    event.dataTransfer!.setData(DRAG_TYPE, job.id);
    // Firefox won't start a drag without some data it recognizes.
    event.dataTransfer!.setData('text/plain', job.title ?? job.sourceUrl);
    event.dataTransfer!.effectAllowed = 'move';
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => item.classList.remove('dragging'));

  const title = element('a', 'job-title', job.title ?? 'Untitled posting');
  title.href = job.sourceUrl;
  title.target = '_blank';
  title.rel = 'noopener';
  // Dragging the link itself would drag the URL instead of the card.
  title.draggable = false;

  item.append(
    title,
    element('span', 'secondary-text', [job.company, job.location].filter(Boolean).join(' · ') || 'Company not identified'),
    ...options.cardParts(row),
    element('span', 'secondary-text', timeInColumn(row, options.now)),
  );
  return item;
}
