/**
 * PREPRESS DESK — schedule-modal.js
 * Reusable modals for Job Scheduling (with non-blocking Conflict Detection warnings)
 * and Change Deadline (preserving previous deadline permanently in deadlineHistory).
 */

import { icon } from '../components/icons.js';
import { openModal, closeModal, confirmDialog } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { escapeHtml, formatDate, formatTime, getScheduledMs, toLocalDateKey } from '../core/utilities.js';
import { state } from '../core/state.js';
import { updateJobSchedule, changeJobDeadline } from '../services/job-service.js';
import { detectScheduleConflicts } from '../services/schedule-service.js';
import { evaluateReminders } from '../services/notification-service.js';

/**
 * Open Set / Edit Schedule modal for an existing job.
 * Detects overlapping schedules and warns without blocking intentional overlap.
 */
export function openScheduleJobModal(job, { defaultDate = '', onSaved = null } = {}) {
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const hasExisting = Boolean(job.scheduledStartDate);

  const initStartDate = job.scheduledStartDate || defaultDate || toLocalDateKey();
  const initStartTime = job.scheduledStartTime || '09:00';
  const initEndDate = job.scheduledEndDate || initStartDate;
  const initEndTime = job.scheduledEndTime || '11:00';

  const content = `
    <div class="callout callout--primary mb-4">
      <span class="callout-icon">${icon('info', { size: 16 })}</span>
      <div>
        Scheduling is tracked <strong>separately</strong> from the job's original received date and deadline. Changing a schedule never alters the deadline.
      </div>
    </div>

    <div id="sch-error" class="callout callout--warning mb-3 hidden"><span id="sch-error-text"></span></div>
    <div id="sch-conflict-box" class="callout callout--warning mb-4 hidden" style="flex-direction:column;align-items:stretch;"></div>

    <div class="form-grid">
      <div class="form-field">
        <label class="form-label" for="sch-start-date">Scheduled Start Date <span class="required-mark">*</span></label>
        <input id="sch-start-date" type="date" class="form-control" value="${escapeHtml(initStartDate)}">
      </div>
      <div class="form-field">
        <label class="form-label" for="sch-start-time">Scheduled Start Time</label>
        <input id="sch-start-time" type="time" class="form-control" value="${escapeHtml(initStartTime)}">
      </div>
      <div class="form-field">
        <label class="form-label" for="sch-end-date">Scheduled End Date</label>
        <input id="sch-end-date" type="date" class="form-control" value="${escapeHtml(initEndDate)}">
      </div>
      <div class="form-field">
        <label class="form-label" for="sch-end-time">Scheduled End Time</label>
        <input id="sch-end-time" type="time" class="form-control" value="${escapeHtml(initEndTime)}">
      </div>
      <div class="form-field form-field--full">
        <label class="form-label" for="sch-duration">Expected Working Duration (minutes, optional)</label>
        <input id="sch-duration" type="number" min="1" step="5" class="form-control" value="${job.expectedDurationMinutes ? escapeHtml(job.expectedDurationMinutes) : ''}" placeholder="e.g., 120">
      </div>
      <div class="form-field form-field--full">
        <label class="form-label" for="sch-notes">Scheduling Notes</label>
        <textarea id="sch-notes" class="form-control" rows="2" placeholder="Press slot, proofing window, or coordination notes…">${escapeHtml(job.schedulingNotes || '')}</textarea>
      </div>
    </div>
  `;

  openModal({
    title: hasExisting ? `Edit Schedule — ${job.jobId}` : `Schedule Job — ${job.jobId}`,
    subtitle: `${job.title}${job.deadlineDate ? ` · Original Deadline: ${formatDate(job.deadlineDate, dateFmt)}${job.deadlineTime ? ` ${job.deadlineTime}` : ''}` : ' · No Deadline'}`,
    size: 'md',
    content,
    closeOnBackdrop: false,
    footerHtml: `
      ${hasExisting ? `<button type="button" class="btn btn-danger btn-sm" id="sch-clear-btn" style="margin-right:auto;">Clear Schedule</button>` : ''}
      <button type="button" class="btn btn-secondary" data-sch-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" id="sch-save-btn">Save Schedule</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-sch-cancel]')?.addEventListener('click', closeModal);
      const conflictBox = dialog.querySelector('#sch-conflict-box');
      const errBox = dialog.querySelector('#sch-error');
      const errText = dialog.querySelector('#sch-error-text');
      const saveBtn = dialog.querySelector('#sch-save-btn');
      let lastConflictSig = '';

      const readVals = () => ({
        scheduledStartDate: dialog.querySelector('#sch-start-date').value,
        scheduledStartTime: dialog.querySelector('#sch-start-time').value,
        scheduledEndDate: dialog.querySelector('#sch-end-date').value || dialog.querySelector('#sch-start-date').value,
        scheduledEndTime: dialog.querySelector('#sch-end-time').value,
        expectedDurationMinutes: dialog.querySelector('#sch-duration').value,
        schedulingNotes: dialog.querySelector('#sch-notes').value.trim()
      });

      const refreshConflicts = async (preserveChecked = false) => {
        const wasChecked = preserveChecked && Boolean(dialog.querySelector('#sch-override-check')?.checked);
        const v = readVals();
        const sMs = getScheduledMs(v.scheduledStartDate, v.scheduledStartTime, false);
        const eMs = getScheduledMs(v.scheduledEndDate, v.scheduledEndTime, true);
        if (!sMs || !eMs || eMs <= sMs) {
          conflictBox.classList.add('hidden');
          lastConflictSig = '';
          return [];
        }
        const conflicts = await detectScheduleConflicts(sMs, eMs, job.id);
        const nextSig = conflicts.map((c) => c.job.id).join(',');
        const sameSig = nextSig === lastConflictSig;
        lastConflictSig = nextSig;

        if (conflicts.length === 0) {
          conflictBox.classList.add('hidden');
          conflictBox.innerHTML = '';
          return [];
        }

        const proposedLabel = `${formatDate(v.scheduledStartDate, dateFmt)}${v.scheduledStartTime ? ` ${v.scheduledStartTime}` : ''} → ${formatDate(v.scheduledEndDate, dateFmt)}${v.scheduledEndTime ? ` ${v.scheduledEndTime}` : ''}`;
        conflictBox.innerHTML = `
          <div class="flex items-center gap-2 mb-2">
            ${icon('alert-triangle', { size: 16 })}
            <strong>Schedule Conflict Warning (${conflicts.length} overlapping job${conflicts.length > 1 ? 's' : ''})</strong>
          </div>
          <div style="font-size:0.78rem;" class="mb-2">Proposed: <strong>${escapeHtml(proposedLabel)}</strong></div>
          <ul class="checklist mb-2">
            ${conflicts.map((c) => `
              <li style="font-size:0.77rem;">
                <span><strong>${escapeHtml(c.job.jobId)}</strong> — ${escapeHtml(c.job.title)} ${c.isHighPriority ? `<span class="badge badge-danger" style="font-size:0.62rem;">${escapeHtml(c.job.priority)}</span>` : ''} · Existing: ${escapeHtml(formatDate(c.existingStartMs, dateFmt))} ${escapeHtml(formatTime(c.existingStartMs, timeFmt))} → ${escapeHtml(formatDate(c.existingEndMs, dateFmt))} ${escapeHtml(formatTime(c.existingEndMs, timeFmt))}</span>
              </li>
            `).join('')}
          </ul>
          <label class="flex items-center gap-2" style="font-size:0.78rem;cursor:pointer;">
            <input type="checkbox" id="sch-override-check" ${wasChecked && sameSig ? 'checked' : ''}> I understand this overlaps and want to <strong>Save Anyway</strong>.
          </label>
        `;
        conflictBox.classList.remove('hidden');
        return conflicts;
      };

      ['#sch-start-date', '#sch-start-time', '#sch-end-date', '#sch-end-time'].forEach((sel) => {
        dialog.querySelector(sel)?.addEventListener('change', refreshConflicts);
      });
      refreshConflicts();

      dialog.querySelector('#sch-clear-btn')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: `Clear Schedule for ${job.jobId}?`,
          message: 'Removes the scheduled start/end window. The original job deadline remains untouched.',
          confirmLabel: 'Clear Schedule',
          variant: 'danger'
        });
        if (!ok) return;
        await updateJobSchedule(job.id, {});
        showToast({ message: `Schedule cleared for ${job.jobId}.`, type: 'info' });
        closeModal();
        await onSaved?.();
      });

      saveBtn?.addEventListener('click', async () => {
        errBox.classList.add('hidden');
        const v = readVals();
        if (!v.scheduledStartDate) {
          errText.textContent = 'Select a scheduled start date.';
          errBox.classList.remove('hidden');
          return;
        }
        const conflicts = await refreshConflicts(true);
        if (conflicts.length > 0 && lastConflictSig) {
          const confirmed = dialog.querySelector('#sch-override-check')?.checked;
          if (!confirmed) {
            errText.textContent = 'Overlapping schedule detected. Change the schedule or check "Save Anyway" to confirm.';
            errBox.classList.remove('hidden');
            return;
          }
        }
        saveBtn.disabled = true;
        try {
          await updateJobSchedule(job.id, v);
          await evaluateReminders();
          showToast({ message: `Schedule saved for ${job.jobId}.`, type: 'success' });
          closeModal();
          await onSaved?.();
        } catch (err) {
          errText.textContent = err.message || 'Unable to save schedule.';
          errBox.classList.remove('hidden');
          saveBtn.disabled = false;
        }
      });
    }
  });
}

/**
 * Open Change Deadline modal — permanently logs previous deadline into deadlineHistory.
 */
export function openChangeDeadlineModal(job, { onSaved = null } = {}) {
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY' });
  const prevLabel = job.deadlineDate
    ? `${formatDate(job.deadlineDate, general.dateFormat)}${job.deadlineTime ? ` at ${job.deadlineTime}` : ''}`
    : 'No Deadline';

  openModal({
    title: `Change Deadline — ${job.jobId}`,
    subtitle: `Current deadline: ${prevLabel}`,
    size: 'sm',
    content: `
      <div class="callout callout--primary mb-4">
        <span class="callout-icon">${icon('history', { size: 16 })}</span>
        <div>The previous deadline is permanently preserved in <strong>Deadline History</strong> and logged in the activity audit trail.</div>
      </div>
      <div id="dl-err" class="callout callout--warning mb-3 hidden"><span id="dl-err-text"></span></div>
      <div class="form-grid">
        <div class="form-field">
          <label class="form-label" for="dl-date">New Deadline Date</label>
          <input id="dl-date" type="date" class="form-control" value="${escapeHtml(job.deadlineDate || '')}">
        </div>
        <div class="form-field">
          <label class="form-label" for="dl-time">New Deadline Time</label>
          <input id="dl-time" type="time" class="form-control" value="${escapeHtml(job.deadlineTime || '')}">
        </div>
        <div class="form-field form-field--full">
          <label class="form-label" for="dl-reason">Reason for Change (optional)</label>
          <textarea id="dl-reason" class="form-control" rows="2" placeholder="e.g., Client requested urgent delivery…"></textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-ghost btn-sm" id="dl-clear-btn" style="margin-right:auto;">Remove Deadline</button>
      <button type="button" class="btn btn-secondary" data-dl-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" id="dl-save-btn">Save Deadline</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-dl-cancel]')?.addEventListener('click', closeModal);
      dialog.querySelector('#dl-clear-btn')?.addEventListener('click', () => {
        dialog.querySelector('#dl-date').value = '';
        dialog.querySelector('#dl-time').value = '';
      });
      const saveBtn = dialog.querySelector('#dl-save-btn');
      saveBtn?.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          await changeJobDeadline(job.id, {
            deadlineDate: dialog.querySelector('#dl-date').value,
            deadlineTime: dialog.querySelector('#dl-time').value,
            reason: dialog.querySelector('#dl-reason').value.trim()
          });
          await evaluateReminders();
          showToast({ message: `Deadline updated for ${job.jobId}. Previous deadline preserved.`, type: 'success' });
          closeModal();
          await onSaved?.();
        } catch (err) {
          dialog.querySelector('#dl-err-text').textContent = err.message || 'Unable to change deadline.';
          dialog.querySelector('#dl-err').classList.remove('hidden');
          saveBtn.disabled = false;
        }
      });
    }
  });
}
