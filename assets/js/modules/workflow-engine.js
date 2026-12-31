/**
 * PREPRESS DESK — workflow-engine.js
 * Phase 3 Workflow Engine UI:
 * 1) renderWorkflowCenter() — Dedicated Workflow Center page (KPIs, Active Instances, Filters, Template Manager)
 * 2) renderJobWorkflowSection() — Embedded Workflow workspace inside Job Details (step lifecycle,
 *    single-active-step rule, mandatory skip overrides, blocks, reopens, remarks,
 *    Artwork Development Approval Gate, Linked CTP Setup stage creation & live timeline).
 */

import { icon } from '../components/icons.js';
import { openModal, closeModal, confirmDialog } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { createDataTable } from '../components/table.js';
import { state } from '../core/state.js';
import {
  escapeHtml,
  formatDate,
  formatTime,
  toLocalDateKey,
  debounce
} from '../core/utilities.js';
import {
  getWorkflowTemplates,
  getWorkflowInstances,
  getWorkflowsForJob,
  initializeWorkflowForJob,
  createLinkedCtpWorkflow,
  findActiveRunningStep,
  startOrResumeStep,
  pauseStep,
  completeStep,
  skipStep,
  blockStep,
  reopenStep,
  updateStepRemarks,
  recordApprovalDecision
} from '../services/workflow-service.js';
import { getActivitiesByJobId, logActivity } from '../services/activity-service.js';
import { createLinkedCtpJobFromArtwork } from '../services/job-service.js';
import { router } from '../core/router.js';
import {
  getJobImages,
  getRequiredImageTypeForStep,
  getImageTypeLabel
} from '../services/job-image-service.js';
import {
  renderImageCardHtml,
  bindImageCardEvents
} from '../components/image-preview.js';
import {
  getSessionsForWorkflow,
  computeSessionDurationsMs,
  pauseActiveTimer,
  resumeActiveTimer,
  completeActiveTimer
} from '../services/timer-service.js';
import { getWorkflowTimeMetricsMap } from '../services/report-service.js';
import { getTimerSettings } from '../services/settings-service.js';
import {
  handleStartStepTimer,
  openStepTimeHistoryModal
} from './time-tracker.js';
import { renderTemplatesManager } from './workflow-templates.js';
import { formatDurationByPreference, formatDurationHoursMinutes } from '../core/utilities.js';

function getStepBadgeClass(status) {
  switch (status) {
    case 'Completed': return 'badge-success';
    case 'In Progress': return 'badge-primary';
    case 'Paused': return 'badge-warning';
    case 'Blocked': return 'badge-danger';
    case 'Awaiting Approval': return 'badge-purple';
    case 'Skipped':
    case 'Pending':
    default: return 'badge-neutral';
  }
}

function getStepCardClass(status) {
  switch (status) {
    case 'Completed': return 'wf-step-card--completed';
    case 'In Progress': return 'wf-step-card--progress';
    case 'Paused': return 'wf-step-card--paused';
    case 'Blocked': return 'wf-step-card--blocked';
    case 'Skipped': return 'wf-step-card--skipped';
    default: return 'wf-step-card--pending';
  }
}

/* ==========================================================================
   Helper Dialogs for Step Actions
   ========================================================================== */

function openTextReasonModal({ title, subtitle = '', label, placeholder = '', confirmLabel = 'Confirm', variant = 'primary', required = true, initialValue = '', extraHtml = '', onConfirm }) {
  openModal({
    title,
    subtitle,
    size: 'sm',
    content: `
      ${extraHtml}
      <div class="form-field">
        <label class="form-label" for="wf-reason-input">${escapeHtml(label)}${required ? ' <span class="required-mark">*</span>' : ''}</label>
        <textarea id="wf-reason-input" class="form-control" rows="3" placeholder="${escapeHtml(placeholder)}">${escapeHtml(initialValue)}</textarea>
        <span class="form-error hidden" id="wf-reason-error"></span>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-wr-cancel>Cancel</button>
      <button type="button" class="btn ${variant === 'danger' ? 'btn-danger' : 'btn-primary'}" data-wr-ok>${escapeHtml(confirmLabel)}</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-wr-cancel]')?.addEventListener('click', closeModal);
      const okBtn = dialog.querySelector('[data-wr-ok]');
      const input = dialog.querySelector('#wf-reason-input');
      const errEl = dialog.querySelector('#wf-reason-error');
      const overrideCheck = dialog.querySelector('#wf-override-check');

      okBtn?.addEventListener('click', async () => {
        const text = input.value.trim();
        if (required && !text) {
          errEl.textContent = 'Please enter a reason before continuing.';
          errEl.classList.remove('hidden');
          return;
        }
        if (overrideCheck && !overrideCheck.checked) {
          errEl.textContent = 'Check the authorization box to confirm skipping a mandatory step.';
          errEl.classList.remove('hidden');
          return;
        }
        okBtn.disabled = true;
        try {
          await onConfirm(text, Boolean(overrideCheck?.checked));
          closeModal();
        } catch (err) {
          errEl.textContent = err.message || 'Action failed.';
          errEl.classList.remove('hidden');
          okBtn.disabled = false;
        }
      });
    }
  });
}

/* ==========================================================================
   1) Dedicated Workflow Center Page (#/workflows)
   ========================================================================== */

const centerState = {
  tab: 'instances', // 'instances' | 'templates'
  query: '',
  jobType: '',
  status: '',
  progressFilter: '',
  dateFrom: '',
  dateTo: '',
  page: 1,
  pageSize: 12
};

export async function renderWorkflowCenter(container, params = {}) {
  if (params.tab === 'templates') centerState.tab = 'templates';
  else if (params.tab === 'instances') centerState.tab = 'instances';

  const [instances, templates, timeMetricsMap] = await Promise.all([
    getWorkflowInstances(),
    getWorkflowTemplates({ includeDisabled: true }),
    getWorkflowTimeMetricsMap()
  ]);

  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';

  const totalActive = instances.filter((w) => w.status !== 'Completed').length;
  const totalCompleted = instances.filter((w) => w.status === 'Completed').length;
  const totalPending = instances.filter((w) => w.status === 'Pending').length;
  const totalBlocked = instances.filter((w) => w.status === 'Blocked').length;
  const totalAwaiting = instances.filter((w) => w.status === 'Awaiting Approval' || w.approvalState === 'Awaiting Approval').length;

  const jobTypeChoices = [...new Set(instances.map((w) => w.jobType).filter(Boolean))].sort();

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Workflow Center</h1>
        <p class="page-subtitle">Monitor active production workflows, approval gates, and manage editable workflow templates.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="wf-center-refresh">
          ${icon('refresh-cw', { size: 14 })} Refresh
        </button>
      </div>
    </div>

    <!-- Live Workflow KPI Strip -->
    <section class="wf-stats-grid" aria-label="Workflow Summary">
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.74rem;font-weight:600;">Total Active Workflows</div><div style="font-size:1.65rem;font-weight:750;margin-top:4px;" class="tabular-nums">${totalActive}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.74rem;font-weight:600;">Completed Workflows</div><div style="font-size:1.65rem;font-weight:750;margin-top:4px;color:var(--success);" class="tabular-nums">${totalCompleted}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.74rem;font-weight:600;">Pending Workflows</div><div style="font-size:1.65rem;font-weight:750;margin-top:4px;" class="tabular-nums">${totalPending}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.74rem;font-weight:600;">Blocked Workflows</div><div style="font-size:1.65rem;font-weight:750;margin-top:4px;color:var(--danger);" class="tabular-nums">${totalBlocked}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.74rem;font-weight:600;">Awaiting Approval</div><div style="font-size:1.65rem;font-weight:750;margin-top:4px;color:var(--purple);" class="tabular-nums">${totalAwaiting}</div></div></div>
    </section>

    <!-- View Tabs -->
    <div class="flex items-center justify-between gap-3 mb-4" style="flex-wrap:wrap;">
      <div class="view-tabs" role="tablist">
        <button type="button" class="view-tab ${centerState.tab === 'instances' ? 'active' : ''}" data-wfc-tab="instances">
          <span>Job Workflows</span>
          <span class="view-tab-count">${instances.length}</span>
        </button>
        <button type="button" class="view-tab ${centerState.tab === 'templates' ? 'active' : ''}" data-wfc-tab="templates">
          <span>Workflow Templates</span>
          <span class="view-tab-count">${templates.length}</span>
        </button>
      </div>
    </div>

    <div id="wfc-body"></div>
  `;

  const bodyEl = container.querySelector('#wfc-body');

  const renderInstancesView = () => {
    bodyEl.innerHTML = `
      <section class="card mb-4">
        <div class="card-body filter-toolbar">
          <div class="filter-top-row">
            <div class="filter-search-wrap">
              <span class="filter-search-icon">${icon('search', { size: 16 })}</span>
              <input id="wfc-search" type="search" class="filter-search-input" placeholder="Search by Job ID, Job Title, or Workflow Name…" value="${escapeHtml(centerState.query)}">
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="wfc-clear-btn">${icon('filter', { size: 14 })} Clear Filters</button>
          </div>
          <div class="filter-grid" style="grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));">
            <div class="filter-control-group">
              <label class="filter-label" for="wfc-type">Job Type</label>
              <select id="wfc-type" class="filter-select">
                <option value="">All Job Types</option>
                ${jobTypeChoices.map((t) => `<option value="${escapeHtml(t)}" ${centerState.jobType === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
              </select>
            </div>
            <div class="filter-control-group">
              <label class="filter-label" for="wfc-status">Workflow Status</label>
              <select id="wfc-status" class="filter-select">
                <option value="">All Statuses</option>
                ${['Pending', 'In Progress', 'Paused', 'Awaiting Approval', 'Blocked', 'Completed'].map((s) => `<option value="${s}" ${centerState.status === s ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </div>
            <div class="filter-control-group">
              <label class="filter-label" for="wfc-progress">Progress</label>
              <select id="wfc-progress" class="filter-select">
                <option value="">All Progress</option>
                <option value="0" ${centerState.progressFilter === '0' ? 'selected' : ''}>Not Started (0%)</option>
                <option value="partial" ${centerState.progressFilter === 'partial' ? 'selected' : ''}>In Progress (1–99%)</option>
                <option value="100" ${centerState.progressFilter === '100' ? 'selected' : ''}>Complete (100%)</option>
              </select>
            </div>
            <div class="filter-control-group">
              <label class="filter-label" for="wfc-date-from">Updated From</label>
              <input id="wfc-date-from" type="date" class="filter-date-input" value="${escapeHtml(centerState.dateFrom)}">
            </div>
            <div class="filter-control-group">
              <label class="filter-label" for="wfc-date-to">Updated To</label>
              <input id="wfc-date-to" type="date" class="filter-date-input" value="${escapeHtml(centerState.dateTo)}">
            </div>
          </div>
        </div>
      </section>
      <section class="card">
        <div id="wfc-table-mount"></div>
      </section>
    `;

    const drawTable = () => {
      const q = centerState.query.trim().toLowerCase();
      const filtered = instances.filter((wf) => {
        if (q) {
          const hay = [wf.jobCode, wf.jobTitle, wf.name, wf.jobType].filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (centerState.jobType && wf.jobType !== centerState.jobType) return false;
        if (centerState.status && wf.status !== centerState.status) return false;
        const pct = Number(wf.progress?.percent || 0);
        if (centerState.progressFilter === '0' && pct !== 0) return false;
        if (centerState.progressFilter === 'partial' && (pct <= 0 || pct >= 100)) return false;
        if (centerState.progressFilter === '100' && pct < 100) return false;

        const updDate = wf.updatedAt ? toLocalDateKey(wf.updatedAt) : '';
        if (centerState.dateFrom && (!updDate || updDate < centerState.dateFrom)) return false;
        if (centerState.dateTo && (!updDate || updDate > centerState.dateTo)) return false;
        return true;
      });

      const mount = bodyEl.querySelector('#wfc-table-mount');
      mount.innerHTML = '';
      mount.appendChild(createDataTable({
        columns: [
          {
            key: 'jobCode',
            label: 'Job ID',
            render: (wf) => `<a href="#/job/${encodeURIComponent(wf.jobId)}?tab=workflow" class="job-code-link">${escapeHtml(wf.jobCode)}</a>`
          },
          {
            key: 'jobTitle',
            label: 'Job Title',
            render: (wf) => `<a href="#/job/${encodeURIComponent(wf.jobId)}?tab=workflow" class="job-title-link" style="max-width:210px;">${escapeHtml(wf.jobTitle)}</a>`
          },
          {
            key: 'name',
            label: 'Workflow Name',
            render: (wf) => `
              <div><strong>${escapeHtml(wf.name)}</strong></div>
              <div class="text-muted" style="font-size:0.71rem;">v${Number(wf.templateVersion || 1)} · ${wf.isPrimary ? 'Primary' : 'Linked Stage'}</div>
            `
          },
          {
            key: 'progress',
            label: 'Progress',
            render: (wf) => {
              const pct = Number(wf.progress?.percent || 0);
              const fillClass = pct === 100 ? 'wf-progress-fill--done' : wf.status === 'Blocked' ? 'wf-progress-fill--blocked' : '';
              return `
                <div style="min-width:110px;">
                  <div class="flex items-center justify-between" style="font-size:0.72rem;margin-bottom:3px;">
                    <strong>${pct}%</strong>
                    <span class="text-muted">${wf.progress?.mandatoryCompleted || 0}/${wf.progress?.mandatoryTotal || 0}</span>
                  </div>
                  <div class="wf-progress-bar wf-progress-bar--sm"><div class="wf-progress-fill ${fillClass}" style="width:${pct}%;"></div></div>
                </div>
              `;
            }
          },
          {
            key: 'currentStepTitle',
            label: 'Current Step',
            render: (wf) => `<span style="font-size:0.8rem;color:var(--text-secondary);">${escapeHtml(wf.currentStepTitle || '—')}</span>`
          },
          {
            key: 'workingTime',
            label: 'Working Time',
            render: (wf) => {
              const tm = timeMetricsMap.get(wf.id);
              const secs = tm?.totalSeconds || 0;
              return `
                <div style="white-space:nowrap;">
                  <strong class="mono" style="font-size:0.78rem;">${formatDurationHoursMinutes(secs)}</strong>
                  ${tm?.manuallyAdjustedCount > 0 ? '<div class="text-warning" style="font-size:0.65rem;">Adjusted</div>' : ''}
                </div>
              `;
            }
          },
          {
            key: 'lastActivity',
            label: 'Last Activity',
            render: (wf) => {
              const tm = timeMetricsMap.get(wf.id);
              const ts = tm?.lastActivityAt || wf.updatedAt;
              return `<span style="font-size:0.74rem;white-space:nowrap;">${escapeHtml(formatDate(ts, dateFmt))} · ${escapeHtml(formatTime(ts, timeFmt))}</span>`;
            }
          },
          {
            key: 'status',
            label: 'Status',
            render: (wf) => `<span class="badge ${getStepBadgeClass(wf.status)}">${escapeHtml(wf.status)}</span>`
          }
        ],
        rows: filtered,
        page: centerState.page,
        pageSize: centerState.pageSize,
        emptyTitle: instances.length === 0 ? 'No workflow instances yet.' : 'No matching workflows.',
        emptyText: instances.length === 0
          ? 'Register a CTP Setup or Artwork Development job to initialize a live workflow automatically.'
          : 'Try adjusting your search or filter selections.',
        onPageChange: (p) => { centerState.page = p; drawTable(); }
      }));
    };

    const debouncedSearch = debounce((val) => {
      centerState.query = val;
      centerState.page = 1;
      drawTable();
    }, 150);

    bodyEl.querySelector('#wfc-search')?.addEventListener('input', (e) => debouncedSearch(e.target.value));
    for (const [sel, key] of [
      ['#wfc-type', 'jobType'],
      ['#wfc-status', 'status'],
      ['#wfc-progress', 'progressFilter'],
      ['#wfc-date-from', 'dateFrom'],
      ['#wfc-date-to', 'dateTo']
    ]) {
      bodyEl.querySelector(sel)?.addEventListener('change', (e) => {
        centerState[key] = e.target.value;
        centerState.page = 1;
        drawTable();
      });
    }

    bodyEl.querySelector('#wfc-clear-btn')?.addEventListener('click', () => {
      centerState.query = '';
      centerState.jobType = '';
      centerState.status = '';
      centerState.progressFilter = '';
      centerState.dateFrom = '';
      centerState.dateTo = '';
      centerState.page = 1;
      renderInstancesView();
    });

    drawTable();
  };

  if (centerState.tab === 'templates') {
    await renderTemplatesManager(bodyEl, {
      onChanged: () => renderWorkflowCenter(container)
    });
  } else {
    renderInstancesView();
  }

  container.querySelectorAll('[data-wfc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      centerState.tab = btn.dataset.wfcTab;
      renderWorkflowCenter(container);
    });
  });

  container.querySelector('#wf-center-refresh')?.addEventListener('click', async () => {
    await renderWorkflowCenter(container);
    showToast({ message: 'Workflow Center refreshed from IndexedDB.', type: 'success', durationMs: 2000 });
  });
}

/* ==========================================================================
   2) Embedded Workflow Workspace Inside Job Details
   ========================================================================== */

/**
 * Render the complete live Workflow tab inside a Job Details workspace container.
 * @param {HTMLElement} container
 * @param {object} job
 * @param {{ selectedWorkflowId?: string|null, onJobUpdated?: () => Promise<void>|void }} [options]
 */
export async function renderJobWorkflowSection(container, job, { selectedWorkflowId = null, onJobUpdated = null } = {}) {
  const [workflows, allTemplates, jobLogs, timerSettings, jobImages] = await Promise.all([
    getWorkflowsForJob(job.id),
    getWorkflowTemplates({ includeDisabled: false }),
    getActivitiesByJobId(job.id, 'asc'),
    getTimerSettings(),
    getJobImages(job.id)
  ]);

  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';

  const configuredTemplates = allTemplates.filter((t) => Array.isArray(t.steps) && t.steps.length > 0);
  const workflowTimeline = jobLogs.filter((l) => (
    String(l.eventType || '').toLowerCase().includes('workflow')
    || String(l.eventType || '').toLowerCase().includes('approval')
    || String(l.eventType || '').toLowerCase().includes('approved')
    || String(l.eventType || '').toLowerCase().includes('step')
  ));

  // Uninitialized Job State (e.g. pre-Phase-3 job, Care Label w/o steps, or Other)
  if (workflows.length === 0) {
    const unconfiguredMsg = job.workflowSummary?.unconfiguredReason || 'Workflow template not configured.';
    const optionsHtml = configuredTemplates.map((t) => (
      `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)} (v${Number(t.version || 1)} · ${t.steps.length} steps)</option>`
    )).join('');

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('git-branch', { size: 17 })} Workflow Engine</h2>
            <p class="card-subtitle">${escapeHtml(job.jobId)} · ${escapeHtml(job.jobType)}</p>
          </div>
          <span class="badge badge-neutral">Not Initialized</span>
        </div>
        <div class="card-body">
          <div class="empty-state">
            <div class="empty-state-icon">${icon('layers', { size: 22 })}</div>
            <div class="empty-state-title">${escapeHtml(unconfiguredMsg)}</div>
            <div class="empty-state-text">
              No fake workflow steps are generated. Configure steps inside the <strong>Workflow Center → Templates</strong> editor, or initialize this job from an available template below.
            </div>
          </div>
          <div class="flex items-center justify-between gap-3 mt-4" style="max-width:560px;margin:16px auto 0;flex-wrap:wrap;">
            <select id="wf-init-template-select" class="form-control" style="flex:1;min-width:220px;">
              ${optionsHtml || '<option value="">No configured templates available</option>'}
            </select>
            <button type="button" class="btn btn-primary btn-sm" id="wf-init-btn" ${configuredTemplates.length === 0 ? 'disabled' : ''}>
              ${icon('play', { size: 14 })} Initialize Workflow
            </button>
          </div>
          <div class="mt-3" style="text-align:center;">
            <a href="#/workflows?tab=templates" class="btn btn-ghost btn-sm">Open Workflow Template Editor ${icon('arrow-right', { size: 14 })}</a>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#wf-init-btn')?.addEventListener('click', async () => {
      const tplId = container.querySelector('#wf-init-template-select')?.value;
      if (!tplId) return;
      try {
        const created = await initializeWorkflowForJob(job.id, tplId);
        showToast({ message: `Initialized "${created.name}".`, type: 'success' });
        await onJobUpdated?.();
      } catch (err) {
        showToast({ message: err.message || 'Unable to initialize workflow.', type: 'error' });
      }
    });
    return;
  }

  // Pick active workflow stage (Primary vs Linked CTP Setup)
  const activeBundle = workflows.find((w) => w.instance.id === selectedWorkflowId) || workflows[0];
  const { instance, steps } = activeBundle;
  const wfSessions = await getSessionsForWorkflow(instance.id);
  const p = instance.progress || {};
  const fillClass = p.percent === 100 ? 'wf-progress-fill--done' : instance.status === 'Blocked' ? 'wf-progress-fill--blocked' : '';
  const hasLinkedCtpChild = workflows.some((w) => w.instance.parentWorkflowId === instance.id);

  // Build per-step timer aggregation strictly from IndexedDB sessions
  const sessionsByStep = new Map();
  let totalWorkflowMs = 0;
  let completedSessionsCount = 0;
  let adjustedSessionsCount = 0;
  for (const s of wfSessions) {
    if (s.status === 'Cancelled') continue;
    const { activeMs } = computeSessionDurationsMs(s, Date.now());
    totalWorkflowMs += activeMs;
    if (s.status === 'Completed') completedSessionsCount += 1;
    if (s.isManuallyAdjusted) adjustedSessionsCount += 1;
    if (!sessionsByStep.has(s.workflowStepId)) sessionsByStep.set(s.workflowStepId, []);
    sessionsByStep.get(s.workflowStepId).push(s);
  }
  const manuallyCompletedCount = steps.filter((s) => s.status === 'Completed' && !(sessionsByStep.get(s.id)?.length > 0)).length;
  const autoTimersOn = timerSettings.enableAutomaticTimers !== false;
  const dispFmt = timerSettings.displayFormat || 'HH:MM:SS';

  // Stage Switcher Pills (if multiple stages exist, e.g. Artwork + Linked CTP Setup)
  const stageSwitcherHtml = workflows.length > 1
    ? `
      <div class="wf-stage-switcher" role="tablist" aria-label="Workflow Stages">
        ${workflows.map(({ instance: wf }) => `
          <button type="button" class="wf-stage-pill ${wf.id === instance.id ? 'active' : ''}" data-wf-switch="${escapeHtml(wf.id)}">
            ${icon(wf.isPrimary ? 'git-branch' : 'link', { size: 14 })}
            <span>${escapeHtml(wf.name)}</span>
            <span class="badge ${getStepBadgeClass(wf.status)}" style="font-size:0.65rem;">${Number(wf.progress?.percent || 0)}%</span>
          </button>
        `).join('')}
      </div>
    `
    : '';

  const parentWorkflow = instance.parentWorkflowId
    ? workflows.find((w) => w.instance.id === instance.parentWorkflowId)?.instance
    : null;

  // Render individual step cards
  const stepsHtml = steps.map((step) => {
    const stepSessions = sessionsByStep.get(step.id) || [];
    const activeSession = stepSessions.find((s) => s.status === 'Running' || s.status === 'Paused') || null;
    const closedMs = stepSessions
      .filter((s) => s.id !== activeSession?.id)
      .reduce((acc, s) => acc + computeSessionDurationsMs(s, Date.now()).activeMs, 0);
    const totalStepMs = closedMs + (activeSession ? computeSessionDurationsMs(activeSession, Date.now()).activeMs : 0);
    const hasAdjusted = stepSessions.some((s) => s.isManuallyAdjusted);
    const isCompletedManually = step.status === 'Completed' && stepSessions.length === 0;

    const canStart = step.status === 'Pending' || step.status === 'Blocked';
    const canResume = step.status === 'Paused';
    const canPause = step.status === 'In Progress';
    const canComplete = ['Pending', 'In Progress', 'Paused', 'Blocked'].includes(step.status);
    const canSkip = ['Pending', 'In Progress', 'Paused', 'Blocked'].includes(step.status);
    const canBlock = ['Pending', 'In Progress', 'Paused'].includes(step.status);
    const canReopen = step.status === 'Completed' || step.status === 'Skipped';

    const showApprovalGate = Boolean(step.supportsApproval);
    const showLinkedCtpAction = Boolean(step.supportsLinkedCtp) && instance.approvalState === 'Approved';
    const requiredImgType = getRequiredImageTypeForStep(step, instance);
    const embeddedImgHtml = requiredImgType
      ? renderImageCardHtml({
          jobId: job.id,
          imageType: requiredImgType,
          record: jobImages[requiredImgType] || null,
          compact: true
        })
      : '';

    const timeChipHtml = isCompletedManually
      ? `<span class="step-time-chip step-time-chip--manual">${icon('check-circle-2', { size: 12 })} Completed Manually — No Timer Recorded</span>`
      : activeSession
        ? `<span class="step-time-chip ${activeSession.status === 'Running' ? 'step-time-chip--running' : 'step-time-chip--paused'}">${icon('clock', { size: 12 })} <span data-live-session-id="${escapeHtml(activeSession.id)}" data-base-ms="${closedMs}">${formatDurationByPreference(totalStepMs, dispFmt)}</span> · ${escapeHtml(activeSession.status)}</span>`
        : stepSessions.length > 0
          ? `<span class="step-time-chip">${icon('clock', { size: 12 })} ${formatDurationByPreference(totalStepMs, dispFmt)}${hasAdjusted ? ' (Adjusted)' : ''}</span>`
          : '';

    const approvalHistoryHtml = showApprovalGate && (instance.approvalHistory || []).length > 0
      ? `<div class="approval-history-list">
          <strong>Approval History:</strong>
          ${(instance.approvalHistory || []).map((a) => `
            <div>• <strong>${escapeHtml(a.decision)}</strong> (${escapeHtml(formatDate(a.decidedAt, dateFmt))} ${escapeHtml(formatTime(a.decidedAt, timeFmt))})${a.remarks ? ` — ${escapeHtml(a.remarks)}` : ''}</div>
          `).join('')}
        </div>`
      : '';

    return `
      <article class="wf-step-card ${getStepCardClass(step.status)}" data-step-card="${escapeHtml(step.id)}">
        <div class="wf-step-top">
          <div class="wf-step-heading">
            <span class="wf-step-num">${step.stepNumber || step.order}</span>
            <div style="min-width:0;flex:1;">
              <div class="wf-step-title">
                <span>${escapeHtml(step.title || step.name)}</span>
                <span class="badge ${getStepBadgeClass(step.status)}" style="font-size:0.66rem;">${escapeHtml(step.status)}</span>
                ${step.isMandatory
                  ? '<span class="badge badge-neutral" style="font-size:0.64rem;">Mandatory</span>'
                  : '<span class="badge badge-info" style="font-size:0.64rem;">Optional</span>'}
                ${step.isConditional ? '<span class="badge badge-purple" style="font-size:0.64rem;">Conditional</span>' : ''}
                ${step.isOverrideSkip ? '<span class="badge badge-warning" style="font-size:0.64rem;">Override Skip</span>' : ''}
              </div>
              ${step.description ? `<div class="wf-step-desc">${escapeHtml(step.description)}</div>` : ''}
            </div>
          </div>

          <div class="wf-step-actions">
            ${canStart ? `<button type="button" class="btn btn-primary btn-sm" data-step-act="start" data-step-id="${escapeHtml(step.id)}">${icon('play', { size: 13 })} Start</button>` : ''}
            ${canResume ? `<button type="button" class="btn btn-primary btn-sm" data-step-act="resume" data-step-id="${escapeHtml(step.id)}">${icon('play', { size: 13 })} Resume</button>` : ''}
            ${canPause ? `<button type="button" class="btn btn-secondary btn-sm" data-step-act="pause" data-step-id="${escapeHtml(step.id)}">${icon('pause', { size: 13 })} Pause</button>` : ''}
            ${canComplete && !showApprovalGate ? `<button type="button" class="btn btn-secondary btn-sm" data-step-act="complete" data-step-id="${escapeHtml(step.id)}" style="color:var(--success);border-color:var(--success-border);">${icon('check', { size: 13 })} ${step.status === 'Pending' || step.status === 'Blocked' ? 'Complete Manually' : 'Complete'}</button>` : ''}
            ${canSkip ? `<button type="button" class="btn btn-ghost btn-sm" data-step-act="skip" data-step-id="${escapeHtml(step.id)}">${icon('skip-forward', { size: 13 })} Skip</button>` : ''}
            ${canBlock ? `<button type="button" class="btn btn-ghost btn-sm" data-step-act="block" data-step-id="${escapeHtml(step.id)}" style="color:var(--danger);">${icon('x-circle', { size: 13 })} Block</button>` : ''}
            ${canReopen ? `<button type="button" class="btn btn-secondary btn-sm" data-step-act="reopen" data-step-id="${escapeHtml(step.id)}">${icon('rotate-ccw', { size: 13 })} Reopen</button>` : ''}
            ${stepSessions.length > 0 || step.status === 'Completed' ? `<button type="button" class="btn btn-ghost btn-sm" data-step-act="time-history" data-step-id="${escapeHtml(step.id)}">${icon('clock', { size: 13 })} ${stepSessions.length > 0 ? `Time History (${stepSessions.length})` : 'Time History'}</button>` : ''}
            <button type="button" class="btn btn-ghost btn-sm" data-step-act="remark" data-step-id="${escapeHtml(step.id)}" title="Add/edit remarks">${icon('message-square', { size: 13 })} Remarks</button>
          </div>
        </div>

        <div class="wf-step-meta">
          ${timeChipHtml}
          <span>Started: <strong>${step.startedAt ? `${escapeHtml(formatDate(step.startedAt, dateFmt))} ${escapeHtml(formatTime(step.startedAt, timeFmt))}` : '—'}</strong></span>
          <span>Completed: <strong>${step.completedAt ? `${escapeHtml(formatDate(step.completedAt, dateFmt))} ${escapeHtml(formatTime(step.completedAt, timeFmt))}` : '—'}</strong></span>
          ${(step.history || []).length > 0 ? `<span class="badge badge-neutral" style="font-size:0.64rem;">${step.history.length} prior event(s) preserved</span>` : ''}
        </div>

        ${step.blockedReason ? `<div class="wf-step-note wf-step-note--danger"><strong>Blocked:</strong> ${escapeHtml(step.blockedReason)}</div>` : ''}
        ${step.skipReason ? `<div class="wf-step-note"><strong>Skip Reason${step.isOverrideSkip ? ' (Authorized Override)' : ''}:</strong> ${escapeHtml(step.skipReason)}</div>` : ''}
        ${step.remarks ? `<div class="wf-step-note"><strong>Remarks:</strong> ${escapeHtml(step.remarks)}</div>` : ''}

        ${Array.isArray(step.subOptions) && step.subOptions.length > 0 ? `
          <div class="wf-suboptions-box" aria-label="Informational sub-options">
            <div class="wf-suboptions-title">Informational Sub-options <span class="text-muted" style="font-weight:400;">(Reference only — does not affect progress)</span></div>
            <ul class="wf-suboptions-list">
              ${step.subOptions.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}

        ${Array.isArray(step.qcChecklist) && step.qcChecklist.length > 0 ? `
          <div class="wf-qc-box" aria-label="Final QC Verification Checklist">
            <div class="wf-qc-title">${icon('shield-check', { size: 14 })} FINAL QC VERIFICATION CHECKLIST <span class="text-muted" style="font-weight:400;">(Inside Step 04 — informational only)</span></div>
            <ul class="wf-suboptions-list">
              ${step.qcChecklist.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}

        ${embeddedImgHtml}

        ${showApprovalGate ? `
          <div class="approval-gate-box">
            <div class="approval-gate-head">
              <span>${icon('shield-check', { size: 15 })} Conditional Approval Gate ${instance.approvalState ? `— Current: ${escapeHtml(instance.approvalState)}` : ''}</span>
              <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                <button type="button" class="btn btn-secondary btn-sm" data-approval="Awaiting Approval" data-step-id="${escapeHtml(step.id)}" style="height:28px;font-size:0.74rem;">Awaiting Approval</button>
                <button type="button" class="btn btn-danger btn-sm" data-approval="Rejected" data-step-id="${escapeHtml(step.id)}" style="height:28px;font-size:0.74rem;">Reject</button>
                <button type="button" class="btn btn-primary btn-sm" data-approval="Approved" data-step-id="${escapeHtml(step.id)}" style="height:28px;font-size:0.74rem;background:var(--success);border-color:var(--success);">Approve</button>
              </div>
            </div>
            <div class="text-muted" style="font-size:0.75rem;">
              Approval pending keeps the job in <strong>Awaiting Approval</strong> and blocks automatic completion. Rejecting preserves full remarks for correction &amp; resubmission.
            </div>
            ${approvalHistoryHtml}
          </div>
        ` : ''}

        ${showLinkedCtpAction ? `
          <div class="wf-step-note wf-step-note--approval flex items-center justify-between gap-2" style="flex-wrap:wrap;">
            <span><strong>Artwork Approved:</strong> ${job.linkedChildJobId
              ? `Linked CTP Setup job created: <a href="#/job/${encodeURIComponent(job.linkedChildJobId)}" class="mono" style="font-weight:700;color:var(--primary);">${escapeHtml(job.linkedChildJobCode || '')}</a>${job.linkedChildJobTitle ? ` — ${escapeHtml(job.linkedChildJobTitle)}` : ''}.`
              : 'Ready to create a separate linked <strong>CTP Setup</strong> job (same Job Bag No., independent 4-step workflow).'}</span>
            <div class="flex items-center gap-2" style="flex-wrap:wrap;">
              ${job.linkedChildJobId
                ? `<a href="#/job/${encodeURIComponent(job.linkedChildJobId)}" class="btn btn-primary btn-sm">${icon('link', { size: 13 })} Open Linked CTP Job (${escapeHtml(job.linkedChildJobCode || 'CTP')})</a>`
                : `<button type="button" class="btn btn-primary btn-sm" id="wf-create-linked-ctp-job-btn" data-step-id="${escapeHtml(step.id)}">${icon('plus', { size: 13 })} Open Linked CTP Setup Job</button>`}
            </div>
          </div>
        ` : ''}
      </article>
    `;
  }).join('');

  const timelineHtml = workflowTimeline.length === 0
    ? '<p class="text-muted" style="font-size:0.8rem;">No workflow events recorded yet.</p>'
    : `<div class="list-stack">${workflowTimeline.slice(-15).reverse().map((ev) => `
        <div class="activity-row">
          <span class="activity-dot"></span>
          <div class="list-item-main">
            <div class="list-item-title">${escapeHtml(ev.eventType)}</div>
            <div class="list-item-meta">${escapeHtml(ev.description)}</div>
            <div class="list-item-meta">${escapeHtml(formatDate(ev.date, dateFmt))} · ${escapeHtml(formatTime(ev.timestamp, timeFmt))}</div>
          </div>
        </div>
      `).join('')}</div>`;

  container.innerHTML = `
    ${stageSwitcherHtml}

    <!-- A. Workflow Header + B. Progress Bar -->
    <section class="wf-header-card">
      <div class="flex items-start justify-between gap-3" style="flex-wrap:wrap;">
        <div>
          <div class="flex items-center gap-2 mb-2" style="flex-wrap:wrap;">
            <span class="badge ${getStepBadgeClass(instance.status)}">${escapeHtml(instance.status)}</span>
            <span class="badge badge-neutral">Template v${Number(instance.templateVersion || 1)}</span>
            <span class="badge ${instance.isPrimary ? 'badge-primary' : 'badge-info'}">${instance.isPrimary ? 'Primary Workflow' : 'Linked Stage'}</span>
            ${instance.approvalState ? `<span class="badge badge-purple">Approval: ${escapeHtml(instance.approvalState)}</span>` : ''}
          </div>
          <h2 style="font-size:1.15rem;font-weight:700;">${escapeHtml(instance.name)}</h2>
          <p class="text-muted mt-1" style="font-size:0.8rem;">
            ${escapeHtml(job.jobId)} — ${escapeHtml(job.title)}
            ${parentWorkflow ? ` · Linked from <strong>${escapeHtml(parentWorkflow.name)}</strong>` : ''}
          </p>
        </div>
        <div style="text-align:right;">
          <div style="font-size:1.85rem;font-weight:800;line-height:1;color:${p.percent === 100 ? 'var(--success)' : 'var(--primary)'};" class="tabular-nums">${Number(p.percent || 0)}%</div>
          <div class="text-muted" style="font-size:0.74rem;margin-top:3px;">${p.mandatoryCompleted || 0} / ${p.mandatoryTotal || 0} mandatory done${p.mandatorySkippedOverride > 0 ? ` · ${p.mandatorySkippedOverride} override skip` : ''}</div>
        </div>
      </div>

      <div class="wf-progress-wrap mt-3">
        <div class="wf-progress-bar"><div class="wf-progress-fill ${fillClass}" style="width:${Number(p.percent || 0)}%;"></div></div>
        <div class="wf-progress-meta">
          <span>Total Recorded Working Time: <strong class="mono">${formatDurationHoursMinutes(totalWorkflowMs / 1000)}</strong> · Sessions: <strong>${completedSessionsCount}</strong> · Manual completions: <strong>${manuallyCompletedCount}</strong> · Adjusted: <strong>${adjustedSessionsCount}</strong></span>
          ${p.optionalTotal > 0 ? `<span>Optional: <strong>${p.optionalCompleted || 0} / ${p.optionalTotal}</strong></span>` : '<span>No optional steps</span>'}
        </div>
      </div>

      <div class="wf-mini-stats">
        <div class="wf-mini-stat"><div class="wf-mini-stat-label">Total</div><div class="wf-mini-stat-val">${p.totalSteps || 0}</div></div>
        <div class="wf-mini-stat"><div class="wf-mini-stat-label">Completed</div><div class="wf-mini-stat-val" style="color:var(--success);">${p.completed || 0}</div></div>
        <div class="wf-mini-stat"><div class="wf-mini-stat-label">Pending</div><div class="wf-mini-stat-val">${p.pending || 0}</div></div>
        <div class="wf-mini-stat"><div class="wf-mini-stat-label">In Progress</div><div class="wf-mini-stat-val" style="color:var(--primary);">${p.inProgress || 0}</div></div>
        <div class="wf-mini-stat"><div class="wf-mini-stat-label">Paused</div><div class="wf-mini-stat-val" style="color:var(--warning);">${p.paused || 0}</div></div>
        <div class="wf-mini-stat"><div class="wf-mini-stat-label">Skipped</div><div class="wf-mini-stat-val">${p.skipped || 0}</div></div>
        <div class="wf-mini-stat"><div class="wf-mini-stat-label">Blocked</div><div class="wf-mini-stat-val" style="color:var(--danger);">${p.blocked || 0}</div></div>
      </div>
    </section>

    <!-- C. Step Execution List -->
    <div class="wf-steps-list mb-4">
      ${stepsHtml}
    </div>

    <!-- E. Workflow Timeline (shared activityLogs store) -->
    <section class="card">
      <div class="card-header">
        <h3 class="card-title">${icon('history', { size: 16 })} Workflow Timeline (${workflowTimeline.length})</h3>
        <span class="badge badge-neutral">Shared activityLogs store</span>
      </div>
      <div class="card-body">${timelineHtml}</div>
    </section>
  `;

  const redraw = async (keepWfId = instance.id) => {
    await onJobUpdated?.(keepWfId);
  };

  // Bind embedded Artwork/Setup image upload cards inside CTP steps
  bindImageCardEvents(container, {
    job,
    imagesMapObj: jobImages,
    workflowStepId: null,
    onChanged: () => redraw()
  });

  // Switch between Primary / Linked CTP stages
  container.querySelectorAll('[data-wf-switch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      renderJobWorkflowSection(container, job, {
        selectedWorkflowId: btn.dataset.wfSwitch,
        onJobUpdated
      });
    });
  });

  // Create a brand-new linked CTP Setup JOB directly from Artwork Development Step 3
  container.querySelector('#wf-create-linked-ctp-job-btn')?.addEventListener('click', async (e) => {
    const stepId = e.currentTarget.dataset.stepId;
    const ok = await confirmDialog({
      title: 'Create Linked CTP Setup Job?',
      message: `This will open a new independent "CTP Setup" job (new Job ID, same Job Bag No. if set, 4-Step CTP workflow) linked bidirectionally with ${job.jobId} ("${job.title}").`,
      confirmLabel: 'Create & Open CTP Job'
    });
    if (!ok) return;
    try {
      const { job: newCtp, alreadyExisted } = await createLinkedCtpJobFromArtwork(job.id);
      if (!alreadyExisted && stepId) {
        await completeStep(stepId).catch(() => {});
      }
      showToast({
        title: alreadyExisted ? 'Linked CTP Job Found' : 'Linked CTP Setup Job Created',
        message: `${newCtp.jobId} — ${newCtp.title}`,
        type: 'success'
      });
      router.navigate(`job/${newCtp.id}`);
    } catch (err) {
      showToast({ message: err.message || 'Unable to create linked CTP Setup job.', type: 'error' });
    }
  });

  // Legacy linked stage button (kept for backwards compatibility)
  container.querySelector('#wf-create-linked-ctp-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Create Linked CTP Setup Workflow?',
      message: 'This creates an independent 4-step CTP Setup stage linked to this approved Artwork Development workflow without duplicating the job or altering Artwork history.',
      confirmLabel: 'Create Linked CTP Stage'
    });
    if (!ok) return;
    try {
      const linked = await createLinkedCtpWorkflow(instance.id);
      showToast({ message: 'Linked CTP Setup workflow stage created!', type: 'success' });
      await redraw(linked.id);
    } catch (err) {
      showToast({ message: err.message || 'Unable to create linked CTP stage.', type: 'error' });
    }
  });

  // Step action buttons
  container.querySelectorAll('[data-step-act]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const act = btn.dataset.stepAct;
      const step = steps.find((s) => s.id === btn.dataset.stepId);
      if (!step) return;

      try {
        const stepSessions = sessionsByStep.get(step.id) || [];
        const activeSession = stepSessions.find((s) => s.status === 'Running' || s.status === 'Paused') || null;

        if (act === 'time-history') {
          await openStepTimeHistoryModal(step, { onChanged: () => redraw() });
          return;
        }

        if (act === 'start' || act === 'resume') {
          if (autoTimersOn) {
            if (act === 'resume' && activeSession && activeSession.status === 'Paused') {
              await resumeActiveTimer(activeSession.id);
              showToast({ message: `Resumed timer for step ${step.stepNumber}: ${step.title}.`, type: 'success' });
              await redraw();
            } else {
              await handleStartStepTimer(step.id, { onDone: () => redraw() });
            }
            return;
          }
          // Automatic timers disabled in Settings — preserve step-only workflow control
          const activeOther = await findActiveRunningStep(step.id);
          if (activeOther) {
            const ok = await confirmDialog({
              title: 'Another Step Is In Progress',
              message: `Step "${activeOther.step.title}" on ${activeOther.step.jobCode} is currently In Progress. Pause it and ${act} "${step.title}"?`,
              confirmLabel: `Pause & ${act === 'resume' ? 'Resume' : 'Start'}`
            });
            if (!ok) return;
            await startOrResumeStep(step.id, { pauseOtherStep: activeOther });
          } else {
            await startOrResumeStep(step.id);
          }
          showToast({ message: `${act === 'resume' ? 'Resumed' : 'Started'} step ${step.stepNumber}: ${step.title}.`, type: 'success' });
          await redraw();
        } else if (act === 'pause') {
          if (activeSession && activeSession.status === 'Running') {
            await pauseActiveTimer(activeSession.id);
          } else {
            await pauseStep(step.id);
          }
          showToast({ message: `Paused step ${step.stepNumber}: ${step.title}.`, type: 'warning' });
          await redraw();
        } else if (act === 'complete') {
          const reqImgType = getRequiredImageTypeForStep(step, instance);
          const finalizeStepCompletion = async () => {
            if (activeSession && (activeSession.status === 'Running' || activeSession.status === 'Paused')) {
              await completeActiveTimer(activeSession.id, { completeStepFlag: true });
            } else {
              await completeStep(step.id);
            }
          };

          if (reqImgType && !jobImages[reqImgType]) {
            const imgLabel = getImageTypeLabel(reqImgType);
            openTextReasonModal({
              title: `${imgLabel} Required`,
              subtitle: `Step ${step.stepNumber}: ${step.title}`,
              label: 'Authorized Override Reason (required to complete without image)',
              placeholder: `Explain why this step is being completed without uploading the ${imgLabel}…`,
              confirmLabel: 'Complete with Override',
              variant: 'danger',
              required: true,
              extraHtml: `
                <div class="callout callout--warning mb-3">
                  <span class="callout-icon">${icon('alert-triangle', { size: 16 })}</span>
                  <div>No <strong>${escapeHtml(imgLabel)}</strong> has been uploaded for <strong>${escapeHtml(job.jobId)}</strong>. Upload the image directly inside Step ${step.stepNumber} first, or authorize an override below.</div>
                </div>
                <label class="flex items-center gap-2 mb-3" style="font-size:0.82rem;cursor:pointer;">
                  <input type="checkbox" id="wf-override-check"> I authorize completing this step without the ${escapeHtml(imgLabel)}.
                </label>
              `,
              onConfirm: async (reason, overrideAuthorized) => {
                if (!overrideAuthorized) {
                  throw new Error('Check the authorization box to override the missing image requirement.');
                }
                const prevRemarks = step.remarks ? `${step.remarks}\n` : '';
                await updateStepRemarks(step.id, `${prevRemarks}[Image Override — ${imgLabel}]: ${reason}`);
                await logActivity({
                  jobId: job.id,
                  workflowInstanceId: instance.id,
                  workflowStepId: step.id,
                  eventType: 'Workflow Step Override',
                  title: `${step.title} Completed Without ${imgLabel}`,
                  description: `Authorized override used to complete Step ${step.stepNumber} (${step.title}) without ${imgLabel}. Reason: ${reason}`,
                  metadata: { imageType: reqImgType, overrideReason: reason }
                });
                await finalizeStepCompletion();
                showToast({ message: `Completed step ${step.stepNumber} with authorized override.`, type: 'warning' });
                await redraw();
              }
            });
            return;
          }

          await finalizeStepCompletion();
          showToast({ message: `Completed step ${step.stepNumber}: ${step.title}.`, type: 'success' });
          await redraw();
        } else if (act === 'skip') {
          openTextReasonModal({
            title: step.isMandatory ? 'Override Skip Mandatory Step' : 'Skip Optional Step',
            subtitle: `Step ${step.stepNumber}: ${step.title}`,
            label: step.isMandatory ? 'Required Override Reason' : 'Reason (optional)',
            placeholder: 'Explain why this step is being skipped…',
            confirmLabel: 'Skip Step',
            variant: step.isMandatory ? 'danger' : 'primary',
            required: step.isMandatory,
            extraHtml: step.isMandatory
              ? `<div class="callout callout--warning mb-3"><span class="callout-icon">${icon('shield-alert', { size: 16 })}</span><div>Skipping a mandatory step does <strong>not</strong> count it as completed in the progress formula unless tracked separately as an override.</div></div>
                 <label class="flex items-center gap-2 mb-3" style="font-size:0.82rem;cursor:pointer;"><input type="checkbox" id="wf-override-check"> I authorize overriding this mandatory step.</label>`
              : '',
            onConfirm: async (reason, overrideAuthorized) => {
              if (activeSession && (activeSession.status === 'Running' || activeSession.status === 'Paused')) {
                await completeActiveTimer(activeSession.id, { completeStepFlag: false });
              }
              await skipStep(step.id, { reason, overrideAuthorized });
              showToast({ message: `Skipped step ${step.stepNumber}.`, type: 'info' });
              await redraw();
            }
          });
        } else if (act === 'block') {
          openTextReasonModal({
            title: 'Mark Step Blocked',
            subtitle: `Step ${step.stepNumber}: ${step.title}`,
            label: 'Blocking Reason',
            placeholder: 'Describe what is blocking this step (e.g., missing dieline, client clarification)…',
            confirmLabel: 'Mark Blocked',
            variant: 'danger',
            required: true,
            onConfirm: async (reason) => {
              if (activeSession && (activeSession.status === 'Running' || activeSession.status === 'Paused')) {
                await completeActiveTimer(activeSession.id, { completeStepFlag: false });
              }
              await blockStep(step.id, reason);
              showToast({ message: `Step ${step.stepNumber} marked Blocked.`, type: 'warning' });
              await redraw();
            }
          });
        } else if (act === 'reopen') {
          openTextReasonModal({
            title: 'Reopen Step',
            subtitle: `Step ${step.stepNumber}: ${step.title} (previous timestamps preserved)`,
            label: 'Reason for Reopening (optional)',
            placeholder: 'e.g., Client correction requested…',
            confirmLabel: 'Reopen Step',
            required: false,
            onConfirm: async (reason) => {
              await reopenStep(step.id, 'Pending', reason);
              showToast({ message: `Reopened step ${step.stepNumber}. Previous history preserved.`, type: 'info' });
              await redraw();
            }
          });
        } else if (act === 'remark') {
          openTextReasonModal({
            title: 'Step Remarks',
            subtitle: `Step ${step.stepNumber}: ${step.title}`,
            label: 'Remarks',
            placeholder: 'Add production notes, trapping values, or QA remarks…',
            confirmLabel: 'Save Remarks',
            required: false,
            initialValue: step.remarks || '',
            onConfirm: async (remarks) => {
              await updateStepRemarks(step.id, remarks);
              showToast({ message: 'Remarks saved.', type: 'success' });
              await redraw();
            }
          });
        }
      } catch (err) {
        showToast({ message: err.message || 'Workflow action failed.', type: 'error' });
      }
    });
  });

  // Conditional Approval Gate decision buttons
  container.querySelectorAll('[data-approval]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const decision = btn.dataset.approval;
      const stepId = btn.dataset.stepId;

      if (decision === 'Rejected') {
        openTextReasonModal({
          title: 'Reject Approval & Request Correction',
          subtitle: 'Rejection remarks are required and permanently saved in approval history.',
          label: 'Correction / Rejection Remarks',
          placeholder: 'Describe the artwork corrections needed before resubmission…',
          confirmLabel: 'Record Rejection',
          variant: 'danger',
          required: true,
          onConfirm: async (remarks) => {
            await recordApprovalDecision(stepId, 'Rejected', remarks);
            showToast({ message: 'Rejection recorded. Artwork history preserved for correction.', type: 'warning' });
            await redraw();
          }
        });
      } else {
        openTextReasonModal({
          title: decision === 'Approved' ? 'Approve Artwork' : 'Mark Awaiting Approval',
          subtitle: decision === 'Approved'
            ? 'Approving unlocks linked CTP Setup workflow creation.'
            : 'Job status moves to Awaiting Approval and cannot be closed automatically.',
          label: 'Approval Remarks (optional)',
          placeholder: decision === 'Approved' ? 'e.g., Approved by client email…' : 'e.g., Sent proof PDF for sign-off…',
          confirmLabel: decision === 'Approved' ? 'Confirm Approval' : 'Set Awaiting Approval',
          required: false,
          onConfirm: async (remarks) => {
            await recordApprovalDecision(stepId, decision, remarks);
            showToast({
              message: decision === 'Approved'
                ? 'Artwork Approved! Linked CTP Setup stage is now available.'
                : 'Workflow and job marked Awaiting Approval.',
              type: 'success'
            });
            await redraw();
          }
        });
      }
    });
  });
}
