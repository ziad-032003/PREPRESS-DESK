/**
 * PREPRESS DESK — activity-log.js
 * Complete Phase 4 Daily Activity Dashboard:
 * Date navigation (Prev / Date Picker / Next / Today), 6 live summary KPI cards,
 * midnight-split Working Time breakdown by Job Type, combinable filters,
 * Daily Job Summary table, and clickable Daily Activity Timeline.
 */

import { icon } from '../components/icons.js';
import { createDataTable } from '../components/table.js';
import { state } from '../core/state.js';
import {
  escapeHtml,
  formatDate,
  formatTime,
  formatDurationHoursMinutes,
  toLocalDateKey,
  shiftLocalDateKey,
  debounce
} from '../core/utilities.js';
import { getDailyActivityData } from '../services/report-service.js';
import { getJobSettings } from '../services/settings-service.js';

const dailyState = {
  dateKey: toLocalDateKey(),
  query: '',
  jobType: '',
  activityCategory: '',
  workflowStatus: ''
};

const CATEGORY_LABELS = {
  job: 'Job Activity',
  workflow: 'Workflow',
  timer: 'Timer',
  approval: 'Approval',
  attachment: 'Attachment',
  manual: 'Manual Note'
};

export async function renderActivityPage(container) {
  const [{ value: jobSettings }, data] = await Promise.all([
    getJobSettings(),
    getDailyActivityData(dailyState.dateKey)
  ]);

  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const isToday = dailyState.dateKey === toLocalDateKey();

  const typeChoices = [...new Set([
    ...jobSettings.jobTypes.map((jt) => jt.name),
    ...data.dailyJobRows.map((r) => r.jobType)
  ].filter(Boolean))];

  const s = data.summary;
  const maxTypeSec = Math.max(1, ...data.typeBreakdown.map((t) => t.seconds));

  const breakdownHtml = data.typeBreakdown.length === 0
    ? '<p class="text-muted" style="font-size:0.82rem;">No active timer segments recorded on this date.</p>'
    : `<div class="daily-breakdown-list">${data.typeBreakdown.map((row) => `
        <div class="daily-breakdown-row">
          <strong style="color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(row.jobType)}</strong>
          <div class="daily-breakdown-bar"><div class="daily-breakdown-fill" style="width:${Math.max(4, Math.round((row.seconds / maxTypeSec) * 100))}%;"></div></div>
          <span class="mono" style="text-align:right;font-weight:700;">${formatDurationHoursMinutes(row.seconds)}</span>
        </div>
      `).join('')}</div>`;

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Daily Activity</h1>
        <p class="page-subtitle">Actual working hours (midnight-split, paused time excluded), steps completed, and audit timeline for <strong>${escapeHtml(formatDate(dailyState.dateKey, dateFmt))}</strong>.</p>
      </div>
      <div class="page-actions daily-date-bar">
        <button type="button" class="btn btn-secondary btn-sm" id="da-prev-btn" aria-label="Previous day">${icon('chevron-left', { size: 15 })} Prev</button>
        <input id="da-date-picker" type="date" class="filter-date-input" value="${escapeHtml(dailyState.dateKey)}" style="height:34px;">
        <button type="button" class="btn btn-secondary btn-sm" id="da-next-btn" aria-label="Next day">Next ${icon('chevron-right', { size: 15 })}</button>
        <button type="button" class="btn ${isToday ? 'btn-primary' : 'btn-secondary'} btn-sm" id="da-today-btn">Today</button>
      </div>
    </div>

    <!-- 6 Live Daily Summary Cards -->
    <section class="daily-kpi-grid" aria-label="Daily Summary">
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.72rem;font-weight:600;">Total Jobs Worked On</div><div style="font-size:1.55rem;font-weight:750;margin-top:4px;" class="tabular-nums">${s.totalJobsWorkedOn}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.72rem;font-weight:600;">Jobs Completed</div><div style="font-size:1.55rem;font-weight:750;margin-top:4px;color:var(--success);" class="tabular-nums">${s.jobsCompleted}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.72rem;font-weight:600;">Still In Progress</div><div style="font-size:1.55rem;font-weight:750;margin-top:4px;color:var(--warning);" class="tabular-nums">${s.jobsStillInProgress}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.72rem;font-weight:600;">Total Working Time</div><div style="font-size:1.38rem;font-weight:800;margin-top:6px;color:var(--primary);" class="mono">${formatDurationHoursMinutes(s.totalWorkingSeconds)}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.72rem;font-weight:600;">Workflow Steps Done</div><div style="font-size:1.55rem;font-weight:750;margin-top:4px;" class="tabular-nums">${s.stepsCompleted}</div></div></div>
      <div class="card"><div class="card-body"><div class="text-muted" style="font-size:0.72rem;font-weight:600;">Total Activities</div><div style="font-size:1.55rem;font-weight:750;margin-top:4px;" class="tabular-nums">${s.totalActivities}</div></div></div>
    </section>

    <!-- Working Time Breakdown by Job Type -->
    <section class="card mb-4" aria-label="Working Time by Job Type">
      <div class="card-header">
        <h2 class="card-title">${icon('clock', { size: 16 })} Total Working Time: <span class="mono text-primary">${formatDurationHoursMinutes(s.totalWorkingSeconds)}</span></h2>
        <span class="badge badge-neutral">Paused time excluded · Midnight-split</span>
      </div>
      <div class="card-body">${breakdownHtml}</div>
    </section>

    <!-- Combinable Filters -->
    <section class="card mb-4">
      <div class="card-body filter-toolbar">
        <div class="filter-top-row">
          <div class="filter-search-wrap">
            <span class="filter-search-icon">${icon('search', { size: 16 })}</span>
            <input id="da-search" type="search" class="filter-search-input" placeholder="Search by Job ID or Job Title…" value="${escapeHtml(dailyState.query)}">
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="da-clear-filters">${icon('filter', { size: 14 })} Clear Filters</button>
        </div>
        <div class="filter-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr));">
          <div class="filter-control-group">
            <label class="filter-label" for="da-type">Job Type</label>
            <select id="da-type" class="filter-select">
              <option value="">All Job Types</option>
              ${typeChoices.map((t) => `<option value="${escapeHtml(t)}" ${dailyState.jobType === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="da-cat">Activity Type</label>
            <select id="da-cat" class="filter-select">
              <option value="">All Activities</option>
              <option value="job" ${dailyState.activityCategory === 'job' ? 'selected' : ''}>Job Activities</option>
              <option value="workflow" ${dailyState.activityCategory === 'workflow' ? 'selected' : ''}>Workflow Activities</option>
              <option value="timer" ${dailyState.activityCategory === 'timer' ? 'selected' : ''}>Timer Activities</option>
              <option value="approval" ${dailyState.activityCategory === 'approval' ? 'selected' : ''}>Approval Activities</option>
              <option value="attachment" ${dailyState.activityCategory === 'attachment' ? 'selected' : ''}>Attachments</option>
              <option value="manual" ${dailyState.activityCategory === 'manual' ? 'selected' : ''}>Manual Notes</option>
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="da-wf-status">Workflow Status</label>
            <select id="da-wf-status" class="filter-select">
              <option value="">All Statuses</option>
              ${['Pending', 'In Progress', 'Paused', 'Awaiting Approval', 'Blocked', 'Completed', 'Not Initialized'].map((st) => `<option value="${st}" ${dailyState.workflowStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
    </section>

    <!-- Daily Job Summary Table -->
    <section class="card mb-4">
      <div class="card-header">
        <h2 class="card-title">${icon('briefcase', { size: 16 })} Daily Job Summary</h2>
      </div>
      <div id="da-jobs-mount"></div>
    </section>

    <!-- Daily Activity Timeline -->
    <section class="card">
      <div class="card-header">
        <h2 class="card-title">${icon('activity', { size: 16 })} Daily Activity Timeline</h2>
        <span class="badge badge-neutral" id="da-timeline-count">0 entries</span>
      </div>
      <div class="card-body" id="da-timeline-mount"></div>
    </section>
  `;

  const applyFiltersAndDraw = () => {
    const q = dailyState.query.trim().toLowerCase();

    const filteredJobs = data.dailyJobRows.filter((row) => {
      if (q && !`${row.jobId} ${row.title}`.toLowerCase().includes(q)) return false;
      if (dailyState.jobType && row.jobType !== dailyState.jobType) return false;
      if (dailyState.workflowStatus && row.workflowStatus !== dailyState.workflowStatus) return false;
      return true;
    });

    const jobTypeById = new Map(data.dailyJobRows.map((r) => [r.id, r]));
    const filteredTimeline = data.timeline.filter((act) => {
      if (q && !`${act.jobCode} ${act.jobTitle} ${act.description}`.toLowerCase().includes(q)) return false;
      if (dailyState.activityCategory && act.category !== dailyState.activityCategory) return false;
      if (dailyState.jobType) {
        const meta = jobTypeById.get(act.jobId);
        if (meta && meta.jobType !== dailyState.jobType) return false;
      }
      if (dailyState.workflowStatus) {
        const meta = jobTypeById.get(act.jobId);
        if (meta && meta.workflowStatus !== dailyState.workflowStatus) return false;
      }
      return true;
    });

    const jobsMount = container.querySelector('#da-jobs-mount');
    jobsMount.innerHTML = '';
    jobsMount.appendChild(createDataTable({
      columns: [
        { key: 'jobId', label: 'Job ID', render: (r) => `<a href="#/job/${encodeURIComponent(r.id)}" class="job-code-link">${escapeHtml(r.jobId)}</a>` },
        { key: 'title', label: 'Job Title', render: (r) => `<a href="#/job/${encodeURIComponent(r.id)}" class="job-title-link" style="max-width:220px;">${escapeHtml(r.title)}</a>` },
        { key: 'jobType', label: 'Job Type', render: (r) => `<span class="badge badge-neutral">${escapeHtml(r.jobType)}</span>` },
        {
          key: 'workflowProgress',
          label: 'Workflow Progress',
          render: (r) => r.workflowProgress === null ? '<span class="text-muted">Not initialized</span>' : `<strong>${r.workflowProgress}%</strong>`
        },
        { key: 'stepsCompletedToday', label: 'Steps Completed Today', render: (r) => `<strong class="tabular-nums">${r.stepsCompletedToday}</strong>` },
        { key: 'workingSecondsToday', label: 'Working Time Today', render: (r) => `<span class="mono" style="font-weight:700;">${formatDurationHoursMinutes(r.workingSecondsToday)}</span>` },
        { key: 'currentStatus', label: 'Current Status', render: (r) => `<span class="badge badge-primary">${escapeHtml(r.currentStatus)}</span>` }
      ],
      rows: filteredJobs,
      emptyTitle: 'No job activity on this date',
      emptyText: 'Select another date or run a job workflow / timer to record production activity.'
    }));

    container.querySelector('#da-timeline-count').textContent = `${filteredTimeline.length} entries`;
    const timelineMount = container.querySelector('#da-timeline-mount');
    if (filteredTimeline.length === 0) {
      timelineMount.innerHTML = `
        <div class="empty-state empty-state--compact">
          <div class="empty-state-icon">${icon('activity', { size: 20 })}</div>
          <div class="empty-state-title">No matching activities for ${escapeHtml(formatDate(dailyState.dateKey, dateFmt))}</div>
        </div>
      `;
    } else {
      timelineMount.innerHTML = `<div class="list-stack">${filteredTimeline.map((a) => `
        <div class="activity-row">
          <span class="activity-dot"></span>
          <div class="list-item-main" style="flex:1;">
            <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;">
              <div class="list-item-title">
                ${a.jobId ? `<a href="#/job/${encodeURIComponent(a.jobId)}" class="mono text-primary" style="text-decoration:none;">${escapeHtml(a.jobCode)}</a> · ` : ''}
                ${escapeHtml(a.title || a.eventType)}
                <span class="badge badge-neutral" style="font-size:0.64rem;margin-left:5px;">${escapeHtml(CATEGORY_LABELS[a.category] || a.eventType)}</span>
                ${a.isManuallyAdjusted ? '<span class="badge badge-warning" style="font-size:0.64rem;">Manually Adjusted</span>' : ''}
              </div>
              <span class="text-muted mono" style="font-size:0.74rem;">${escapeHtml(formatTime(a.timestamp, timeFmt, true))}</span>
            </div>
            <div class="list-item-meta">${escapeHtml(a.description)}</div>
            <div class="list-item-meta flex items-center gap-3" style="flex-wrap:wrap;">
              ${a.stepTitle ? `<span>Step: <strong>${escapeHtml(a.stepTitle)}</strong></span>` : ''}
              ${typeof a.durationSeconds === 'number' ? `<span class="step-time-chip" style="padding:1px 6px;font-size:0.68rem;">${formatDurationHoursMinutes(a.durationSeconds)}</span>` : ''}
            </div>
          </div>
        </div>
      `).join('')}</div>`;
    }
  };

  // Wire Date navigation
  container.querySelector('#da-prev-btn')?.addEventListener('click', () => {
    dailyState.dateKey = shiftLocalDateKey(dailyState.dateKey, -1);
    renderActivityPage(container);
  });
  container.querySelector('#da-next-btn')?.addEventListener('click', () => {
    dailyState.dateKey = shiftLocalDateKey(dailyState.dateKey, 1);
    renderActivityPage(container);
  });
  container.querySelector('#da-today-btn')?.addEventListener('click', () => {
    dailyState.dateKey = toLocalDateKey();
    renderActivityPage(container);
  });
  container.querySelector('#da-date-picker')?.addEventListener('change', (e) => {
    if (e.target.value) {
      dailyState.dateKey = e.target.value;
      renderActivityPage(container);
    }
  });

  // Wire combinable filters
  const debouncedSearch = debounce((val) => {
    dailyState.query = val;
    applyFiltersAndDraw();
  }, 140);
  container.querySelector('#da-search')?.addEventListener('input', (e) => debouncedSearch(e.target.value));
  container.querySelector('#da-type')?.addEventListener('change', (e) => { dailyState.jobType = e.target.value; applyFiltersAndDraw(); });
  container.querySelector('#da-cat')?.addEventListener('change', (e) => { dailyState.activityCategory = e.target.value; applyFiltersAndDraw(); });
  container.querySelector('#da-wf-status')?.addEventListener('change', (e) => { dailyState.workflowStatus = e.target.value; applyFiltersAndDraw(); });
  container.querySelector('#da-clear-filters')?.addEventListener('click', () => {
    dailyState.query = '';
    dailyState.jobType = '';
    dailyState.activityCategory = '';
    dailyState.workflowStatus = '';
    container.querySelector('#da-search').value = '';
    container.querySelector('#da-type').value = '';
    container.querySelector('#da-cat').value = '';
    container.querySelector('#da-wf-status').value = '';
    applyFiltersAndDraw();
  });

  applyFiltersAndDraw();
}
