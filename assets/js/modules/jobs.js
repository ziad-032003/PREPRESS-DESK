/**
 * PREPRESS DESK — jobs.js
 * Complete Phase 2 All Jobs management page: Active/Archived/All views,
 * real-time search, multi-filter toolbar, sorting, pagination & full row actions.
 */

import { icon } from '../components/icons.js';
import { createDataTable } from '../components/table.js';
import { confirmDialog } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { state } from '../core/state.js';
import { router } from '../core/router.js';
import {
  escapeHtml,
  formatDate,
  formatTime,
  getDeadlineState,
  getDaysRemainingInfo,
  getStatusBadgeClass,
  getPriorityBadgeClass,
  debounce
} from '../core/utilities.js';
import { openScheduleJobModal } from './schedule-modal.js';
import { JOB_STATUSES, JOB_PRIORITIES } from '../core/validation.js';
import {
  getAllJobs,
  filterAndSortJobs,
  archiveJob,
  restoreJob,
  changeJobStatus,
  permanentlyDeleteArchivedJob
} from '../services/job-service.js';
import { getJobSettings } from '../services/settings-service.js';
import { getJobImagesMap } from '../services/job-image-service.js';
import { renderJobThumbnailHtml, openImagePreviewModal } from '../components/image-preview.js';
import { exportAllJobsExcel } from '../services/export-service.js';
import {
  openJobFormModal,
  openStatusChangeModal,
  openReopenJobModal
} from './job-form.js';

const viewState = {
  tab: 'active', // 'active' | 'archived' | 'all'
  query: '',
  jobType: '',
  status: '',
  priority: '',
  source: '',
  deadlineCondition: '',
  receivedFrom: '',
  receivedTo: '',
  deadlineFrom: '',
  deadlineTo: '',
  preset: '',
  sortBy: 'newest',
  page: 1,
  pageSize: 12,
  selectedIds: new Set()
};

function buildUniqueOptions(configuredNames, existingValues) {
  const seen = new Set();
  const list = [];
  for (const name of [...configuredNames, ...existingValues]) {
    const clean = String(name || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    list.push(clean);
  }
  return list;
}

/**
 * Render the All Jobs management page.
 * @param {HTMLElement} container
 * @param {object} [params={}]
 */
export async function renderJobs(container, params = {}) {
  // Apply URL query parameters coming from header search or dashboard quick actions
  if (typeof params.q === 'string') {
    viewState.query = params.q;
    viewState.page = 1;
  }
  if (typeof params.filter === 'string') {
    viewState.preset = params.filter;
    if (params.filter === 'archived') {
      viewState.tab = 'archived';
      viewState.preset = '';
    } else if (params.filter === 'pending') {
      viewState.tab = 'active';
    } else if (params.filter === 'in-progress') {
      viewState.tab = 'active';
      viewState.status = 'In Progress';
      viewState.preset = '';
    } else if (params.filter === 'overdue') {
      viewState.tab = 'active';
    }
    viewState.page = 1;
  } else if (Object.keys(params).length === 0) {
    viewState.preset = '';
  }

  let [allJobs, jobSettingsRes, imagesMap] = await Promise.all([
    getAllJobs({ includeArchived: true }),
    getJobSettings(),
    getJobImagesMap()
  ]);

  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';

  const typeChoices = buildUniqueOptions(
    jobSettingsRes.value.jobTypes.map((jt) => jt.name),
    allJobs.map((j) => j.jobType)
  );
  const sourceChoices = buildUniqueOptions(
    jobSettingsRes.value.jobSources.map((s) => s.name),
    allJobs.map((j) => j.source)
  );

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">All Jobs</h1>
        <p class="page-subtitle">Register, search, filter, update, duplicate, archive, and track all prepress jobs.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="jobs-export-xlsx-btn">
          ${icon('file-spreadsheet', { size: 14 })} Export Excel
        </button>
        <button type="button" class="btn btn-secondary btn-sm" id="jobs-refresh-btn">
          ${icon('refresh-cw', { size: 14 })} Refresh
        </button>
        <button type="button" class="btn btn-primary btn-sm" id="jobs-new-btn">
          ${icon('plus', { size: 15 })} New Job
        </button>
      </div>
    </div>

    <!-- Active / Archived / All Tabs -->
    <div class="flex items-center justify-between gap-3 mb-4" style="flex-wrap:wrap;">
      <div class="view-tabs" role="tablist" aria-label="Job list scope">
        <button type="button" class="view-tab ${viewState.tab === 'active' ? 'active' : ''}" data-jobs-tab="active">
          <span>Active Jobs</span>
          <span class="view-tab-count" id="tab-count-active">0</span>
        </button>
        <button type="button" class="view-tab ${viewState.tab === 'archived' ? 'active' : ''}" data-jobs-tab="archived">
          <span>Archived Jobs</span>
          <span class="view-tab-count" id="tab-count-archived">0</span>
        </button>
        <button type="button" class="view-tab ${viewState.tab === 'all' ? 'active' : ''}" data-jobs-tab="all">
          <span>All Records</span>
          <span class="view-tab-count" id="tab-count-all">0</span>
        </button>
      </div>

      <div id="jobs-preset-banner" class="hidden"></div>
    </div>

    <!-- Search & Multi-Filter Card -->
    <section class="card mb-4" aria-label="Search and Filters">
      <div class="card-body filter-toolbar">
        <div class="filter-top-row">
          <div class="filter-search-wrap">
            <span class="filter-search-icon">${icon('search', { size: 16 })}</span>
            <input
              id="jobs-search-input"
              type="search"
              class="filter-search-input"
              placeholder="Search by Job ID, Job Bag No., Title, Assigned By, Job Type, or Description…"
              value="${escapeHtml(viewState.query)}"
              aria-label="Search jobs"
            >
            <button type="button" id="jobs-reset-search-btn" class="filter-clear-search" title="Reset search" aria-label="Reset search">
              ${icon('x', { size: 14 })}
            </button>
          </div>
          <select id="jobs-sort-select" class="filter-select" aria-label="Sort jobs" style="min-width:175px;">
            <option value="newest" ${viewState.sortBy === 'newest' ? 'selected' : ''}>Sort: Newest First</option>
            <option value="oldest" ${viewState.sortBy === 'oldest' ? 'selected' : ''}>Sort: Oldest First</option>
            <option value="received-date" ${viewState.sortBy === 'received-date' ? 'selected' : ''}>Sort: Received Date</option>
            <option value="deadline-asc" ${viewState.sortBy === 'deadline-asc' ? 'selected' : ''}>Sort: Earliest Deadline</option>
            <option value="deadline-desc" ${viewState.sortBy === 'deadline-desc' ? 'selected' : ''}>Sort: Latest Deadline</option>
            <option value="scheduled-start" ${viewState.sortBy === 'scheduled-start' ? 'selected' : ''}>Sort: Scheduled Start</option>
            <option value="priority" ${viewState.sortBy === 'priority' ? 'selected' : ''}>Sort: Priority</option>
            <option value="title" ${viewState.sortBy === 'title' ? 'selected' : ''}>Sort: Job Title</option>
          </select>
          <button type="button" class="btn btn-secondary btn-sm" id="jobs-clear-filters-btn">
            ${icon('filter', { size: 14 })} Clear Filters
          </button>
        </div>

        <div class="filter-grid">
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-type">Job Type</label>
            <select id="jf-filter-type" class="filter-select">
              <option value="">All Job Types</option>
              ${typeChoices.map((t) => `<option value="${escapeHtml(t)}" ${viewState.jobType === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-status">Status</label>
            <select id="jf-filter-status" class="filter-select">
              <option value="">All Statuses</option>
              ${JOB_STATUSES.map((s) => `<option value="${escapeHtml(s)}" ${viewState.status === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-priority">Priority</label>
            <select id="jf-filter-priority" class="filter-select">
              <option value="">All Priorities</option>
              ${JOB_PRIORITIES.map((p) => `<option value="${escapeHtml(p)}" ${viewState.priority === p ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-source">Job Source</label>
            <select id="jf-filter-source" class="filter-select">
              <option value="">All Sources</option>
              ${sourceChoices.map((s) => `<option value="${escapeHtml(s)}" ${viewState.source === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-dlcond">Deadline Condition</label>
            <select id="jf-filter-dlcond" class="filter-select">
              <option value="">All Conditions</option>
              <option value="due-today" ${viewState.deadlineCondition === 'due-today' ? 'selected' : ''}>Due Today</option>
              <option value="due-tomorrow" ${viewState.deadlineCondition === 'due-tomorrow' ? 'selected' : ''}>Due Tomorrow</option>
              <option value="due-this-week" ${viewState.deadlineCondition === 'due-this-week' ? 'selected' : ''}>Due This Week</option>
              <option value="upcoming" ${viewState.deadlineCondition === 'upcoming' ? 'selected' : ''}>Upcoming</option>
              <option value="overdue" ${viewState.deadlineCondition === 'overdue' ? 'selected' : ''}>Overdue</option>
              <option value="completed-on-time" ${viewState.deadlineCondition === 'completed-on-time' ? 'selected' : ''}>Completed On Time</option>
              <option value="completed-late" ${viewState.deadlineCondition === 'completed-late' ? 'selected' : ''}>Completed Late</option>
              <option value="no-deadline" ${viewState.deadlineCondition === 'no-deadline' ? 'selected' : ''}>No Deadline</option>
            </select>
          </div>
        </div>

        <div class="filter-date-grid">
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-recv-from">Received From</label>
            <input id="jf-filter-recv-from" type="date" class="filter-date-input" value="${escapeHtml(viewState.receivedFrom)}">
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-recv-to">Received To</label>
            <input id="jf-filter-recv-to" type="date" class="filter-date-input" value="${escapeHtml(viewState.receivedTo)}">
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-due-from">Deadline From</label>
            <input id="jf-filter-due-from" type="date" class="filter-date-input" value="${escapeHtml(viewState.deadlineFrom)}">
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="jf-filter-due-to">Deadline To</label>
            <input id="jf-filter-due-to" type="date" class="filter-date-input" value="${escapeHtml(viewState.deadlineTo)}">
          </div>
        </div>

        <div class="filter-summary-bar">
          <span id="jobs-result-count">Loading jobs…</span>
          <span>Live query from IndexedDB (<code>jobs</code> store)</span>
        </div>
      </div>
    </section>

    <!-- Bulk Action Bar (appears when 1+ jobs selected across Active/Archived/All) -->
    <div id="jobs-bulk-bar" class="bulk-action-bar hidden" role="region" aria-label="Bulk actions"></div>

    <!-- Data Table Card -->
    <section class="card jobs-table" aria-label="Jobs Table">
      <div id="jobs-table-section"></div>
    </section>
  `;

  const reloadAndRenderTable = async (refetchFromDb = false) => {
    if (refetchFromDb) {
      [allJobs, imagesMap] = await Promise.all([
        getAllJobs({ includeArchived: true }),
        getJobImagesMap()
      ]);
    }

    const activeCount = allJobs.filter((j) => !j.isArchived).length;
    const archivedCount = allJobs.filter((j) => j.isArchived).length;

    container.querySelector('#tab-count-active').textContent = String(activeCount);
    container.querySelector('#tab-count-archived').textContent = String(archivedCount);
    container.querySelector('#tab-count-all').textContent = String(allJobs.length);

    container.querySelectorAll('[data-jobs-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.jobsTab === viewState.tab);
    });

    const presetBanner = container.querySelector('#jobs-preset-banner');
    if (viewState.preset) {
      presetBanner.classList.remove('hidden');
      const label = viewState.preset === 'pending'
        ? 'Showing Pending Jobs (Assigned / On Hold)'
        : viewState.preset === 'overdue'
          ? 'Showing Overdue Jobs'
          : `Filter preset: ${viewState.preset}`;
      presetBanner.innerHTML = `<span class="badge badge-primary">${escapeHtml(label)} <button type="button" id="clear-preset-btn" style="border:0;background:transparent;color:inherit;padding:0 0 0 4px;font-weight:700;" aria-label="Clear preset">×</button></span>`;
      presetBanner.querySelector('#clear-preset-btn')?.addEventListener('click', () => {
        viewState.preset = '';
        reloadAndRenderTable(false);
      });
    } else {
      presetBanner.classList.add('hidden');
      presetBanner.innerHTML = '';
    }

    const scopedJobs = viewState.tab === 'archived'
      ? allJobs.filter((j) => j.isArchived)
      : viewState.tab === 'active'
        ? allJobs.filter((j) => !j.isArchived)
        : allJobs;

    const filtered = filterAndSortJobs(scopedJobs, viewState);
    // Keep only selected IDs that still exist in current scoped view
    const scopedIdSet = new Set(scopedJobs.map((j) => j.id));
    for (const sid of [...viewState.selectedIds]) {
      if (!scopedIdSet.has(sid)) viewState.selectedIds.delete(sid);
    }

    const resultCountEl = container.querySelector('#jobs-result-count');
    if (resultCountEl) {
      resultCountEl.innerHTML = `Showing <strong>${filtered.length}</strong> of <strong>${scopedJobs.length}</strong> ${viewState.tab === 'archived' ? 'archived' : viewState.tab === 'active' ? 'active' : 'total'} jobs`;
    }

    const hasFiltersActive = Boolean(
      viewState.query || viewState.jobType || viewState.status || viewState.priority
      || viewState.source || viewState.receivedFrom || viewState.receivedTo
      || viewState.deadlineFrom || viewState.deadlineTo || viewState.preset
    );

    const emptyTitle = scopedJobs.length === 0
      ? (viewState.tab === 'archived' ? 'No archived jobs.' : 'No jobs found.')
      : 'No matching records.';

    const emptyText = scopedJobs.length === 0
      ? (viewState.tab === 'archived'
        ? 'Archived jobs are preserved safely and will appear here.'
        : 'Click "+ New Job" to register your first prepress production job.')
      : (hasFiltersActive
        ? 'Try clearing or adjusting your search query and filters.'
        : 'No jobs match the current scope.');

    const tableMount = container.querySelector('#jobs-table-section');
    if (!tableMount) return;
    tableMount.innerHTML = '';

    const pageStartForHeader = (Math.min(viewState.page, Math.max(1, Math.ceil(filtered.length / viewState.pageSize))) - 1) * viewState.pageSize;
    const headerSlice = filtered.slice(pageStartForHeader, pageStartForHeader + viewState.pageSize);
    const allVisibleSelected = headerSlice.length > 0 && headerSlice.every((j) => viewState.selectedIds.has(j.id));

    const tableEl = createDataTable({
      columns: [
        {
          key: 'select',
          label: '',
          className: 'bulk-select-cell',
          headerHtml: `<input type="checkbox" id="jobs-select-all" class="bulk-checkbox" ${allVisibleSelected ? 'checked' : ''} aria-label="Select all visible jobs" title="Select all jobs on this page">`,
          render: (job) => `<input type="checkbox" class="bulk-checkbox" data-job-select="${escapeHtml(job.id)}" ${viewState.selectedIds.has(job.id) ? 'checked' : ''} aria-label="Select ${escapeHtml(job.jobId)}">`
        },
        {
          key: 'jobId',
          label: 'Job ID',
          sortable: true,
          render: (job) => `
            <a href="#/job/${encodeURIComponent(job.id)}" class="job-code-link">${escapeHtml(job.jobId)}</a>
            ${job.jobBagNo ? `<div><a href="#/job-bags?bag=${encodeURIComponent(job.jobBagNo)}" class="badge badge-neutral mono" style="margin-top:3px;font-size:0.65rem;text-decoration:none;" title="View Job Bag Group">Bag: ${escapeHtml(job.jobBagNo)}</a></div>` : ''}
            ${job.isArchived ? '<div><span class="badge badge-neutral" style="margin-top:3px;font-size:0.65rem;">Archived</span></div>' : ''}
          `
        },
        {
          key: 'title',
          label: 'Job Title',
          sortable: true,
          className: 'job-title-cell',
          render: (job) => `
            <div class="job-title-with-thumb">
              ${renderJobThumbnailHtml({
                imageEntry: imagesMap.get(job.id) || null,
                jobId: job.id,
                jobCode: job.jobId,
                jobTitle: job.title,
                size: 50
              })}
              <div style="min-width:0;flex:1;">
                <div class="flex items-center gap-1" style="flex-wrap:wrap;">
                  <a href="#/job/${encodeURIComponent(job.id)}" class="job-title-link" title="${escapeHtml(job.title)}">${escapeHtml(job.title)}</a>
                  ${(() => {
                    const hasQty = job.workQuantity !== null && job.workQuantity !== undefined && job.workQuantity !== '';
                    const qtyVal = hasQty ? job.workQuantity : (job.status === 'Completed' ? 1 : null);
                    return qtyVal !== null ? `<span class="badge badge-neutral" style="font-size:0.65rem;font-weight:700;padding:1px 6px;" title="Work Quantity">Qty: ${escapeHtml(String(qtyVal))}</span>` : '';
                  })()}
                </div>
                <div class="job-row-meta" title="${escapeHtml(job.source || '')}">${escapeHtml(job.source || '—')}</div>
                ${job.linkedParentJobId ? `
                  <div style="margin-top:3px;">
                    <a href="#/job/${encodeURIComponent(job.linkedParentJobId)}" class="badge badge-info" style="font-size:0.63rem;text-decoration:none;max-width:100%;display:inline-block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom;" title="Open linked Artwork job: ${escapeHtml(job.linkedParentJobCode || '')} — ${escapeHtml(job.linkedParentJobTitle || '')}">
                      ← Artwork: ${escapeHtml(job.linkedParentJobCode || '')}${job.linkedParentJobTitle ? ` · ${escapeHtml(job.linkedParentJobTitle)}` : ''}
                    </a>
                  </div>
                ` : ''}
                ${job.linkedChildJobId ? `
                  <div style="margin-top:3px;">
                    <a href="#/job/${encodeURIComponent(job.linkedChildJobId)}" class="badge badge-primary" style="font-size:0.63rem;text-decoration:none;max-width:100%;display:inline-block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom;" title="Open linked CTP job: ${escapeHtml(job.linkedChildJobCode || '')} — ${escapeHtml(job.linkedChildJobTitle || '')}">
                      → CTP: ${escapeHtml(job.linkedChildJobCode || '')}${job.linkedChildJobTitle ? ` · ${escapeHtml(job.linkedChildJobTitle)}` : ''}
                    </a>
                  </div>
                ` : ''}
              </div>
            </div>
          `
        },
        {
          key: 'jobType',
          label: 'Job Type',
          render: (job) => `<span class="badge badge-neutral">${escapeHtml(job.jobType || '—')}</span>`
        },
        {
          key: 'assignedBy',
          label: 'Assigned By',
          render: (job) => `<span style="color:var(--text-primary);font-weight:500;">${escapeHtml(job.assignedBy || '—')}</span>`
        },
        {
          key: 'receivedDate',
          label: 'Received',
          render: (job) => {
            const recvIso = job.receivedDate && job.receivedTime
              ? `${job.receivedDate}T${job.receivedTime}:00`
              : (job.receivedAt || null);
            const recvTimeText = recvIso ? formatTime(recvIso, '12h') : '';
            return `
              <div class="deadline-cell">
                <span class="deadline-cell-date">${escapeHtml(formatDate(job.receivedDate, dateFmt))}</span>
                ${recvTimeText ? `<span class="text-muted" style="font-size:0.72rem;">${escapeHtml(recvTimeText)}</span>` : ''}
              </div>
            `;
          }
        },
        {
          key: 'outputDate',
          label: 'Output',
          render: (job) => {
            const outIso = job.status === 'Completed' ? (job.actualCompletedAt || job.completedAt || job.lastCompletedAt) : null;
            if (!outIso) return '<span class="text-muted" style="font-size:0.74rem;">—</span>';
            const isOutputType = ['CTP Setup', 'Negative Setup', 'Positive Setup'].includes(job.jobType);
            const dateStyle = isOutputType
              ? 'font-weight:700;color:var(--success);'
              : 'font-weight:400;color:var(--text-primary);';
            return `
              <div class="deadline-cell">
                <span class="deadline-cell-date" style="${dateStyle}">${escapeHtml(formatDate(outIso, dateFmt))}</span>
                <span class="text-muted" style="font-size:0.72rem;">${escapeHtml(formatTime(outIso, '12h'))}</span>
              </div>
            `;
          }
        },
        {
          key: 'scheduledStart',
          label: 'Schedule',
          render: (job) => {
            if (!job.scheduledStartDate) return '<span class="text-muted" style="font-size:0.72rem;">Unscheduled</span>';
            return `
              <div class="deadline-cell">
                <span class="deadline-cell-date">${escapeHtml(formatDate(job.scheduledStartDate, dateFmt))}${job.scheduledStartTime ? ` · ${escapeHtml(job.scheduledStartTime)}` : ''}</span>
                ${job.scheduledEndDate && job.scheduledEndDate !== job.scheduledStartDate ? `<span class="text-muted" style="font-size:0.68rem;">→ ${escapeHtml(formatDate(job.scheduledEndDate, dateFmt))}</span>` : (job.scheduledEndTime ? `<span class="text-muted" style="font-size:0.68rem;">→ ${escapeHtml(job.scheduledEndTime)}</span>` : '')}
              </div>
            `;
          }
        },
        {
          key: 'deadline',
          label: 'Deadline',
          sortable: true,
          render: (job) => {
            const dl = getDeadlineState(job);
            const rem = getDaysRemainingInfo(job);
            if (dl.state === 'no-deadline') {
              return `<span class="badge badge-neutral">No Deadline</span>`;
            }
            return `
              <div class="deadline-cell">
                <span class="deadline-cell-date">${escapeHtml(formatDate(job.deadlineDate, dateFmt))}${job.deadlineTime ? ` · ${escapeHtml(job.deadlineTime)}` : ''}</span>
                <span class="flex items-center gap-1" style="flex-wrap:wrap;">
                  <span class="badge ${dl.badgeClass}" style="font-size:0.64rem;padding:2px 6px;">${escapeHtml(dl.label)}</span>
                  ${rem.days !== null ? `<span class="text-muted" style="font-size:0.67rem;font-weight:600;">${escapeHtml(rem.label)}</span>` : ''}
                </span>
              </div>
            `;
          }
        },
        {
          key: 'priority',
          label: 'Priority',
          sortable: true,
          render: (job) => `<span class="badge ${getPriorityBadgeClass(job.priority)}">${escapeHtml(job.priority || 'Normal')}</span>`
        },
        {
          key: 'progress',
          label: 'Progress',
          render: (job) => {
            const wf = job.workflowSummary;
            if (!wf || !wf.initialized) {
              return `<a href="#/job/${encodeURIComponent(job.id)}?tab=workflow" class="progress-neutral" title="${escapeHtml(wf?.unconfiguredReason || 'Click to initialize workflow')}"><span class="progress-dot"></span>Not set</a>`;
            }
            const pct = Number(wf.progressPercent || 0);
            const fillClass = pct === 100 ? 'wf-progress-fill--done' : wf.status === 'Blocked' ? 'wf-progress-fill--blocked' : '';
            return `
              <a href="#/job/${encodeURIComponent(job.id)}?tab=workflow" style="display:block;min-width:74px;text-decoration:none;" title="${escapeHtml(wf.workflowName || 'Workflow')} (${pct}%)">
                <div class="flex items-center justify-between" style="font-size:0.68rem;color:var(--text-primary);margin-bottom:2px;">
                  <strong>${pct}%</strong>
                  <span class="text-muted">${wf.completedSteps || 0}/${wf.mandatoryTotal || wf.totalSteps || 0}</span>
                </div>
                <div class="wf-progress-bar wf-progress-bar--sm" style="min-width:64px;"><div class="wf-progress-fill ${fillClass}" style="width:${pct}%;"></div></div>
              </a>
            `;
          }
        },
        {
          key: 'status',
          label: 'Status',
          render: (job) => `<span class="badge ${getStatusBadgeClass(job.status)}">${escapeHtml(job.status || 'Assigned')}</span>`
        },
        {
          key: 'actions',
          label: 'Actions',
          render: (job) => `
            <div class="table-actions">
              <button type="button" class="action-icon-btn action-icon-btn--primary" data-row-action="view" data-id="${escapeHtml(job.id)}" title="View Details" aria-label="View details">
                ${icon('eye', { size: 15 })}
              </button>
              <button type="button" class="action-icon-btn" data-row-action="schedule" data-id="${escapeHtml(job.id)}" title="Schedule Job" aria-label="Schedule job">
                ${icon('calendar-clock', { size: 15 })}
              </button>
              <button type="button" class="action-icon-btn" data-row-action="edit" data-id="${escapeHtml(job.id)}" title="Edit Job" aria-label="Edit job">
                ${icon('edit', { size: 15 })}
              </button>
              <button type="button" class="action-icon-btn" data-row-action="duplicate" data-id="${escapeHtml(job.id)}" title="Duplicate Job" aria-label="Duplicate job">
                ${icon('copy', { size: 15 })}
              </button>
              <button type="button" class="action-icon-btn" data-row-action="status" data-id="${escapeHtml(job.id)}" title="Change Status" aria-label="Change status">
                ${icon('check', { size: 15 })}
              </button>
              ${(job.status === 'Completed' || job.status === 'Cancelled') && !job.isArchived ? `
                <button type="button" class="action-icon-btn" data-row-action="reopen" data-id="${escapeHtml(job.id)}" title="Reopen Job" aria-label="Reopen job">
                  ${icon('rotate-ccw', { size: 15 })}
                </button>
              ` : ''}
              ${job.isArchived ? `
                <button type="button" class="action-icon-btn action-icon-btn--primary" data-row-action="restore" data-id="${escapeHtml(job.id)}" title="Restore Archived Job" aria-label="Restore job">
                  ${icon('archive-restore', { size: 15 })}
                </button>
                <button type="button" class="action-icon-btn action-icon-btn--danger" data-row-action="delete-permanent" data-id="${escapeHtml(job.id)}" title="Delete Permanently" aria-label="Delete job permanently">
                  ${icon('trash-2', { size: 15 })}
                </button>
              ` : `
                <button type="button" class="action-icon-btn action-icon-btn--danger" data-row-action="archive" data-id="${escapeHtml(job.id)}" title="Archive Job" aria-label="Archive job">
                  ${icon('archive', { size: 15 })}
                </button>
              `}
            </div>
          `
        }
      ],
      rows: filtered,
      page: viewState.page,
      pageSize: viewState.pageSize,
      emptyTitle,
      emptyText,
      onSort: (colKey) => {
        if (colKey === 'jobId') viewState.sortBy = viewState.sortBy === 'newest' ? 'oldest' : 'newest';
        else if (colKey === 'title') viewState.sortBy = 'title';
        else if (colKey === 'deadline') viewState.sortBy = 'deadline';
        else if (colKey === 'priority') viewState.sortBy = 'priority';
        container.querySelector('#jobs-sort-select').value = viewState.sortBy;
        reloadAndRenderTable(false);
      },
      onPageChange: (nextPage) => {
        viewState.page = nextPage;
        reloadAndRenderTable(false);
      }
    });

    // Apply overdue & selected row highlighting
    const pageStart = (Math.min(viewState.page, Math.max(1, Math.ceil(filtered.length / viewState.pageSize))) - 1) * viewState.pageSize;
    const visibleSlice = filtered.slice(pageStart, pageStart + viewState.pageSize);
    tableEl.querySelectorAll('tbody tr').forEach((tr, idx) => {
      const rowJob = visibleSlice[idx];
      if (!rowJob) return;
      if (getDeadlineState(rowJob).isOverdue) tr.classList.add('is-overdue-row');
      if (viewState.selectedIds.has(rowJob.id)) tr.classList.add('is-selected-row');
    });

    // Multi-select bulk action bar renderer
    const bulkBarEl = container.querySelector('#jobs-bulk-bar');
    const selectAllCb = tableEl.querySelector('#jobs-select-all');
    const syncSelectAllState = () => {
      if (!selectAllCb) return;
      const visSelected = visibleSlice.filter((j) => viewState.selectedIds.has(j.id)).length;
      selectAllCb.checked = visibleSlice.length > 0 && visSelected === visibleSlice.length;
      selectAllCb.indeterminate = visSelected > 0 && visSelected < visibleSlice.length;
    };

    const renderBulkBar = () => {
      syncSelectAllState();
      if (!bulkBarEl) return;
      const selectedJobs = scopedJobs.filter((j) => viewState.selectedIds.has(j.id));
      if (selectedJobs.length === 0) {
        bulkBarEl.classList.add('hidden');
        bulkBarEl.innerHTML = '';
        return;
      }
      const selActiveCount = selectedJobs.filter((j) => !j.isArchived).length;
      const selArchivedCount = selectedJobs.filter((j) => j.isArchived).length;
      const allFilteredSelected = filtered.length > 0 && filtered.every((j) => viewState.selectedIds.has(j.id));

      bulkBarEl.classList.remove('hidden');
      bulkBarEl.innerHTML = `
        <div class="bulk-bar-left">
          <span class="badge badge-primary"><strong>${selectedJobs.length}</strong> selected</span>
          ${!allFilteredSelected && filtered.length > visibleSlice.length ? `<button type="button" class="btn btn-ghost btn-sm" id="bulk-select-all-filtered">Select all ${filtered.length} filtered</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" id="bulk-clear-btn">Clear selection</button>
        </div>
        <div class="bulk-bar-actions">
          <select id="bulk-status-select" class="filter-select" style="height:32px;min-width:145px;" aria-label="Change status for selected jobs">
            <option value="">Set status…</option>
            ${JOB_STATUSES.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-secondary btn-sm" id="bulk-status-apply">Apply Status</button>
          ${selActiveCount > 0 ? `<button type="button" class="btn btn-secondary btn-sm" id="bulk-archive-btn">${icon('archive', { size: 13 })} Archive (${selActiveCount})</button>` : ''}
          ${selArchivedCount > 0 ? `<button type="button" class="btn btn-primary btn-sm" id="bulk-restore-btn">${icon('archive-restore', { size: 13 })} Restore (${selArchivedCount})</button>` : ''}
          ${selArchivedCount > 0 ? `<button type="button" class="btn btn-danger btn-sm" id="bulk-delete-btn">${icon('trash-2', { size: 13 })} Delete Permanently (${selArchivedCount})</button>` : ''}
        </div>
      `;

      bulkBarEl.querySelector('#bulk-select-all-filtered')?.addEventListener('click', () => {
        for (const j of filtered) viewState.selectedIds.add(j.id);
        reloadAndRenderTable(false);
      });
      bulkBarEl.querySelector('#bulk-clear-btn')?.addEventListener('click', () => {
        viewState.selectedIds.clear();
        reloadAndRenderTable(false);
      });
      bulkBarEl.querySelector('#bulk-status-apply')?.addEventListener('click', async () => {
        const nextStatus = bulkBarEl.querySelector('#bulk-status-select')?.value;
        if (!nextStatus) {
          showToast({ message: 'Select a status first.', type: 'warning' });
          return;
        }
        const ok = await confirmDialog({
          title: `Set ${selectedJobs.length} job(s) to "${nextStatus}"?`,
          message: `Jobs blocked by mandatory workflow rules will be skipped safely.`,
          confirmLabel: 'Apply Status',
          variant: nextStatus === 'Cancelled' ? 'danger' : 'primary'
        });
        if (!ok) return;
        let done = 0;
        let skipped = 0;
        for (const j of selectedJobs) {
          if (j.status === nextStatus) continue;
          try {
            await changeJobStatus(j.id, nextStatus, 'Bulk status update');
            done += 1;
          } catch {
            skipped += 1;
          }
        }
        viewState.selectedIds.clear();
        showToast({
          message: `Updated ${done} job(s) to "${nextStatus}"${skipped > 0 ? ` (${skipped} skipped due to workflow rules)` : ''}.`,
          type: skipped > 0 ? 'warning' : 'success'
        });
        await reloadAndRenderTable(true);
      });
      bulkBarEl.querySelector('#bulk-archive-btn')?.addEventListener('click', async () => {
        const targets = selectedJobs.filter((j) => !j.isArchived);
        if (targets.length === 0) return;
        const ok = await confirmDialog({
          title: `Archive ${targets.length} Job(s)?`,
          message: `Selected active jobs will be moved to Archived Jobs. All records, workflows, and images stay preserved.`,
          confirmLabel: `Archive ${targets.length} Job(s)`,
          variant: 'danger'
        });
        if (!ok) return;
        for (const j of targets) await archiveJob(j.id);
        viewState.selectedIds.clear();
        showToast({ message: `Archived ${targets.length} job(s).`, type: 'success' });
        await reloadAndRenderTable(true);
      });
      bulkBarEl.querySelector('#bulk-restore-btn')?.addEventListener('click', async () => {
        const targets = selectedJobs.filter((j) => j.isArchived);
        if (targets.length === 0) return;
        const ok = await confirmDialog({
          title: `Restore ${targets.length} Job(s)?`,
          message: `Selected archived jobs will be restored to Active Jobs.`,
          confirmLabel: `Restore ${targets.length} Job(s)`,
          variant: 'primary'
        });
        if (!ok) return;
        for (const j of targets) await restoreJob(j.id);
        viewState.selectedIds.clear();
        showToast({ message: `Restored ${targets.length} job(s).`, type: 'success' });
        await reloadAndRenderTable(true);
      });
      bulkBarEl.querySelector('#bulk-delete-btn')?.addEventListener('click', async () => {
        const targets = selectedJobs.filter((j) => j.isArchived);
        if (targets.length === 0) return;
        const ok = await confirmDialog({
          title: `Permanently Delete ${targets.length} Archived Job(s)?`,
          message: `This permanently deletes ${targets.length} archived job(s) and all linked workflows, time sessions, images, and rework records. Audit entries are preserved and Job IDs will never be reused. This cannot be undone.`,
          confirmLabel: `Delete ${targets.length} Permanently`,
          variant: 'danger'
        });
        if (!ok) return;
        let deleted = 0;
        for (const j of targets) {
          await permanentlyDeleteArchivedJob(j.id, { reason: 'Bulk permanent delete from Archived Jobs' });
          deleted += 1;
        }
        viewState.selectedIds.clear();
        showToast({ message: `Permanently deleted ${deleted} archived job(s) (audit entries saved).`, type: 'info' });
        await reloadAndRenderTable(true);
      });
    };

    selectAllCb?.addEventListener('change', () => {
      if (selectAllCb.checked) {
        for (const j of visibleSlice) viewState.selectedIds.add(j.id);
      } else {
        for (const j of visibleSlice) viewState.selectedIds.delete(j.id);
      }
      tableEl.querySelectorAll('tbody tr').forEach((tr, idx) => {
        const rowJob = visibleSlice[idx];
        if (!rowJob) return;
        const checked = viewState.selectedIds.has(rowJob.id);
        tr.classList.toggle('is-selected-row', checked);
        const cb = tr.querySelector('[data-job-select]');
        if (cb) cb.checked = checked;
      });
      renderBulkBar();
    });

    tableEl.querySelectorAll('[data-job-select]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const jid = cb.dataset.jobSelect;
        if (cb.checked) viewState.selectedIds.add(jid);
        else viewState.selectedIds.delete(jid);
        cb.closest('tr')?.classList.toggle('is-selected-row', cb.checked);
        renderBulkBar();
      });
    });

    renderBulkBar();

    // Bind thumbnail preview clicks
    tableEl.querySelectorAll('[data-preview-job-id]').forEach((thumbBtn) => {
      thumbBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const jid = thumbBtn.dataset.previewJobId;
        const imgType = thumbBtn.dataset.previewImageType;
        const entry = imagesMap.get(jid);
        const rec = entry?.[imgType] || entry?.preferred;
        const job = allJobs.find((j) => j.id === jid);
        if (rec) openImagePreviewModal({ record: rec, jobCode: job?.jobId || '', jobTitle: job?.title || '' });
      });
    });

    // Bind row action handlers
    tableEl.querySelectorAll('[data-row-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.rowAction;
        const job = allJobs.find((j) => j.id === btn.dataset.id);
        if (!job) return;

        if (action === 'view') {
          router.navigate(`job/${job.id}`);
        } else if (action === 'schedule') {
          openScheduleJobModal(job, { onSaved: () => reloadAndRenderTable(true) });
        } else if (action === 'edit') {
          openJobFormModal({ mode: 'edit', job, onSaved: () => reloadAndRenderTable(true) });
        } else if (action === 'duplicate') {
          openJobFormModal({ mode: 'duplicate', job, onSaved: () => reloadAndRenderTable(true) });
        } else if (action === 'status') {
          openStatusChangeModal(job, { onSaved: () => reloadAndRenderTable(true) });
        } else if (action === 'reopen') {
          openReopenJobModal(job, { onSaved: () => reloadAndRenderTable(true) });
        } else if (action === 'archive') {
          const ok = await confirmDialog({
            title: `Archive ${job.jobId}?`,
            message: `"${job.title}" will be moved to Archived Jobs. Its complete record, attachments, and history will remain preserved.`,
            confirmLabel: 'Archive Job',
            variant: 'danger'
          });
          if (!ok) return;
          try {
            await archiveJob(job.id);
            showToast({ message: `${job.jobId} moved to Archived Jobs.`, type: 'success' });
            await reloadAndRenderTable(true);
          } catch (err) {
            showToast({ message: err.message || 'Archive failed.', type: 'error' });
          }
        } else if (action === 'restore') {
          const ok = await confirmDialog({
            title: `Restore ${job.jobId}?`,
            message: `Restore "${job.title}" back into the Active Jobs list?`,
            confirmLabel: 'Restore Job',
            variant: 'primary'
          });
          if (!ok) return;
          try {
            await restoreJob(job.id);
            showToast({ message: `${job.jobId} restored to Active Jobs.`, type: 'success' });
            await reloadAndRenderTable(true);
          } catch (err) {
            showToast({ message: err.message || 'Restore failed.', type: 'error' });
          }
        } else if (action === 'delete-permanent') {
          const ok = await confirmDialog({
            title: `Permanently Delete ${job.jobId}?`,
            message: `This will permanently delete "${job.title}" along with its linked workflow, time sessions, images, and rework records. A deletion audit entry will be preserved and the Job ID (${job.jobId}) will never be reused. This cannot be undone.`,
            confirmLabel: 'Delete Permanently',
            variant: 'danger'
          });
          if (!ok) return;
          try {
            await permanentlyDeleteArchivedJob(job.id);
            showToast({ message: `${job.jobId} permanently deleted (audit entry saved).`, type: 'info' });
            await reloadAndRenderTable(true);
          } catch (err) {
            showToast({ message: err.message || 'Permanent delete failed.', type: 'error' });
          }
        }
      });
    });

    tableMount.appendChild(tableEl);
  };

  // Wire header buttons
  container.querySelector('#jobs-new-btn')?.addEventListener('click', () => {
    openJobFormModal({ mode: 'create', onSaved: () => reloadAndRenderTable(true) });
  });
  container.querySelector('#jobs-refresh-btn')?.addEventListener('click', async () => {
    await reloadAndRenderTable(true);
    showToast({ message: 'Jobs list refreshed from IndexedDB.', type: 'success', durationMs: 2000 });
  });
  container.querySelector('#jobs-export-xlsx-btn')?.addEventListener('click', async () => {
    const scopedJobs = viewState.tab === 'archived'
      ? allJobs.filter((j) => j.isArchived)
      : viewState.tab === 'active'
        ? allJobs.filter((j) => !j.isArchived)
        : allJobs;
    const filtered = filterAndSortJobs(scopedJobs, viewState);
    const activeFilters = [
      `Tab: ${viewState.tab}`,
      viewState.query ? `Search: ${viewState.query}` : '',
      viewState.jobType ? `Type: ${viewState.jobType}` : '',
      viewState.status ? `Status: ${viewState.status}` : '',
      viewState.priority ? `Priority: ${viewState.priority}` : '',
      viewState.source ? `Source: ${viewState.source}` : '',
      viewState.deadlineCondition ? `Deadline: ${viewState.deadlineCondition}` : '',
      viewState.receivedFrom ? `Recv ≥ ${viewState.receivedFrom}` : '',
      viewState.receivedTo ? `Recv ≤ ${viewState.receivedTo}` : '',
      viewState.deadlineFrom ? `Due ≥ ${viewState.deadlineFrom}` : '',
      viewState.deadlineTo ? `Due ≤ ${viewState.deadlineTo}` : '',
      viewState.preset ? `Preset: ${viewState.preset}` : ''
    ].filter(Boolean).join(' · ');
    try {
      const res = await exportAllJobsExcel(filtered, { filtersText: activeFilters || 'Active list' });
      showToast({ title: 'Jobs Exported', message: `${res.filename} (${res.count} job(s)).`, type: 'success' });
    } catch (err) {
      showToast({ message: err?.message || 'Export failed.', type: err?.code === 'NO_RECORDS_TO_EXPORT' ? 'warning' : 'error' });
    }
  });

  // Wire scope tabs
  container.querySelectorAll('[data-jobs-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewState.tab = btn.dataset.jobsTab;
      viewState.page = 1;
      viewState.selectedIds.clear();
      reloadAndRenderTable(false);
    });
  });

  // Wire search (debounced, keeps input focus!)
  const searchInput = container.querySelector('#jobs-search-input');
  const applySearch = debounce((val) => {
    viewState.query = val;
    viewState.page = 1;
    reloadAndRenderTable(false);
  }, 150);

  searchInput?.addEventListener('input', (e) => applySearch(e.target.value));
  container.querySelector('#jobs-reset-search-btn')?.addEventListener('click', () => {
    viewState.query = '';
    if (searchInput) searchInput.value = '';
    viewState.page = 1;
    reloadAndRenderTable(false);
    searchInput?.focus();
  });

  // Wire filters & sort
  const bindControl = (selector, key) => {
    const el = container.querySelector(selector);
    el?.addEventListener('change', () => {
      viewState[key] = el.value;
      viewState.page = 1;
      reloadAndRenderTable(false);
    });
  };
  bindControl('#jobs-sort-select', 'sortBy');
  bindControl('#jf-filter-type', 'jobType');
  bindControl('#jf-filter-status', 'status');
  bindControl('#jf-filter-priority', 'priority');
  bindControl('#jf-filter-source', 'source');
  bindControl('#jf-filter-dlcond', 'deadlineCondition');
  bindControl('#jf-filter-recv-from', 'receivedFrom');
  bindControl('#jf-filter-recv-to', 'receivedTo');
  bindControl('#jf-filter-due-from', 'deadlineFrom');
  bindControl('#jf-filter-due-to', 'deadlineTo');

  container.querySelector('#jobs-clear-filters-btn')?.addEventListener('click', () => {
    viewState.query = '';
    viewState.jobType = '';
    viewState.status = '';
    viewState.priority = '';
    viewState.source = '';
    viewState.deadlineCondition = '';
    viewState.receivedFrom = '';
    viewState.receivedTo = '';
    viewState.deadlineFrom = '';
    viewState.deadlineTo = '';
    viewState.preset = '';
    viewState.sortBy = 'newest';
    viewState.page = 1;

    container.querySelector('#jobs-search-input').value = '';
    container.querySelector('#jobs-sort-select').value = 'newest';
    container.querySelector('#jf-filter-type').value = '';
    container.querySelector('#jf-filter-status').value = '';
    container.querySelector('#jf-filter-priority').value = '';
    container.querySelector('#jf-filter-source').value = '';
    container.querySelector('#jf-filter-dlcond').value = '';
    container.querySelector('#jf-filter-recv-from').value = '';
    container.querySelector('#jf-filter-recv-to').value = '';
    container.querySelector('#jf-filter-due-from').value = '';
    container.querySelector('#jf-filter-due-to').value = '';
    reloadAndRenderTable(false);
  });

  await reloadAndRenderTable(false);
}
