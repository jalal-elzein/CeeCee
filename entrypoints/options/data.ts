import {
  backupFileName,
  BackupError,
  exportBackup,
  parseBackup,
  restoreBackup,
  summarizeBackup,
  type CeeCeeBackup,
} from '@/lib/data/backup';
import { setMarkup } from '@/lib/ui/dom';

/**
 * Backups of everything CeeCee stores (design doc, Phase 2: "DB export").
 * A restore replaces all data, so it shows what the file holds first and
 * offers to save the current data before anything is replaced.
 */

function download(backup: CeeCeeBackup): string {
  const name = backupFileName(new Date(backup.exportedAt));
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Give the download a moment to start before the URL is released.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function describe(backup: CeeCeeBackup): string {
  const summary = summarizeBackup(backup);
  const when = summary.exportedAt ? new Date(summary.exportedAt).toLocaleString() : 'an unknown date';
  return [
    plural(summary.jobs, 'job'),
    `${summary.saved} saved`,
    plural(summary.applications, 'application'),
    plural(summary.collections, 'collection'),
    plural(summary.learnedTerms, 'learned term'),
  ].join(', ') + `. Exported ${when} from CeeCee ${summary.appVersion}.`;
}

export function mountDataSection(container: HTMLElement): void {
  setMarkup(container, `
    <h2 id="data-heading">Your data</h2>
    <p class="hint">
      Everything CeeCee stores lives in this browser only. A backup file keeps a copy elsewhere, or moves your
      data to another browser. Backups don't include your Groq API key, so they're safe to keep anywhere.
    </p>
    <button type="button" id="export-backup" class="primary">Download a backup</button>

    <h3>Restore from a backup</h3>
    <p class="hint">Restoring replaces everything CeeCee has stored in this browser with the backup's contents.</p>
    <label for="import-backup" class="visually-hidden">Backup file to restore</label>
    <input type="file" id="import-backup" accept=".json,application/json" />
    <div id="import-preview" class="import-preview" hidden>
      <p id="import-summary"></p>
      <label class="check">
        <input type="checkbox" id="backup-first" checked />
        Download a backup of my current data first
      </label>
      <div class="button-row">
        <button type="button" id="confirm-restore" class="danger">Replace my data with this backup</button>
        <button type="button" id="cancel-restore">Cancel</button>
      </div>
    </div>
    <p id="data-status" class="status" role="status"></p>
  `);

  const exportButton = container.querySelector<HTMLButtonElement>('#export-backup')!;
  const fileInput = container.querySelector<HTMLInputElement>('#import-backup')!;
  const preview = container.querySelector<HTMLDivElement>('#import-preview')!;
  const summary = container.querySelector<HTMLParagraphElement>('#import-summary')!;
  const backupFirst = container.querySelector<HTMLInputElement>('#backup-first')!;
  const confirmButton = container.querySelector<HTMLButtonElement>('#confirm-restore')!;
  const cancelButton = container.querySelector<HTMLButtonElement>('#cancel-restore')!;
  const status = container.querySelector<HTMLParagraphElement>('#data-status')!;

  let pending: CeeCeeBackup | null = null;
  const reset = () => {
    pending = null;
    preview.hidden = true;
    fileInput.value = '';
  };

  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true;
    try {
      const backup = await exportBackup();
      status.textContent = `Saved ${download(backup)}: ${describe(backup)}`;
    } catch (error) {
      status.textContent = `Couldn't create a backup: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      exportButton.disabled = false;
    }
  });

  // Reading and checking the file changes nothing; only the confirm button does.
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      pending = parseBackup(await file.text());
      summary.textContent = `This backup holds ${describe(pending)}`;
      preview.hidden = false;
      status.textContent = '';
    } catch (error) {
      reset();
      status.textContent = error instanceof BackupError ? error.message : `Couldn't read that file: ${String(error)}`;
    }
  });

  cancelButton.addEventListener('click', () => {
    reset();
    status.textContent = 'Nothing was changed.';
  });

  confirmButton.addEventListener('click', async () => {
    if (!pending) return;
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    try {
      if (backupFirst.checked) {
        const current = await exportBackup();
        download(current);
      }
      status.textContent = 'Restoring, and re-scoring your jobs…';
      await restoreBackup(pending);
      reset();
      status.textContent = 'Restored. Reload this page to see the restored profile and vocabulary.';
    } catch (error) {
      status.textContent = `The restore didn't happen, and your data is as it was: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      confirmButton.disabled = false;
      cancelButton.disabled = false;
    }
  });
}
