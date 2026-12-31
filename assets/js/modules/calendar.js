/**
 * PREPRESS DESK — calendar.js
 * Complete Phase 5 Production Calendar: Monthly, Weekly & Daily views,
 * Prev/Next/Today/Date Picker navigation, Workload Overview strip,
 * combinable filters, color-coded priority/status/overdue chips,
 * and direct scheduling / click-through to Job Details.
 */

import { icon } from '../components/icons.js';
import { state } from '../core/state.js';
import { db, STORES } from '../core/database.js';
import {
  escapeHtml,
  formatDate,
  toLocalDateKey,
  shiftLocalDateKey,
  getDeadlineState,
  getPriorityBadgeClass,
  getStatusBadgeClass
} from '../core/utilities.js';
import { JOB_STATUSES, JOB_PRIORITIES } from '../core/validation.js';
import { getAllJobs } from '../services/job-service.js';
import { getJobSettings } from '../services/settings-service.js';
import { getWorkloadOverview } from '../services/schedule-service.js';
import { evaluateReminders } from '../services/notification-service.js';
import { openScheduleJobModal } from './schedule-modal.js';

const calState = {
  view: 'month', // 'month' | 'week' | 'day'
  anchorDate: toLocalDateKey(),
  jobType: '',
  status: '',
  priority: '',
  deadlineCondition: '',
  assignedDesignerId: '',
  scheduleFilter: '' // '' | 'scheduled' | 'unscheduled'
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function getEntryColorClass(job, dlState) {
  if (job.status === 'Completed') return 'cal-entry--completed';
  if (dlState.isOverdue) return 'cal-entry--overdue';
  if (job.status === 'Awaiting Approval') return 'cal-entry--approval';
  switch (job.priority) {
    case 'Critical': return 'cal-entry--critical';
    case 'Urgent': return 'cal-entry--urgent';
    case 'High': return 'cal-entry--high';
    default: return 'cal-entry--normal';
  }
}

function getJobsForDate(jobs, dateKey) {
  const entries = [];
  for (const job of jobs) {
    const isDeadline = job.deadlineDate === dateKey;
    const sd = job.scheduledStartDate;
    const ed = job.scheduledEndDate || sd;
    const isScheduled = Boolean(sd && dateKey >= sd && dateKey <= ed);
    if (isDeadline || isScheduled) {
      entries.push({ job, isDeadline, isScheduled });
    }
  }
  return entries.sort((a, b) => {
    const ad = getDeadlineState(a.job).isOverdue ? 0 : 1;
    const bd = getDeadlineState(b.job).isOverdue ? 0 : 1;
    if (ad !== bd) return ad - bd;
    return String(a.job.jobId).localeCompare(String(b.job.jobId));
  });
}

function formatPeriodTitle(view, anchorKey) {
  const [y, m, d] = anchorKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (view === 'month') return `${MONTHS[dt.getMonth()]} ${dt.getFullYear()}`;
  if (view === 'day') return formatDate(anchorKey, 'DD MMM YYYY');
  const start = new Date(dt);
  start.setDate(dt.getDate() - dt.getDay());
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return `${formatDate(start, 'DD MMM YYYY')} – ${formatDate(end, 'DD MMM YYYY')}`;
}

export async function renderCalendarPage(container) {
  await evaluateReminders();

  const [allJobs, workload, designers, jobSettingsRes] = await Promise.all([
    getAllJobs({ includeArchived: false }),
    getWorkloadOverview(),
    db.getAll(STORES.DESIGNERS),
    getJobSettings()
  ]);

  const designerMap = new Map(designers.map((d) => [d.id, d.name]));
  const dateFmt = state.getSetting('general', { dateFormat: 'DD MMM YYYY' }).dateFormat || 'DD MMM YYYY';
  const typeChoices = [...new Set([...jobSettingsRes.value.jobTypes.map((t) => t.name), ...allJobs.map((j) => j.jobType)].filter(Boolean))];
  const todayKey = toLocalDateKey();

  const filteredJobs = allJobs.filter((job) => {
    if (calState.jobType && job.jobType !== calState.jobType) return false;
    if (calState.status && job.status !== calState.status) return false;
    if (calState.priority && job.priority !== calState.priority) return false;
    if (calState.assignedDesignerId && job.assignedDesignerId !== calState.assignedDesignerId) return false;
    if (calState.deadlineCondition) {
      const dl = getDeadlineState(job);
      if (dl.state !== calState.deadlineCondition) return false;
    }
    const hasSchedule = Boolean(job.scheduledStartDate);
    if (calState.scheduleFilter === 'scheduled' && !hasSchedule) return false;
    if (calState.scheduleFilter === 'unscheduled' && hasSchedule) return false;
    return true;
  });

  const renderChip = ({ job, isDeadline, isScheduled }) => {
    const dl = getDeadlineState(job);
    const cls = getEntryColorClass(job, dl);
    const tag = isDeadline && isScheduled ? 'Due + Sch' : isDeadline ? 'Due' : 'Sch';
    const dName = designerMap.get(job.assignedDesignerId) || '';
    const tooltip = `${job.jobId} — ${job.title}\nType: ${job.jobType} | Priority: ${job.priority} | Status: ${job.status}\nDeadline: ${job.deadlineDate || 'None'}${dName ? `\nDesigner: ${dName}` : ''}`;

    return `
      <a href="#/job/${encodeURIComponent(job.id)}" class="cal-entry ${cls}" title="${escapeHtml(tooltip)}">
        <div class="cal-entry-head">
          <span class="mono">${escapeHtml(job.jobId)}</span>
          <span style="font-size:0.62rem;opacity:0.85;">${tag}</span>
        </div>
        <div class="cal-entry-title">${escapeHtml(job.title)}</div>
        <div style="font-size:0.62rem;opacity:0.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(job.priority)} · ${escapeHtml(dl.isOverdue ? 'Overdue' : job.status)}</div>
      </a>
    `;
  };

  let calendarBodyHtml = '';

  if (calState.view === 'month') {
    const [y, m] = calState.anchorDate.split('-').map(Number);
    const firstDay = new Date(y, m - 1, 1);
    const startOffset = firstDay.getDay();
    const gridStart = new Date(y, m - 1, 1 - startOffset);

    const cellsHtml = [];
    for (let i = 0; i < 42; i += 1) {
      const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const key = toLocalDateKey(cellDate);
      const isCurrentMonth = cellDate.getMonth() === m - 1;
      const isToday = key === todayKey;
      const dayEntries = getJobsForDate(filteredJobs, key);

      cellsHtml.push(`
        <div class="cal-day-cell ${isCurrentMonth ? '' : 'cal-day-cell--muted'} ${isToday ? 'cal-day-cell--today' : ''}">
          <div class="cal-day-num-row">
            <span class="cal-day-num">${cellDate.getDate()}</span>
            ${dayEntries.length > 0 ? `<span class="text-muted" style="font-size:0.64rem;font-weight:600;">${dayEntries.length}</span>` : ''}
          </div>
          ${dayEntries.map(renderChip).join('')}
        </div>
      `);
    }

    calendarBodyHtml = `
      <div class="cal-month-wrap">
        <div class="cal-month-grid">
          ${WEEKDAYS.map((w) => `<div class="cal-weekday-head">${w}</div>`).join('')}
          ${cellsHtml.join('')}
        </div>
      </div>
    `;
  } else if (calState.view === 'week') {
    const [y, m, d] = calState.anchorDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const weekStart = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - dt.getDay());

    const cols = [];
    for (let i = 0; i < 7; i += 1) {
      const cDate = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i);
      const key = toLocalDateKey(cDate);
      const isToday = key === todayKey;
      const dayEntries = getJobsForDate(filteredJobs, key);
      cols.push(`
        <div class="cal-week-col ${isToday ? 'cal-week-col--today' : ''}">
          <div class="cal-week-head">
            <span>${WEEKDAYS[i]} ${cDate.getDate()}</span>
            ${isToday ? '<span class="badge badge-primary" style="font-size:0.62rem;">Today</span>' : `<span class="text-muted" style="font-size:0.68rem;">${dayEntries.length}</span>`}
          </div>
          ${dayEntries.length === 0 ? '<span class="text-muted" style="font-size:0.72rem;">No entries</span>' : dayEntries.map(renderChip).join('')}
        </div>
      `);
    }
    calendarBodyHtml = `<div class="cal-week-wrap"><div class="cal-week-grid">${cols.join('')}</div></div>`;
  } else {
    const dayEntries = getJobsForDate(filteredJobs, calState.anchorDate);
    calendarBodyHtml = dayEntries.length === 0
      ? `<div class="empty-state"><div class="empty-state-icon">${icon('calendar', { size: 22 })}</div><div class="empty-state-title">No deadlines or scheduled jobs on ${escapeHtml(formatDate(calState.anchorDate, dateFmt))}</div></div>`
      : dayEntries.map(({ job, isDeadline, isScheduled }) => {
        const dl = getDeadlineState(job);
        const cls = getEntryColorClass(job, dl);
        const dName = designerMap.get(job.assignedDesignerId) || 'Unassigned';
        return `
          <div class="cal-day-agenda-card ${cls}" style="background:var(--bg-surface);">
            <div style="min-width:0;flex:1;">
              <div class="flex items-center gap-2 mb-1" style="flex-wrap:wrap;">
                <a href="#/job/${encodeURIComponent(job.id)}" class="job-code-link">${escapeHtml(job.jobId)}</a>
                <span class="badge badge-neutral">${escapeHtml(job.jobType)}</span>
                <span class="badge ${getPriorityBadgeClass(job.priority)}">${escapeHtml(job.priority)}</span>
                <span class="badge ${getStatusBadgeClass(job.status)}">${escapeHtml(job.status)}</span>
                <span class="badge ${dl.badgeClass}">${escapeHtml(dl.label)}</span>
                ${isDeadline ? '<span class="badge badge-danger" style="font-size:0.64rem;">Deadline</span>' : ''}
                ${isScheduled ? '<span class="badge badge-info" style="font-size:0.64rem;">Scheduled</span>' : ''}
              </div>
              <a href="#/job/${encodeURIComponent(job.id)}" class="job-title-link" style="font-size:0.95rem;">${escapeHtml(job.title)}</a>
              <div class="text-muted mt-1" style="font-size:0.78rem;">
                Designer: <strong>${escapeHtml(dName)}</strong>
                ${job.deadlineDate ? ` · Deadline: <strong>${escapeHtml(formatDate(job.deadlineDate, dateFmt))}${job.deadlineTime ? ` ${escapeHtml(job.deadlineTime)}` : ''}</strong>` : ''}
                ${job.scheduledStartDate ? ` · Scheduled: <strong>${escapeHtml(formatDate(job.scheduledStartDate, dateFmt))}${job.scheduledStartTime ? ` ${escapeHtml(job.scheduledStartTime)}` : ''}</strong>` : ''}
              </div>
            </div>
            <div class="flex items-center gap-2">
              <button type="button" class="btn btn-secondary btn-sm" data-cal-schedule="${escapeHtml(job.id)}">${icon('calendar-clock', { size: 13 })} Schedule</button>
              <a href="#/job/${encodeURIComponent(job.id)}" class="btn btn-primary btn-sm">Open Job</a>
            </div>
          </div>
        `;
      }).join('');
  }

  const unscheduledJobs = allJobs.filter((j) => j.status !== 'Completed' && j.status !== 'Cancelled' && !j.scheduledStartDate);

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Calendar &amp; Scheduling</h1>
        <p class="page-subtitle">Monthly, weekly, and daily production schedule with deadlines, priorities &amp; conflict detection.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-primary btn-sm" id="cal-quick-schedule-btn">
          ${icon('calendar-clock', { size: 15 })} Schedule a Job
        </button>
      </div>
    </div>

    <!-- Workload Overview Strip -->
    <section class="workload-grid" aria-label="Workload Overview">
      <div class="workload-card"><div class="workload-card-label">Scheduled Today</div><div class="workload-card-val">${workload.scheduledToday}</div></div>
      <div class="workload-card"><div class="workload-card-label">Tomorrow</div><div class="workload-card-val">${workload.scheduledTomorrow}</div></div>
      <div class="workload-card"><div class="workload-card-label">Next 7 Days</div><div class="workload-card-val">${workload.scheduledNext7}</div></div>
      <div class="workload-card"><div class="workload-card-label">Next 30 Days</div><div class="workload-card-val">${workload.scheduledNext30}</div></div>
      <div class="workload-card"><div class="workload-card-label">Total Pending</div><div class="workload-card-val">${workload.pendingTotal}</div></div>
      <div class="workload-card"><div class="workload-card-label">Overdue</div><div class="workload-card-val" style="color:var(--danger);">${workload.overdueTotal}</div></div>
      <div class="workload-card"><div class="workload-card-label">Urgent / Critical</div><div class="workload-card-val" style="color:var(--warning);">${workload.urgentCriticalTotal}</div></div>
      <div class="workload-card"><div class="workload-card-label">Awaiting Approval</div><div class="workload-card-val" style="color:var(--purple);">${workload.awaitingApprovalTotal}</div></div>
    </section>

    <!-- Filters -->
    <section class="card mb-4">
      <div class="card-body filter-toolbar">
        <div class="filter-grid" style="grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));">
          <div class="filter-control-group">
            <label class="filter-label" for="cf-type">Job Type</label>
            <select id="cf-type" class="filter-select">
              <option value="">All Types</option>
              ${typeChoices.map((t) => `<option value="${escapeHtml(t)}" ${calState.jobType === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="cf-status">Status</label>
            <select id="cf-status" class="filter-select">
              <option value="">All Statuses</option>
              ${JOB_STATUSES.map((s) => `<option value="${s}" ${calState.status === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="cf-priority">Priority</label>
            <select id="cf-priority" class="filter-select">
              <option value="">All Priorities</option>
              ${JOB_PRIORITIES.map((p) => `<option value="${p}" ${calState.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="cf-dl">Deadline Condition</label>
            <select id="cf-dl" class="filter-select">
              <option value="">All Conditions</option>
              <option value="overdue" ${calState.deadlineCondition === 'overdue' ? 'selected' : ''}>Overdue</option>
              <option value="due-today" ${calState.deadlineCondition === 'due-today' ? 'selected' : ''}>Due Today</option>
              <option value="due-soon" ${calState.deadlineCondition === 'due-soon' ? 'selected' : ''}>Due Soon</option>
              <option value="upcoming" ${calState.deadlineCondition === 'upcoming' ? 'selected' : ''}>Upcoming</option>
              <option value="completed-on-time" ${calState.deadlineCondition === 'completed-on-time' ? 'selected' : ''}>Completed On Time</option>
              <option value="completed-late" ${calState.deadlineCondition === 'completed-late' ? 'selected' : ''}>Completed Late</option>
              <option value="no-deadline" ${calState.deadlineCondition === 'no-deadline' ? 'selected' : ''}>No Deadline</option>
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="cf-designer">Designer</label>
            <select id="cf-designer" class="filter-select">
              <option value="">All Designers</option>
              ${designers.map((d) => `<option value="${escapeHtml(d.id)}" ${calState.assignedDesignerId === d.id ? 'selected' : ''}>${escapeHtml(d.name)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="cf-sch">Scheduling</label>
            <select id="cf-sch" class="filter-select">
              <option value="">Scheduled &amp; Unscheduled</option>
              <option value="scheduled" ${calState.scheduleFilter === 'scheduled' ? 'selected' : ''}>Scheduled Only</option>
              <option value="unscheduled" ${calState.scheduleFilter === 'unscheduled' ? 'selected' : ''}>Unscheduled Only</option>
            </select>
          </div>
        </div>
        <div class="filter-summary-bar">
          <div class="cal-legend">
            <span class="cal-legend-item"><span class="cal-legend-swatch" style="background:#64748b;"></span>Normal</span>
            <span class="cal-legend-item"><span class="cal-legend-swatch" style="background:#0284c7;"></span>High</span>
            <span class="cal-legend-item"><span class="cal-legend-swatch" style="background:#d97706;"></span>Urgent</span>
            <span class="cal-legend-item"><span class="cal-legend-swatch" style="background:#dc2626;"></span>Critical</span>
            <span class="cal-legend-item"><span class="cal-legend-swatch" style="background:#b91c1c;"></span>Overdue</span>
            <span class="cal-legend-item"><span class="cal-legend-swatch" style="background:#7c3aed;"></span>Awaiting Approval</span>
            <span class="cal-legend-item"><span class="cal-legend-swatch" style="background:#16a34a;"></span>Completed</span>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="cf-clear-btn">${icon('filter', { size: 13 })} Clear Filters</button>
        </div>
      </div>
    </section>

    <!-- Calendar Card -->
    <section class="card">
      <div class="card-header cal-toolbar">
        <div class="flex items-center gap-2" style="flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="cal-prev-btn">${icon('chevron-left', { size: 14 })} Prev</button>
          <button type="button" class="btn btn-secondary btn-sm" id="cal-today-btn">Today</button>
          <button type="button" class="btn btn-secondary btn-sm" id="cal-next-btn">Next ${icon('chevron-right', { size: 14 })}</button>
          <input id="cal-date-picker" type="date" class="filter-date-input" value="${escapeHtml(calState.anchorDate)}" style="height:34px;">
        </div>
        <h2 class="cal-period-title">${escapeHtml(formatPeriodTitle(calState.view, calState.anchorDate))}</h2>
        <div class="segmented" role="tablist" aria-label="Calendar View">
          <button type="button" class="segmented-btn ${calState.view === 'month' ? 'active' : ''}" data-cal-view="month">Month</button>
          <button type="button" class="segmented-btn ${calState.view === 'week' ? 'active' : ''}" data-cal-view="week">Week</button>
          <button type="button" class="segmented-btn ${calState.view === 'day' ? 'active' : ''}" data-cal-view="day">Day</button>
        </div>
      </div>
      <div class="card-body" style="${calState.view === 'day' ? 'padding:16px;' : 'padding:0;'}">
        ${calendarBodyHtml}
      </div>
    </section>

    ${unscheduledJobs.length > 0 ? `
      <section class="card mt-4">
        <div class="card-header">
          <h3 class="card-title">${icon('calendar-clock', { size: 16 })} Unscheduled Active Jobs (${unscheduledJobs.length})</h3>
        </div>
        <div class="card-body flex items-center gap-2" style="flex-wrap:wrap;">
          ${unscheduledJobs.slice(0, 10).map((j) => `
            <button type="button" class="btn btn-secondary btn-sm" data-cal-schedule="${escapeHtml(j.id)}">
              <span class="mono text-primary">${escapeHtml(j.jobId)}</span> · ${escapeHtml(j.title.slice(0, 26))}${j.title.length > 26 ? '…' : ''}
            </button>
          `).join('')}
        </div>
      </section>
    ` : ''}
  `;

  // Wire view switch
  container.querySelectorAll('[data-cal-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      calState.view = btn.dataset.calView;
      renderCalendarPage(container);
    });
  });

  // Wire date nav
  const shiftAnchor = (dir) => {
    const [y, m, d] = calState.anchorDate.split('-').map(Number);
    if (calState.view === 'month') {
      calState.anchorDate = toLocalDateKey(new Date(y, m - 1 + dir, 1));
    } else if (calState.view === 'week') {
      calState.anchorDate = shiftLocalDateKey(calState.anchorDate, dir * 7);
    } else {
      calState.anchorDate = shiftLocalDateKey(calState.anchorDate, dir);
    }
    renderCalendarPage(container);
  };

  container.querySelector('#cal-prev-btn')?.addEventListener('click', () => shiftAnchor(-1));
  container.querySelector('#cal-next-btn')?.addEventListener('click', () => shiftAnchor(1));
  container.querySelector('#cal-today-btn')?.addEventListener('click', () => {
    calState.anchorDate = toLocalDateKey();
    renderCalendarPage(container);
  });
  container.querySelector('#cal-date-picker')?.addEventListener('change', (e) => {
    if (e.target.value) {
      calState.anchorDate = e.target.value;
      renderCalendarPage(container);
    }
  });

  // Wire filters
  for (const [sel, key] of [
    ['#cf-type', 'jobType'],
    ['#cf-status', 'status'],
    ['#cf-priority', 'priority'],
    ['#cf-dl', 'deadlineCondition'],
    ['#cf-designer', 'assignedDesignerId'],
    ['#cf-sch', 'scheduleFilter']
  ]) {
    container.querySelector(sel)?.addEventListener('change', (e) => {
      calState[key] = e.target.value;
      renderCalendarPage(container);
    });
  }
  container.querySelector('#cf-clear-btn')?.addEventListener('click', () => {
    calState.jobType = '';
    calState.status = '';
    calState.priority = '';
    calState.deadlineCondition = '';
    calState.assignedDesignerId = '';
    calState.scheduleFilter = '';
    renderCalendarPage(container);
  });

  // Wire scheduling buttons
  container.querySelectorAll('[data-cal-schedule]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = allJobs.find((j) => j.id === btn.dataset.calSchedule);
      if (target) openScheduleJobModal(target, { defaultDate: calState.anchorDate, onSaved: () => renderCalendarPage(container) });
    });
  });

  container.querySelector('#cal-quick-schedule-btn')?.addEventListener('click', () => {
    const first = unscheduledJobs[0] || allJobs.find((j) => j.status !== 'Completed' && j.status !== 'Cancelled');
    if (first) openScheduleJobModal(first, { defaultDate: calState.anchorDate, onSaved: () => renderCalendarPage(container) });
  });
}
