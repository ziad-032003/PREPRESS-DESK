/**
 * PREPRESS DESK — job-details.js
 * Dedicated Job Details Workspace with tabbed navigation:
 * Overview | Workflow (Phase 3 live engine) | Attachments | History.
 */

import { icon } from '../components/icons.js';
import { confirmDialog } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { router } from '../core/router.js';
import { state } from '../core/state.js';
import {
  escapeHtml,
  formatDate,
  formatTime,
  getDeadlineState,
  getStatusBadgeClass,
  getPriorityBadgeClass
} from '../core/utilities.js';
import { JOB_STATUSES } from '../core/validation.js';
import {
  getJobById,
  archiveJob,
  restoreJob,
  permanentlyDeleteArchivedJob,
  changeJobStatus
} from '../services/job-service.js';
import { getAttachmentsByJobId } from '../services/attachment-service.js';
import { getActivitiesByJobId, addManualActivityNote } from '../services/activity-service.js';
import { getWorkflowsForJob } from '../services/workflow-service.js';
import { getDeadlineHistoryForJob } from '../services/schedule-service.js';
import { openModal, closeModal } from '../components/modal.js';
import { toLocalDateKey, toLocalTimeKey, formatDurationHoursMinutes } from '../core/utilities.js';
import { openJobFormModal, openReopenJobModal, openCompletionOverrideModal, openOutputDateModal } from './job-form.js';
import { openScheduleJobModal, openChangeDeadlineModal } from './schedule-modal.js';
import { updateJobSchedule } from '../services/job-service.js';
import { openAttachmentModal, renderAttachmentsList } from './attachments.js';
import { renderJobWorkflowSection } from './workflow-engine.js';
import { renderJobReworkTab } from './rework.js';
import { getReworkRecordsForJob } from '../services/rework-service.js';
import { getJobImages, IMAGE_TYPES } from '../services/job-image-service.js';
import { renderImageCardHtml, bindImageCardEvents } from '../components/image-preview.js';
import { exportSingleJobExcel, exportSingleJobPdf } from '../services/export-service.js';

let activeTabByJob = new Map();
let activeWorkflowByJob = new Map();

/**
 * Render the Job Details Workspace for a given job record ID.
 * @param {HTMLElement} container
 * @param {{ subId?: string, tab?: string, wf?: string }} [params={}]
 */
export async function renderJobDetails(container, params = {}) {
  const jobIdParam = params.subId;
  if (!jobIdParam) {
    container.innerHTML = `
      <div class="card">
        <div class="card-body">
          <div class="empty-state">
            <div class="empty-state-icon">${icon('file-text', { size: 22 })}</div>
            <div class="empty-state-title">No job selected</div>
            <div class="empty-state-text">Select a job from All Jobs to open its details workspace.</div>
            <a href="#/jobs" class="btn btn-primary btn-sm mt-2">Go to All Jobs</a>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const [job, attachments, historyLogs, workflows, deadlineHistory, reworks, jobImages] = await Promise.all([
    getJobById(jobIdParam),
    getAttachmentsByJobId(jobIdParam),
    getActivitiesByJobId(jobIdParam, 'desc'),
    getWorkflowsForJob(jobIdParam),
    getDeadlineHistoryForJob(jobIdParam),
    getReworkRecordsForJob(jobIdParam).catch(() => []),
    getJobImages(jobIdParam).catch(() => ({ ARTWORK: null, SETUP: null, preferred: null }))
  ]);

  if (!job) {
    container.innerHTML = `
      <div class="card">
        <div class="card-body">
          <div class="empty-state">
            <div class="empty-state-icon">${icon('alert-triangle', { size: 22 })}</div>
            <div class="empty-state-title">Job record not found</div>
            <div class="empty-state-text">The requested job ID could not be located in IndexedDB.</div>
            <a href="#/jobs" class="btn btn-primary btn-sm mt-2">Back to All Jobs</a>
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (params.tab && ['overview', 'workflow', 'images', 'attachments', 'history', 'rework'].includes(params.tab)) {
    activeTabByJob.set(job.id, params.tab);
  }
  const uploadedImgCount = (jobImages.ARTWORK ? 1 : 0) + (jobImages.SETUP ? 1 : 0);
  if (params.wf) {
    activeWorkflowByJob.set(job.id, params.wf);
  }
  const activeTab = activeTabByJob.get(job.id) || 'overview';

  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const deadlineInfo = getDeadlineState(job);
  const canReopen = job.status === 'Completed' || job.status === 'Cancelled';

  const primaryWf = workflows[0]?.instance || null;
  const primaryPct = primaryWf ? Number(primaryWf.progress?.percent || 0) : 0;

  const statusOptionsHtml = JOB_STATUSES.map((s) => (
    `<option value="${escapeHtml(s)}" ${s === job.status ? 'selected' : ''}>${escapeHtml(s)}</option>`
  )).join('');

  const renderMultiline = (text, fallback) => (
    text && String(text).trim()
      ? `<div class="detail-text">${escapeHtml(text)}</div>`
      : `<div class="detail-text detail-text--empty">${escapeHtml(fallback)}</div>`
  );

  container.innerHTML = `
    <div class="flex items-center justify-between gap-2 mb-3" style="flex-wrap:wrap;">
      <a href="#/jobs" class="btn btn-ghost btn-sm">${icon('chevron-left', { size: 15 })} Back to All Jobs</a>
      <span class="text-muted" style="font-size:0.76rem;">Revision <strong>#${Number(job.revisionNumber || 1)}</strong> · Updated ${escapeHtml(formatDate(job.updatedAt, dateFmt))} at ${escapeHtml(formatTime(job.updatedAt, timeFmt))}</span>
    </div>

    <!-- A. Job Header -->
    <section class="details-header-card" aria-label="Job Header">
      <div class="details-header-top">
        <div style="min-width:0;flex:1;">
          <div class="details-id-row">
            <span class="details-job-code">${escapeHtml(job.jobId)}</span>
            ${job.jobBagNo ? `<a href="#/job-bags?bag=${encodeURIComponent(job.jobBagNo)}" class="badge badge-info mono" style="text-decoration:none;" title="Open Job Bag Group">Bag: ${escapeHtml(job.jobBagNo)}</a>` : ''}
            <span class="badge badge-neutral">${escapeHtml(job.jobType)}</span>
            <span class="badge ${getStatusBadgeClass(job.status)}">${escapeHtml(job.status)}</span>
            <span class="badge ${getPriorityBadgeClass(job.priority)}">${escapeHtml(job.priority)}</span>
            ${deadlineInfo.state !== 'closed'
              ? `<span class="badge ${deadlineInfo.badgeClass}">${escapeHtml(deadlineInfo.label)}</span>`
              : ''}
            ${job.isArchived ? `<span class="badge badge-neutral">Archived</span>` : ''}
          </div>
          <h1 class="details-title">${escapeHtml(job.title)}</h1>
          ${job.linkedParentJobId ? `
            <p class="mt-2" style="font-size:0.8rem;">
              <a href="#/job/${encodeURIComponent(job.linkedParentJobId)}" class="badge badge-info" style="text-decoration:none;font-size:0.75rem;padding:4px 9px;" title="Open linked Artwork Development job">
                ${icon('link', { size: 12 })} Linked with Artwork: <strong class="mono">${escapeHtml(job.linkedParentJobCode || '')}</strong>${job.linkedParentJobTitle ? ` — ${escapeHtml(job.linkedParentJobTitle)}` : ''}
              </a>
            </p>
          ` : ''}
          ${job.linkedChildJobId ? `
            <p class="mt-2" style="font-size:0.8rem;">
              <a href="#/job/${encodeURIComponent(job.linkedChildJobId)}" class="badge badge-primary" style="text-decoration:none;font-size:0.75rem;padding:4px 9px;" title="Open linked CTP Setup job">
                ${icon('link', { size: 12 })} Linked with CTP Setup: <strong class="mono">${escapeHtml(job.linkedChildJobCode || '')}</strong>${job.linkedChildJobTitle ? ` — ${escapeHtml(job.linkedChildJobTitle)}` : ''}
              </a>
            </p>
          ` : ''}
          ${job.duplicatedFromJobCode ? `<p class="text-muted mt-2" style="font-size:0.78rem;">Duplicated from <span class="mono">${escapeHtml(job.duplicatedFromJobCode)}</span></p>` : ''}
        </div>

        <div class="flex items-center gap-2" style="flex-wrap:wrap;">
          <select id="jd-quick-status" class="status-select-inline" aria-label="Quick change job status">
            ${statusOptionsHtml}
          </select>
          <button type="button" class="btn btn-secondary btn-sm" id="jd-edit-btn">
            ${icon('edit', { size: 14 })} Edit
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="jd-duplicate-btn">
            ${icon('copy', { size: 14 })} Duplicate
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="jd-export-xlsx-btn" title="Export Job Report (Excel)">
            ${icon('file-spreadsheet', { size: 14 })} Excel
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="jd-export-pdf-btn" title="Export Job Report (PDF)">
            ${icon('file-text', { size: 14 })} PDF
          </button>
          ${canReopen && !job.isArchived ? `
            <button type="button" class="btn btn-secondary btn-sm" id="jd-reopen-btn">
              ${icon('rotate-ccw', { size: 14 })} Reopen
            </button>
          ` : ''}
          ${job.isArchived ? `
            <button type="button" class="btn btn-primary btn-sm" id="jd-restore-btn">
              ${icon('archive-restore', { size: 14 })} Restore
            </button>
            <button type="button" class="btn btn-danger btn-sm" id="jd-delete-perm-btn">
              ${icon('trash-2', { size: 14 })} Delete Permanently
            </button>
          ` : `
            <button type="button" class="btn btn-danger btn-sm" id="jd-archive-btn">
              ${icon('archive', { size: 14 })} Archive
            </button>
          `}
        </div>
      </div>

      <div class="details-meta-strip">
        <span class="details-meta-item">${icon('user', { size: 14 })} Assigned By: <strong>${escapeHtml(job.assignedBy || '—')}</strong></span>
        <span class="details-meta-item">${icon('tag', { size: 14 })} Source: <strong>${escapeHtml(job.source || '—')}</strong></span>
        <span class="details-meta-item">${icon('calendar', { size: 14 })} Received: <strong>${escapeHtml(formatDate(job.receivedDate, dateFmt))}${job.receivedTime ? ` at ${escapeHtml(formatTime(`${job.receivedDate}T${job.receivedTime}:00`, '12h'))}` : ''}</strong></span>
        ${(() => {
          const hasQty = job.workQuantity !== null && job.workQuantity !== undefined && job.workQuantity !== '';
          const qtyVal = hasQty ? job.workQuantity : (job.status === 'Completed' ? 1 : null);
          return qtyVal !== null ? `<span class="details-meta-item">${icon('layers', { size: 14 })} Work Qty: <strong>${escapeHtml(String(qtyVal))}</strong></span>` : '';
        })()}
        ${job.status === 'Completed' && (job.actualCompletedAt || job.completedAt) ? (() => {
          const outIso = job.actualCompletedAt || job.completedAt;
          const isOutputType = ['CTP Setup', 'Negative Setup', 'Positive Setup'].includes(job.jobType);
          return `<span class="details-meta-item" style="${isOutputType ? 'color:var(--success);' : 'color:var(--text-primary);'}">${icon('check-circle-2', { size: 14 })} ${isOutputType ? 'Output' : 'Completed'}: <strong style="${isOutputType ? 'font-weight:700;' : 'font-weight:400;'}">${escapeHtml(formatDate(outIso, dateFmt))} at ${escapeHtml(formatTime(outIso, '12h'))}</strong></span>`;
        })() : ''}
        <span class="details-meta-item">${icon('clock', { size: 14 })} Deadline: <strong>${job.deadlineDate ? `${escapeHtml(formatDate(job.deadlineDate, dateFmt))}${job.deadlineTime ? ` at ${escapeHtml(job.deadlineTime)}` : ''}` : 'No Deadline'}</strong></span>
        ${primaryWf ? `<span class="details-meta-item">${icon('git-branch', { size: 14 })} Workflow: <strong>${primaryPct}% (${escapeHtml(primaryWf.status)})</strong></span>` : ''}
      </div>
    </section>

    <!-- Workspace Tabs -->
    <div class="view-tabs mb-4" role="tablist" aria-label="Job Workspace Tabs">
      <button type="button" class="view-tab ${activeTab === 'overview' ? 'active' : ''}" data-jd-tab="overview">
        ${icon('file-text', { size: 14 })} <span>Overview</span>
      </button>
      <button type="button" class="view-tab ${activeTab === 'workflow' ? 'active' : ''}" data-jd-tab="workflow">
        ${icon('git-branch', { size: 14 })} <span>Workflow</span>
        <span class="view-tab-count">${primaryWf ? `${primaryPct}%` : '—'}</span>
      </button>
      <button type="button" class="view-tab ${activeTab === 'images' ? 'active' : ''}" data-jd-tab="images">
        ${icon('eye', { size: 14 })} <span>Images</span>
        <span class="view-tab-count">${uploadedImgCount}/2</span>
      </button>
      <button type="button" class="view-tab ${activeTab === 'attachments' ? 'active' : ''}" data-jd-tab="attachments">
        ${icon('paperclip', { size: 14 })} <span>Files</span>
        <span class="view-tab-count">${attachments.length}</span>
      </button>
      <button type="button" class="view-tab ${activeTab === 'history' ? 'active' : ''}" data-jd-tab="history">
        ${icon('history', { size: 14 })} <span>History</span>
        <span class="view-tab-count">${historyLogs.length}</span>
      </button>
      <button type="button" class="view-tab ${activeTab === 'rework' ? 'active' : ''}" data-jd-tab="rework">
        ${icon('wrench', { size: 14 })} <span>Rework &amp; Corrections</span>
        <span class="view-tab-count">${reworks.length}</span>
      </button>
    </div>

    <div id="jd-tab-content"></div>
  `;

  const tabContent = container.querySelector('#jd-tab-content');

  if (activeTab === 'overview') {
    const wfSummaryHtml = primaryWf
      ? `
        <div class="wf-progress-wrap">
          <div class="flex items-center justify-between gap-2 mb-1">
            <strong>${escapeHtml(primaryWf.name)}</strong>
            <span class="badge ${primaryWf.status === 'Completed' ? 'badge-success' : primaryWf.status === 'Blocked' ? 'badge-danger' : 'badge-primary'}">${escapeHtml(primaryWf.status)}</span>
          </div>
          <div class="wf-progress-bar"><div class="wf-progress-fill ${primaryPct === 100 ? 'wf-progress-fill--done' : primaryWf.status === 'Blocked' ? 'wf-progress-fill--blocked' : ''}" style="width:${primaryPct}%;"></div></div>
          <div class="wf-progress-meta">
            <span><strong>${primaryPct}%</strong> · ${primaryWf.progress?.mandatoryCompleted || 0}/${primaryWf.progress?.mandatoryTotal || 0} mandatory steps</span>
            <span>${workflows.length > 1 ? `${workflows.length} stages (incl. linked CTP)` : `Template v${Number(primaryWf.templateVersion || 1)}`}</span>
          </div>
          <div class="mt-2">
            <button type="button" class="btn btn-primary btn-sm" id="jd-open-workflow-btn">${icon('git-branch', { size: 14 })} Open Workflow Execution</button>
          </div>
        </div>
      `
      : `
        <div class="empty-state empty-state--compact">
          <div class="empty-state-icon">${icon('layers', { size: 20 })}</div>
          <div class="empty-state-title">${escapeHtml(job.workflowSummary?.unconfiguredReason || 'Workflow not initialized.')}</div>
          <div class="empty-state-text">Open the Workflow tab to configure or initialize a template for this job.</div>
          <button type="button" class="btn btn-secondary btn-sm mt-2" id="jd-open-workflow-btn">Open Workflow Tab</button>
        </div>
      `;

    tabContent.innerHTML = `
      <div class="details-grid">
        <section class="card">
          <div class="card-header"><h2 class="card-title">${icon('file-text', { size: 16 })} Job Information</h2></div>
          <div class="card-body">
            <div class="detail-block"><div class="detail-label">Job Description</div>${renderMultiline(job.description, 'No description provided.')}</div>
            <div class="detail-block"><div class="detail-label">Additional Instructions</div>${renderMultiline(job.instructions, 'No additional instructions recorded.')}</div>
            <div class="detail-block"><div class="detail-label">Remarks</div>${renderMultiline(job.remarks, 'No remarks recorded.')}</div>
            <div class="key-value-list mt-4" style="padding-top:14px;border-top:1px solid var(--border-color);">
              <div class="key-value-row"><span class="key-value-label">Internal Record ID</span><span class="key-value-value mono" style="font-size:0.74rem;">${escapeHtml(job.id)}</span></div>
              <div class="key-value-row"><span class="key-value-label">Created At</span><span class="key-value-value">${escapeHtml(formatDate(job.createdAt, dateFmt))} · ${escapeHtml(formatTime(job.createdAt, timeFmt))}</span></div>
              <div class="key-value-row"><span class="key-value-label">Last Completed</span><span class="key-value-value">${job.completedAt || job.lastCompletedAt ? `${escapeHtml(formatDate(job.completedAt || job.lastCompletedAt, dateFmt))} · ${escapeHtml(formatTime(job.completedAt || job.lastCompletedAt, timeFmt))}` : '—'}</span></div>
              <div class="key-value-row"><span class="key-value-label">Reopen Count</span><span class="key-value-value tabular-nums">${Number(job.reopenCount || 0)}</span></div>
              ${job.isArchived && job.archivedAt ? `<div class="key-value-row"><span class="key-value-label">Archived At</span><span class="key-value-value">${escapeHtml(formatDate(job.archivedAt, dateFmt))} · ${escapeHtml(formatTime(job.archivedAt, timeFmt))}</span></div>` : ''}
            </div>
          </div>
        </section>

        <div class="flex-col gap-4">
          <section class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('calendar-clock', { size: 16 })} Scheduling &amp; Deadline</h2>
              <span class="badge ${deadlineInfo.badgeClass}">${escapeHtml(deadlineInfo.label)}</span>
            </div>
            <div class="card-body">
              <div class="key-value-list mb-3">
                <div class="key-value-row"><span class="key-value-label">Received Date</span><span class="key-value-value">${escapeHtml(formatDate(job.receivedDate, dateFmt))}${job.receivedTime ? ` · ${escapeHtml(job.receivedTime)}` : ''}</span></div>
                <div class="key-value-row"><span class="key-value-label">Deadline</span><span class="key-value-value">${job.deadlineDate ? `${escapeHtml(formatDate(job.deadlineDate, dateFmt))}${job.deadlineTime ? ` · ${escapeHtml(job.deadlineTime)}` : ''}` : 'No Deadline'}</span></div>
                <div class="key-value-row"><span class="key-value-label">Actual Completion</span><span class="key-value-value">${job.actualCompletedAt || job.completedAt ? `${escapeHtml(formatDate(job.actualCompletedAt || job.completedAt, dateFmt))} · ${escapeHtml(formatTime(job.actualCompletedAt || job.completedAt, timeFmt))}` : '—'}</span></div>
                <div class="key-value-row"><span class="key-value-label">Scheduled Start</span><span class="key-value-value">${job.scheduledStartDate ? `${escapeHtml(formatDate(job.scheduledStartDate, dateFmt))}${job.scheduledStartTime ? ` · ${escapeHtml(job.scheduledStartTime)}` : ''}` : 'Unscheduled'}</span></div>
                <div class="key-value-row"><span class="key-value-label">Scheduled End</span><span class="key-value-value">${job.scheduledEndDate ? `${escapeHtml(formatDate(job.scheduledEndDate, dateFmt))}${job.scheduledEndTime ? ` · ${escapeHtml(job.scheduledEndTime)}` : ''}` : '—'}</span></div>
                <div class="key-value-row"><span class="key-value-label">Expected Duration</span><span class="key-value-value">${job.expectedDurationMinutes ? `${job.expectedDurationMinutes} min` : '—'}</span></div>
              </div>
              ${job.schedulingNotes ? `<div class="detail-block mb-3"><div class="detail-label">Scheduling Notes</div><div class="detail-text">${escapeHtml(job.schedulingNotes)}</div></div>` : ''}
              <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                <button type="button" class="btn btn-primary btn-sm" id="jd-schedule-btn">${icon('calendar-clock', { size: 13 })} ${job.scheduledStartDate ? 'Edit Schedule' : 'Set Schedule'}</button>
                <button type="button" class="btn btn-secondary btn-sm" id="jd-change-dl-btn">${icon('clock', { size: 13 })} Change Deadline</button>
                ${job.scheduledStartDate ? `<button type="button" class="btn btn-ghost btn-sm" id="jd-clear-sch-btn" style="color:var(--danger);">Clear Schedule</button>` : ''}
              </div>
              ${deadlineHistory.length > 0 ? `
                <div class="mt-3 pt-3" style="border-top:1px dashed var(--border-color);padding-top:10px;">
                  <div class="detail-label">Deadline History (${deadlineHistory.length})</div>
                  ${deadlineHistory.map((dh) => `
                    <div class="text-muted" style="font-size:0.74rem;margin-top:4px;">
                      • <strong>${escapeHtml(dh.previousDeadlineDate || 'None')}</strong> → <strong>${escapeHtml(dh.newDeadlineDate || 'None')}</strong> (${escapeHtml(formatDate(dh.changedAt, dateFmt))})${dh.reason ? ` — ${escapeHtml(dh.reason)}` : ''}
                    </div>
                  `).join('')}
                </div>
              ` : ''}
            </div>
          </section>

          <section class="card">
            <div class="card-header"><h2 class="card-title">${icon('git-branch', { size: 16 })} Workflow Progress</h2></div>
            <div class="card-body">${wfSummaryHtml}</div>
          </section>

          <section class="card">
            <div class="card-header">
              <h2 class="card-title">${icon('paperclip', { size: 16 })} Attachments (${attachments.length})</h2>
              <button type="button" class="btn btn-ghost btn-sm" id="jd-open-files-btn">Manage Files ${icon('arrow-right', { size: 13 })}</button>
            </div>
            <div class="card-body">
              ${attachments.length === 0
                ? '<p class="text-muted" style="font-size:0.82rem;">No attachments added.</p>'
                : `<p class="text-secondary" style="font-size:0.82rem;">${attachments.length} link-based reference(s) attached to this job.</p>`}
            </div>
          </section>
        </div>
      </div>
    `;

    tabContent.querySelector('#jd-open-workflow-btn')?.addEventListener('click', () => {
      activeTabByJob.set(job.id, 'workflow');
      renderJobDetails(container, params);
    });
    tabContent.querySelector('#jd-open-files-btn')?.addEventListener('click', () => {
      activeTabByJob.set(job.id, 'attachments');
      renderJobDetails(container, params);
    });
    tabContent.querySelector('#jd-schedule-btn')?.addEventListener('click', () => {
      openScheduleJobModal(job, { onSaved: () => renderJobDetails(container, params) });
    });
    tabContent.querySelector('#jd-change-dl-btn')?.addEventListener('click', () => {
      openChangeDeadlineModal(job, { onSaved: () => renderJobDetails(container, params) });
    });
    tabContent.querySelector('#jd-clear-sch-btn')?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: `Clear Schedule for ${job.jobId}?`,
        message: 'Removes scheduled start/end dates. The original deadline stays intact.',
        confirmLabel: 'Clear Schedule',
        variant: 'danger'
      });
      if (!ok) return;
      await updateJobSchedule(job.id, {});
      showToast({ message: 'Schedule cleared.', type: 'info' });
      await renderJobDetails(container, params);
    });
  } else if (activeTab === 'workflow') {
    await renderJobWorkflowSection(tabContent, job, {
      selectedWorkflowId: activeWorkflowByJob.get(job.id) || null,
      onJobUpdated: async (wfId) => {
        if (wfId) activeWorkflowByJob.set(job.id, wfId);
        await renderJobDetails(container, params);
      }
    });
  } else if (activeTab === 'attachments') {
    tabContent.innerHTML = `
      <section class="card">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('paperclip', { size: 16 })} Attachments &amp; References (${attachments.length})</h2>
            <p class="card-subtitle">External URLs and descriptive local reference paths (files are not uploaded into IndexedDB).</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="jd-add-attachment-btn">
            ${icon('plus', { size: 14 })} Add Attachment
          </button>
        </div>
        <div class="card-body" id="jd-attachments-list"></div>
      </section>
    `;
    renderAttachmentsList(tabContent.querySelector('#jd-attachments-list'), job, attachments, {
      onChanged: () => renderJobDetails(container, params)
    });
    tabContent.querySelector('#jd-add-attachment-btn')?.addEventListener('click', () => {
      openAttachmentModal(job, { onSaved: () => renderJobDetails(container, params) });
    });
  } else if (activeTab === 'history') {
    const stepLookup = new Map();
    const stepOptions = [];
    for (const wf of workflows) {
      for (const s of wf.steps) {
        stepLookup.set(s.id, `${s.stepNumber}. ${s.title}`);
        stepOptions.push({ id: s.id, wfId: wf.instance.id, label: `[${wf.instance.isPrimary ? 'Primary' : 'Linked'}] ${s.stepNumber}. ${s.title}` });
      }
    }

    let selectedCategory = 'all';
    const CATEGORY_FILTERS = [
      { key: 'all', label: 'All Activities' },
      { key: 'job', label: 'Job Activities' },
      { key: 'workflow', label: 'Workflow Activities' },
      { key: 'timer', label: 'Timer Activities' },
      { key: 'approval', label: 'Approval Activities' },
      { key: 'manual', label: 'Manual Notes' }
    ];

    const renderHistorySection = () => {
      const visibleLogs = selectedCategory === 'all'
        ? historyLogs
        : historyLogs.filter((l) => (l.category || 'job') === selectedCategory);

      const listHtml = visibleLogs.length === 0
        ? `<div class="empty-state empty-state--compact"><div class="empty-state-icon">${icon('history', { size: 20 })}</div><div class="empty-state-title">No matching activities for this job.</div></div>`
        : `<div class="list-stack">${visibleLogs.map((entry) => {
          const stepLabel = entry.workflowStepId ? (stepLookup.get(entry.workflowStepId) || entry.metadata?.stepTitle || '') : (entry.metadata?.stepTitle || '');
          return `
            <div class="activity-row">
              <span class="activity-dot" aria-hidden="true"></span>
              <div class="list-item-main" style="flex:1;">
                <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;">
                  <div class="list-item-title">
                    ${escapeHtml(entry.title || entry.eventType)}
                    <span class="badge badge-neutral" style="font-size:0.64rem;margin-left:5px;">${escapeHtml(entry.eventType)}</span>
                    ${entry.isManuallyAdjusted ? '<span class="badge badge-warning" style="font-size:0.64rem;">Manually Adjusted</span>' : ''}
                  </div>
                  <span class="text-muted mono" style="font-size:0.73rem;">${escapeHtml(formatDate(entry.date, dateFmt))} · ${escapeHtml(formatTime(entry.timestamp, timeFmt, true))}</span>
                </div>
                <div class="list-item-meta">${escapeHtml(entry.description)}</div>
                <div class="list-item-meta flex items-center gap-3" style="flex-wrap:wrap;">
                  ${stepLabel ? `<span>Step: <strong>${escapeHtml(stepLabel)}</strong></span>` : ''}
                  ${typeof entry.durationSeconds === 'number' ? `<span class="step-time-chip" style="padding:1px 6px;font-size:0.68rem;">${formatDurationHoursMinutes(entry.durationSeconds)}</span>` : ''}
                </div>
              </div>
            </div>
          `;
        }).join('')}</div>`;

      tabContent.innerHTML = `
        <section class="card">
          <div class="card-header">
            <div class="card-title-group">
              <h2 class="card-title">${icon('history', { size: 16 })} Activity Log (${historyLogs.length})</h2>
              <p class="card-subtitle">All events strictly recorded for ${escapeHtml(job.jobId)} — newest first.</p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="jd-add-note-btn">
              ${icon('plus', { size: 14 })} Add Activity Note
            </button>
          </div>
          <div class="card-body">
            <div class="flex items-center gap-2 mb-4" style="flex-wrap:wrap;">
              ${CATEGORY_FILTERS.map((f) => `<button type="button" class="btn ${selectedCategory === f.key ? 'btn-primary' : 'btn-secondary'} btn-sm" data-hist-cat="${f.key}" style="height:30px;font-size:0.74rem;">${f.label}</button>`).join('')}
            </div>
            ${listHtml}
          </div>
        </section>
      `;

      tabContent.querySelectorAll('[data-hist-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedCategory = btn.dataset.histCat;
          renderHistorySection();
        });
      });

      tabContent.querySelector('#jd-add-note-btn')?.addEventListener('click', () => {
        openModal({
          title: `Add Activity Note — ${job.jobId}`,
          subtitle: 'Permanent manual entry saved in the shared activityLogs store.',
          size: 'md',
          content: `
            <div id="mn-err" class="callout callout--warning mb-3 hidden"><span id="mn-err-text"></span></div>
            <div class="form-grid">
              <div class="form-field form-field--full">
                <label class="form-label" for="mn-title">Note Title <span class="required-mark">*</span></label>
                <input id="mn-title" type="text" class="form-control" placeholder="e.g., Client confirmed Pantone code">
              </div>
              <div class="form-field form-field--full">
                <label class="form-label" for="mn-desc">Note Description <span class="required-mark">*</span></label>
                <textarea id="mn-desc" class="form-control" rows="3" placeholder="Details of communication, proofing, or production note…"></textarea>
              </div>
              <div class="form-field form-field--full">
                <label class="form-label" for="mn-step">Related Workflow Step (optional)</label>
                <select id="mn-step" class="form-control">
                  <option value="">— None —</option>
                  ${stepOptions.map((o) => `<option value="${escapeHtml(o.id)}" data-wf-id="${escapeHtml(o.wfId)}">${escapeHtml(o.label)}</option>`).join('')}
                </select>
              </div>
              <div class="form-field">
                <label class="form-label" for="mn-date">Activity Date</label>
                <input id="mn-date" type="date" class="form-control" value="${escapeHtml(toLocalDateKey())}">
              </div>
              <div class="form-field">
                <label class="form-label" for="mn-time">Activity Time</label>
                <input id="mn-time" type="time" class="form-control" value="${escapeHtml(toLocalTimeKey())}">
              </div>
            </div>
          `,
          footerHtml: `
            <button type="button" class="btn btn-secondary" data-mn-cancel>Cancel</button>
            <button type="button" class="btn btn-primary" data-mn-save>Save Note</button>
          `,
          onMount: (dialog) => {
            dialog.querySelector('[data-mn-cancel]')?.addEventListener('click', closeModal);
            const saveBtn = dialog.querySelector('[data-mn-save]');
            saveBtn?.addEventListener('click', async () => {
              const stepSel = dialog.querySelector('#mn-step');
              const opt = stepSel.selectedOptions[0];
              saveBtn.disabled = true;
              try {
                await addManualActivityNote({
                  job,
                  workflowInstanceId: opt?.dataset?.wfId || null,
                  workflowStepId: stepSel.value || null,
                  stepTitle: stepSel.value ? opt.textContent : '',
                  title: dialog.querySelector('#mn-title').value,
                  description: dialog.querySelector('#mn-desc').value,
                  localDate: dialog.querySelector('#mn-date').value,
                  localTime: dialog.querySelector('#mn-time').value
                });
                closeModal();
                showToast({ message: 'Manual activity note added.', type: 'success' });
                await renderJobDetails(container, params);
              } catch (err) {
                dialog.querySelector('#mn-err-text').textContent = err.message || 'Unable to save note.';
                dialog.querySelector('#mn-err').classList.remove('hidden');
                saveBtn.disabled = false;
              }
            });
          }
        });
      });
    };

    renderHistorySection();
  } else if (activeTab === 'images') {
    tabContent.innerHTML = `
      <section class="card">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('eye', { size: 16 })} Job Artwork &amp; Setup Images</h2>
            <p class="card-subtitle">Independently manage the Artwork Image and Setup Image for <strong>${escapeHtml(job.jobId)}</strong>. Stored securely as IndexedDB Blobs.</p>
          </div>
          <span class="badge badge-neutral">${uploadedImgCount} / 2 Uploaded</span>
        </div>
        <div class="card-body">
          <div class="job-img-grid">
            ${renderImageCardHtml({ jobId: job.id, imageType: IMAGE_TYPES.ARTWORK, record: jobImages.ARTWORK })}
            ${renderImageCardHtml({ jobId: job.id, imageType: IMAGE_TYPES.SETUP, record: jobImages.SETUP })}
          </div>
        </div>
      </section>
    `;
    bindImageCardEvents(tabContent, {
      job,
      imagesMapObj: jobImages,
      onChanged: () => renderJobDetails(container, params)
    });
  } else if (activeTab === 'rework') {
    await renderJobReworkTab(tabContent, job, {
      onChanged: () => renderJobDetails(container, params)
    });
  }

  // Tab switch listeners
  container.querySelectorAll('[data-jd-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTabByJob.set(job.id, btn.dataset.jdTab);
      renderJobDetails(container, params);
    });
  });

  // Quick status dropdown (with Phase 3 mandatory workflow completion guard!)
  const statusSelect = container.querySelector('#jd-quick-status');
  statusSelect?.addEventListener('change', async () => {
    const nextStatus = statusSelect.value;
    if (nextStatus === job.status) return;

    if (nextStatus === 'Completed') {
      openOutputDateModal(job, {
        note: 'Completed from Job Details',
        onSaved: () => renderJobDetails(container, params),
        onCancel: () => { statusSelect.value = job.status; }
      });
      return;
    }

    if (nextStatus === 'Cancelled') {
      const ok = await confirmDialog({
        title: `Cancel ${job.jobId}?`,
        message: `Mark "${job.title}" as Cancelled? The record and history will be preserved.`,
        confirmLabel: 'Cancel Job',
        variant: 'danger'
      });
      if (!ok) {
        statusSelect.value = job.status;
        return;
      }
    }

    try {
      await changeJobStatus(job.id, nextStatus, 'Updated from Job Details');
      showToast({ message: `${job.jobId} status changed to "${nextStatus}".`, type: 'success' });
      await renderJobDetails(container, params);
    } catch (err) {
      if (err.code === 'COMPLETION_BLOCKED') {
        openCompletionOverrideModal(job, err.completionBlockers || [], {
          onSaved: () => renderJobDetails(container, params),
          onCancel: () => { statusSelect.value = job.status; }
        });
        return;
      }
      statusSelect.value = job.status;
      showToast({ message: err.message || 'Status update failed.', type: 'error' });
    }
  });

  // Header actions
  container.querySelector('#jd-edit-btn')?.addEventListener('click', () => {
    openJobFormModal({ mode: 'edit', job, onSaved: () => renderJobDetails(container, params) });
  });
  container.querySelector('#jd-duplicate-btn')?.addEventListener('click', () => {
    openJobFormModal({
      mode: 'duplicate',
      job,
      onSaved: (newJob, openedDetails) => {
        if (!openedDetails) router.navigate(`job/${newJob.id}`);
      }
    });
  });
  container.querySelector('#jd-export-xlsx-btn')?.addEventListener('click', async () => {
    try {
      const res = await exportSingleJobExcel(job.id);
      showToast({ title: 'Job Report Exported', message: `${res.filename} (${res.sheetCount} sheet(s)).`, type: 'success' });
    } catch (err) {
      showToast({ message: err?.message || 'Excel export failed.', type: 'error' });
    }
  });
  container.querySelector('#jd-export-pdf-btn')?.addEventListener('click', async () => {
    try {
      const res = await exportSingleJobPdf(job.id);
      showToast({ title: 'Job PDF Exported', message: `${res.filename} downloaded.`, type: 'success' });
    } catch (err) {
      showToast({ message: err?.message || 'PDF export failed.', type: 'error' });
    }
  });
  container.querySelector('#jd-reopen-btn')?.addEventListener('click', () => {
    openReopenJobModal(job, { onSaved: () => renderJobDetails(container, params) });
  });
  container.querySelector('#jd-archive-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `Archive ${job.jobId}?`,
      message: `"${job.title}" will be hidden from Active Jobs. All records, workflows, attachments, and history stay preserved.`,
      confirmLabel: 'Archive Job',
      variant: 'danger'
    });
    if (!ok) return;
    await archiveJob(job.id);
    showToast({ message: `${job.jobId} archived.`, type: 'success' });
    await renderJobDetails(container, params);
  });
  container.querySelector('#jd-restore-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `Restore ${job.jobId}?`,
      message: `Restore "${job.title}" back into Active Jobs?`,
      confirmLabel: 'Restore Job'
    });
    if (!ok) return;
    await restoreJob(job.id);
    showToast({ message: `${job.jobId} restored.`, type: 'success' });
    await renderJobDetails(container, params);
  });
  container.querySelector('#jd-delete-perm-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `Permanently Delete ${job.jobId}?`,
      message: `This will permanently delete "${job.title}" along with its linked workflow, time sessions, images, and rework records. A deletion audit entry will be preserved and ${job.jobId} will never be reused. This cannot be undone.`,
      confirmLabel: 'Delete Permanently',
      variant: 'danger'
    });
    if (!ok) return;
    try {
      await permanentlyDeleteArchivedJob(job.id);
      showToast({ message: `${job.jobId} permanently deleted (audit entry saved).`, type: 'info' });
      router.navigate('jobs', { filter: 'archived' });
    } catch (err) {
      showToast({ message: err.message || 'Permanent delete failed.', type: 'error' });
    }
  });
}
