/**
 * PREPRESS DESK — dashboard.js
 * Dynamic production dashboard driven strictly by live IndexedDB records (zero hardcoded stats).
 */

import { icon } from '../components/icons.js';
import { router } from '../core/router.js';
import { state } from '../core/state.js';
import { escapeHtml, formatDate, formatTime, formatDurationClock, formatDurationShort, formatDurationHoursMinutes, toLocalDateKey, shiftLocalDateKey, getDeadlineState, getDaysRemainingInfo, isJobDueThisWeek, getPriorityBadgeClass } from '../core/utilities.js';
import { getDashboardMetrics, getUpcomingDeadlines, getAllJobs } from '../services/job-service.js';
import { getRecentActivities } from '../services/activity-service.js';
import { getActiveSession, computeSessionDurationsMs } from '../services/timer-service.js';
import { getAnalyticsSummary, getDailyActivityData } from '../services/report-service.js';
import { getWorkflowTemplates } from '../services/workflow-service.js';
import { getAllJobBagGroups } from '../services/job-bag-service.js';
import { getAllReworkRecords, getReworkDashboardCounts } from '../services/rework-service.js';
import { getExcelSyncMeta } from '../services/excel-sync-service.js';
import { evaluateReminders } from '../services/notification-service.js';
import { computeAnalyticsBundle } from '../services/analytics-service.js';
import { renderBarChartSvg, renderLineChartSvg, renderDoughnutChartSvg } from '../components/charts.js';
import { showToast } from '../components/toast.js';

const RANGE_OPTIONS = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 Days' },
  { key: '30d', label: '30 Days' },
  { key: 'month', label: 'This Month' }
];

/**
 * Render the dynamic dashboard into the workspace container.
 * @param {HTMLElement} container
 * @param {{ openNewJobNotice?: () => void }} [options]
 */
export async function renderDashboard(container, { openNewJobNotice } = {}) {
  const activeRange = state.get('dashboardRange') || '7d';
  const generalSettings = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = generalSettings.dateFormat || 'DD MMM YYYY';
  const timeFmt = generalSettings.timeFormat || '12h';

  await evaluateReminders();

  const [metrics, dailyToday, activeSession, deadlines, activities, analytics, templates, allActiveJobs, dashBundle, bagGroups, allReworks, reworkCounts, excelSync] = await Promise.all([
    getDashboardMetrics(),
    getDailyActivityData(toLocalDateKey()),
    getActiveSession(),
    getUpcomingDeadlines(6),
    getRecentActivities(8),
    getAnalyticsSummary(activeRange),
    getWorkflowTemplates(),
    getAllJobs({ includeArchived: false }),
    computeAnalyticsBundle({ rangePreset: activeRange, chartPeriod: 'daily', includeArchived: false }),
    getAllJobBagGroups(),
    getAllReworkRecords(),
    getReworkDashboardCounts(),
    getExcelSyncMeta()
  ]);
  const todayActiveMs = (dailyToday.summary.totalWorkingSeconds || 0) * 1000;
  const activeSessionMs = activeSession ? computeSessionDurationsMs(activeSession, Date.now()).activeMs : 0;

  const todayKey = toLocalDateKey();
  const next7End = shiftLocalDateKey(todayKey, 6);
  const incompleteJobs = allActiveJobs.filter((j) => j.status !== 'Completed' && j.status !== 'Cancelled');
  const overdueList = incompleteJobs.filter((j) => getDeadlineState(j).isOverdue);
  const dueTodayCount = incompleteJobs.filter((j) => getDeadlineState(j).state === 'due-today').length;
  const dueWeekCount = incompleteJobs.filter((j) => isJobDueThisWeek(j)).length;
  const todayScheduled = incompleteJobs.filter((j) => j.scheduledStartDate && j.scheduledStartDate <= todayKey && (j.scheduledEndDate || j.scheduledStartDate) >= todayKey);
  const upcomingScheduled = incompleteJobs.filter((j) => j.scheduledStartDate && j.scheduledStartDate > todayKey && j.scheduledStartDate <= next7End).sort((a, b) => a.scheduledStartDate.localeCompare(b.scheduledStartDate));
  const priorityJobs = incompleteJobs.filter((j) => ['High', 'Urgent', 'Critical'].includes(j.priority)).sort((a, b) => ({ Critical: 4, Urgent: 3, High: 2 }[b.priority] || 0) - ({ Critical: 4, Urgent: 3, High: 2 }[a.priority] || 0));

  // Keep global sidebar badges synced with live DB counts
  state.set({
    badges: {
      totalJobs: metrics.totalJobs,
      pendingJobs: metrics.pendingJobs,
      overdueJobs: metrics.overdueJobs,
      awaitingApproval: metrics.awaitingApproval,
      activeReworks: reworkCounts.activeReworks
    }
  });

  const kpiCards = [
    { label: 'Total Jobs', value: metrics.totalJobs, icon: 'layers', color: 'blue', sub: 'Active in database' },
    { label: 'Received Today', value: metrics.receivedToday, icon: 'inbox', color: 'cyan', sub: 'Logged today' },
    { label: 'Completed Today', value: metrics.completedToday, icon: 'check-circle-2', color: 'green', sub: `${metrics.totalCompleted} total completed` },
    { label: 'Assigned / Pending', value: metrics.pendingJobs, icon: 'hourglass', color: 'slate', sub: `${metrics.assignedJobs} assigned · ${metrics.onHoldJobs} hold` },
    { label: 'Jobs In Progress', value: metrics.inProgressJobs, icon: 'play-circle', color: 'orange', sub: 'Currently active' },
    { label: 'Awaiting Approval', value: metrics.awaitingApproval, icon: 'clock', color: 'purple', sub: 'Client / QA sign-off' },
    { label: 'Overdue Jobs', value: metrics.overdueJobs, icon: 'alert-triangle', color: 'red', sub: 'Past deadline' },
    { label: 'Completed This Month', value: metrics.completedThisMonth, icon: 'calendar-check', color: 'teal', sub: 'This month' }
  ];

  const completionRateDisplay = metrics.completionRate !== null ? `${metrics.completionRate}%` : '—';
  const avgTimeDisplay = metrics.avgCompletionMs !== null ? formatDurationShort(metrics.avgCompletionMs) : '—';
  const totalTemplateSteps = templates.reduce((sum, t) => sum + (t.steps?.length || 0), 0);

  const deadlinesHtml = deadlines.length === 0
    ? `
      <div class="empty-state empty-state--compact">
        <div class="empty-state-icon">${icon('calendar', { size: 20 })}</div>
        <div class="empty-state-title">No upcoming deadlines</div>
        <div class="empty-state-text">Jobs registered in Phase 2 will appear here ordered by deadline with automatic overdue highlights.</div>
      </div>
    `
    : `<div class="list-stack">${deadlines.map((job) => `
      <div class="list-item ${job._isOverdue ? 'list-item--overdue' : ''}">
        <div class="list-item-main">
          <div class="list-item-title">
            <a href="#/job/${encodeURIComponent(job.id)}" style="color:inherit;text-decoration:none;">
              <span class="mono text-primary">${escapeHtml(job.jobId)}</span> — ${escapeHtml(job.title)}
            </a>
          </div>
          <div class="list-item-meta">${escapeHtml(job.jobType)} · Due ${escapeHtml(formatDate(job.deadlineDate, dateFmt))}${job.deadlineTime ? ` at ${escapeHtml(job.deadlineTime)}` : ''}</div>
        </div>
        <div class="flex items-center gap-2">
          ${job._isOverdue ? '<span class="badge badge-danger">Overdue</span>' : `<span class="badge badge-neutral">${escapeHtml(job.status)}</span>`}
        </div>
      </div>
    `).join('')}</div>`;

  const activitiesHtml = activities.length === 0
    ? `
      <div class="empty-state empty-state--compact">
        <div class="empty-state-icon">${icon('activity', { size: 20 })}</div>
        <div class="empty-state-title">No job activity yet</div>
        <div class="empty-state-text">Every job creation, workflow step, timer action, status update, and manual note will be recorded chronologically here.</div>
      </div>
    `
    : `<div class="list-stack">${activities.map((item) => `
      <div class="activity-row">
        <span class="activity-dot" aria-hidden="true"></span>
        <div class="list-item-main">
          <div class="list-item-title">
            ${item.jobId
              ? `<a href="#/job/${encodeURIComponent(item.jobId)}" style="color:inherit;text-decoration:none;">${item.jobCode ? `<span class="mono text-primary">${escapeHtml(item.jobCode)}</span> · ` : ''}${escapeHtml(item.jobTitle || item.eventType)}</a>`
              : `${item.jobCode ? `<span class="mono text-primary">${escapeHtml(item.jobCode)}</span> · ` : ''}${escapeHtml(item.jobTitle || item.eventType)}`}
          </div>
          <div class="list-item-meta">${escapeHtml(item.description)}</div>
          <div class="list-item-meta">${escapeHtml(formatDate(item.date, dateFmt))} · ${escapeHtml(formatTime(item.timestamp, timeFmt))}</div>
        </div>
      </div>
    `).join('')}</div>`;

  const rangeButtonsHtml = RANGE_OPTIONS.map((opt) => `
    <button type="button" class="segmented-btn ${opt.key === activeRange ? 'active' : ''}" data-range-key="${opt.key}">
      ${escapeHtml(opt.label)}
    </button>
  `).join('');

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Production Dashboard</h1>
        <p class="page-subtitle">Live overview of prepress jobs, daily production activity, deadlines, and database status.</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="dash-refresh-btn">
          ${icon('refresh-cw', { size: 15 })}
          <span>Refresh Data</span>
        </button>
        <button type="button" class="btn btn-primary btn-sm" id="dash-new-job-btn">
          ${icon('plus', { size: 15 })}
          <span>New Job</span>
        </button>
      </div>
    </div>

    <!-- Live Foundation Status Banner -->
    <div class="dashboard-top-banner">
      <div class="banner-left">
        <span class="banner-dot" aria-hidden="true"></span>
        <span><strong>Production Ready</strong> · Master Database: IndexedDB (<code>PrepressDeskDB v8</code>)</span>
      </div>
      <div class="banner-meta">
        <span class="banner-chip">19 Object Stores Ready</span>
        <span class="banner-chip">${templates.length} Workflow Templates (${totalTemplateSteps} steps)</span>
        <span class="banner-chip">${metrics.totalJobs} Jobs · ${bagGroups.length} Bags</span>
        <a href="#/backup" class="banner-chip" style="text-decoration:none;color:inherit;" title="Manage Excel Database Mirror">
          Excel Sync: <strong>${escapeHtml(excelSync.status || 'Disconnected')}</strong>${excelSync.pendingCount ? ` (${excelSync.pendingCount} pending)` : ''}
        </a>
      </div>
    </div>

    <!-- 8 KPI Cards -->
    <section aria-label="Key Performance Indicators" class="kpi-grid">
      ${kpiCards.map((card) => `
        <article class="kpi-card kpi-card--${card.color}">
          <div class="kpi-top">
            <span class="kpi-label">${escapeHtml(card.label)}</span>
            <span class="kpi-icon">${icon(card.icon, { size: 18 })}</span>
          </div>
          <div class="kpi-value">${card.value}</div>
          <div class="kpi-foot">
            <span>${escapeHtml(card.sub)}</span>
            <span class="badge badge-neutral">Live DB</span>
          </div>
        </article>
      `).join('')}
    </section>

    <!-- Section E: Quick Actions -->
    <section aria-label="Quick Actions" class="quick-actions-grid">
      <button type="button" class="quick-action-btn quick-action-btn--primary" data-quick-action="new-job">
        <span class="quick-action-icon">${icon('plus', { size: 18 })}</span>
        <span class="quick-action-text">
          <span class="quick-action-title">New Job</span>
          <span class="quick-action-sub">Register incoming job</span>
        </span>
      </button>
      <button type="button" class="quick-action-btn" data-quick-action="resume-job">
        <span class="quick-action-icon">${icon('play-circle', { size: 18 })}</span>
        <span class="quick-action-text">
          <span class="quick-action-title">Resume Job</span>
          <span class="quick-action-sub">Continue active work</span>
        </span>
      </button>
      <button type="button" class="quick-action-btn" data-quick-action="pending-jobs">
        <span class="quick-action-icon">${icon('hourglass', { size: 18 })}</span>
        <span class="quick-action-text">
          <span class="quick-action-title">View Pending Jobs</span>
          <span class="quick-action-sub">${metrics.pendingJobs} pending right now</span>
        </span>
      </button>
      <button type="button" class="quick-action-btn" data-quick-action="today-activity">
        <span class="quick-action-icon">${icon('activity', { size: 18 })}</span>
        <span class="quick-action-text">
          <span class="quick-action-title">Today's Activity</span>
          <span class="quick-action-sub">Daily production log</span>
        </span>
      </button>
      <button type="button" class="quick-action-btn" data-quick-action="reports">
        <span class="quick-action-icon">${icon('bar-chart-3', { size: 18 })}</span>
        <span class="quick-action-text">
          <span class="quick-action-title">View Reports</span>
          <span class="quick-action-sub">Analytics &amp; exports</span>
        </span>
      </button>
    </section>

    <!-- Section A: Today's Production -->
    <section class="card mb-4" aria-label="Today's Production">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('timer', { size: 17 })} Today's Production</h2>
          <p class="card-subtitle">Real-time snapshot of today's workload and tracked working time.</p>
        </div>
        <a href="#/activity" class="btn btn-ghost btn-sm">Open Daily Activity ${icon('arrow-right', { size: 14 })}</a>
      </div>
      <div class="card-body">
        <div class="production-metrics">
          <div class="prod-stat">
            <span class="prod-stat-label">Jobs Worked On Today</span>
            <span class="prod-stat-value">${dailyToday.summary.totalJobsWorkedOn}</span>
          </div>
          <div class="prod-stat">
            <span class="prod-stat-label">Steps Completed Today</span>
            <span class="prod-stat-value" style="color:var(--success);">${dailyToday.summary.stepsCompleted}</span>
          </div>
          <div class="prod-stat">
            <span class="prod-stat-label">Currently Active Jobs</span>
            <span class="prod-stat-value">${metrics.inProgressJobs}</span>
          </div>
          <div class="prod-stat">
            <span class="prod-stat-label">Pending (Prev. Days)</span>
            <span class="prod-stat-value">${metrics.pendingFromPreviousDays}</span>
          </div>
          <div class="prod-stat">
            <span class="prod-stat-label">Today's Working Time</span>
            <span class="prod-stat-value tabular-nums mono">${formatDurationHoursMinutes(todayActiveMs / 1000)}</span>
          </div>
        </div>
        <div class="dash-timer-card ${activeSession ? (activeSession.status === 'Running' ? 'dash-timer-card--running' : 'dash-timer-card--paused') : ''} mb-3">
          ${activeSession ? `
            <div class="flex items-center gap-3" style="flex-wrap:wrap;">
              <span class="badge ${activeSession.status === 'Running' ? 'badge-primary' : 'badge-warning'}">${escapeHtml(activeSession.status)} Timer</span>
              <a href="#/job/${encodeURIComponent(activeSession.jobId)}?tab=workflow&wf=${encodeURIComponent(activeSession.workflowInstanceId)}" style="color:var(--text-primary);font-weight:650;">
                <span class="mono text-primary">${escapeHtml(activeSession.jobCode)}</span> — ${escapeHtml(activeSession.jobTitle)} · Step ${activeSession.stepNumber}: ${escapeHtml(activeSession.stepTitle)}
              </a>
            </div>
            <strong class="mono" data-live-session-id="${escapeHtml(activeSession.id)}" data-base-ms="0">${formatDurationClock(activeSessionMs)}</strong>
          ` : `
            <span class="text-muted" style="font-size:0.82rem;">${icon('clock', { size: 15 })} <strong>Currently Running Timer:</strong> No active timer session. Start a timer from any Job → Workflow step.</span>
            <a href="#/workflows" class="btn btn-secondary btn-sm">Open Workflow Center</a>
          `}
        </div>
        ${metrics.totalJobs === 0 ? `
          <div class="callout callout--primary">
            <span class="callout-icon">${icon('info', { size: 17 })}</span>
            <div>
              <strong>Clean production workspace ready.</strong> No dummy jobs or hardcoded numbers are seeded. Click <strong>New Job</strong> to register your first job (<code>PP-YYYY-0001</code>) and watch all dashboard KPIs update automatically.
            </div>
          </div>
        ` : ''}
      </div>
    </section>

    <!-- Phase 5 Smart Calendar Summary & Schedule Panels -->
    <section class="card mb-4" aria-label="Calendar Summary">
      <div class="card-header">
        <h2 class="card-title">${icon('calendar', { size: 17 })} Calendar Summary &amp; Schedule</h2>
        <a href="#/calendar" class="btn btn-ghost btn-sm">Open Full Calendar ${icon('arrow-right', { size: 14 })}</a>
      </div>
      <div class="card-body">
        <div class="production-metrics production-metrics--4">
          <div class="prod-stat"><span class="prod-stat-label">Jobs Due Today</span><span class="prod-stat-value" style="color:var(--warning);">${dueTodayCount}</span></div>
          <div class="prod-stat"><span class="prod-stat-label">Jobs Due This Week</span><span class="prod-stat-value">${dueWeekCount}</span></div>
          <div class="prod-stat"><span class="prod-stat-label">Upcoming Deadlines</span><span class="prod-stat-value text-primary">${deadlines.filter((d) => !d._isOverdue).length}</span></div>
          <div class="prod-stat"><span class="prod-stat-label">Overdue Jobs</span><span class="prod-stat-value" style="color:var(--danger);">${overdueList.length}</span></div>
        </div>
        <div class="dashboard-secondary-grid mt-3">
          <div>
            <h3 style="font-size:0.84rem;font-weight:700;margin-bottom:8px;">Today's Schedule (${todayScheduled.length})</h3>
            ${todayScheduled.length === 0 ? '<p class="text-muted" style="font-size:0.78rem;">No jobs scheduled for today.</p>' : `<div class="list-stack">${todayScheduled.map((j) => `<div class="list-item"><div class="list-item-main"><a href="#/job/${encodeURIComponent(j.id)}" class="list-item-title"><span class="mono text-primary">${escapeHtml(j.jobId)}</span> — ${escapeHtml(j.title)}</a><span class="list-item-meta">${escapeHtml(j.scheduledStartTime || 'All day')}${j.scheduledEndTime ? ` – ${escapeHtml(j.scheduledEndTime)}` : ''} · ${escapeHtml(j.jobType)}</span></div><span class="badge ${getPriorityBadgeClass(j.priority)}">${escapeHtml(j.priority)}</span></div>`).join('')}</div>`}
          </div>
          <div>
            <h3 style="font-size:0.84rem;font-weight:700;margin-bottom:8px;">Upcoming Schedule — Next 7 Days (${upcomingScheduled.length})</h3>
            ${upcomingScheduled.length === 0 ? '<p class="text-muted" style="font-size:0.78rem;">No jobs scheduled for the next 7 days.</p>' : `<div class="list-stack">${upcomingScheduled.slice(0, 5).map((j) => `<div class="list-item"><div class="list-item-main"><a href="#/job/${encodeURIComponent(j.id)}" class="list-item-title"><span class="mono text-primary">${escapeHtml(j.jobId)}</span> — ${escapeHtml(j.title)}</a><span class="list-item-meta">${escapeHtml(formatDate(j.scheduledStartDate, dateFmt))}${j.scheduledStartTime ? ` · ${escapeHtml(j.scheduledStartTime)}` : ''}</span></div><span class="badge ${getPriorityBadgeClass(j.priority)}">${escapeHtml(j.priority)}</span></div>`).join('')}</div>`}
          </div>
        </div>
      </div>
    </section>

    <div class="dashboard-secondary-grid mb-4">
      <section class="card" aria-label="Overdue Jobs">
        <div class="card-header">
          <h2 class="card-title text-danger">${icon('alert-triangle', { size: 17 })} Overdue Jobs (${overdueList.length})</h2>
          <a href="#/jobs?filter=overdue" class="btn btn-ghost btn-sm">View All ${icon('arrow-right', { size: 14 })}</a>
        </div>
        <div class="card-body">
          ${overdueList.length === 0 ? '<p class="text-muted" style="font-size:0.82rem;">No overdue jobs right now.</p>' : `<div class="list-stack">${overdueList.slice(0, 5).map((j) => `<div class="list-item list-item--overdue"><div class="list-item-main"><a href="#/job/${encodeURIComponent(j.id)}" class="list-item-title"><span class="mono text-danger">${escapeHtml(j.jobId)}</span> — ${escapeHtml(j.title)}</a><span class="list-item-meta">Due ${escapeHtml(formatDate(j.deadlineDate, dateFmt))}${j.deadlineTime ? ` ${escapeHtml(j.deadlineTime)}` : ''} · ${escapeHtml(getDaysRemainingInfo(j).label)}</span></div><span class="badge badge-danger">${escapeHtml(j.priority)}</span></div>`).join('')}</div>`}
        </div>
      </section>

      <section class="card" aria-label="Priority Jobs">
        <div class="card-header">
          <h2 class="card-title">${icon('shield-alert', { size: 17 })} Priority Jobs (${priorityJobs.length})</h2>
          <span class="badge badge-neutral">High / Urgent / Critical</span>
        </div>
        <div class="card-body">
          ${priorityJobs.length === 0 ? '<p class="text-muted" style="font-size:0.82rem;">No incomplete High, Urgent, or Critical jobs.</p>' : `<div class="list-stack">${priorityJobs.slice(0, 5).map((j) => `<div class="list-item"><div class="list-item-main"><a href="#/job/${encodeURIComponent(j.id)}" class="list-item-title"><span class="mono text-primary">${escapeHtml(j.jobId)}</span> — ${escapeHtml(j.title)}</a><span class="list-item-meta">${escapeHtml(j.jobType)} · ${escapeHtml(j.status)}</span></div><span class="badge ${getPriorityBadgeClass(j.priority)}">${escapeHtml(j.priority)}</span></div>`).join('')}</div>`}
        </div>
      </section>
    </div>

    <div class="dashboard-secondary-grid mb-4">
      <section class="card" aria-label="Job Bag Groups & Rework Overview">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('folder-kanban', { size: 17 })} Job Bag Groups (${bagGroups.length})</h2>
            <p class="card-subtitle">Related jobs grouped by shared Job Bag No.</p>
          </div>
          <a href="#/job-bags" class="btn btn-ghost btn-sm">Open Groups ${icon('arrow-right', { size: 14 })}</a>
        </div>
        <div class="card-body">
          ${bagGroups.length === 0 ? '<p class="text-muted" style="font-size:0.82rem;">No Job Bag Groups yet. Enter a Job Bag No. when registering a job to group related records automatically.</p>' : `<div class="list-stack">${bagGroups.slice(0, 5).map((g) => `<div class="list-item"><div class="list-item-main"><a href="#/job-bags?bag=${encodeURIComponent(g.jobBagNo)}" class="list-item-title"><span class="mono text-primary">${escapeHtml(g.jobBagNo)}</span></a><span class="list-item-meta">${g.totalJobs} jobs · ${g.completedJobs} completed · ${g.inProgressJobs} in progress · ${g.pendingJobs} pending</span></div>${g.overdueJobs > 0 ? `<span class="badge badge-danger">${g.overdueJobs} overdue</span>` : `<span class="badge badge-neutral">${g.totalJobs} jobs</span>`}</div>`).join('')}</div>`}
        </div>
      </section>

      <section class="card" aria-label="Recent Corrections and Reworks">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('wrench', { size: 17 })} Corrections &amp; Reworks (${reworkCounts.totalCorrections})</h2>
            <p class="card-subtitle">${reworkCounts.activeReworks} active · ${reworkCounts.completedReworks} completed</p>
          </div>
          <a href="#/rework" class="btn btn-ghost btn-sm">Open Rework ${icon('arrow-right', { size: 14 })}</a>
        </div>
        <div class="card-body">
          ${allReworks.length === 0 ? '<p class="text-muted" style="font-size:0.82rem;">No post-completion corrections or reworks recorded yet.</p>' : `<div class="list-stack">${allReworks.slice(0, 5).map((rw) => `<div class="list-item"><div class="list-item-main"><a href="#/job/${encodeURIComponent(rw.originalJobId || rw.jobId || '')}?tab=rework" class="list-item-title"><span class="mono text-primary">${escapeHtml(rw.reworkRefNo)}</span> — ${escapeHtml(rw.correctionType)}</a><span class="list-item-meta">${escapeHtml(rw.jobCode || '')}${rw.jobBagNo ? ` · Bag ${escapeHtml(rw.jobBagNo)}` : ''}${rw.affectedColours?.length ? ` · ${escapeHtml(rw.affectedColours.join(', '))}` : ''}</span></div><span class="badge ${rw.status === 'Completed' ? 'badge-success' : rw.status === 'In Progress' ? 'badge-primary' : 'badge-warning'}">${escapeHtml(rw.status)}</span></div>`).join('')}</div>`}
        </div>
      </section>
    </div>

    <!-- Main Row: Production Analytics & Upcoming Deadlines -->
    <div class="dashboard-main-grid">
      <!-- Section B: Production Analytics -->
      <section class="card" aria-label="Production Analytics">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('trending-up', { size: 17 })} Production Analytics</h2>
            <p class="card-subtitle">Range: ${escapeHtml(formatDate(analytics.startDate, dateFmt))} – ${escapeHtml(formatDate(analytics.endDate, dateFmt))} (${analytics.jobsInRange} received, ${analytics.completedInRange} completed)</p>
          </div>
          <div class="segmented" role="tablist" aria-label="Analytics Date Range">
            ${rangeButtonsHtml}
          </div>
        </div>
        <div class="card-body">
          <div class="analytics-summary-row">
            <div class="analytics-kpi">
              <span class="analytics-kpi-label">Completion Rate</span>
              <span class="analytics-kpi-value">${completionRateDisplay}</span>
            </div>
            <div class="analytics-kpi">
              <span class="analytics-kpi-label">Avg. Job Completion Time</span>
              <span class="analytics-kpi-value">${avgTimeDisplay}</span>
            </div>
          </div>

          <div class="chart-slots-grid">
            <div class="chart-slot" data-chart-slot="daily-completion">
              <div class="chart-slot-head">
                <span class="chart-slot-title">Daily Job Completion</span>
                <span class="badge badge-success">Live</span>
              </div>
              <div class="chart-slot-body">
                ${renderBarChartSvg({ labels: dashBundle.trends.labels, series: [{ name: 'Completed', color: '#16a34a', data: dashBundle.trends.completedSeries }], height: 155, emptyText: 'No completed jobs in this range.' })}
              </div>
            </div>
            <div class="chart-slot" data-chart-slot="weekly-production">
              <div class="chart-slot-head">
                <span class="chart-slot-title">Received vs Completed</span>
                <span class="badge badge-success">Live</span>
              </div>
              <div class="chart-slot-body">
                ${renderLineChartSvg({ labels: dashBundle.trends.labels, series: [{ name: 'Received', color: '#2563eb', data: dashBundle.trends.receivedSeries }, { name: 'Completed', color: '#16a34a', data: dashBundle.trends.completedSeries }], height: 155, emptyText: 'No job activity in this range.' })}
              </div>
            </div>
            <div class="chart-slot" data-chart-slot="monthly-stats">
              <div class="chart-slot-head">
                <span class="chart-slot-title">Monthly Job Statistics</span>
                <span class="badge badge-success">Live</span>
              </div>
              <div class="chart-slot-body">
                ${renderBarChartSvg({ labels: dashBundle.trends.monthlyLabels, series: [{ name: 'Received', color: '#0284c7', data: dashBundle.trends.monthlyReceived }, { name: 'Completed', color: '#16a34a', data: dashBundle.trends.monthlyCompleted }], height: 155, emptyText: 'No monthly production yet.' })}
              </div>
            </div>
            <div class="chart-slot" data-chart-slot="job-type-distribution">
              <div class="chart-slot-head">
                <span class="chart-slot-title">Job Type Distribution</span>
                <span class="badge badge-success">Live</span>
              </div>
              <div class="chart-slot-body">
                ${renderDoughnutChartSvg({ items: dashBundle.production.jobTypeBreakdown.map((r) => ({ label: r.jobType, value: r.total })), size: 128, centerLabel: 'Jobs', emptyText: 'No jobs in selected range.' })}
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Section C: Upcoming Deadlines -->
      <section class="card" aria-label="Upcoming Deadlines">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('alert-triangle', { size: 17 })} Upcoming Deadlines</h2>
            <p class="card-subtitle">Ordered chronologically; overdue jobs highlighted automatically.</p>
          </div>
          <a href="#/calendar" class="btn btn-ghost btn-sm">Calendar ${icon('arrow-right', { size: 14 })}</a>
        </div>
        <div class="card-body">
          ${deadlinesHtml}
        </div>
      </section>
    </div>

    <!-- Secondary Row: Recent Activity & Workflow Readiness -->
    <div class="dashboard-secondary-grid">
      <!-- Section D: Recent Job Activity -->
      <section class="card" aria-label="Recent Job Activity">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('list-checks', { size: 17 })} Recent Job Activity</h2>
            <p class="card-subtitle">Latest audit entries from the local activityLogs store.</p>
          </div>
          <a href="#/activity" class="btn btn-ghost btn-sm">View All ${icon('arrow-right', { size: 14 })}</a>
        </div>
        <div class="card-body">
          ${activitiesHtml}
        </div>
      </section>

      <!-- System Foundation Snapshot -->
      <section class="card" aria-label="Workflow Templates Ready">
        <div class="card-header">
          <div class="card-title-group">
            <h2 class="card-title">${icon('shield-check', { size: 17 })} System Readiness</h2>
            <p class="card-subtitle">Default IndexedDB configuration &amp; seeded workflow templates.</p>
          </div>
          <a href="#/backup" class="btn btn-ghost btn-sm">Inspect DB ${icon('arrow-right', { size: 14 })}</a>
        </div>
        <div class="card-body">
          <div class="key-value-list">
            <div class="key-value-row">
              <span class="key-value-label">Storage Engine</span>
              <span class="key-value-value">IndexedDB (<code>PrepressDeskDB v8</code>)</span>
            </div>
            <div class="key-value-row">
              <span class="key-value-label">Excel Database Mirror</span>
              <span class="key-value-value">${escapeHtml(excelSync.status || 'Disconnected')} (<code>PREPRESS_DESK_DATABASE.xlsx</code>)</span>
            </div>
            <div class="key-value-row">
              <span class="key-value-label">Primary Storage Policy</span>
              <span class="key-value-value">No localStorage database</span>
            </div>
            <div class="key-value-row">
              <span class="key-value-label">CTP Setup Template</span>
              <span class="key-value-value">4 Main Steps (w/ Step 04 Final QC)</span>
            </div>
            <div class="key-value-row">
              <span class="key-value-label">Artwork Development Template</span>
              <span class="key-value-value">3 Main Steps (Step 2 approval gate)</span>
            </div>
            <div class="key-value-row">
              <span class="key-value-label">Editable Empty Categories</span>
              <span class="key-value-value">5 templates ready for user steps</span>
            </div>
            <div class="key-value-row">
              <span class="key-value-label">Multi-User Schema Fields</span>
              <span class="key-value-value"><code>designerId</code>, <code>createdBy</code>, <code>updatedBy</code></span>
            </div>
          </div>
        </div>
      </section>
    </div>
  `;

  // Wire dashboard interactions
  container.querySelector('#dash-refresh-btn')?.addEventListener('click', async () => {
    await renderDashboard(container, { openNewJobNotice });
    showToast({ message: 'Dashboard metrics refreshed from IndexedDB.', type: 'success', durationMs: 2200 });
  });

  container.querySelector('#dash-new-job-btn')?.addEventListener('click', () => {
    openNewJobNotice?.();
  });

  container.querySelectorAll('[data-range-key]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.set({ dashboardRange: btn.dataset.rangeKey });
      await renderDashboard(container, { openNewJobNotice });
    });
  });

  container.querySelectorAll('[data-quick-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.quickAction;
      if (action === 'new-job') openNewJobNotice?.();
      else if (action === 'resume-job') router.navigate('jobs', { filter: 'in-progress' });
      else if (action === 'pending-jobs') router.navigate('jobs', { filter: 'pending' });
      else if (action === 'today-activity') router.navigate('activity');
      else if (action === 'reports') router.navigate('reports');
    });
  });
}
