/**
 * PREPRESS DESK — job-form.js
 * Unified modal workflow for: New Job Registration, Edit Job, Duplicate Job,
 * Change Status, and Reopen Completed/Cancelled Job.
 */

import { openModal, closeModal } from '../components/modal.js';
import { applyFormErrors } from '../components/form.js';
import { showToast } from '../components/toast.js';
import { icon } from '../components/icons.js';
import { router } from '../core/router.js';
import {
  escapeHtml,
  toLocalDateKey,
  toLocalTimeKey
} from '../core/utilities.js';
import {
  JOB_PRIORITIES,
  JOB_STATUSES
} from '../core/validation.js';
import {
  previewNextJobId,
  createJob,
  updateJob,
  changeJobStatus,
  reopenJob
} from '../services/job-service.js';
import { getJobSettings } from '../services/settings-service.js';

/**
 * Open the Job Registration / Edit / Duplicate modal.
 * @param {{
 *   mode?: 'create'|'edit'|'duplicate',
 *   job?: object|null,
 *   onSaved?: (savedJob: object, openedDetails: boolean) => Promise<void>|void
 * }} [options]
 */
export async function openJobFormModal({ mode = 'create', job = null, onSaved = null } = {}) {
  const isCreate = mode === 'create';
  const isEdit = mode === 'edit';
  const isDuplicate = mode === 'duplicate';

  const [{ value: jobSettings }, nextIdPreview] = await Promise.all([
    getJobSettings(),
    isEdit ? Promise.resolve(job.jobId) : previewNextJobId()
  ]);
  const requireJobBagNo = Boolean(jobSettings.statusPreferences?.requireJobBagNo);

  const now = new Date();
  const initialReceivedDate = isEdit ? (job.receivedDate || toLocalDateKey(now)) : toLocalDateKey(now);
  const initialReceivedTime = isEdit ? (job.receivedTime || toLocalTimeKey(now)) : toLocalTimeKey(now);

  // Build Job Type options (active types + preserve historical job type if disabled)
  const activeTypes = jobSettings.jobTypes.filter((jt) => jt.isActive);
  let selectedTypeOption = '';
  let initialCustomType = '';
  if (isEdit || isDuplicate) {
    if (job.jobTypeId === 'jt-other' || job.customJobType) {
      selectedTypeOption = 'Other';
      initialCustomType = job.customJobType || job.jobType || '';
    } else {
      const match = activeTypes.find((t) => t.name === job.jobType);
      if (match) {
        selectedTypeOption = match.name;
      } else if (job.jobType) {
        // Historical disabled type — keep selectable for this record
        activeTypes.unshift({ id: 'historical', name: job.jobType, isActive: false });
        selectedTypeOption = job.jobType;
      }
    }
  } else {
    selectedTypeOption = activeTypes[0]?.name || 'CTP Setup';
  }

  // Build Job Source options
  const activeSources = jobSettings.jobSources.filter((s) => s.isActive);
  let selectedSourceOption = jobSettings.defaultJobSource || activeSources[0]?.name || 'Email';
  let initialCustomSource = '';
  if (isEdit || isDuplicate) {
    if (job.customSource) {
      selectedSourceOption = 'Other';
      initialCustomSource = job.customSource;
    } else if (job.source) {
      const match = activeSources.find((s) => s.name === job.source);
      if (match) selectedSourceOption = match.name;
      else {
        activeSources.unshift({ id: 'historical-src', name: job.source, isActive: false });
        selectedSourceOption = job.source;
      }
    }
  }

  const initialPriority = (isEdit || isDuplicate)
    ? (job.priority || 'Normal')
    : (jobSettings.defaultPriority || 'Normal');

  const modalTitle = isEdit
    ? `Edit Job — ${job.jobId}`
    : isDuplicate
      ? `Duplicate Job from ${job.jobId}`
      : 'Register New Job';

  const modalSubtitle = isEdit
    ? 'Original Job ID, creation timestamp, and historical logs are always preserved.'
    : isDuplicate
      ? 'Creates an independent job with a new ID, current received date/time, and Assigned status.'
      : 'Record an incoming prepress production job in IndexedDB.';

  const typeOptionsHtml = activeTypes.map((jt) => (
    `<option value="${escapeHtml(jt.name)}" ${jt.name === selectedTypeOption ? 'selected' : ''}>${escapeHtml(jt.name)}${jt.isActive === false ? ' (Disabled)' : ''}</option>`
  )).join('');

  const sourceOptionsHtml = activeSources.map((src) => (
    `<option value="${escapeHtml(src.name)}" ${src.name === selectedSourceOption ? 'selected' : ''}>${escapeHtml(src.name)}${src.isActive === false ? ' (Disabled)' : ''}</option>`
  )).join('');

  const priorityOptionsHtml = JOB_PRIORITIES.map((p) => (
    `<option value="${escapeHtml(p)}" ${p === initialPriority ? 'selected' : ''}>${escapeHtml(p)}</option>`
  )).join('');

  const content = `
    ${isDuplicate ? `
      <div class="callout callout--primary mb-4">
        <span class="callout-icon">${icon('copy', { size: 16 })}</span>
        <div>
          Original activity history, creation timestamp, workflows, and time sessions from <strong>${escapeHtml(job.jobId)}</strong> will <strong>not</strong> be copied. Manage attachments later from the Job Details <strong>Files</strong> tab.
        </div>
      </div>
    ` : ''}
    <div id="job-form-banner-error" class="callout callout--warning mb-4 hidden">
      <span class="callout-icon">${icon('alert-triangle', { size: 16 })}</span>
      <div id="job-form-banner-error-text"></div>
    </div>

    <form id="job-registration-form" novalidate>
      <!-- A. Basic Job Information -->
      <div class="form-section">
        <div class="form-section-title"><span>A. Basic Job Information</span></div>
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="jf-jobId">Job ID (Auto-generated)</label>
            <input id="jf-jobId" type="text" class="form-control readonly-id-input" value="${escapeHtml(nextIdPreview)}" readonly>
            <span class="form-hint">${isEdit ? 'Permanent identifier (read-only).' : 'Assigned sequentially on save; never reused.'}</span>
          </div>
          <div class="form-field">
            <label class="form-label" for="jf-jobBagNo">Job Bag No. ${requireJobBagNo ? '<span class="required-mark">*</span>' : '<span class="text-muted" style="font-weight:400;">(Optional)</span>'}</label>
            <input id="jf-jobBagNo" name="jobBagNo" type="text" class="form-control mono" value="${escapeHtml(isEdit || isDuplicate ? (job.jobBagNo || '') : '')}" placeholder="e.g., JB-004582" autocomplete="off">
            <span class="form-hint">Manual text ID preserving leading zeros. Sharing a Job Bag No. groups jobs automatically.</span>
            <span class="form-error hidden" data-error-for="jobBagNo"></span>
          </div>
          <div class="form-field">
            <label class="form-label" for="jf-priority">Priority <span class="required-mark">*</span></label>
            <select id="jf-priority" name="priority" class="form-control">${priorityOptionsHtml}</select>
            <span class="form-error hidden" data-error-for="priority"></span>
          </div>

          <div class="form-field form-field--full">
            <label class="form-label" for="jf-title">Job Title <span class="required-mark">*</span></label>
            <input id="jf-title" name="title" type="text" class="form-control" value="${escapeHtml(isEdit || isDuplicate ? job.title : '')}" placeholder="e.g., ABC Pharma Carton Box CTP Setup" autofocus>
            <span class="form-error hidden" data-error-for="title"></span>
          </div>

          <div class="form-field">
            <label class="form-label" for="jf-assignedBy">Job Assigned By <span class="required-mark">*</span></label>
            <input id="jf-assignedBy" name="assignedBy" type="text" class="form-control" value="${escapeHtml(isEdit || isDuplicate ? job.assignedBy : '')}" placeholder="e.g., Production Manager">
            <span class="form-error hidden" data-error-for="assignedBy"></span>
          </div>

          <div class="form-field">
            <label class="form-label" for="jf-source">Job Source</label>
            <select id="jf-source" name="source" class="form-control">${sourceOptionsHtml}</select>
            <span class="form-error hidden" data-error-for="source"></span>
          </div>

          <div class="form-field form-field--full ${selectedSourceOption === 'Other' ? '' : 'hidden'}" id="jf-customSource-wrap">
            <label class="form-label" for="jf-customSource">Custom Job Source <span class="required-mark">*</span></label>
            <input id="jf-customSource" name="customSource" type="text" class="form-control" value="${escapeHtml(initialCustomSource)}" placeholder="Enter source name…">
            <span class="form-error hidden" data-error-for="customSource"></span>
          </div>

          <div class="form-field">
            <label class="form-label" for="jf-jobType">Job Type <span class="required-mark">*</span></label>
            <select id="jf-jobType" name="jobType" class="form-control">${typeOptionsHtml}</select>
            <span class="form-error hidden" data-error-for="jobType"></span>
          </div>

          <div class="form-field ${selectedTypeOption === 'Other' ? '' : 'hidden'}" id="jf-customJobType-wrap">
            <label class="form-label" for="jf-customJobType">Custom Job Type <span class="required-mark">*</span></label>
            <input id="jf-customJobType" name="customJobType" type="text" class="form-control" value="${escapeHtml(initialCustomType)}" placeholder="Specify custom job type…">
            <span class="form-error hidden" data-error-for="customJobType"></span>
          </div>

          <div class="form-field">
            <label class="form-label" for="jf-receivedDate">Received Date <span class="required-mark">*</span></label>
            <input id="jf-receivedDate" name="receivedDate" type="date" class="form-control" value="${escapeHtml(initialReceivedDate)}">
            <span class="form-error hidden" data-error-for="receivedDate"></span>
          </div>

          <div class="form-field">
            <label class="form-label" for="jf-receivedTime">Received Time</label>
            <input id="jf-receivedTime" name="receivedTime" type="time" class="form-control" value="${escapeHtml(initialReceivedTime)}">
            <span class="form-error hidden" data-error-for="receivedTime"></span>
          </div>
        </div>
      </div>

      <!-- B. Deadline Information -->
      <div class="form-section">
        <div class="form-section-title">
          <span>B. Deadline Information (Optional)</span>
          <button type="button" class="btn btn-ghost btn-sm" id="jf-clear-deadline" style="height:26px;font-size:0.72rem;">Clear Deadline</button>
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label class="form-label" for="jf-deadlineDate">Deadline Date</label>
            <input id="jf-deadlineDate" name="deadlineDate" type="date" class="form-control" value="${escapeHtml(isEdit || isDuplicate ? (job.deadlineDate || '') : '')}">
            <span class="form-error hidden" data-error-for="deadlineDate"></span>
          </div>
          <div class="form-field">
            <label class="form-label" for="jf-deadlineTime">Deadline Time</label>
            <input id="jf-deadlineTime" name="deadlineTime" type="time" class="form-control" value="${escapeHtml(isEdit || isDuplicate ? (job.deadlineTime || '') : '')}">
            <span class="form-error hidden" data-error-for="deadlineTime"></span>
          </div>
        </div>
      </div>

      <!-- C. Description & Instructions -->
      <div class="form-section">
        <div class="form-section-title"><span>C. Job Description &amp; Notes</span></div>
        <div class="form-grid">
          <div class="form-field form-field--full">
            <label class="form-label" for="jf-description">Job Description</label>
            <textarea id="jf-description" name="description" class="form-control" rows="2" placeholder="Describe the packaging artwork, dimensions, substrate, or production scope…">${escapeHtml(isEdit || isDuplicate ? (job.description || '') : '')}</textarea>
          </div>
          <div class="form-field">
            <label class="form-label" for="jf-instructions">Additional Instructions</label>
            <textarea id="jf-instructions" name="instructions" class="form-control" rows="2" placeholder="Special ink, bleed, overprint, or client instructions…">${escapeHtml(isEdit || isDuplicate ? (job.instructions || '') : '')}</textarea>
          </div>
          <div class="form-field">
            <label class="form-label" for="jf-remarks">Remarks</label>
            <textarea id="jf-remarks" name="remarks" class="form-control" rows="2" placeholder="Internal prepress remarks…">${escapeHtml(isEdit || isDuplicate ? (job.remarks || '') : '')}</textarea>
          </div>
        </div>
      </div>

      <div class="callout callout--primary">
        <span class="callout-icon">${icon('paperclip', { size: 16 })}</span>
        <span>Attachment references are managed from the <strong>Files</strong> tab inside Job Details (removed from registration to keep entry fast).</span>
      </div>
    </form>
  `;

  const footerHtml = isEdit
    ? `
      <button type="button" class="btn btn-secondary" data-jf-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-jf-save="stay">Save Changes</button>
    `
    : `
      <button type="button" class="btn btn-secondary" data-jf-cancel>Cancel</button>
      <button type="button" class="btn btn-secondary" data-jf-save="stay">${isDuplicate ? 'Save Duplicate' : 'Save Job'}</button>
      <button type="button" class="btn btn-primary" data-jf-save="open">${icon('arrow-right', { size: 15 })} Save &amp; Open Job</button>
    `;

  openModal({
    title: modalTitle,
    subtitle: modalSubtitle,
    size: 'lg',
    content,
    footerHtml,
    closeOnBackdrop: false,
    onMount: (dialog) => {
      const form = dialog.querySelector('#job-registration-form');
      const errorBanner = dialog.querySelector('#job-form-banner-error');
      const errorBannerText = dialog.querySelector('#job-form-banner-error-text');
      const sourceSelect = dialog.querySelector('#jf-source');
      const customSourceWrap = dialog.querySelector('#jf-customSource-wrap');
      const typeSelect = dialog.querySelector('#jf-jobType');
      const customTypeWrap = dialog.querySelector('#jf-customJobType-wrap');

      const syncCustomFields = () => {
        customSourceWrap?.classList.toggle('hidden', sourceSelect?.value !== 'Other');
        customTypeWrap?.classList.toggle('hidden', typeSelect?.value !== 'Other');
      };
      sourceSelect?.addEventListener('change', syncCustomFields);
      typeSelect?.addEventListener('change', syncCustomFields);

      dialog.querySelector('#jf-clear-deadline')?.addEventListener('click', () => {
        dialog.querySelector('#jf-deadlineDate').value = '';
        dialog.querySelector('#jf-deadlineTime').value = '';
      });

      dialog.querySelector('[data-jf-cancel]')?.addEventListener('click', closeModal);

      const handleSave = async (actionMode) => {
        errorBanner?.classList.add('hidden');
        const saveBtns = dialog.querySelectorAll('[data-jf-save]');
        saveBtns.forEach((b) => { b.disabled = true; });

        const payload = {
          jobBagNo: form.querySelector('[name="jobBagNo"]')?.value.trim() || '',
          title: form.querySelector('[name="title"]').value.trim(),
          assignedBy: form.querySelector('[name="assignedBy"]').value.trim(),
          source: form.querySelector('[name="source"]').value.trim(),
          customSource: form.querySelector('[name="customSource"]')?.value.trim() || '',
          jobType: form.querySelector('[name="jobType"]').value.trim(),
          customJobType: form.querySelector('[name="customJobType"]')?.value.trim() || '',
          receivedDate: form.querySelector('[name="receivedDate"]').value.trim(),
          receivedTime: form.querySelector('[name="receivedTime"]').value.trim(),
          deadlineDate: form.querySelector('[name="deadlineDate"]').value.trim(),
          deadlineTime: form.querySelector('[name="deadlineTime"]').value.trim(),
          priority: form.querySelector('[name="priority"]').value.trim(),
          description: form.querySelector('[name="description"]').value.trim(),
          instructions: form.querySelector('[name="instructions"]').value.trim(),
          remarks: form.querySelector('[name="remarks"]').value.trim(),
          duplicatedFromJobId: isDuplicate ? job.id : null,
          duplicatedFromJobCode: isDuplicate ? job.jobId : null
        };

        try {
          applyFormErrors(form, {});
          let savedJob;
          if (isEdit) {
            savedJob = await updateJob(job.id, payload);
            showToast({ title: 'Job Updated', message: `${savedJob.jobId} saved successfully.`, type: 'success' });
          } else {
            savedJob = await createJob(payload);
            showToast({
              title: isDuplicate ? 'Job Duplicated' : 'Job Registered',
              message: `${savedJob.jobId}${savedJob.jobBagNo ? ` [${savedJob.jobBagNo}]` : ''} — ${savedJob.title}`,
              type: 'success'
            });
          }

          closeModal();
          if (actionMode === 'open') {
            router.navigate(`job/${savedJob.id}`);
          }
          await onSaved?.(savedJob, actionMode === 'open');
        } catch (err) {
          if (err.fieldErrors) applyFormErrors(form, err.fieldErrors);
          if (errorBanner && errorBannerText) {
            errorBannerText.textContent = err.message || 'Unable to save job record.';
            errorBanner.classList.remove('hidden');
          }
          showToast({ message: err.message || 'Validation failed.', type: 'error' });
          saveBtns.forEach((b) => { b.disabled = false; });
        }
      };

      dialog.querySelectorAll('[data-jf-save]').forEach((btn) => {
        btn.addEventListener('click', () => handleSave(btn.dataset.jfSave));
      });
    }
  });
}

/**
 * Open a confirmation-backed Change Status modal for a job.
 */
export function openStatusChangeModal(job, { onSaved = null } = {}) {
  const optionsHtml = JOB_STATUSES.map((s) => (
    `<option value="${escapeHtml(s)}" ${s === job.status ? 'selected' : ''}>${escapeHtml(s)}</option>`
  )).join('');

  const existingCompIso = job.actualCompletedAt || job.completedAt || '';
  const defaultCompDate = existingCompIso ? toLocalDateKey(existingCompIso) : toLocalDateKey(new Date());
  const defaultCompTime = existingCompIso ? toLocalTimeKey(existingCompIso) : toLocalTimeKey(new Date());

  openModal({
    title: `Change Status — ${job.jobId}`,
    subtitle: job.title,
    size: 'sm',
    content: `
      <form id="status-change-form">
        <div class="form-field mb-4">
          <label class="form-label" for="sc-current">Current Status</label>
          <input id="sc-current" type="text" class="form-control" value="${escapeHtml(job.status)}" readonly>
        </div>
        <div class="form-field mb-4">
          <label class="form-label" for="sc-status">New Status</label>
          <select id="sc-status" name="status" class="form-control">${optionsHtml}</select>
        </div>
        <div id="sc-completed-wrap" class="${job.status === 'Completed' ? '' : 'hidden'} mb-4" style="padding:10px 12px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-surface-subtle);">
          <div class="form-label" style="margin-bottom:6px;">Output Date &amp; Time <span class="text-muted" style="font-weight:400;">(default: now; editable to past date)</span></div>
          <div class="form-grid mb-2" style="grid-template-columns:1fr 1fr;gap:8px;">
            <input id="sc-comp-date" type="date" class="form-control" value="${escapeHtml(defaultCompDate)}" aria-label="Output date">
            <input id="sc-comp-time" type="time" class="form-control" value="${escapeHtml(defaultCompTime)}" aria-label="Output time">
          </div>
          <div class="form-field">
            <label class="form-label" for="sc-work-qty" style="font-size:0.78rem;">Enter Work Quantity</label>
            <input id="sc-work-qty" type="number" min="1" step="1" class="form-control" placeholder="1" value="${job.workQuantity !== null && job.workQuantity !== undefined && job.workQuantity !== '' ? escapeHtml(String(job.workQuantity)) : '1'}">
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" for="sc-note">Change Note (optional)</label>
          <textarea id="sc-note" name="note" class="form-control" rows="2" placeholder="Optional reason or note for history…"></textarea>
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-sc-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-sc-save>Update Status</button>
    `,
    onMount: (dialog) => {
      const statusSel = dialog.querySelector('#sc-status');
      const compWrap = dialog.querySelector('#sc-completed-wrap');
      statusSel?.addEventListener('change', () => {
        compWrap?.classList.toggle('hidden', statusSel.value !== 'Completed');
      });

      dialog.querySelector('[data-sc-cancel]')?.addEventListener('click', closeModal);
      const saveBtn = dialog.querySelector('[data-sc-save]');
      saveBtn?.addEventListener('click', async () => {
        const nextStatus = statusSel.value;
        const note = dialog.querySelector('#sc-note').value.trim();
        let completedAtOverride = null;
        let workQuantity = undefined;
        if (nextStatus === 'Completed') {
          const cd = dialog.querySelector('#sc-comp-date')?.value?.trim();
          const ct = dialog.querySelector('#sc-comp-time')?.value?.trim() || '18:00';
          if (cd) {
            const parsed = new Date(`${cd}T${ct}:00`);
            if (!Number.isNaN(parsed.getTime())) completedAtOverride = parsed.toISOString();
          }
          const qv = dialog.querySelector('#sc-work-qty')?.value?.trim();
          if (qv !== undefined) workQuantity = qv;
        }
        if (nextStatus === job.status && !completedAtOverride && workQuantity === undefined) {
          closeModal();
          return;
        }
        saveBtn.disabled = true;
        try {
          const updated = await changeJobStatus(job.id, nextStatus, note, { completedAtOverride, workQuantity });
          showToast({ message: `${job.jobId} status updated to ${nextStatus}.`, type: 'success' });
          closeModal();
          await onSaved?.(updated);
        } catch (err) {
          if (err.code === 'COMPLETION_BLOCKED') {
            openCompletionOverrideModal(job, err.completionBlockers || [], { onSaved, completedAtOverride, workQuantity });
            return;
          }
          showToast({ message: err.message || 'Status update failed.', type: 'error' });
          saveBtn.disabled = false;
        }
      });
    }
  });
}

/**
 * Prompt for Output Date & Time when marking a job Completed from inline dropdowns.
 * Defaults to current local date & time, editable to any past date/time.
 */
export function openOutputDateModal(job, { onSaved = null, onCancel = null, note = 'Marked Completed' } = {}) {
  const existingCompIso = job.actualCompletedAt || job.completedAt || '';
  const defaultDate = existingCompIso ? toLocalDateKey(existingCompIso) : toLocalDateKey(new Date());
  const defaultTime = existingCompIso ? toLocalTimeKey(existingCompIso) : toLocalTimeKey(new Date());

  openModal({
    title: `Output Date & Time — ${job.jobId}`,
    subtitle: job.title,
    size: 'sm',
    content: `
      <form id="output-date-form">
        <p class="text-muted mb-3" style="font-size:0.82rem;">Select the Output (completion) date and time. Defaults to now — you can change it to a past date &amp; time if needed.</p>
        <div class="form-grid mb-3" style="grid-template-columns:1fr 1fr;gap:10px;">
          <div class="form-field">
            <label class="form-label" for="od-date">Output Date <span class="required-mark">*</span></label>
            <input id="od-date" type="date" class="form-control" value="${escapeHtml(defaultDate)}" required>
          </div>
          <div class="form-field">
            <label class="form-label" for="od-time">Output Time</label>
            <input id="od-time" type="time" class="form-control" value="${escapeHtml(defaultTime)}">
          </div>
        </div>
        <div class="form-field mb-3">
          <label class="form-label" for="od-work-qty">Enter Work Quantity</label>
          <input id="od-work-qty" type="number" min="1" step="1" class="form-control" placeholder="1" value="${job.workQuantity !== null && job.workQuantity !== undefined && job.workQuantity !== '' ? escapeHtml(String(job.workQuantity)) : '1'}">
        </div>
        <div class="form-field">
          <label class="form-label" for="od-note">Note (optional)</label>
          <textarea id="od-note" class="form-control" rows="2" placeholder="Optional completion note…"></textarea>
        </div>
      </form>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-od-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-od-save style="background:var(--success);border-color:var(--success);">Save &amp; Mark Completed</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-od-cancel]')?.addEventListener('click', () => {
        closeModal();
        onCancel?.();
      });
      const saveBtn = dialog.querySelector('[data-od-save]');
      saveBtn?.addEventListener('click', async () => {
        const od = dialog.querySelector('#od-date')?.value?.trim();
        const ot = dialog.querySelector('#od-time')?.value?.trim() || '18:00';
        const workQuantity = dialog.querySelector('#od-work-qty')?.value?.trim();
        const extraNote = dialog.querySelector('#od-note')?.value?.trim() || note;
        if (!od) {
          showToast({ message: 'Please select an Output Date.', type: 'warning' });
          return;
        }
        const parsed = new Date(`${od}T${ot}:00`);
        const completedAtOverride = !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null;
        saveBtn.disabled = true;
        try {
          const updated = await changeJobStatus(job.id, 'Completed', extraNote, { completedAtOverride, workQuantity });
          showToast({ message: `${job.jobId} marked Completed (Output: ${od} ${ot}${workQuantity ? `, Qty: ${workQuantity}` : ''}).`, type: 'success' });
          closeModal();
          await onSaved?.(updated);
        } catch (err) {
          if (err.code === 'COMPLETION_BLOCKED') {
            openCompletionOverrideModal(job, err.completionBlockers || [], { onSaved, onCancel, completedAtOverride, workQuantity });
            return;
          }
          showToast({ message: err.message || 'Could not mark job completed.', type: 'error' });
          saveBtn.disabled = false;
        }
      });
    }
  });
}

/**
 * Show an authorized override modal when completing a job with incomplete mandatory steps or pending approval.
 */
export function openCompletionOverrideModal(job, blockers = [], { onSaved = null, onCancel = null, completedAtOverride = null, workQuantity = undefined } = {}) {
  const listHtml = blockers.map((b) => `<li><span class="check-bullet" style="color:var(--danger);">${icon('alert-triangle', { size: 14 })}</span>${escapeHtml(b)}</li>`).join('');

  openModal({
    title: `Incomplete Workflow — ${job.jobId}`,
    subtitle: 'Authorized override required to mark this job Completed.',
    size: 'md',
    content: `
      <div class="callout callout--warning mb-4">
        <span class="callout-icon">${icon('shield-alert', { size: 17 })}</span>
        <div>PREPRESS DESK blocks silent job completion while mandatory workflow steps or approval gates remain incomplete.</div>
      </div>
      <ul class="checklist mb-4">${listHtml}</ul>
      <div class="form-field">
        <label class="form-label" for="co-reason">Authorized Override Reason <span class="required-mark">*</span></label>
        <textarea id="co-reason" class="form-control" rows="2" placeholder="Explain why this job is being completed with incomplete workflow items…"></textarea>
        <span class="form-error hidden" id="co-error"></span>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-co-cancel>Cancel</button>
      <button type="button" class="btn btn-danger" data-co-confirm>Authorize &amp; Complete Job</button>
    `,
    closeOnBackdrop: false,
    onMount: (dialog) => {
      const cancel = () => {
        closeModal();
        onCancel?.();
      };
      dialog.querySelector('[data-co-cancel]')?.addEventListener('click', cancel);
      dialog.querySelector('[data-modal-close]')?.addEventListener('click', cancel);

      const confirmBtn = dialog.querySelector('[data-co-confirm]');
      confirmBtn?.addEventListener('click', async () => {
        const reason = dialog.querySelector('#co-reason').value.trim();
        const errEl = dialog.querySelector('#co-error');
        if (!reason) {
          errEl.textContent = 'An override reason is required for the audit trail.';
          errEl.classList.remove('hidden');
          return;
        }
        confirmBtn.disabled = true;
        try {
          const updated = await changeJobStatus(job.id, 'Completed', reason, { overrideIncomplete: true, completedAtOverride, workQuantity });
          showToast({ message: `${job.jobId} completed with authorized override.`, type: 'warning' });
          closeModal();
          await onSaved?.(updated);
        } catch (err) {
          showToast({ message: err.message || 'Override failed.', type: 'error' });
          confirmBtn.disabled = false;
        }
      });
    }
  });
}

/**
 * Open a Reopen Job modal for Completed or Cancelled jobs (preserving original history).
 */
export function openReopenJobModal(job, { onSaved = null } = {}) {
  const reopenOptions = ['In Progress', 'Assigned', 'On Hold', 'Awaiting Approval']
    .map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`)
    .join('');

  openModal({
    title: `Reopen Job — ${job.jobId}`,
    subtitle: 'Original completion record and prior history will be preserved.',
    size: 'sm',
    content: `
      <div class="callout callout--primary mb-4">
        <span class="callout-icon">${icon('history', { size: 16 })}</span>
        <div>Current status: <strong>${escapeHtml(job.status)}</strong>. Reopening creates a new revision and audit entry without deleting previous history.</div>
      </div>
      <div class="form-field mb-4">
        <label class="form-label" for="ro-status">Reopen As Status</label>
        <select id="ro-status" class="form-control">${reopenOptions}</select>
      </div>
      <div class="form-field">
        <label class="form-label" for="ro-reason">Reason for Reopening (optional)</label>
        <textarea id="ro-reason" class="form-control" rows="2" placeholder="e.g., Client requested text revision…"></textarea>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-ro-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-ro-confirm>${icon('rotate-ccw', { size: 14 })} Reopen Job</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-ro-cancel]')?.addEventListener('click', closeModal);
      const confirmBtn = dialog.querySelector('[data-ro-confirm]');
      confirmBtn?.addEventListener('click', async () => {
        const targetStatus = dialog.querySelector('#ro-status').value;
        const reason = dialog.querySelector('#ro-reason').value.trim();
        confirmBtn.disabled = true;
        try {
          const updated = await reopenJob(job.id, targetStatus, reason);
          showToast({ message: `${job.jobId} reopened as "${targetStatus}".`, type: 'success' });
          closeModal();
          await onSaved?.(updated);
        } catch (err) {
          showToast({ message: err.message || 'Unable to reopen job.', type: 'error' });
          confirmBtn.disabled = false;
        }
      });
    }
  });
}
