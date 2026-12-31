/**
 * PREPRESS DESK — settings.js
 * Phase 2 extends Settings with live Job Type Management, Job Source Management,
 * and Job Defaults persisted to IndexedDB. Other sections remain read-only until their phases.
 */

import { icon } from '../components/icons.js';
import { openModal, closeModal, confirmDialog } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import { escapeHtml, getInitials } from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import { JOB_PRIORITIES } from '../core/validation.js';
import { state } from '../core/state.js';
import {
  getJobSettings,
  updateJobDefaults,
  addJobType,
  updateJobType,
  toggleJobTypeActive,
  addJobSource,
  updateJobSource,
  toggleJobSourceActive,
  getTimerSettings,
  updateTimerSettings,
  getNotificationSettings,
  updateNotificationSettings,
  getReportingSettings,
  updateReportingSettings,
  getBackupExportSettings,
  updateBackupExportSettings
} from '../services/settings-service.js';

function openRenameDialog({ title, label, currentName, onConfirm }) {
  openModal({
    title,
    size: 'sm',
    content: `
      <div class="form-field">
        <label class="form-label" for="rename-input">${escapeHtml(label)}</label>
        <input id="rename-input" type="text" class="form-control" value="${escapeHtml(currentName)}" autofocus>
        <p class="form-hint mt-2">Historical job records keep their original saved names.</p>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-rn-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-rn-save>Save</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-rn-cancel]')?.addEventListener('click', closeModal);
      const saveBtn = dialog.querySelector('[data-rn-save]');
      const input = dialog.querySelector('#rename-input');
      saveBtn?.addEventListener('click', async () => {
        try {
          await onConfirm(input.value.trim());
          closeModal();
        } catch (err) {
          showToast({ message: err.message || 'Rename failed.', type: 'error' });
        }
      });
    }
  });
}

export async function renderSettingsPage(container) {
  const [settingsRecords, designers, jobSettingsRes, timer, notifSettings, repSettings, bkSettings] = await Promise.all([
    db.getAll(STORES.SETTINGS),
    db.getAll(STORES.DESIGNERS),
    getJobSettings(),
    getTimerSettings(),
    getNotificationSettings(),
    getReportingSettings(),
    getBackupExportSettings()
  ]);

  const byKey = Object.fromEntries(settingsRecords.map((r) => [r.key, r.value]));
  const general = byKey.general || {};
  const jobs = jobSettingsRes.value;
  const workflows = byKey.workflows || {};
  const database = byKey.database || {};
  const designer = state.get('activeDesigner') || designers[0] || {};

  const jobTypesListHtml = jobs.jobTypes.map((jt) => `
    <div class="config-item-row ${jt.isActive ? '' : 'is-disabled'}">
      <div class="config-item-name">
        <span>${escapeHtml(jt.name)}</span>
        ${jt.isDefault ? '<span class="badge badge-neutral" style="font-size:0.64rem;">Default</span>' : '<span class="badge badge-primary" style="font-size:0.64rem;">Custom</span>'}
        ${!jt.isActive ? '<span class="badge badge-warning" style="font-size:0.64rem;">Disabled</span>' : ''}
      </div>
      <div class="flex items-center gap-1">
        ${jt.name !== 'Other' ? `
          <button type="button" class="action-icon-btn" data-edit-type="${escapeHtml(jt.id)}" title="Edit job type" aria-label="Edit job type">${icon('edit', { size: 14 })}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-toggle-type="${escapeHtml(jt.id)}" data-next-active="${jt.isActive ? '0' : '1'}" style="height:28px;font-size:0.72rem;">
            ${jt.isActive ? 'Disable' : 'Restore'}
          </button>
        ` : '<span class="text-muted" style="font-size:0.72rem;">Fallback</span>'}
      </div>
    </div>
  `).join('');

  const jobSourcesListHtml = jobs.jobSources.map((src) => `
    <div class="config-item-row ${src.isActive ? '' : 'is-disabled'}">
      <div class="config-item-name">
        <span>${escapeHtml(src.name)}</span>
        ${src.isDefault ? '<span class="badge badge-neutral" style="font-size:0.64rem;">Default</span>' : '<span class="badge badge-primary" style="font-size:0.64rem;">Custom</span>'}
        ${!src.isActive ? '<span class="badge badge-warning" style="font-size:0.64rem;">Disabled</span>' : ''}
      </div>
      <div class="flex items-center gap-1">
        ${src.name !== 'Other' ? `
          <button type="button" class="action-icon-btn" data-edit-source="${escapeHtml(src.id)}" title="Edit job source" aria-label="Edit job source">${icon('edit', { size: 14 })}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-toggle-source="${escapeHtml(src.id)}" data-next-active="${src.isActive ? '0' : '1'}" style="height:28px;font-size:0.72rem;">
            ${src.isActive ? 'Disable' : 'Restore'}
          </button>
        ` : '<span class="text-muted" style="font-size:0.72rem;">Fallback</span>'}
      </div>
    </div>
  `).join('');

  const activeSourceOptions = jobs.jobSources
    .filter((s) => s.isActive)
    .map((s) => `<option value="${escapeHtml(s.name)}" ${s.name === jobs.defaultJobSource ? 'selected' : ''}>${escapeHtml(s.name)}</option>`)
    .join('');

  const priorityOptions = JOB_PRIORITIES
    .map((p) => `<option value="${escapeHtml(p)}" ${p === jobs.defaultPriority ? 'selected' : ''}>${escapeHtml(p)}</option>`)
    .join('');

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Settings</h1>
        <p class="page-subtitle">Manage Job Types, Job Sources, defaults, and review system configuration in IndexedDB.</p>
      </div>
      <div class="page-actions">
        <span class="badge badge-success">Job Settings Live (Phase 2)</span>
      </div>
    </div>

    <!-- Designer Profile (Header Name, Designation & Avatar) -->
    <section class="card mb-4" aria-label="Designer Profile">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('user', { size: 16 })} Designer Profile</h2>
          <p class="card-subtitle">Customize your name, designation, and profile picture shown in the top-right header. Stored safely in IndexedDB and included in JSON backups.</p>
        </div>
        <span class="badge badge-success">Live</span>
      </div>
      <div class="card-body">
        <form id="designer-profile-form" class="profile-editor-layout">
          <div class="profile-editor-avatar-col">
            <div id="dp-avatar-preview" class="profile-editor-avatar">
              ${designer.avatarDataUrl && String(designer.avatarDataUrl).startsWith('data:image/')
                ? `<img src="${escapeHtml(designer.avatarDataUrl)}" alt="${escapeHtml(designer.name || 'Designer')}">`
                : `<span>${escapeHtml(getInitials(designer.name || 'Prepress Designer'))}</span>`}
            </div>
            <div class="flex items-center gap-2" style="flex-wrap:wrap;justify-content:center;">
              <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
                ${icon('upload', { size: 13 })} Upload Photo
                <input id="dp-avatar-input" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" class="hidden">
              </label>
              <button type="button" class="btn btn-ghost btn-sm ${designer.avatarDataUrl ? '' : 'hidden'}" id="dp-avatar-remove" style="color:var(--danger);">Remove</button>
            </div>
            <span class="text-muted" style="font-size:0.69rem;text-align:center;">JPG, PNG or WEBP · auto-fitted square</span>
          </div>
          <div class="profile-editor-fields">
            <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(210px,1fr));">
              <div class="form-field">
                <label class="form-label" for="dp-name">Full Name <span class="required-mark">*</span></label>
                <input id="dp-name" type="text" class="form-control" maxlength="80" required placeholder="e.g., Ziad Ahmed" value="${escapeHtml(designer.name || '')}">
              </div>
              <div class="form-field">
                <label class="form-label" for="dp-role">Designation / Role</label>
                <input id="dp-role" type="text" class="form-control" maxlength="80" placeholder="e.g., Senior Prepress Designer" value="${escapeHtml(designer.role || '')}">
              </div>
            </div>
            <div class="flex items-center gap-2 mt-3">
              <button type="submit" class="btn btn-primary btn-sm" style="height:36px;">${icon('save', { size: 14 })} Save Profile</button>
            </div>
          </div>
        </form>
      </div>
    </section>

    <!-- Interactive Job Settings (Phase 2) -->
    <section class="card mb-4" aria-label="Job Defaults">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('briefcase', { size: 16 })} Job Defaults &amp; ID Prefix</h2>
          <p class="card-subtitle">Controls default values for newly registered jobs. Existing Job IDs are never altered.</p>
        </div>
      </div>
      <div class="card-body">
        <form id="job-defaults-form" class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(190px,1fr));align-items:end;">
          <div class="form-field">
            <label class="form-label" for="set-prefix">Job ID Prefix</label>
            <input id="set-prefix" type="text" class="form-control mono" maxlength="6" value="${escapeHtml(jobs.jobIdPrefix)}">
          </div>
          <div class="form-field">
            <label class="form-label" for="set-priority">Default Priority</label>
            <select id="set-priority" class="form-control">${priorityOptions}</select>
          </div>
          <div class="form-field">
            <label class="form-label" for="set-source">Default Job Source</label>
            <select id="set-source" class="form-control">${activeSourceOptions}</select>
          </div>
          <div class="form-field">
            <button type="submit" class="btn btn-primary btn-sm" style="height:38px;">Save Defaults</button>
          </div>
          <div class="form-field" style="grid-column:1 / -1;">
            <label class="flex items-center gap-2" style="cursor:pointer;font-size:0.82rem;margin-top:4px;">
              <input id="set-require-bag" type="checkbox" ${jobs.statusPreferences?.requireJobBagNo ? 'checked' : ''} style="width:16px;height:16px;accent-color:var(--primary);">
              <span><strong>Require Job Bag No. on New Job Registration</strong> <span class="text-muted">(leave unchecked to keep Job Bag No. optional)</span></span>
            </label>
          </div>
        </form>
      </div>
    </section>

    <div class="info-grid mb-4" style="grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));">
      <!-- Job Type Manager -->
      <section class="card" aria-label="Job Type Management">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('layers', { size: 16 })} Job Types</h2>
            <p class="card-subtitle">Add, rename, disable, or restore job types safely without losing historical labels.</p>
          </div>
        </div>
        <div class="card-body">
          <div class="config-item-list">${jobTypesListHtml}</div>
          <form id="add-job-type-form" class="config-add-bar">
            <input id="new-job-type-input" type="text" class="form-control" placeholder="Add custom job type…" style="min-height:36px;">
            <button type="submit" class="btn btn-primary btn-sm" style="height:36px;">${icon('plus', { size: 14 })} Add</button>
          </form>
        </div>
      </section>

      <!-- Job Source Manager -->
      <section class="card" aria-label="Job Source Management">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('inbox', { size: 16 })} Job Sources</h2>
            <p class="card-subtitle">Manage incoming job source channels shown in registration dropdowns.</p>
          </div>
        </div>
        <div class="card-body">
          <div class="config-item-list">${jobSourcesListHtml}</div>
          <form id="add-job-source-form" class="config-add-bar">
            <input id="new-job-source-input" type="text" class="form-control" placeholder="Add custom job source…" style="min-height:36px;">
            <button type="submit" class="btn btn-primary btn-sm" style="height:36px;">${icon('plus', { size: 14 })} Add</button>
          </form>
        </div>
      </section>
    </div>

    <!-- Remaining Read-Only Config Sections (Phases 3–7) -->
    <div class="info-grid" style="grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));">
      <section class="card">
        <div class="card-header">
          <h2 class="card-title">${icon('settings', { size: 16 })} General &amp; Theme Mode</h2>
          <span class="badge badge-success">Live</span>
        </div>
        <div class="card-body">
          <div class="mb-3" style="padding-bottom:12px;border-bottom:1px solid var(--border-color);">
            <div class="form-label mb-2">Appearance (Theme Mode)</div>
            <div class="segmented" role="group" aria-label="Theme Mode">
              <button type="button" class="segmented-btn ${(general.theme || 'light') !== 'dark' ? 'active' : ''}" data-theme-pick="light">☀ Light Mode</button>
              <button type="button" class="segmented-btn ${(general.theme || 'light') === 'dark' ? 'active' : ''}" data-theme-pick="dark">🌙 Dark Mode</button>
            </div>
          </div>
          <div class="key-value-list">
            <div class="key-value-row"><span class="key-value-label">Application Name</span><span class="key-value-value">${escapeHtml(general.appName || 'PREPRESS DESK')}</span></div>
            <div class="key-value-row"><span class="key-value-label">Date Format</span><span class="key-value-value">${escapeHtml(general.dateFormat || 'DD MMM YYYY')}</span></div>
            <div class="key-value-row"><span class="key-value-label">Time Format</span><span class="key-value-value">${escapeHtml(general.timeFormat || '12h')}</span></div>
            <div class="key-value-row"><span class="key-value-label">Active Theme</span><span class="key-value-value">${(general.theme || 'light') === 'dark' ? 'Dark Mode' : 'Light Mode'}</span></div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <h2 class="card-title">${icon('git-branch', { size: 16 })} Workflow Settings</h2>
          <span class="badge badge-neutral">Phase 3</span>
        </div>
        <div class="card-body">
          <div class="key-value-list">
            <div class="key-value-row"><span class="key-value-label">Auto-Attach Template</span><span class="key-value-value">${workflows.autoAttachTemplateOnCreate ? 'Enabled' : 'Disabled'}</span></div>
            <div class="key-value-row"><span class="key-value-label">Enforce Mandatory Steps</span><span class="key-value-value">${workflows.enforceMandatoryBeforeComplete ? 'Yes (confirm override)' : 'No'}</span></div>
            <div class="key-value-row"><span class="key-value-label">Block Pending Approval Close</span><span class="key-value-value">${workflows.preventPendingApprovalCompletion ? 'Yes' : 'No'}</span></div>
          </div>
        </div>
      </section>

      <section class="card" aria-label="Time Tracking Settings">
        <div class="card-header">
          <h2 class="card-title">${icon('timer', { size: 16 })} Time Tracking Settings</h2>
          <span class="badge badge-success">Live (Phase 4)</span>
        </div>
        <div class="card-body">
          <form id="timer-settings-form">
            <div class="toggle-row">
              <div>
                <label for="ts-auto-enable">Enable Automatic Timers</label>
                <p>Disabling never deletes historical time records. Manual completion &amp; logging continue.</p>
              </div>
              <input id="ts-auto-enable" type="checkbox" ${timer.enableAutomaticTimers !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div>
                <label for="ts-confirm-switch">Confirm Before Switching Timers</label>
                <p>Prompt before pausing or completing an active session when starting another.</p>
              </div>
              <input id="ts-confirm-switch" type="checkbox" ${timer.confirmBeforeSwitch !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="form-field mt-3">
              <label class="form-label" for="ts-display-format">Timer Display Format</label>
              <select id="ts-display-format" class="form-control">
                <option value="HH:MM:SS" ${timer.displayFormat === 'HH:MM' ? '' : 'selected'}>HH:MM:SS (Seconds shown)</option>
                <option value="HH:MM" ${timer.displayFormat === 'HH:MM' ? 'selected' : ''}>HH:MM (Hours &amp; Minutes)</option>
              </select>
            </div>
            <div class="mt-3">
              <button type="submit" class="btn btn-primary btn-sm">Save Time Tracking Settings</button>
            </div>
          </form>
        </div>
      </section>

      <section class="card" aria-label="Notification Settings">
        <div class="card-header">
          <h2 class="card-title">${icon('bell-ring', { size: 16 })} Notification Settings</h2>
          <span class="badge badge-success">Live (Phase 5)</span>
        </div>
        <div class="card-body">
          <form id="notif-settings-form">
            <div class="toggle-row">
              <div><label for="ns-inapp">Enable In-App Notifications</label><p>Master switch for deadline &amp; schedule alerts.</p></div>
              <input id="ns-inapp" type="checkbox" ${notifSettings.enableInApp ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="ns-dl">Deadline Reminders</label><p>Approaching deadline &amp; due-today alerts.</p></div>
              <input id="ns-dl" type="checkbox" ${notifSettings.enableDeadlineReminders ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="ns-sch">Schedule Reminders</label><p>Approaching &amp; missed scheduled start alerts.</p></div>
              <input id="ns-sch" type="checkbox" ${notifSettings.enableScheduleReminders ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="ns-overdue">Show Overdue Notifications</label><p>Alert once per missed deadline until completed or rescheduled.</p></div>
              <input id="ns-overdue" type="checkbox" ${notifSettings.showOverdueNotifications ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="ns-autoread">Auto-Mark Read on Open</label><p>Mark notification read automatically when opening its job from header.</p></div>
              <input id="ns-autoread" type="checkbox" ${notifSettings.autoMarkReadOnOpen ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="ns-atdl">Remind At Deadline</label><p>Trigger alert when deadline time is reached.</p></div>
              <input id="ns-atdl" type="checkbox" ${notifSettings.remindAtDeadline ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="form-field mt-3">
              <label class="form-label" for="ns-lead">Reminder Lead Hours (comma-separated)</label>
              <input id="ns-lead" type="text" class="form-control mono" value="${escapeHtml(notifSettings.reminderLeadHours.join(', '))}" placeholder="24, 12, 2">
            </div>
            <div class="flex items-center justify-between gap-2 mt-3" style="flex-wrap:wrap;">
              <button type="submit" class="btn btn-primary btn-sm">Save Notification Settings</button>
              <button type="button" class="btn btn-secondary btn-sm" id="ns-desktop-btn">
                ${icon('bell', { size: 13 })} ${notifSettings.enableDesktopNotifications ? 'Desktop Alerts On' : 'Enable Desktop Alerts'}
              </button>
            </div>
          </form>
        </div>
      </section>

      <section class="card" aria-label="Reporting Preferences">
        <div class="card-header">
          <h2 class="card-title">${icon('bar-chart-3', { size: 16 })} Reporting Preferences</h2>
          <span class="badge badge-success">Live (Phase 6)</span>
        </div>
        <div class="card-body">
          <form id="reporting-settings-form">
            <div class="form-field mb-3">
              <label class="form-label" for="rs-range">Default Report Date Range</label>
              <select id="rs-range" class="form-control">
                <option value="today" ${repSettings.defaultDateRange === 'today' ? 'selected' : ''}>Today</option>
                <option value="7d" ${repSettings.defaultDateRange === '7d' ? 'selected' : ''}>Last 7 Days</option>
                <option value="30d" ${repSettings.defaultDateRange === '30d' ? 'selected' : ''}>Last 30 Days</option>
                <option value="this-month" ${repSettings.defaultDateRange === 'this-month' ? 'selected' : ''}>This Month</option>
                <option value="this-year" ${repSettings.defaultDateRange === 'this-year' ? 'selected' : ''}>This Year</option>
                <option value="all-time" ${repSettings.defaultDateRange === 'all-time' ? 'selected' : ''}>All Time</option>
              </select>
            </div>
            <div class="form-field mb-3">
              <label class="form-label" for="rs-pagesize">Default Table Page Size</label>
              <select id="rs-pagesize" class="form-control">
                ${[10, 25, 50, 100].map((n) => `<option value="${n}" ${Number(repSettings.defaultPageSize) === n ? 'selected' : ''}>${n} rows</option>`).join('')}
              </select>
            </div>
            <div class="form-field mb-3">
              <label class="form-label" for="rs-period">Default Chart Period</label>
              <select id="rs-period" class="form-control">
                <option value="daily" ${repSettings.defaultChartPeriod === 'daily' ? 'selected' : ''}>Daily</option>
                <option value="weekly" ${repSettings.defaultChartPeriod === 'weekly' ? 'selected' : ''}>Weekly</option>
                <option value="monthly" ${repSettings.defaultChartPeriod === 'monthly' ? 'selected' : ''}>Monthly</option>
              </select>
            </div>
            <button type="submit" class="btn btn-primary btn-sm">Save Reporting Preferences</button>
          </form>
        </div>
      </section>

      <section class="card" aria-label="Backup & Export Preferences">
        <div class="card-header">
          <h2 class="card-title">${icon('database', { size: 16 })} Backup &amp; Export Preferences</h2>
          <span class="badge badge-success">Live (Phase 7)</span>
        </div>
        <div class="card-body">
          <form id="backup-export-settings-form">
            <div class="toggle-row">
              <div><label for="bs-auto-enable">Automatic Backup Reminders</label><p>Checks backup schedule on startup and alerts once when due.</p></div>
              <input id="bs-auto-enable" type="checkbox" ${bkSettings.autoBackupEnabled ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="bs-safety-restore">Auto Emergency Backup Before Replace</label><p>Always downloads a safety JSON snapshot before Full Replace Restore.</p></div>
              <input id="bs-safety-restore" type="checkbox" ${bkSettings.autoSafetyBackupBeforeRestore ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="bs-inc-arch">Include Archived Jobs in Exports</label><p>Applies to All Jobs and Complete Workbook exports.</p></div>
              <input id="bs-inc-arch" type="checkbox" ${bkSettings.includeArchivedInExports ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="bs-inc-canc">Include Cancelled Jobs in Exports</label><p>Include or exclude cancelled jobs from spreadsheet exports.</p></div>
              <input id="bs-inc-canc" type="checkbox" ${bkSettings.includeCancelledInExports ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="toggle-row">
              <div><label for="bs-inc-logs">Include Activity Logs in Full Export</label><p>Adds Job History, Workflow History &amp; Activity Logs sheets to complete workbook.</p></div>
              <input id="bs-inc-logs" type="checkbox" ${bkSettings.includeActivityLogsInFullExport ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--primary);">
            </div>
            <div class="form-grid mt-3">
              <div class="form-field">
                <label class="form-label" for="bs-freq">Backup Frequency</label>
                <select id="bs-freq" class="form-control">
                  <option value="daily" ${bkSettings.backupFrequency === 'daily' ? 'selected' : ''}>Daily</option>
                  <option value="weekly" ${bkSettings.backupFrequency === 'weekly' ? 'selected' : ''}>Weekly</option>
                  <option value="monthly" ${bkSettings.backupFrequency === 'monthly' ? 'selected' : ''}>Monthly</option>
                </select>
              </div>
              <div class="form-field">
                <label class="form-label" for="bs-format">Default Export Format</label>
                <select id="bs-format" class="form-control">
                  <option value="xlsx" ${bkSettings.defaultExportFormat === 'xlsx' ? 'selected' : ''}>Excel (.xlsx)</option>
                  <option value="pdf" ${bkSettings.defaultExportFormat === 'pdf' ? 'selected' : ''}>PDF (.pdf)</option>
                  <option value="csv" ${bkSettings.defaultExportFormat === 'csv' ? 'selected' : ''}>CSV (.csv)</option>
                </select>
              </div>
              <div class="form-field form-field--full">
                <label class="form-label" for="bs-orient">Default Report Orientation (PDF)</label>
                <select id="bs-orient" class="form-control">
                  <option value="portrait" ${bkSettings.defaultReportOrientation === 'portrait' ? 'selected' : ''}>A4 Portrait</option>
                  <option value="landscape" ${bkSettings.defaultReportOrientation === 'landscape' ? 'selected' : ''}>A4 Landscape</option>
                </select>
              </div>
            </div>
            <div class="flex items-center justify-between gap-2 mt-3" style="flex-wrap:wrap;">
              <button type="submit" class="btn btn-primary btn-sm">Save Backup &amp; Export Settings</button>
              <span class="text-muted" style="font-size:0.72rem;">Designer: ${escapeHtml(designer.name || '—')} (${escapeHtml(designer.code || '—')})</span>
            </div>
          </form>
        </div>
      </section>
    </div>
  `;

  container.querySelector('#backup-export-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await updateBackupExportSettings({
        autoBackupEnabled: container.querySelector('#bs-auto-enable').checked,
        autoSafetyBackupBeforeRestore: container.querySelector('#bs-safety-restore').checked,
        includeArchivedInExports: container.querySelector('#bs-inc-arch').checked,
        includeCancelledInExports: container.querySelector('#bs-inc-canc').checked,
        includeActivityLogsInFullExport: container.querySelector('#bs-inc-logs').checked,
        backupFrequency: container.querySelector('#bs-freq').value,
        defaultExportFormat: container.querySelector('#bs-format').value,
        defaultReportOrientation: container.querySelector('#bs-orient').value
      });
      showToast({ message: 'Backup & Export preferences saved to IndexedDB.', type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Unable to save backup preferences.', type: 'error' });
    }
  });

  container.querySelector('#reporting-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await updateReportingSettings({
        defaultDateRange: container.querySelector('#rs-range').value,
        defaultPageSize: Number(container.querySelector('#rs-pagesize').value),
        defaultChartPeriod: container.querySelector('#rs-period').value
      });
      showToast({ message: 'Reporting preferences saved to IndexedDB.', type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Unable to save reporting preferences.', type: 'error' });
    }
  });

  container.querySelector('#notif-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const leadHours = container.querySelector('#ns-lead').value
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
        .sort((a, b) => b - a);
      await updateNotificationSettings({
        enableInApp: container.querySelector('#ns-inapp').checked,
        enableDeadlineReminders: container.querySelector('#ns-dl').checked,
        enableScheduleReminders: container.querySelector('#ns-sch').checked,
        showOverdueNotifications: container.querySelector('#ns-overdue').checked,
        autoMarkReadOnOpen: container.querySelector('#ns-autoread').checked,
        remindAtDeadline: container.querySelector('#ns-atdl').checked,
        reminderLeadHours: leadHours.length > 0 ? leadHours : [24, 12, 2]
      });
      showToast({ message: 'Notification settings saved to IndexedDB.', type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Unable to save notification settings.', type: 'error' });
    }
  });

  container.querySelector('#ns-desktop-btn')?.addEventListener('click', async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      showToast({ message: 'Desktop notifications are not supported in this browser.', type: 'warning' });
      return;
    }
    if (notifSettings.enableDesktopNotifications) {
      await updateNotificationSettings({ enableDesktopNotifications: false });
      showToast({ message: 'Desktop notifications disabled.', type: 'info' });
      await renderSettingsPage(container);
      return;
    }
    const perm = await window.Notification.requestPermission();
    if (perm === 'granted') {
      await updateNotificationSettings({ enableDesktopNotifications: true });
      showToast({ message: 'Desktop notifications enabled.', type: 'success' });
    } else {
      showToast({ message: `Desktop permission ${perm}. In-app notifications remain active.`, type: 'warning' });
    }
    await renderSettingsPage(container);
  });

  container.querySelector('#timer-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await updateTimerSettings({
        enableAutomaticTimers: container.querySelector('#ts-auto-enable').checked,
        confirmBeforeSwitch: container.querySelector('#ts-confirm-switch').checked,
        displayFormat: container.querySelector('#ts-display-format').value
      });
      showToast({ message: 'Time Tracking settings saved to IndexedDB.', type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Unable to save timer settings.', type: 'error' });
    }
  });

  // Wire Designer Profile editor (Name, Designation & Profile Picture)
  let pendingAvatarDataUrl = designer.avatarDataUrl || '';
  const avatarPreviewEl = container.querySelector('#dp-avatar-preview');
  const avatarInputEl = container.querySelector('#dp-avatar-input');
  const avatarRemoveBtn = container.querySelector('#dp-avatar-remove');

  const resizeAvatarToDataUrl = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(img.naturalWidth, img.naturalHeight);
        const sx = Math.max(0, (img.naturalWidth - minSide) / 2);
        const sy = Math.max(0, (img.naturalHeight - minSide) / 2);
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.88));
      };
      img.onerror = () => reject(new Error('Could not read the selected image.'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('Failed to load image file.'));
    reader.readAsDataURL(file);
  });

  avatarInputEl?.addEventListener('change', async () => {
    const file = avatarInputEl.files?.[0];
    avatarInputEl.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(String(file.type || '').toLowerCase())
      && !/\.(jpe?g|png|webp)$/i.test(file.name || '')) {
      showToast({ message: 'Please choose a JPG, JPEG, PNG, or WEBP image.', type: 'error' });
      return;
    }
    try {
      pendingAvatarDataUrl = await resizeAvatarToDataUrl(file);
      if (avatarPreviewEl) {
        avatarPreviewEl.innerHTML = `<img src="${escapeHtml(pendingAvatarDataUrl)}" alt="Preview">`;
      }
      avatarRemoveBtn?.classList.remove('hidden');
      showToast({ message: 'Photo ready — click "Save Profile" to apply.', type: 'info', durationMs: 2200 });
    } catch (err) {
      showToast({ message: err.message || 'Unable to process image.', type: 'error' });
    }
  });

  avatarRemoveBtn?.addEventListener('click', () => {
    pendingAvatarDataUrl = '';
    const typedName = container.querySelector('#dp-name')?.value?.trim() || designer.name || 'Prepress Designer';
    if (avatarPreviewEl) {
      avatarPreviewEl.innerHTML = `<span>${escapeHtml(getInitials(typedName))}</span>`;
    }
    avatarRemoveBtn.classList.add('hidden');
  });

  container.querySelector('#designer-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const cleanName = container.querySelector('#dp-name').value.trim();
    const cleanRole = container.querySelector('#dp-role').value.trim() || 'Prepress Designer';
    if (!cleanName) {
      showToast({ message: 'Please enter your full name.', type: 'error' });
      return;
    }
    try {
      const targetId = designer.id || DEFAULT_DESIGNER_ID;
      const existingRec = await db.get(STORES.DESIGNERS, targetId);
      const updatedDesigner = {
        ...(existingRec || {
          id: targetId,
          code: 'DES-001',
          isDefault: true,
          isActive: true,
          createdAt: new Date().toISOString()
        }),
        name: cleanName,
        role: cleanRole,
        avatarDataUrl: pendingAvatarDataUrl || '',
        updatedAt: new Date().toISOString()
      };
      await db.put(STORES.DESIGNERS, updatedDesigner);
      state.set({ activeDesigner: updatedDesigner });
      events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'designerProfile', value: updatedDesigner });
      showToast({ message: `Profile updated — ${cleanName} (${cleanRole}).`, type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Unable to save designer profile.', type: 'error' });
    }
  });

  // Wire Theme Mode (Light / Dark) toggle
  container.querySelectorAll('[data-theme-pick]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextTheme = btn.dataset.themePick === 'dark' ? 'dark' : 'light';
      try {
        document.documentElement.setAttribute('data-theme', nextTheme);
        const curRec = await db.get(STORES.SETTINGS, 'general');
        const nextVal = { ...(curRec?.value || {}), theme: nextTheme };
        const updatedRec = {
          key: 'general',
          label: curRec?.label || 'General Settings',
          value: nextVal,
          updatedAt: new Date().toISOString()
        };
        await db.put(STORES.SETTINGS, updatedRec);
        const allSettings = { ...(state.get('settings') || {}) };
        allSettings.general = updatedRec;
        state.set({ settings: allSettings });
        events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'general', value: nextVal });
        showToast({ message: `Switched to ${nextTheme === 'dark' ? 'Dark Mode' : 'Light Mode'}.`, type: 'success', durationMs: 2000 });
        await renderSettingsPage(container);
      } catch (err) {
        showToast({ message: err.message || 'Unable to save theme mode.', type: 'error' });
      }
    });
  });

  // Wire Job Defaults save
  container.querySelector('#job-defaults-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await updateJobDefaults({
        jobIdPrefix: container.querySelector('#set-prefix').value,
        defaultPriority: container.querySelector('#set-priority').value,
        defaultJobSource: container.querySelector('#set-source').value,
        requireJobBagNo: Boolean(container.querySelector('#set-require-bag')?.checked)
      });
      showToast({ message: 'Job defaults saved to IndexedDB.', type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Unable to save defaults.', type: 'error' });
    }
  });

  // Wire Job Type CRUD
  container.querySelector('#add-job-type-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = container.querySelector('#new-job-type-input');
    try {
      const added = await addJobType(input.value);
      showToast({ message: `Added job type "${added.name}".`, type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Could not add job type.', type: 'error' });
    }
  });

  container.querySelectorAll('[data-edit-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const jt = jobs.jobTypes.find((t) => t.id === btn.dataset.editType);
      if (!jt) return;
      openRenameDialog({
        title: 'Edit Job Type',
        label: 'Job Type Name',
        currentName: jt.name,
        onConfirm: async (newName) => {
          await updateJobType(jt.id, newName);
          showToast({ message: `Renamed job type to "${newName}".`, type: 'success' });
          await renderSettingsPage(container);
        }
      });
    });
  });

  container.querySelectorAll('[data-toggle-type]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const jt = jobs.jobTypes.find((t) => t.id === btn.dataset.toggleType);
      if (!jt) return;
      const enable = btn.dataset.nextActive === '1';
      if (!enable) {
        const ok = await confirmDialog({
          title: `Disable "${jt.name}"?`,
          message: 'Disabled job types are hidden from new job dropdowns, but existing records keep their historical label.',
          confirmLabel: 'Disable'
        });
        if (!ok) return;
      }
      try {
        await toggleJobTypeActive(jt.id, enable);
        showToast({ message: `${jt.name} ${enable ? 'restored' : 'disabled'}.`, type: 'success' });
        await renderSettingsPage(container);
      } catch (err) {
        showToast({ message: err.message, type: 'error' });
      }
    });
  });

  // Wire Job Source CRUD
  container.querySelector('#add-job-source-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = container.querySelector('#new-job-source-input');
    try {
      const added = await addJobSource(input.value);
      showToast({ message: `Added job source "${added.name}".`, type: 'success' });
      await renderSettingsPage(container);
    } catch (err) {
      showToast({ message: err.message || 'Could not add job source.', type: 'error' });
    }
  });

  container.querySelectorAll('[data-edit-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const src = jobs.jobSources.find((s) => s.id === btn.dataset.editSource);
      if (!src) return;
      openRenameDialog({
        title: 'Edit Job Source',
        label: 'Job Source Name',
        currentName: src.name,
        onConfirm: async (newName) => {
          await updateJobSource(src.id, newName);
          showToast({ message: `Renamed job source to "${newName}".`, type: 'success' });
          await renderSettingsPage(container);
        }
      });
    });
  });

  container.querySelectorAll('[data-toggle-source]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const src = jobs.jobSources.find((s) => s.id === btn.dataset.toggleSource);
      if (!src) return;
      const enable = btn.dataset.nextActive === '1';
      try {
        await toggleJobSourceActive(src.id, enable);
        showToast({ message: `${src.name} ${enable ? 'restored' : 'disabled'}.`, type: 'success' });
        await renderSettingsPage(container);
      } catch (err) {
        showToast({ message: err.message, type: 'error' });
      }
    });
  });
}
