/**
 * PREPRESS DESK — backup.js
 * Complete Phase 7 Database & Backup Workspace (6 sections):
 * A. Database Overview & Live Object Store Inspector
 * B. Manual Full JSON Backup (with progress & status)
 * C. Automatic Backup Schedule, Reminder & Optional Folder Picker
 * D. Backup History (conditional Download Again, View Details, Delete Metadata)
 * E. Safe JSON Restore (Validation, Preview, Full Replace / Merge / Selective)
 * F. Data Export Center (All Jobs, Complete Workbook, Selected Reports, Individual Job)
 */

import { icon } from '../components/icons.js';
import { openModal, closeModal, confirmDialog } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { escapeHtml, formatDate, formatTime } from '../core/utilities.js';
import { state } from '../core/state.js';
import { STORES } from '../core/database.js';
import {
  getDatabaseOverview,
  getBackupHistory,
  createBackup,
  downloadBackupAgain,
  deleteBackupHistoryEntry,
  validateBackupJsonText,
  restoreBackupPayload,
  analyzeSelectiveDependencies,
  SELECTIVE_CATEGORIES,
  isFolderAccessSupported,
  selectBackupFolder,
  clearBackupFolder,
  formatBytes
} from '../services/backup-service.js';
import { updateBackupExportSettings } from '../services/settings-service.js';
import { getReportJobChoices } from '../services/analytics-service.js';
import {
  EXCEL_DB_FILENAME,
  getExcelSyncMeta,
  connectExcelDatabaseFolder,
  flushExcelSyncQueue,
  downloadMasterDatabaseExcel
} from '../services/excel-sync-service.js';
import {
  exportAllJobsExcel,
  exportCompleteProductionWorkbook,
  exportReportExcel,
  exportReportPdf,
  exportSingleJobExcel,
  exportSingleJobPdf
} from '../services/export-service.js';

let lastGeneratedBackup = null; // { historyId, fileName, createdAt, fileSizeBytes, recordCount, status, error }

function openBackupDetailsModal(rec, dateFmt, timeFmt) {
  const counts = rec.recordCountsByStore || {};
  const cells = Object.entries(counts)
    .map(([storeName, cnt]) => `<div class="bk-detail-cell"><small>${escapeHtml(storeName)}</small><strong>${Number(cnt || 0)}</strong></div>`)
    .join('');

  openModal({
    title: 'Backup Details',
    subtitle: `${rec.fileName} · ${rec.backupType.toUpperCase()}`,
    size: 'md',
    content: `
      <div class="key-value-list mb-4">
        <div class="key-value-row"><span class="key-value-label">Created</span><span class="key-value-value">${escapeHtml(formatDate(rec.createdAt, dateFmt))} ${escapeHtml(formatTime(rec.createdAt, timeFmt, true))}</span></div>
        <div class="key-value-row"><span class="key-value-label">Status</span><span class="key-value-value"><span class="badge ${rec.status === 'success' ? 'badge-success' : 'badge-danger'}">${escapeHtml(rec.status)}</span></span></div>
        <div class="key-value-row"><span class="key-value-label">File Size</span><span class="key-value-value mono">${escapeHtml(formatBytes(rec.fileSizeBytes))}</span></div>
        <div class="key-value-row"><span class="key-value-label">Total Records</span><span class="key-value-value tabular-nums"><strong>${Number(rec.recordCount || 0)}</strong></span></div>
        <div class="key-value-row"><span class="key-value-label">Schema / Backup Ver.</span><span class="key-value-value mono">v${escapeHtml(rec.databaseVersion || '?')} / v${escapeHtml(rec.backupVersion || '?')}</span></div>
        <div class="key-value-row"><span class="key-value-label">Storage Target</span><span class="key-value-value">${escapeHtml(rec.storageTarget || 'downloaded')}</span></div>
        <div class="key-value-row"><span class="key-value-label">Download Again</span><span class="key-value-value">${rec.canDownloadAgain ? 'Available' : 'Content purged (use local file)'}</span></div>
        ${rec.notes ? `<div class="key-value-row"><span class="key-value-label">Notes</span><span class="key-value-value">${escapeHtml(rec.notes)}</span></div>` : ''}
        ${rec.errorMessage ? `<div class="key-value-row"><span class="key-value-label text-danger">Error</span><span class="key-value-value text-danger">${escapeHtml(rec.errorMessage)}</span></div>` : ''}
      </div>
      ${cells ? `<div class="detail-label mb-2">Records by Store</div><div class="bk-details-grid">${cells}</div>` : ''}
    `,
    footerHtml: `
      ${rec.canDownloadAgain ? `<button type="button" class="btn btn-primary btn-sm" data-bd-dl>${icon('download', { size: 13 })} Download Again</button>` : ''}
      <button type="button" class="btn btn-secondary btn-sm" data-bd-close>Close</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-bd-close]')?.addEventListener('click', closeModal);
      dialog.querySelector('[data-bd-dl]')?.addEventListener('click', async () => {
        try {
          await downloadBackupAgain(rec.id);
          showToast({ message: `Downloaded ${rec.fileName}.`, type: 'success' });
        } catch (err) {
          showToast({ message: err.message, type: 'error' });
        }
      });
    }
  });
}

function openRestorePreviewModal(file, validation, container) {
  const { metadata, storeSummary, warnings, conflictsWithExisting } = validation;

  const summaryRows = storeSummary.map((st) => `
    <tr>
      <td><code class="mono">${escapeHtml(st.name)}</code></td>
      <td class="tabular-nums">${st.missing ? '<span class="text-muted">Missing</span>' : st.incoming}</td>
      <td class="tabular-nums text-success"><strong>${st.newCount}</strong></td>
      <td class="tabular-nums">${(st.conflicts + st.uniqueKeyConflicts) > 0
        ? `<span class="text-warning"><strong>${st.conflicts + st.uniqueKeyConflicts}</strong>${st.uniqueKeyConflicts > 0 ? ` <small>(${st.uniqueKeyConflicts} unique key)</small>` : ''}</span>`
        : '0'}</td>
    </tr>
  `).join('');

  const catCheckboxesHtml = SELECTIVE_CATEGORIES.map((c) => `
    <label class="bk-cat-item">
      <input type="checkbox" data-sel-cat="${c.key}" ${c.key === 'jobs' || c.key === 'workflowTemplates' ? 'checked' : ''} style="margin-top:2px;accent-color:var(--primary);">
      <span><strong>${escapeHtml(c.label)}</strong></span>
    </label>
  `).join('');

  openModal({
    title: 'Restore Preview & Validation',
    subtitle: `${file.name} · Format ${escapeHtml(metadata.format)} · Backup v${escapeHtml(metadata.backupVersion)} · Schema v${escapeHtml(metadata.schemaVersion)}`,
    size: 'lg',
    content: `
      <div class="callout ${warnings.length > 0 ? 'callout--warning' : 'callout--info'} mb-3" style="align-items:flex-start;">
        <span class="callout-icon">${icon(warnings.length > 0 ? 'alert-triangle' : 'shield-check', { size: 16 })}</span>
        <div>
          <strong>${warnings.length > 0 ? `Validated with ${warnings.length} warning(s)` : 'Backup structure & relationships validated successfully'}</strong>
          <div style="font-size:0.78rem;margin-top:2px;">
            Created: <strong>${metadata.createdAt ? escapeHtml(metadata.createdAt.slice(0, 19).replace('T', ' ')) : 'Unknown'}</strong>
            · Total Incoming Records: <strong>${metadata.totalIncoming}</strong>
            · Conflicts with Current DB: <strong>${conflictsWithExisting}</strong>
          </div>
          ${warnings.length > 0 ? `<ul class="bk-warning-list">${warnings.slice(0, 8).map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : ''}
        </div>
      </div>

      <div class="table-wrap mb-4" style="max-height:200px;overflow-y:auto;border:1px solid var(--border-color);border-radius:8px;">
        <table class="data-table">
          <thead><tr><th>Object Store</th><th>Incoming</th><th>New</th><th>Conflicts</th></tr></thead>
          <tbody>${summaryRows}</tbody>
        </table>
      </div>

      <div class="form-field mb-3">
        <label class="form-label">Select Restore Mode</label>
        <div class="flex-col gap-2 mt-2">
          <label class="bk-mode-card">
            <input type="radio" name="rs-mode" value="merge" checked>
            <div>
              <strong>Mode B: Merge Restore (Recommended)</strong>
              <p class="text-muted" style="font-size:0.75rem;margin-top:2px;">Combines backup data with existing records without deleting unrelated data. Choose how to handle matching IDs below.</p>
            </div>
          </label>
          <label class="bk-mode-card">
            <input type="radio" name="rs-mode" value="selective">
            <div>
              <strong>Mode C: Selective Restore</strong>
              <p class="text-muted" style="font-size:0.75rem;margin-top:2px;">Restore only specific categories (checks dependencies before restoring to avoid broken links).</p>
            </div>
          </label>
          <label class="bk-mode-card" style="border-color:rgba(220,38,38,0.35);">
            <input type="radio" name="rs-mode" value="replace">
            <div>
              <strong class="text-danger">Mode A: Full Replace Restore</strong>
              <p class="text-muted" style="font-size:0.75rem;margin-top:2px;">Replaces ALL 18 domain stores atomically (incl. Job Artwork &amp; Setup Images). Automatically creates an emergency backup first and preserves monotonic Job ID sequences.</p>
            </div>
          </label>
        </div>
      </div>

      <div id="rs-conflict-box" class="form-field mb-3" style="padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-surface-subtle);">
        <label class="form-label">Conflict Handling (for matching IDs or unique keys)</label>
        <div class="flex items-center gap-4 mt-2" style="flex-wrap:wrap;font-size:0.8rem;">
          <label class="flex items-center gap-1" style="cursor:pointer;"><input type="radio" name="rs-conflict" value="keep" checked> Keep Existing</label>
          <label class="flex items-center gap-1" style="cursor:pointer;"><input type="radio" name="rs-conflict" value="overwrite"> Use Backup Version</label>
          <label class="flex items-center gap-1" style="cursor:pointer;"><input type="radio" name="rs-conflict" value="skip"> Skip Conflicting Record</label>
        </div>
      </div>

      <div id="rs-selective-box" class="hidden mb-3" style="padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-surface-subtle);">
        <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;">
          <label class="form-label" style="margin:0;">Categories to Restore</label>
          <button type="button" class="btn btn-ghost btn-sm hidden" id="rs-add-deps-btn" style="height:26px;font-size:0.72rem;color:var(--primary);">Include Required Dependencies</button>
        </div>
        <div class="bk-cat-grid">${catCheckboxesHtml}</div>
        <div id="rs-dep-warnings" class="callout callout--warning mt-2 hidden" style="padding:8px 10px;font-size:0.75rem;"></div>
      </div>

      <div id="rs-replace-confirm-box" class="hidden mb-2" style="padding:10px 12px;border:1px solid rgba(220,38,38,0.4);border-radius:8px;background:rgba(220,38,38,0.05);">
        <label class="flex items-center gap-2" style="font-size:0.8rem;color:#991b1b;cursor:pointer;">
          <input type="checkbox" id="rs-replace-ack" style="accent-color:#dc2626;width:16px;height:16px;">
          <span>I understand current records in all 18 domain stores will be replaced after creating an emergency backup.</span>
        </label>
      </div>

      <div id="rs-exec-error" class="callout callout--warning hidden mt-2"></div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-rs-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-rs-confirm>Execute Restore</button>
    `,
    closeOnBackdrop: false,
    onMount: (dialog) => {
      const conflictBox = dialog.querySelector('#rs-conflict-box');
      const selectiveBox = dialog.querySelector('#rs-selective-box');
      const replaceBox = dialog.querySelector('#rs-replace-confirm-box');
      const depWarnings = dialog.querySelector('#rs-dep-warnings');
      const addDepsBtn = dialog.querySelector('#rs-add-deps-btn');
      const errBox = dialog.querySelector('#rs-exec-error');
      const confirmBtn = dialog.querySelector('[data-rs-confirm]');

      const getSelectedCats = () => [...dialog.querySelectorAll('[data-sel-cat]:checked')].map((el) => el.dataset.selCat);

      const refreshDeps = () => {
        const analysis = analyzeSelectiveDependencies(getSelectedCats());
        if (analysis.messages.length > 0) {
          depWarnings.innerHTML = `<ul class="bk-warning-list" style="margin:0 0 0 16px;">${analysis.messages.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul>`;
          depWarnings.classList.remove('hidden');
        } else {
          depWarnings.classList.add('hidden');
        }
        addDepsBtn.classList.toggle('hidden', analysis.missingDeps.length === 0);
      };

      const refreshModeUi = () => {
        const mode = dialog.querySelector('input[name="rs-mode"]:checked')?.value || 'merge';
        conflictBox.classList.toggle('hidden', mode === 'replace');
        selectiveBox.classList.toggle('hidden', mode !== 'selective');
        replaceBox.classList.toggle('hidden', mode !== 'replace');
        confirmBtn.className = mode === 'replace' ? 'btn btn-danger' : 'btn btn-primary';
        confirmBtn.textContent = mode === 'replace' ? 'Backup & Replace All Data' : mode === 'selective' ? 'Restore Selected Categories' : 'Execute Merge Restore';
        if (mode === 'selective') refreshDeps();
      };

      dialog.querySelectorAll('input[name="rs-mode"]').forEach((r) => r.addEventListener('change', refreshModeUi));
      dialog.querySelectorAll('[data-sel-cat]').forEach((cb) => cb.addEventListener('change', refreshDeps));
      addDepsBtn.addEventListener('click', () => {
        const analysis = analyzeSelectiveDependencies(getSelectedCats());
        for (const dep of analysis.missingDeps) {
          const el = dialog.querySelector(`[data-sel-cat="${dep}"]`);
          if (el) el.checked = true;
        }
        refreshDeps();
      });

      dialog.querySelector('[data-rs-cancel]')?.addEventListener('click', closeModal);
      confirmBtn.addEventListener('click', async () => {
        const strategy = dialog.querySelector('input[name="rs-mode"]:checked')?.value || 'merge';
        const conflictStrategy = dialog.querySelector('input[name="rs-conflict"]:checked')?.value || 'keep';
        const selectedCategories = getSelectedCats();
        errBox.classList.add('hidden');

        if (strategy === 'replace' && !dialog.querySelector('#rs-replace-ack').checked) {
          errBox.textContent = 'Check the confirmation box to authorize Full Replace Restore.';
          errBox.classList.remove('hidden');
          return;
        }
        if (strategy === 'selective' && selectedCategories.length === 0) {
          errBox.textContent = 'Select at least one category to restore.';
          errBox.classList.remove('hidden');
          return;
        }

        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Restoring…';

        try {
          const res = await restoreBackupPayload(validation.payload, {
            strategy,
            conflictStrategy,
            selectedCategories
          });
          closeModal();

          const ver = res.verification;
          openModal({
            title: ver.ok ? 'Restore Complete & Verified' : 'Restore Complete (Check Warnings)',
            size: 'sm',
            content: `
              <div class="callout ${ver.ok ? 'callout--info' : 'callout--warning'} mb-3">
                <span class="callout-icon">${icon(ver.ok ? 'check-circle-2' : 'alert-triangle', { size: 16 })}</span>
                <span>${ver.ok ? 'Post-restore verification passed with zero orphan references.' : 'Restore finished, but post-restore verification detected anomalies.'}</span>
              </div>
              <div class="key-value-list">
                <div class="key-value-row"><span class="key-value-label">Mode</span><span class="key-value-value">${escapeHtml(res.strategy.toUpperCase())}</span></div>
                <div class="key-value-row"><span class="key-value-label">Records Added</span><span class="key-value-value tabular-nums"><strong>${res.addedCount}</strong></span></div>
                <div class="key-value-row"><span class="key-value-label">Overwritten</span><span class="key-value-value tabular-nums">${res.overwrittenCount}</span></div>
                <div class="key-value-row"><span class="key-value-label">Conflicts Skipped</span><span class="key-value-value tabular-nums">${res.skippedConflicts}</span></div>
                ${res.updatedSchedules > 0 ? `<div class="key-value-row"><span class="key-value-label">Schedules Updated</span><span class="key-value-value tabular-nums">${res.updatedSchedules}</span></div>` : ''}
                ${res.emergencyBackupFileName ? `<div class="key-value-row"><span class="key-value-label">Emergency Backup</span><span class="key-value-value mono" style="font-size:0.72rem;">${escapeHtml(res.emergencyBackupFileName)}</span></div>` : ''}
                <div class="key-value-row"><span class="key-value-label">Orphan Checks</span><span class="key-value-value tabular-nums">WF:${ver.orphanWorkflows} · St:${ver.orphanSteps} · TS:${ver.orphanSessions} · Act:${ver.orphanLogs}</span></div>
              </div>
              ${ver.countMismatches.length > 0 ? `<ul class="bk-warning-list mt-2">${ver.countMismatches.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul>` : ''}
            `,
            footerHtml: `<button type="button" class="btn btn-primary btn-sm" data-vr-ok>Done</button>`,
            onMount: (d2) => d2.querySelector('[data-vr-ok]')?.addEventListener('click', closeModal)
          });

          await renderBackupPage(container);
        } catch (err) {
          errBox.textContent = err?.message || 'Restore failed — no partial writes committed.';
          errBox.classList.remove('hidden');
          confirmBtn.disabled = false;
          refreshModeUi();
        }
      });

      refreshModeUi();
    }
  });
}

export async function renderBackupPage(container) {
  const [overview, history, jobChoices, excelSync] = await Promise.all([
    getDatabaseOverview(),
    getBackupHistory(),
    getReportJobChoices(),
    getExcelSyncMeta()
  ]);

  const prefs = overview.preferences;
  const autoStatus = overview.autoBackupStatus;
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const folderApiSupported = isFolderAccessSupported();
  const s = overview.byStore;

  const storageText = overview.storageEstimate
    ? formatBytes(overview.storageEstimate.usageBytes)
    : 'Unavailable';
  const storageSub = overview.storageEstimate && overview.storageEstimate.quotaBytes
    ? `${overview.storageEstimate.percentUsed ?? 0}% of ${formatBytes(overview.storageEstimate.quotaBytes)} browser quota`
    : 'Estimated by browser storage API';

  const historyRowsHtml = history.length === 0
    ? `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">No backups recorded yet. Create your first full JSON backup above.</td></tr>`
    : history.map((rec) => `
      <tr>
        <td>
          <div style="font-weight:600;font-size:0.8rem;" class="mono">${escapeHtml(rec.fileName)}</div>
          ${rec.notes ? `<div class="text-muted" style="font-size:0.7rem;">${escapeHtml(rec.notes)}</div>` : ''}
        </td>
        <td><span class="badge ${rec.backupType === 'emergency' ? 'badge-warning' : rec.backupType === 'auto' ? 'badge-info' : 'badge-primary'}">${escapeHtml(rec.backupType)}</span></td>
        <td style="white-space:nowrap;">${escapeHtml(formatDate(rec.createdAt, dateFmt))}<div class="text-muted" style="font-size:0.7rem;">${escapeHtml(formatTime(rec.createdAt, timeFmt))}</div></td>
        <td class="tabular-nums mono" style="font-size:0.78rem;">${escapeHtml(formatBytes(rec.fileSizeBytes))}</td>
        <td class="tabular-nums"><strong>${Number(rec.recordCount || 0)}</strong></td>
        <td><span class="badge ${rec.status === 'success' ? 'badge-success' : 'badge-danger'}">${escapeHtml(rec.status)}</span></td>
        <td>
          <div class="flex items-center gap-1" style="flex-wrap:wrap;">
            ${rec.canDownloadAgain ? `<button type="button" class="action-icon-btn" data-bk-dl="${escapeHtml(rec.id)}" title="Download Again" aria-label="Download Again">${icon('download', { size: 14 })}</button>` : ''}
            <button type="button" class="action-icon-btn" data-bk-view="${escapeHtml(rec.id)}" title="View Details" aria-label="View Details">${icon('eye', { size: 14 })}</button>
            <button type="button" class="action-icon-btn action-icon-btn--danger" data-bk-del="${escapeHtml(rec.id)}" title="Delete Backup Metadata" aria-label="Delete Backup Metadata">${icon('trash-2', { size: 14 })}</button>
          </div>
        </td>
      </tr>
    `).join('');

  const storeRowsHtml = overview.stores.map((store) => `
    <tr>
      <td><code class="mono" style="font-weight:600;color:var(--text-primary);">${escapeHtml(store.name)}</code></td>
      <td class="tabular-nums"><strong>${store.count}</strong></td>
      <td>${store.indexes.length > 0 ? store.indexes.map((idx) => `<span class="badge badge-neutral" style="margin:2px 3px 2px 0;">${escapeHtml(idx)}</span>`).join('') : '<span class="text-muted">Primary key only</span>'}</td>
    </tr>
  `).join('');

  const lastGen = lastGeneratedBackup;

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Database &amp; Backup</h1>
        <p class="page-subtitle">Protect all PREPRESS DESK records with validated JSON backups, safe recovery modes, and Excel/PDF exports.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="backup-refresh-btn">
          ${icon('refresh-cw', { size: 14 })} Refresh
        </button>
        <button type="button" class="btn btn-primary btn-sm" id="bk-top-create-btn">
          ${icon('save', { size: 14 })} Create Full Backup
        </button>
      </div>
    </div>

    ${autoStatus.isDue ? `
      <div class="bk-due-banner">
        <div class="flex items-center gap-2">
          ${icon('alert-triangle', { size: 16 })}
          <span><strong>Backup Due:</strong> ${autoStatus.isNeverBackedUp ? 'No full backup has been created yet.' : `Last backup was ${escapeHtml(formatDate(autoStatus.lastBackupAt, dateFmt))}.`} Create a backup to safeguard your data.</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="bk-due-now-btn">${icon('download', { size: 13 })} Back Up Now</button>
      </div>
    ` : ''}

    <!-- SECTION A: DATABASE OVERVIEW -->
    <section class="card mb-4" aria-label="Master Database & Excel Sync Status">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('database', { size: 16 })} Database Architecture &amp; Excel Mirror Sync</h2>
          <p class="card-subtitle"><strong>PRIMARY DATABASE:</strong> IndexedDB (<code>PrepressDeskDB v${overview.version}</code>) &nbsp;·&nbsp; <strong>SECONDARY DATABASE MIRROR:</strong> <code>${escapeHtml(EXCEL_DB_FILENAME)}</code></p>
        </div>
        <span class="badge ${excelSync.status === 'Synced' ? 'badge-success' : excelSync.status === 'Failed' ? 'badge-danger' : excelSync.status === 'Pending' || excelSync.status === 'Syncing' ? 'badge-warning' : 'badge-neutral'}">
          Excel: ${escapeHtml(excelSync.status || 'Disconnected')}
        </span>
      </div>
      <div class="card-body">
        <div class="key-value-list mb-3">
          <div class="key-value-row"><span class="key-value-label">Primary Master Database</span><span class="key-value-value"><span class="badge badge-success">IndexedDB Online</span> &nbsp;${overview.totalRecords} records across ${overview.stores.length} stores</span></div>
          <div class="key-value-row"><span class="key-value-label">Secondary Mirror File</span><span class="key-value-value mono">${escapeHtml(EXCEL_DB_FILENAME)}</span></div>
          <div class="key-value-row"><span class="key-value-label">Authorized Sync Folder</span><span class="key-value-value">${excelSync.folderName ? `<strong>${escapeHtml(excelSync.folderName)}</strong>` : '<span class="text-muted">Not connected (manual export available)</span>'}</span></div>
          <div class="key-value-row"><span class="key-value-label">Last Successful Excel Sync</span><span class="key-value-value">${excelSync.lastSyncedAt ? `${escapeHtml(formatDate(excelSync.lastSyncedAt, dateFmt))} ${escapeHtml(formatTime(excelSync.lastSyncedAt, timeFmt, true))}` : 'Never'}</span></div>
          <div class="key-value-row"><span class="key-value-label">Sync Queue</span><span class="key-value-value tabular-nums">Pending: <strong>${excelSync.pendingCount || 0}</strong> · Failed: <strong class="${(excelSync.failedCount || 0) > 0 ? 'text-danger' : ''}">${excelSync.failedCount || 0}</strong></span></div>
          <div class="key-value-row"><span class="key-value-label">Enhanced Records</span><span class="key-value-value tabular-nums">Job Bag Groups: <strong>${s[STORES.JOB_BAG_GROUPS] || 0}</strong> · Rework Records: <strong>${s[STORES.REWORK_RECORDS] || 0}</strong> · Deletion Audit: <strong>${s[STORES.DELETED_RECORDS_AUDIT] || 0}</strong></span></div>
          ${excelSync.lastError ? `<div class="key-value-row"><span class="key-value-label text-danger">Last Sync Error</span><span class="key-value-value text-danger" style="font-size:0.78rem;">${escapeHtml(excelSync.lastError)}</span></div>` : ''}
        </div>
        <div class="flex items-center gap-2" style="flex-wrap:wrap;">
          ${folderApiSupported ? `
            <button type="button" class="btn btn-primary btn-sm" id="xl-connect-btn">${icon('folder', { size: 13 })} ${excelSync.folderName ? 'Reconnect Excel Database' : 'Connect Excel Database'}</button>
          ` : ''}
          <button type="button" class="btn btn-secondary btn-sm" id="xl-sync-now-btn">${icon('refresh-cw', { size: 13 })} Sync Now</button>
          ${(excelSync.failedCount || 0) > 0 ? `<button type="button" class="btn btn-warning btn-sm" id="xl-retry-btn">${icon('rotate-ccw', { size: 13 })} Retry Failed Sync</button>` : ''}
          <button type="button" class="btn btn-secondary btn-sm" id="xl-export-master-btn">${icon('file-spreadsheet', { size: 13 })} Export Excel Database</button>
        </div>
        <p class="text-muted mt-2" style="font-size:0.72rem;line-height:1.4;">
          IndexedDB is always the authoritative database. When a folder is authorized via the browser File System Access API, every save/update/archive/rework operation automatically updates <code>${escapeHtml(EXCEL_DB_FILENAME)}</code>. If unsupported or permission is revoked, queued changes persist safely and you can click <strong>Export Excel Database</strong> anytime.
        </p>
      </div>
    </section>

    <div class="bk-overview-grid" aria-label="Database Overview">
      <div class="bk-stat-card"><div class="bk-stat-label"><span>Total Jobs</span>${icon('briefcase', { size: 14 })}</div><div class="bk-stat-value">${s[STORES.JOBS] || 0}</div><div class="bk-stat-sub">Active &amp; archived combined</div></div>
      <div class="bk-stat-card"><div class="bk-stat-label"><span>Workflow Templates</span>${icon('layers', { size: 14 })}</div><div class="bk-stat-value">${s[STORES.WORKFLOW_TEMPLATES] || 0}</div><div class="bk-stat-sub">Master checklists</div></div>
      <div class="bk-stat-card"><div class="bk-stat-label"><span>Workflow Instances</span>${icon('git-branch', { size: 14 })}</div><div class="bk-stat-value">${s[STORES.WORKFLOW_INSTANCES] || 0}</div><div class="bk-stat-sub">${s[STORES.WORKFLOW_STEPS] || 0} total step records</div></div>
      <div class="bk-stat-card"><div class="bk-stat-label"><span>Time Sessions</span>${icon('timer', { size: 14 })}</div><div class="bk-stat-value">${s[STORES.TIME_SESSIONS] || 0}</div><div class="bk-stat-sub">Segments &amp; adjustments</div></div>
      <div class="bk-stat-card"><div class="bk-stat-label"><span>Activity Records</span>${icon('activity', { size: 14 })}</div><div class="bk-stat-value">${s[STORES.ACTIVITY_LOGS] || 0}</div><div class="bk-stat-sub">Permanent audit history</div></div>
      <div class="bk-stat-card"><div class="bk-stat-label"><span>Notifications</span>${icon('bell', { size: 14 })}</div><div class="bk-stat-value">${s[STORES.NOTIFICATIONS] || 0}</div><div class="bk-stat-sub">${s[STORES.DEADLINE_HISTORY] || 0} deadline change(s)</div></div>
      <div class="bk-stat-card"><div class="bk-stat-label"><span>Schema Version</span>${icon('database', { size: 14 })}</div><div class="bk-stat-value mono">v${overview.version}</div><div class="bk-stat-sub">${overview.stores.length} stores initialized</div></div>
      <div class="bk-stat-card">
        <div class="bk-stat-label"><span>Estimated Storage</span>${icon('hard-drive', { size: 14 })}</div>
        <div class="bk-stat-value">${escapeHtml(storageText)}</div>
        <div class="bk-stat-sub">${escapeHtml(storageSub)}</div>
        ${overview.storageEstimate?.percentUsed !== null && overview.storageEstimate?.percentUsed !== undefined ? `<div class="bk-storage-bar"><div class="bk-storage-fill" style="width:${Math.max(1, overview.storageEstimate.percentUsed)}%;"></div></div>` : ''}
      </div>
    </div>

    <!-- SECTIONS B & C: MANUAL BACKUP & AUTOMATIC BACKUP -->
    <div class="bk-two-col">
      <section class="card" aria-label="Manual Backup">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('save', { size: 16 })} Manual Backup</h2>
            <p class="card-subtitle">Generates a structured v4.0 JSON backup across all 18 domain stores (incl. Job Images).</p>
          </div>
          <span class="badge ${lastGen?.status === 'success' ? 'badge-success' : lastGen?.status === 'failed' ? 'badge-danger' : 'badge-neutral'}">
            ${lastGen ? (lastGen.status === 'success' ? 'Generated' : 'Failed') : 'Ready'}
          </span>
        </div>
        <div class="card-body">
          <div class="key-value-list mb-3">
            <div class="key-value-row"><span class="key-value-label">Last Backup File</span><span class="key-value-value mono" style="font-size:0.74rem;">${lastGen?.fileName ? escapeHtml(lastGen.fileName) : (history[0]?.fileName ? escapeHtml(history[0].fileName) : '—')}</span></div>
            <div class="key-value-row"><span class="key-value-label">File Size</span><span class="key-value-value mono">${lastGen?.fileSizeBytes ? escapeHtml(formatBytes(lastGen.fileSizeBytes)) : (history[0] ? escapeHtml(formatBytes(history[0].fileSizeBytes)) : '—')}</span></div>
            <div class="key-value-row"><span class="key-value-label">Created Date</span><span class="key-value-value">${lastGen?.createdAt ? `${escapeHtml(formatDate(lastGen.createdAt, dateFmt))} ${escapeHtml(formatTime(lastGen.createdAt, timeFmt))}` : (prefs.lastBackupAt ? `${escapeHtml(formatDate(prefs.lastBackupAt, dateFmt))} ${escapeHtml(formatTime(prefs.lastBackupAt, timeFmt))}` : 'Never')}</span></div>
            <div class="key-value-row"><span class="key-value-label">Total Records Included</span><span class="key-value-value tabular-nums"><strong>${lastGen ? lastGen.recordCount : overview.totalDomainRecords}</strong></span></div>
          </div>
          <div class="flex items-center gap-2" style="flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-sm" id="bk-create-btn">${icon('save', { size: 14 })} Create Full Backup</button>
            <button type="button" class="btn btn-secondary btn-sm" id="bk-download-latest-btn" ${history.some((h) => h.canDownloadAgain) ? '' : 'disabled'}>${icon('download', { size: 14 })} Download JSON Backup</button>
          </div>
          <div id="bk-manual-progress" class="bk-progress-wrap hidden">
            <span class="bk-spinner"></span>
            <span id="bk-manual-progress-text">Collecting database stores…</span>
          </div>
        </div>
      </section>

      <section class="card" aria-label="Automatic Backup">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('clock', { size: 16 })} Automatic Backup</h2>
            <p class="card-subtitle">Schedule reminder checks and optional local folder sync.</p>
          </div>
          <span class="badge ${autoStatus.isDue ? 'badge-warning' : prefs.autoBackupEnabled ? 'badge-success' : 'badge-neutral'}">
            ${autoStatus.isDue ? 'Due Now' : prefs.autoBackupEnabled ? 'Scheduled' : 'Disabled'}
          </span>
        </div>
        <div class="card-body">
          <form id="bk-auto-form">
            <div class="toggle-row">
              <div><label for="bk-auto-enable">Enable Automatic Backup Reminders</label><p>Checks schedule on startup and raises one deduplicated in-app alert.</p></div>
              <input id="bk-auto-enable" type="checkbox" ${prefs.autoBackupEnabled ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="form-grid mt-2">
              <div class="form-field">
                <label class="form-label" for="bk-auto-freq">Backup Frequency</label>
                <select id="bk-auto-freq" class="form-control">
                  <option value="daily" ${prefs.backupFrequency === 'daily' ? 'selected' : ''}>Daily</option>
                  <option value="weekly" ${prefs.backupFrequency === 'weekly' ? 'selected' : ''}>Weekly</option>
                  <option value="monthly" ${prefs.backupFrequency === 'monthly' ? 'selected' : ''}>Monthly</option>
                </select>
              </div>
              <div class="form-field">
                <label class="form-label">Next Backup Due</label>
                <div class="form-control" style="display:flex;align-items:center;background:var(--bg-surface-subtle);font-size:0.8rem;">
                  ${autoStatus.nextDueAt ? escapeHtml(formatDate(autoStatus.nextDueAt, dateFmt)) : (prefs.autoBackupEnabled ? 'Due on first backup' : 'Disabled')}
                </div>
              </div>
            </div>
            <div class="flex items-center justify-between gap-2 mt-3" style="flex-wrap:wrap;">
              <button type="submit" class="btn btn-primary btn-sm">Save Schedule</button>
              <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                ${folderApiSupported ? `
                  <button type="button" class="btn btn-secondary btn-sm" id="bk-pick-folder-btn">${icon('folder', { size: 13 })} ${prefs.backupFolderName ? `Folder: ${escapeHtml(prefs.backupFolderName)}` : 'Select Backup Folder'}</button>
                  ${prefs.backupFolderName ? `<button type="button" class="btn btn-ghost btn-sm" id="bk-clear-folder-btn" style="color:var(--danger);">Clear</button>` : ''}
                ` : ''}
              </div>
            </div>
            <p class="text-muted mt-2" style="font-size:0.72rem;line-height:1.4;">
              Browser note: web apps cannot silently write files while closed. Automatic mode reminds you on startup${folderApiSupported ? ' and can optionally save to your authorized folder (falls back to manual download if permission is revoked).' : ' for quick manual download (File System Access API is unsupported in this browser).'}
            </p>
          </form>
        </div>
      </section>
    </div>

    <!-- SECTION E: RESTORE DATABASE -->
    <section class="card mb-4" aria-label="Restore Database">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('upload', { size: 16 })} Restore Database</h2>
          <p class="card-subtitle">Accepts v4.0, v3.0, v2.0, and legacy v1.0 PREPRESS DESK JSON backups. Always validates structure, unique keys &amp; references first.</p>
        </div>
        <span class="badge badge-info">Atomic Transaction</span>
      </div>
      <div class="card-body">
        <div class="bk-dropzone">
          <div>
            <div style="font-weight:700;font-size:0.9rem;">Select a JSON Backup File</div>
            <div class="text-muted" style="font-size:0.78rem;margin-top:3px;">Choose Full Replace (creates emergency backup first), Merge (Keep/Overwrite/Skip), or Selective Restore (with dependency checks).</div>
          </div>
          <label class="btn btn-primary btn-sm" style="cursor:pointer;">
            ${icon('upload', { size: 14 })} Select Backup File
            <input id="backup-import-input" type="file" accept="application/json,.json" class="hidden">
          </label>
        </div>
      </div>
    </section>

    <!-- SECTION F: DATA EXPORT CENTER -->
    <section class="card mb-4" aria-label="Data Export">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('file-spreadsheet', { size: 16 })} Data Export Center (Excel &amp; PDF)</h2>
          <p class="card-subtitle">100% offline .xlsx workbooks &amp; A4 .pdf reports with Bangla/Unicode support and Excel formula-injection protection.</p>
        </div>
        <span class="badge badge-success">Offline Ready</span>
      </div>
      <div class="card-body">
        <div class="bk-export-grid">
          <div class="bk-export-tile">
            <div class="bk-export-tile-head">
              <span class="bk-export-icon bk-export-icon--green">${icon('file-spreadsheet', { size: 17 })}</span>
              <div>
                <div class="bk-export-title">Export All Jobs</div>
                <div class="bk-export-desc">Clean single-sheet Excel workbook respecting archived/cancelled export preferences.</div>
              </div>
            </div>
            <div><button type="button" class="btn btn-secondary btn-sm" id="exp-all-jobs-btn">${icon('download', { size: 13 })} Export All Jobs (.xlsx)</button></div>
          </div>

          <div class="bk-export-tile">
            <div class="bk-export-tile-head">
              <span class="bk-export-icon">${icon('layers', { size: 17 })}</span>
              <div>
                <div class="bk-export-title">Complete Production Data</div>
                <div class="bk-export-desc">Up to 13 worksheets: Summary, Jobs, History, Workflows, Steps, Time Sessions, Logs, Schedules, Deadlines, Notifications &amp; Settings.</div>
              </div>
            </div>
            <div><button type="button" class="btn btn-primary btn-sm" id="exp-complete-btn">${icon('download', { size: 13 })} Export Complete Workbook (.xlsx)</button></div>
          </div>

          <div class="bk-export-tile">
            <div class="bk-export-tile-head">
              <span class="bk-export-icon bk-export-icon--orange">${icon('bar-chart-3', { size: 17 })}</span>
              <div>
                <div class="bk-export-title">Export Selected Report</div>
                <div class="bk-export-desc">Generate All-Time or 30-day Excel or formatted A4 PDF production report.</div>
              </div>
            </div>
            <div class="flex items-center gap-2" style="flex-wrap:wrap;">
              <select id="exp-rep-select" class="filter-select" style="flex:1;min-width:155px;height:32px;">
                <option value="production">Job Production Report</option>
                <option value="completion">Job Completion Report</option>
                <option value="workflows">Workflow Performance</option>
                <option value="time">Time Tracking Report</option>
                <option value="daily-activity">Daily Activity (Today)</option>
                <option value="deadlines">Deadline Performance</option>
                <option value="workload">Workload Analysis</option>
                <option value="trends">Production Trends</option>
              </select>
              <button type="button" class="btn btn-secondary btn-sm" id="exp-rep-xlsx-btn">Excel</button>
              <button type="button" class="btn btn-secondary btn-sm" id="exp-rep-pdf-btn">PDF</button>
            </div>
          </div>

          <div class="bk-export-tile">
            <div class="bk-export-tile-head">
              <span class="bk-export-icon bk-export-icon--slate">${icon('file-text', { size: 17 })}</span>
              <div>
                <div class="bk-export-title">Export Individual Job</div>
                <div class="bk-export-desc">5-sheet Excel dossier or print-ready A4 PDF report for a single job.</div>
              </div>
            </div>
            <div class="flex items-center gap-2" style="flex-wrap:wrap;">
              <select id="exp-job-select" class="filter-select" style="flex:1;min-width:155px;height:32px;">
                ${jobChoices.length === 0 ? '<option value="">No jobs available</option>' : jobChoices.map((j) => `<option value="${escapeHtml(j.id)}">${escapeHtml(j.jobId)} — ${escapeHtml(j.title)}</option>`).join('')}
              </select>
              <button type="button" class="btn btn-secondary btn-sm" id="exp-job-xlsx-btn" ${jobChoices.length === 0 ? 'disabled' : ''}>Excel</button>
              <button type="button" class="btn btn-secondary btn-sm" id="exp-job-pdf-btn" ${jobChoices.length === 0 ? 'disabled' : ''}>PDF</button>
            </div>
          </div>
        </div>
        <div id="bk-export-progress" class="bk-progress-wrap hidden">
          <span class="bk-spinner"></span>
          <span id="bk-export-progress-text">Preparing export…</span>
        </div>
      </div>
    </section>

    <!-- SECTION D: BACKUP HISTORY -->
    <section class="card mb-4" aria-label="Backup History">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('history', { size: 16 })} Backup History (${history.length})</h2>
          <p class="card-subtitle">Deleting metadata removes only the log row here — previously downloaded files on your computer stay untouched.</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="bk-hist-new-btn">${icon('plus', { size: 13 })} Create New Backup</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Backup Name</th>
              <th>Type</th>
              <th>Created</th>
              <th>File Size</th>
              <th>Records</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${historyRowsHtml}</tbody>
        </table>
      </div>
    </section>

    <!-- LIVE OBJECT STORE INSPECTOR -->
    <section class="card">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('hard-drive', { size: 16 })} Live Object Store Inspector</h2>
          <p class="card-subtitle">Real-time record counts and configured indexes directly from IndexedDB (${overview.totalRecords} total records across ${overview.stores.length} stores).</p>
        </div>
        <span class="badge badge-success">Connected</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Object Store</th><th>Records</th><th>Configured Indexes</th></tr></thead>
          <tbody>${storeRowsHtml}</tbody>
        </table>
      </div>
    </section>
  `;

  /* ==================== EVENT WIRING ==================== */

  const runCreateBackup = async (backupType = 'full') => {
    const progWrap = container.querySelector('#bk-manual-progress');
    const progText = container.querySelector('#bk-manual-progress-text');
    progWrap?.classList.remove('hidden');
    try {
      const res = await createBackup({
        backupType,
        triggerDownload: true,
        preferFolder: Boolean(prefs.backupFolderName),
        onProgress: ({ step, total, storeName }) => {
          if (progText) progText.textContent = `Reading store ${step}/${total}: ${storeName}…`;
        }
      });
      lastGeneratedBackup = {
        historyId: res.historyRecord.id,
        fileName: res.fileName,
        createdAt: res.historyRecord.createdAt,
        fileSizeBytes: res.fileSizeBytes,
        recordCount: res.historyRecord.recordCount,
        status: 'success'
      };
      const where = res.folderResult?.written
        ? `saved to folder "${res.folderResult.folderName}"`
        : 'downloaded';
      showToast({
        title: 'Backup Created',
        message: `${res.fileName} (${res.historyRecord.recordCount} records, ${formatBytes(res.fileSizeBytes)}) ${where}.`,
        type: 'success'
      });
      await renderBackupPage(container);
    } catch (err) {
      lastGeneratedBackup = { status: 'failed', error: err?.message || 'Backup failed.' };
      progWrap?.classList.add('hidden');
      showToast({ title: 'Backup Failed', message: err?.message || 'Unable to generate backup.', type: 'error' });
    }
  };

  container.querySelector('#backup-refresh-btn')?.addEventListener('click', async () => {
    await renderBackupPage(container);
    showToast({ message: 'Database diagnostics refreshed.', type: 'success', durationMs: 2000 });
  });

  // Excel Master Database Mirror actions
  container.querySelector('#xl-connect-btn')?.addEventListener('click', async () => {
    try {
      const res = await connectExcelDatabaseFolder();
      if (res?.ok) {
        showToast({ title: 'Excel Mirror Connected', message: `Synced ${EXCEL_DB_FILENAME} to "${res.folderName}".`, type: 'success' });
      } else {
        showToast({ message: res?.message || 'Folder connected; sync pending.', type: 'warning' });
      }
      await renderBackupPage(container);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      showToast({ message: err?.message || 'Could not connect Excel folder. Manual export remains available.', type: 'warning' });
    }
  });

  const handleExcelSyncNow = async () => {
    try {
      const res = await flushExcelSyncQueue({ forceDownloadFallback: false });
      if (res?.ok) {
        showToast({ title: 'Excel Synced', message: `Updated ${EXCEL_DB_FILENAME} (${res.sheetCount || 13} sheets).`, type: 'success' });
      } else {
        showToast({ message: res?.reason || 'No sync folder authorized. Click "Export Excel Database" to download.', type: 'info' });
      }
      await renderBackupPage(container);
    } catch (err) {
      showToast({ title: 'Excel Sync Failed', message: err?.message || 'Sync failed; changes remain safely queued.', type: 'error' });
      await renderBackupPage(container);
    }
  };
  container.querySelector('#xl-sync-now-btn')?.addEventListener('click', handleExcelSyncNow);
  container.querySelector('#xl-retry-btn')?.addEventListener('click', handleExcelSyncNow);

  container.querySelector('#xl-export-master-btn')?.addEventListener('click', async () => {
    try {
      const res = await downloadMasterDatabaseExcel();
      showToast({ title: 'Excel Database Exported', message: `${res.filename} (${res.sheetCount} sheets, ${formatBytes(res.byteLength || 0)}).`, type: 'success' });
      await renderBackupPage(container);
    } catch (err) {
      showToast({ title: 'Export Failed', message: err?.message || 'Unable to export master Excel database.', type: 'error' });
    }
  });
  container.querySelector('#bk-top-create-btn')?.addEventListener('click', () => runCreateBackup('full'));
  container.querySelector('#bk-create-btn')?.addEventListener('click', () => runCreateBackup('full'));
  container.querySelector('#bk-hist-new-btn')?.addEventListener('click', () => runCreateBackup('full'));
  container.querySelector('#bk-due-now-btn')?.addEventListener('click', () => runCreateBackup('auto'));

  container.querySelector('#bk-download-latest-btn')?.addEventListener('click', async () => {
    const latest = history.find((h) => h.canDownloadAgain);
    if (!latest) return;
    try {
      await downloadBackupAgain(latest.id);
      showToast({ message: `Downloaded ${latest.fileName}.`, type: 'success' });
    } catch (err) {
      showToast({ message: err.message, type: 'error' });
    }
  });

  // Automatic backup schedule form
  container.querySelector('#bk-auto-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await updateBackupExportSettings({
        autoBackupEnabled: container.querySelector('#bk-auto-enable').checked,
        backupFrequency: container.querySelector('#bk-auto-freq').value
      });
      showToast({ message: 'Automatic backup schedule saved.', type: 'success' });
      await renderBackupPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Could not save schedule.', type: 'error' });
    }
  });

  container.querySelector('#bk-pick-folder-btn')?.addEventListener('click', async () => {
    try {
      const name = await selectBackupFolder();
      showToast({ message: `Backup folder authorized: "${name}".`, type: 'success' });
      await renderBackupPage(container);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      showToast({ message: err?.message || 'Folder selection unavailable; manual download remains active.', type: 'warning' });
    }
  });

  container.querySelector('#bk-clear-folder-btn')?.addEventListener('click', async () => {
    await clearBackupFolder();
    showToast({ message: 'Cleared backup folder link. Manual downloads remain active.', type: 'info' });
    await renderBackupPage(container);
  });

  // Backup history row actions
  container.querySelectorAll('[data-bk-dl]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const rec = await downloadBackupAgain(btn.dataset.bkDl);
        showToast({ message: `Downloaded ${rec.fileName}.`, type: 'success' });
      } catch (err) {
        showToast({ message: err.message, type: 'error' });
      }
    });
  });

  container.querySelectorAll('[data-bk-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rec = history.find((h) => h.id === btn.dataset.bkView);
      if (rec) openBackupDetailsModal(rec, dateFmt, timeFmt);
    });
  });

  container.querySelectorAll('[data-bk-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rec = history.find((h) => h.id === btn.dataset.bkDel);
      if (!rec) return;
      const ok = await confirmDialog({
        title: 'Delete Backup Metadata?',
        message: `Remove "${rec.fileName}" from Backup History? This does NOT delete any JSON file already downloaded to your computer.`,
        confirmLabel: 'Delete Metadata',
        variant: 'danger'
      });
      if (!ok) return;
      await deleteBackupHistoryEntry(rec.id);
      showToast({ message: 'Backup metadata deleted (local files untouched).', type: 'info' });
      await renderBackupPage(container);
    });
  });

  // Restore file selection
  const fileInput = container.querySelector('#backup-import-input');
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const validation = await validateBackupJsonText(text, file.size);
      if (!validation.valid) {
        openModal({
          title: 'Invalid or Incompatible Backup',
          size: 'sm',
          content: `
            <div class="callout callout--warning mb-3">
              <span class="callout-icon">${icon('alert-triangle', { size: 16 })}</span>
              <span>Restore aborted — no existing data was modified.</span>
            </div>
            <ul class="bk-warning-list">${validation.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>
          `,
          footerHtml: `<button type="button" class="btn btn-primary btn-sm" data-inv-ok>Close</button>`,
          onMount: (dialog) => dialog.querySelector('[data-inv-ok]')?.addEventListener('click', closeModal)
        });
        return;
      }
      openRestorePreviewModal(file, validation, container);
    } catch (err) {
      showToast({ message: err?.message || 'Unable to read backup file.', type: 'error' });
    }
  });

  // Data Export Center buttons
  const expProgWrap = container.querySelector('#bk-export-progress');
  const expProgText = container.querySelector('#bk-export-progress-text');
  const runExport = async (label, fn) => {
    expProgWrap?.classList.remove('hidden');
    if (expProgText) expProgText.textContent = label;
    try {
      const res = await fn((msg) => { if (expProgText) expProgText.textContent = msg; });
      showToast({
        title: 'Export Ready',
        message: `${res.filename} (${formatBytes(res.byteLength || 0)}).`,
        type: 'success'
      });
    } catch (err) {
      showToast({ message: err?.message || 'Export failed.', type: err?.code === 'NO_RECORDS_TO_EXPORT' ? 'warning' : 'error' });
    } finally {
      expProgWrap?.classList.add('hidden');
    }
  };

  container.querySelector('#exp-all-jobs-btn')?.addEventListener('click', () => {
    runExport('Exporting all jobs to Excel…', () => exportAllJobsExcel());
  });
  container.querySelector('#exp-complete-btn')?.addEventListener('click', () => {
    runExport('Building multi-sheet production workbook…', (cb) => exportCompleteProductionWorkbook({ onProgress: cb }));
  });
  container.querySelector('#exp-rep-xlsx-btn')?.addEventListener('click', () => {
    const tabKey = container.querySelector('#exp-rep-select').value;
    runExport('Exporting report to Excel…', () => exportReportExcel(tabKey, { rangePreset: 'all-time', includeArchived: prefs.includeArchivedInExports }));
  });
  container.querySelector('#exp-rep-pdf-btn')?.addEventListener('click', () => {
    const tabKey = container.querySelector('#exp-rep-select').value;
    runExport('Rendering A4 PDF report…', () => exportReportPdf(tabKey, { rangePreset: 'all-time', includeArchived: prefs.includeArchivedInExports }));
  });
  container.querySelector('#exp-job-xlsx-btn')?.addEventListener('click', () => {
    const jid = container.querySelector('#exp-job-select').value;
    if (jid) runExport('Exporting job workbook…', () => exportSingleJobExcel(jid));
  });
  container.querySelector('#exp-job-pdf-btn')?.addEventListener('click', () => {
    const jid = container.querySelector('#exp-job-select').value;
    if (jid) runExport('Rendering job A4 PDF report…', () => exportSingleJobPdf(jid));
  });
}
