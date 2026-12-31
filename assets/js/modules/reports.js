/**
 * PREPRESS DESK — reports.js
 * Complete Phase 6 Advanced Reports & Analytics Engine UI.
 * 10 tabs, 12 global date-range presets, combinable multi-filters, offline vector SVG charts,
 * searchable/sortable/paginated tables (10/25/50/100/All), Individual Job Detail Report,
 * and clean browser Print Report layout. Preserves existing Phase 4 CSV export.
 * Note: Binary .xlsx (SheetJS) & full backup upgrades belong to Phase 7.
 */

import { icon } from '../components/icons.js';
import { createDataTable } from '../components/table.js';
import { showToast } from '../components/toast.js';
import {
  renderBarChartSvg,
  renderLineChartSvg,
  renderDoughnutChartSvg,
  renderHorizontalBarsHtml,
  CHART_PALETTE
} from '../components/charts.js';
import { state } from '../core/state.js';
import { events, APP_EVENTS } from '../core/events.js';
import {
  escapeHtml,
  formatDate,
  formatTime,
  formatDurationShort,
  formatDurationHoursMinutes,
  toLocalDateKey,
  downloadTextFile
} from '../core/utilities.js';
import { JOB_STATUSES, JOB_PRIORITIES } from '../core/validation.js';
import {
  DATE_RANGE_PRESETS,
  computeAnalyticsBundle,
  buildSingleJobReport,
  getReportJobChoices
} from '../services/analytics-service.js';
import { getDailyActivityData } from '../services/report-service.js';
import { getJobSettings, getReportingSettings } from '../services/settings-service.js';
import { exportReportExcel, exportReportPdf } from '../services/export-service.js';

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'production', label: 'Job Production' },
  { key: 'completion', label: 'Completion Perf.' },
  { key: 'workflows', label: 'Workflow Perf.' },
  { key: 'time', label: 'Time Analytics' },
  { key: 'daily-activity', label: 'Daily Activity' },
  { key: 'deadlines', label: 'Deadlines' },
  { key: 'workload', label: 'Workload' },
  { key: 'trends', label: 'Trends' },
  { key: 'job-report', label: 'Job Report' }
];

const repState = {
  initialized: false,
  tab: 'overview',
  rangePreset: '30d',
  customStart: '',
  customEnd: '',
  chartPeriod: 'daily',
  jobType: '',
  status: '',
  priority: '',
  source: '',
  workflowTemplateId: '',
  workflowStatus: '',
  deadlineResult: '',
  designerId: '',
  includeArchived: true,
  dailyDate: toLocalDateKey(),
  dailyEventFilter: '',
  selectedJobId: '',
  jobSearchTerm: '',
  tableSearch: '',
  tablePage: 1,
  pageSize: 10
};

function fmtPct(val) {
  return val === null || val === undefined || !Number.isFinite(val) ? '—' : `${val}%`;
}

function fmtMs(ms) {
  return ms === null || ms === undefined || !Number.isFinite(ms) ? '—' : formatDurationShort(ms);
}

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function buildActiveFilterLabels(bundle) {
  const chips = [];
  if (repState.jobType) chips.push(`Job Type: ${repState.jobType}`);
  if (repState.status) chips.push(`Status: ${repState.status}`);
  if (repState.priority) chips.push(`Priority: ${repState.priority}`);
  if (repState.source) chips.push(`Source: ${repState.source}`);
  if (repState.workflowTemplateId) {
    const tName = bundle.meta.templates.find((t) => t.id === repState.workflowTemplateId)?.name || repState.workflowTemplateId;
    chips.push(`Template: ${tName}`);
  }
  if (repState.workflowStatus) chips.push(`Workflow Status: ${repState.workflowStatus}`);
  if (repState.deadlineResult) chips.push(`Deadline: ${repState.deadlineResult}`);
  if (repState.designerId) chips.push(`Designer: ${bundle.meta.designerMap.get(repState.designerId) || repState.designerId}`);
  if (!repState.includeArchived) chips.push('Archived excluded');
  return chips;
}

function filterTableRows(rows, query, keyExtractor) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => String(keyExtractor(r) || '').toLowerCase().includes(q));
}

let activeContainerRef = null;
let autoRefreshAttached = false;

function ensureAutoRefresh() {
  if (autoRefreshAttached) return;
  autoRefreshAttached = true;
  const rerenderIfMounted = () => {
    if (state.get('currentRoute') === 'reports' && activeContainerRef && document.body.contains(activeContainerRef)) {
      renderReportsPage(activeContainerRef);
    }
  };
  events.on(APP_EVENTS.JOBS_CHANGED, rerenderIfMounted);
  events.on(APP_EVENTS.WORKFLOW_CHANGED, rerenderIfMounted);
  events.on(APP_EVENTS.TIMER_CHANGED, rerenderIfMounted);
}

export async function renderReportsPage(container) {
  activeContainerRef = container;
  ensureAutoRefresh();

  if (!repState.initialized) {
    const prefs = await getReportingSettings();
    repState.rangePreset = prefs.defaultDateRange || '30d';
    repState.pageSize = prefs.defaultPageSize || 10;
    repState.chartPeriod = prefs.defaultChartPeriod || 'daily';
    repState.initialized = true;
  }

  const [bundle, jobSettingsRes, jobChoices] = await Promise.all([
    computeAnalyticsBundle(repState),
    getJobSettings(),
    getReportJobChoices()
  ]);

  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const ov = bundle.overview;
  const filterChips = buildActiveFilterLabels(bundle);
  const currentTabLabel = TABS.find((t) => t.key === repState.tab)?.label || 'Overview';

  const typeChoices = [...new Set([...jobSettingsRes.value.jobTypes.map((jt) => jt.name), ...jobChoices.map((j) => j.jobType)].filter(Boolean))];
  const sourceChoices = [...new Set([...jobSettingsRes.value.jobSources.map((s) => s.name), ...jobChoices.map((j) => j.source)].filter(Boolean))];

  container.innerHTML = `
    <!-- Print-Only Formal Header -->
    <div class="print-report-header">
      <h1>PREPRESS DESK — ${escapeHtml(currentTabLabel)} Report</h1>
      <div class="print-report-meta">
        <span><strong>Date Range:</strong> ${escapeHtml(formatDate(bundle.meta.startDate, dateFmt))} – ${escapeHtml(formatDate(bundle.meta.endDate, dateFmt))} (${escapeHtml(bundle.meta.rangeLabel)})</span>
        <span><strong>Generated:</strong> ${escapeHtml(formatDate(new Date(), dateFmt))} ${escapeHtml(formatTime(new Date(), timeFmt, true))}</span>
        <span><strong>Filters:</strong> ${filterChips.length > 0 ? escapeHtml(filterChips.join(' · ')) : 'None'}</span>
      </div>
    </div>

    <div class="page-header no-print">
      <div class="page-title-group">
        <h1 class="page-title">Reports &amp; Analytics</h1>
        <p class="page-subtitle">Real-time production metrics, workflows, working hours, deadlines &amp; trends (${escapeHtml(formatDate(bundle.meta.startDate, dateFmt))} – ${escapeHtml(formatDate(bundle.meta.endDate, dateFmt))}).</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="rep-export-csv">${icon('download', { size: 14 })} CSV</button>
        <button type="button" class="btn btn-secondary btn-sm" id="rep-export-xlsx">${icon('file-spreadsheet', { size: 14 })} Export Excel</button>
        <button type="button" class="btn btn-secondary btn-sm" id="rep-export-pdf">${icon('file-text', { size: 14 })} Export PDF</button>
        <button type="button" class="btn btn-primary btn-sm" id="rep-print-btn">${icon('printer', { size: 14 })} Print Report</button>
      </div>
    </div>

    <!-- Global Date Range & Combinable Filter Card -->
    <section class="card mb-4 no-print">
      <div class="card-body filter-toolbar">
        <div class="filter-top-row">
          <div class="flex items-center gap-2" style="flex-wrap:wrap;">
            <label class="filter-label" for="rep-preset">Date Range</label>
            <select id="rep-preset" class="filter-select" style="min-width:165px;">
              ${DATE_RANGE_PRESETS.map((p) => `<option value="${p.key}" ${repState.rangePreset === p.key ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select>
            ${repState.rangePreset === 'custom' ? `
              <input id="rep-custom-start" type="date" class="filter-date-input" value="${escapeHtml(repState.customStart || bundle.meta.startDate)}">
              <span class="text-muted">to</span>
              <input id="rep-custom-end" type="date" class="filter-date-input" value="${escapeHtml(repState.customEnd || bundle.meta.endDate)}">
              <button type="button" class="btn btn-primary btn-sm" id="rep-apply-custom" style="height:34px;">Apply</button>
            ` : ''}
          </div>
          <div class="flex items-center gap-2">
            <select id="rep-period" class="filter-select" aria-label="Chart Period">
              <option value="daily" ${repState.chartPeriod === 'daily' ? 'selected' : ''}>Charts: Daily</option>
              <option value="weekly" ${repState.chartPeriod === 'weekly' ? 'selected' : ''}>Charts: Weekly</option>
              <option value="monthly" ${repState.chartPeriod === 'monthly' ? 'selected' : ''}>Charts: Monthly</option>
            </select>
            <button type="button" class="btn btn-secondary btn-sm" id="rep-clear-filters">${icon('filter', { size: 13 })} Clear Filters</button>
          </div>
        </div>

        <div class="filter-grid" style="grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));">
          <div class="filter-control-group">
            <label class="filter-label" for="rf-type">Job Type</label>
            <select id="rf-type" class="filter-select">
              <option value="">All Types</option>
              ${typeChoices.map((t) => `<option value="${escapeHtml(t)}" ${repState.jobType === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="rf-status">Job Status</label>
            <select id="rf-status" class="filter-select">
              <option value="">All Statuses</option>
              ${JOB_STATUSES.map((s) => `<option value="${s}" ${repState.status === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="rf-priority">Priority</label>
            <select id="rf-priority" class="filter-select">
              <option value="">All Priorities</option>
              ${JOB_PRIORITIES.map((p) => `<option value="${p}" ${repState.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="rf-source">Job Source</label>
            <select id="rf-source" class="filter-select">
              <option value="">All Sources</option>
              ${sourceChoices.map((s) => `<option value="${escapeHtml(s)}" ${repState.source === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="rf-tpl">Workflow Template</label>
            <select id="rf-tpl" class="filter-select">
              <option value="">All Templates</option>
              ${bundle.meta.templates.map((t) => `<option value="${escapeHtml(t.id)}" ${repState.workflowTemplateId === t.id ? 'selected' : ''}>${escapeHtml(t.name)}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="rf-wfs">Workflow Status</label>
            <select id="rf-wfs" class="filter-select">
              <option value="">All WF Statuses</option>
              ${['Pending', 'In Progress', 'Paused', 'Awaiting Approval', 'Blocked', 'Completed'].map((st) => `<option value="${st}" ${repState.workflowStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="rf-dl">Deadline Result</label>
            <select id="rf-dl" class="filter-select">
              <option value="">All Results</option>
              <option value="completed-on-time" ${repState.deadlineResult === 'completed-on-time' ? 'selected' : ''}>Completed On Time</option>
              <option value="completed-late" ${repState.deadlineResult === 'completed-late' ? 'selected' : ''}>Completed Late</option>
              <option value="overdue" ${repState.deadlineResult === 'overdue' ? 'selected' : ''}>Overdue</option>
              <option value="due-today" ${repState.deadlineResult === 'due-today' ? 'selected' : ''}>Due Today</option>
              <option value="due-soon" ${repState.deadlineResult === 'due-soon' ? 'selected' : ''}>Due Soon</option>
              <option value="upcoming" ${repState.deadlineResult === 'upcoming' ? 'selected' : ''}>Upcoming</option>
              <option value="no-deadline" ${repState.deadlineResult === 'no-deadline' ? 'selected' : ''}>No Deadline</option>
            </select>
          </div>
          <div class="filter-control-group">
            <label class="filter-label" for="rf-des">Designer</label>
            <select id="rf-des" class="filter-select">
              <option value="">All Designers</option>
              ${bundle.meta.designers.map((d) => `<option value="${escapeHtml(d.id)}" ${repState.designerId === d.id ? 'selected' : ''}>${escapeHtml(d.name)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="filter-summary-bar">
          <div class="active-filter-chips">
            <label class="flex items-center gap-1" style="font-size:0.76rem;color:var(--text-secondary);cursor:pointer;margin-right:8px;">
              <input id="rf-archived" type="checkbox" ${repState.includeArchived ? 'checked' : ''}> Include archived in history
            </label>
            ${filterChips.map((c) => `<span class="badge badge-primary" style="font-size:0.68rem;">${escapeHtml(c)}</span>`).join('')}
          </div>
          <span>${bundle.meta.totalDbJobs} total job record(s) in IndexedDB</span>
        </div>
      </div>
    </section>

    <!-- Report Tabs -->
    <nav class="rep-tabs-bar no-print" role="tablist" aria-label="Analytics Reports">
      ${TABS.map((t) => `<button type="button" class="rep-tab-btn ${repState.tab === t.key ? 'active' : ''}" data-rep-tab="${t.key}">${t.label}</button>`).join('')}
    </nav>

    <div id="rep-body"></div>
  `;

  const bodyEl = container.querySelector('#rep-body');
  const getPageSize = () => (repState.pageSize === 'all' ? 999999 : Number(repState.pageSize || 10));

  const renderControlsBar = (searchPlaceholder = 'Search table…') => `
    <div class="rep-table-controls no-print">
      <input type="search" id="rep-tbl-search" class="form-control" style="max-width:280px;min-height:33px;font-size:0.8rem;" value="${escapeHtml(repState.tableSearch)}" placeholder="${escapeHtml(searchPlaceholder)}">
      <div class="flex items-center gap-2">
        <label class="text-muted" style="font-size:0.76rem;" for="rep-page-size">Rows:</label>
        <select id="rep-page-size" class="filter-select" style="height:32px;">
          ${[10, 25, 50, 100, 'all'].map((n) => `<option value="${n}" ${String(repState.pageSize) === String(n) ? 'selected' : ''}>${n === 'all' ? 'All' : n}</option>`).join('')}
        </select>
      </div>
    </div>
  `;

  const bindControlsBar = (rerender) => {
    bodyEl.querySelector('#rep-tbl-search')?.addEventListener('change', (e) => {
      repState.tableSearch = e.target.value;
      repState.tablePage = 1;
      rerender();
    });
    bodyEl.querySelector('#rep-page-size')?.addEventListener('change', (e) => {
      repState.pageSize = e.target.value === 'all' ? 'all' : Number(e.target.value);
      repState.tablePage = 1;
      rerender();
    });
  };

  /* ==================== TAB RENDERERS ==================== */

  if (repState.tab === 'overview') {
    bodyEl.innerHTML = `
      <div class="rep-kpi-grid">
        <div class="kpi-card kpi-card--blue"><div class="kpi-label">Total Jobs Received</div><div class="kpi-value">${ov.totalReceived}</div><div class="kpi-foot"><span>${ov.cancelled} cancelled separately</span></div></div>
        <div class="kpi-card kpi-card--green"><div class="kpi-label">Total Jobs Completed</div><div class="kpi-value">${ov.totalCompleted}</div><div class="kpi-foot"><span>Actual completion date</span></div></div>
        <div class="kpi-card kpi-card--orange"><div class="kpi-label">Currently In Progress</div><div class="kpi-value">${ov.inProgress}</div><div class="kpi-foot"><span>Received in range</span></div></div>
        <div class="kpi-card kpi-card--slate"><div class="kpi-label">Jobs Pending</div><div class="kpi-value">${ov.pending}</div><div class="kpi-foot"><span>${ov.onHold} on hold</span></div></div>
        <div class="kpi-card kpi-card--purple"><div class="kpi-label">Awaiting Approval</div><div class="kpi-value">${ov.awaitingApproval}</div><div class="kpi-foot"><span>Approval gate open</span></div></div>
        <div class="kpi-card kpi-card--red"><div class="kpi-label">Overdue Jobs</div><div class="kpi-value">${ov.overdue}</div><div class="kpi-foot"><span>Excludes Completed/Cancelled</span></div></div>
        <div class="kpi-card kpi-card--cyan"><div class="kpi-label">Avg. Job Completion Time</div><div class="kpi-value" style="font-size:1.45rem;">${fmtMs(ov.avgCompletionMs)}</div><div class="kpi-foot"><span>Received → Completed</span></div></div>
        <div class="kpi-card kpi-card--teal"><div class="kpi-label">Total Active Working Hours</div><div class="kpi-value mono" style="font-size:1.4rem;">${formatDurationHoursMinutes(ov.totalActiveSeconds)}</div><div class="kpi-foot"><span>Excludes paused time</span></div></div>
      </div>

      <div class="rep-secondary-grid">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label"><span>Completion Rate</span><span class="metric-help" title="Completed ÷ Non-Cancelled Received × 100">?</span></div><div class="rep-stat-tile-val text-success">${fmtPct(ov.completionRate)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label"><span>On-Time Rate</span><span class="metric-help" title="Completed On/Before Deadline ÷ Completed With Valid Deadlines × 100">?</span></div><div class="rep-stat-tile-val text-primary">${fmtPct(ov.onTimeRate)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label"><span>Late Rate</span><span class="metric-help" title="Completed After Deadline ÷ Completed With Valid Deadlines × 100">?</span></div><div class="rep-stat-tile-val text-warning">${fmtPct(ov.lateRate)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label"><span>Avg. Workflow %</span><span class="metric-help" title="Average mandatory-step completion across matched workflows">?</span></div><div class="rep-stat-tile-val">${fmtPct(ov.avgWorkflowPercent)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label"><span>Working Days</span><span class="metric-help" title="Local dates with active tracked timer segments">?</span></div><div class="rep-stat-tile-val">${ov.totalWorkingDays}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label"><span>Avg. Daily Hours</span><span class="metric-help" title="Total active hours ÷ Working Days">?</span></div><div class="rep-stat-tile-val mono" style="font-size:1.08rem;">${ov.avgDailyWorkingSeconds !== null ? formatDurationHoursMinutes(ov.avgDailyWorkingSeconds) : '—'}</div></div>
      </div>

      <div class="rep-charts-grid">
        <section class="card"><div class="card-header"><h2 class="card-title">Jobs Received vs Completed</h2></div><div class="card-body">${renderBarChartSvg({ labels: bundle.trends.labels, series: [{ name: 'Received', color: '#2563eb', data: bundle.trends.receivedSeries }, { name: 'Completed', color: '#16a34a', data: bundle.trends.completedSeries }] })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Job Status Distribution</h2></div><div class="card-body">${renderDoughnutChartSvg({ items: bundle.production.statusBreakdown, centerLabel: 'Jobs' })}</div></section>
      </div>
    `;
  } else if (repState.tab === 'production') {
    const p = bundle.production;
    bodyEl.innerHTML = `
      <div class="rep-charts-grid">
        <section class="card"><div class="card-header"><h2 class="card-title">Job Type Breakdown</h2></div><div class="card-body">${renderHorizontalBarsHtml({ items: p.jobTypeBreakdown.map((r) => ({ label: r.jobType, value: r.total })) })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Priority Distribution</h2></div><div class="card-body">${renderDoughnutChartSvg({ items: p.priorityBreakdown.map((x) => ({ label: x.label, value: x.value, color: x.label === 'Critical' ? '#dc2626' : x.label === 'Urgent' ? '#d97706' : x.label === 'High' ? '#0284c7' : '#64748b' })), centerLabel: 'Jobs' })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Job Source Breakdown</h2></div><div class="card-body">${renderHorizontalBarsHtml({ items: p.sourceBreakdown })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Status Breakdown</h2></div><div class="card-body">${renderDoughnutChartSvg({ items: p.statusBreakdown, centerLabel: 'Status' })}</div></section>
      </div>
      <section class="card">
        <div class="card-header"><h2 class="card-title">Job Type Production Summary</h2></div>
        <div id="rep-type-tbl"></div>
      </section>
    `;
    bodyEl.querySelector('#rep-type-tbl').appendChild(createDataTable({
      columns: [
        { key: 'jobType', label: 'Job Type', render: (r) => `<strong>${escapeHtml(r.jobType)}</strong>` },
        { key: 'total', label: 'Total Received' },
        { key: 'completed', label: 'Completed' },
        { key: 'pending', label: 'Pending / Active' },
        { key: 'cancelled', label: 'Cancelled' },
        { key: 'avgCompletionMs', label: 'Avg. Completion Time', render: (r) => fmtMs(r.avgCompletionMs) }
      ],
      rows: p.jobTypeBreakdown,
      pageSize: getPageSize(),
      emptyTitle: 'No jobs received in selected range.'
    }));
  } else if (repState.tab === 'completion') {
    const c = bundle.completion;
    const rows = filterTableRows(c.rows, repState.tableSearch, (r) => `${r.jobId} ${r.title} ${r.jobType} ${r.deadlineResult}`);
    bodyEl.innerHTML = `
      <div class="rep-kpi-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr));">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Completed On Time</div><div class="rep-stat-tile-val text-success">${c.completedOnTime}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Completed Late</div><div class="rep-stat-tile-val text-warning">${c.completedLate}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">No Deadline</div><div class="rep-stat-tile-val">${c.completedNoDeadline}</div></div>
      </div>
      <div class="rep-charts-grid">
        <section class="card"><div class="card-header"><h2 class="card-title">Fastest Completed Jobs</h2></div><div class="card-body">${c.fastestJobs.length === 0 ? '<div class="chart-empty">No completed jobs with duration data.</div>' : `<div class="list-stack">${c.fastestJobs.map((j) => `<div class="list-item"><a href="#/job/${encodeURIComponent(j.id)}"><strong class="mono">${escapeHtml(j.jobId)}</strong> — ${escapeHtml(j.title)}</a><span class="badge badge-success">${fmtMs(j.durationMs)}</span></div>`).join('')}</div>`}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Longest-Running Completed Jobs</h2></div><div class="card-body">${c.longestJobs.length === 0 ? '<div class="chart-empty">No completed jobs with duration data.</div>' : `<div class="list-stack">${c.longestJobs.map((j) => `<div class="list-item"><a href="#/job/${encodeURIComponent(j.id)}"><strong class="mono">${escapeHtml(j.jobId)}</strong> — ${escapeHtml(j.title)}</a><span class="badge badge-warning">${fmtMs(j.durationMs)}</span></div>`).join('')}</div>`}</div></section>
      </div>
      <section class="card">
        <div class="card-header"><h2 class="card-title">Completed Jobs Detail (${rows.length})</h2><span class="badge badge-neutral">Uses actual completion timestamp</span></div>
        ${renderControlsBar('Search completed jobs…')}
        <div id="rep-comp-tbl"></div>
      </section>
    `;
    bindControlsBar(() => renderReportsPage(container));
    bodyEl.querySelector('#rep-comp-tbl').appendChild(createDataTable({
      columns: [
        { key: 'jobId', label: 'Job ID', render: (r) => `<a href="#/job/${encodeURIComponent(r.id)}" class="job-code-link">${escapeHtml(r.jobId)}</a>${r.isArchived ? ' <span class="badge badge-neutral" style="font-size:0.62rem;">Arch</span>' : ''}` },
        { key: 'title', label: 'Job Title', render: (r) => `<a href="#/job/${encodeURIComponent(r.id)}" class="job-title-link" style="max-width:200px;">${escapeHtml(r.title)}</a>` },
        { key: 'jobType', label: 'Type' },
        { key: 'receivedDate', label: 'Received', render: (r) => formatDate(r.receivedDate, dateFmt) },
        { key: 'deadlineDate', label: 'Deadline', render: (r) => r.deadlineDate ? formatDate(r.deadlineDate, dateFmt) : 'None' },
        { key: 'latestCompletedAt', label: 'Completed', render: (r) => `${escapeHtml(formatDate(r.latestCompletedAt, dateFmt))}${r.wasReopened ? `<div class="text-muted" style="font-size:0.66rem;">First: ${escapeHtml(formatDate(r.firstCompletedAt, dateFmt))}</div>` : ''}` },
        { key: 'durationMs', label: 'Duration', render: (r) => fmtMs(r.durationMs) },
        { key: 'deadlineResult', label: 'Deadline Perf.', render: (r) => `<span class="badge ${r.deadlineState === 'completed-on-time' ? 'badge-success' : r.deadlineState === 'completed-late' ? 'badge-warning' : 'badge-neutral'}">${escapeHtml(r.deadlineResult)}</span>` },
        { key: 'finalStatus', label: 'Status' }
      ],
      rows,
      page: repState.tablePage,
      pageSize: getPageSize(),
      emptyTitle: 'No completed jobs in this date range.',
      onPageChange: (p) => { repState.tablePage = p; renderReportsPage(container); }
    }));
  } else if (repState.tab === 'workflows') {
    const w = bundle.workflows;
    bodyEl.innerHTML = `
      <div class="rep-kpi-grid">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Workflows Initialized</div><div class="rep-stat-tile-val">${w.total}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Completed / Active</div><div class="rep-stat-tile-val">${w.completed} / ${w.active}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Pending / Blocked</div><div class="rep-stat-tile-val">${w.pending} / <span class="text-danger">${w.blocked}</span></div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Tracked Working Time</div><div class="rep-stat-tile-val mono text-primary">${formatDurationHoursMinutes(w.totalTrackedSeconds)}</div></div>
      </div>
      <div class="rep-secondary-grid" style="grid-template-columns: repeat(2, minmax(0, 1fr));">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Average Workflow Completion %</div><div class="rep-stat-tile-val">${fmtPct(w.avgPercent !== null ? Math.round(w.avgPercent * 10) / 10 : null)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Avg. Elapsed Duration (Created → Completed)</div><div class="rep-stat-tile-val">${fmtMs(w.avgElapsedMs)}</div></div>
      </div>
      <section class="card mb-4">
        <div class="card-header"><h2 class="card-title">Performance by Workflow Template</h2></div>
        <div id="rep-wf-tbl"></div>
      </section>
      <div class="rep-charts-grid">
        <section class="card"><div class="card-header"><h2 class="card-title">Most Time-Consuming Steps</h2></div><div class="card-body">${renderHorizontalBarsHtml({ items: w.mostTimeConsumingSteps.map((s) => ({ label: s.title, value: s.totalTrackedSec })), valueFormatter: (sec) => formatDurationHoursMinutes(sec), emptyText: 'No tracked time sessions for workflow steps yet.' })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Fastest Completed Steps (Avg. Tracked)</h2></div><div class="card-body">${renderHorizontalBarsHtml({ items: w.fastestSteps.map((s) => ({ label: s.title, value: s.avgSeconds || 0, color: '#16a34a' })), valueFormatter: (sec) => formatDurationHoursMinutes(sec), emptyText: 'No tracked time sessions for workflow steps yet.' })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Frequently Blocked Steps</h2></div><div class="card-body">${renderHorizontalBarsHtml({ items: w.frequentlyBlockedSteps.map((s) => ({ label: s.title, value: s.blockedCount, color: '#dc2626' })), emptyText: 'No blocked steps recorded.' })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Frequently Paused Steps</h2></div><div class="card-body">${renderHorizontalBarsHtml({ items: w.frequentlyPausedSteps.map((s) => ({ label: s.title, value: s.pausedCount, color: '#d97706' })), emptyText: 'No paused steps currently.' })}</div></section>
      </div>
    `;
    bodyEl.querySelector('#rep-wf-tbl').appendChild(createDataTable({
      columns: [
        { key: 'templateName', label: 'Workflow Template', render: (r) => `<strong>${escapeHtml(r.templateName)}</strong>` },
        { key: 'total', label: 'Instances' },
        { key: 'completed', label: 'Completed' },
        { key: 'active', label: 'Active' },
        { key: 'avgPercent', label: 'Avg. Completion %', render: (r) => fmtPct(r.avgPercent !== null ? Math.round(r.avgPercent * 10) / 10 : null) },
        { key: 'avgElapsedMs', label: 'Avg. Elapsed Time', render: (r) => fmtMs(r.avgElapsedMs) },
        { key: 'trackedSeconds', label: 'Tracked Active Time', render: (r) => `<span class="mono"><strong>${formatDurationHoursMinutes(r.trackedSeconds)}</strong></span>` }
      ],
      rows: w.templateBreakdown,
      emptyTitle: 'No workflow instances in selected range.'
    }));
  } else if (repState.tab === 'time') {
    const tt = bundle.timeTracking;
    const rows = filterTableRows(tt.sessions, repState.tableSearch, (s) => `${s.jobCode} ${s.jobTitle} ${s.stepTitle} ${s.status}`);
    bodyEl.innerHTML = `
      <div class="rep-kpi-grid">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Total Tracked Working Hours</div><div class="rep-stat-tile-val mono text-primary">${formatDurationHoursMinutes(tt.totalSeconds)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Total Tracked Minutes</div><div class="rep-stat-tile-val tabular-nums">${tt.totalMinutes}m</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Avg. Daily Working Hours</div><div class="rep-stat-tile-val mono">${tt.avgDailySeconds !== null ? formatDurationHoursMinutes(tt.avgDailySeconds) : '—'}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Avg. per Completed Job</div><div class="rep-stat-tile-val mono">${tt.avgPerCompletedJobSeconds !== null ? formatDurationHoursMinutes(tt.avgPerCompletedJobSeconds) : '—'}</div></div>
      </div>
      <div class="rep-charts-grid">
        <section class="card"><div class="card-header"><h2 class="card-title">Working Hours Trend (${escapeHtml(repState.chartPeriod)})</h2></div><div class="card-body">${renderBarChartSvg({ labels: bundle.trends.labels, series: [{ name: 'Working Hours', color: '#0284c7', data: bundle.trends.workingHoursSeries }], valueFormatter: (h) => `${h}h` })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Time by Workflow / Job Type</h2></div><div class="card-body">${renderHorizontalBarsHtml({ items: tt.byType, valueFormatter: (s) => formatDurationHoursMinutes(s) })}</div></section>
      </div>
      <div class="rep-secondary-grid" style="grid-template-columns: repeat(2, minmax(0, 1fr));">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Longest Working Session</div><div class="rep-stat-tile-val" style="font-size:0.95rem;">${tt.longestSession ? `${escapeHtml(tt.longestSession.jobCode)} · ${escapeHtml(tt.longestSession.stepTitle)} (${formatDurationHoursMinutes(tt.longestSession.totalActiveMs / 1000)})` : '—'}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Shortest Working Session</div><div class="rep-stat-tile-val" style="font-size:0.95rem;">${tt.shortestSession ? `${escapeHtml(tt.shortestSession.jobCode)} · ${escapeHtml(tt.shortestSession.stepTitle)} (${formatDurationHoursMinutes(tt.shortestSession.totalActiveMs / 1000)})` : '—'}</div></div>
      </div>
      <section class="card">
        <div class="card-header"><h2 class="card-title">Detailed Time Sessions (${rows.length})</h2><span class="badge badge-neutral">Paused time excluded · Midnight-split</span></div>
        ${renderControlsBar('Search time sessions…')}
        <div id="rep-ts-tbl"></div>
      </section>
    `;
    bindControlsBar(() => renderReportsPage(container));
    bodyEl.querySelector('#rep-ts-tbl').appendChild(createDataTable({
      columns: [
        { key: 'date', label: 'Date', render: (s) => formatDate(s.date, dateFmt) },
        { key: 'jobCode', label: 'Job ID', render: (s) => `<a href="#/job/${encodeURIComponent(s.jobId)}" class="job-code-link">${escapeHtml(s.jobCode)}</a>` },
        { key: 'jobTitle', label: 'Job Title', render: (s) => `<span style="max-width:170px;display:inline-block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.jobTitle)}</span>` },
        { key: 'jobType', label: 'Type' },
        { key: 'stepTitle', label: 'Step' },
        { key: 'startedAt', label: 'Start', render: (s) => formatTime(s.startedAt, timeFmt) },
        { key: 'completedAt', label: 'End', render: (s) => s.completedAt ? formatTime(s.completedAt, timeFmt) : '—' },
        { key: 'active', label: 'Active', render: (s) => `<span class="mono"><strong>${formatDurationHoursMinutes(s.totalActiveMs / 1000)}</strong></span>${s.isManuallyAdjusted ? ' <span class="badge badge-warning" style="font-size:0.6rem;">Adj</span>' : ''}` },
        { key: 'paused', label: 'Paused', render: (s) => `<span class="mono">${formatDurationHoursMinutes(s.totalPausedMs / 1000)}</span>` },
        { key: 'status', label: 'Status' }
      ],
      rows,
      page: repState.tablePage,
      pageSize: getPageSize(),
      emptyTitle: 'No time sessions in selected range.',
      onPageChange: (p) => { repState.tablePage = p; renderReportsPage(container); }
    }));
  } else if (repState.tab === 'daily-activity') {
    const da = await getDailyActivityData(repState.dailyDate);
    const evTypes = [...new Set(da.timeline.map((a) => a.eventType))].sort();
    const filteredTimeline = repState.dailyEventFilter
      ? da.timeline.filter((a) => a.eventType === repState.dailyEventFilter)
      : da.timeline;
    const pausedCnt = da.timeline.filter((a) => String(a.eventType).toLowerCase().includes('paused')).length;
    const approvalCnt = da.timeline.filter((a) => a.category === 'approval').length;
    const startedCnt = da.timeline.filter((a) => String(a.eventType).toLowerCase().includes('step started')).length;

    bodyEl.innerHTML = `
      <div class="flex items-center justify-between gap-3 mb-4 no-print" style="flex-wrap:wrap;">
        <div class="flex items-center gap-2">
          <label class="filter-label" for="rep-da-date">Report Date</label>
          <input id="rep-da-date" type="date" class="filter-date-input" value="${escapeHtml(repState.dailyDate)}">
        </div>
        <select id="rep-da-ev" class="filter-select">
          <option value="">All Activity Types</option>
          ${evTypes.map((et) => `<option value="${escapeHtml(et)}" ${repState.dailyEventFilter === et ? 'selected' : ''}>${escapeHtml(et)}</option>`).join('')}
        </select>
      </div>
      <div class="rep-secondary-grid">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Jobs Worked On</div><div class="rep-stat-tile-val">${da.summary.totalJobsWorkedOn}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Jobs Completed</div><div class="rep-stat-tile-val text-success">${da.summary.jobsCompleted}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Working Hours</div><div class="rep-stat-tile-val mono text-primary">${formatDurationHoursMinutes(da.summary.totalWorkingSeconds)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Steps Started / Done</div><div class="rep-stat-tile-val">${startedCnt} / ${da.summary.stepsCompleted}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Paused / Approval</div><div class="rep-stat-tile-val">${pausedCnt} / ${approvalCnt}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Total Activities</div><div class="rep-stat-tile-val">${da.summary.totalActivities}</div></div>
      </div>
      <section class="card mb-4"><div class="card-header"><h2 class="card-title">Daily Job Work Summary</h2></div><div id="rep-da-jobs"></div></section>
      <section class="card"><div class="card-header"><h2 class="card-title">Activity Timeline (${filteredTimeline.length})</h2></div><div class="card-body">${filteredTimeline.length === 0 ? '<div class="chart-empty">No activity recorded for this date.</div>' : `<div class="list-stack">${filteredTimeline.map((a) => `<div class="activity-row"><span class="activity-dot"></span><div class="list-item-main" style="flex:1;"><div class="list-item-title">${escapeHtml(a.title || a.eventType)} ${a.jobCode ? `<span class="mono text-primary">· ${escapeHtml(a.jobCode)}</span>` : ''}</div><div class="list-item-meta">${escapeHtml(a.description)}</div><div class="list-item-meta">${escapeHtml(formatTime(a.timestamp, timeFmt, true))}</div></div></div>`).join('')}</div>`}</div></section>
    `;
    bodyEl.querySelector('#rep-da-jobs').appendChild(createDataTable({
      columns: [
        { key: 'jobId', label: 'Job ID', render: (r) => `<a href="#/job/${encodeURIComponent(r.id)}" class="job-code-link">${escapeHtml(r.jobId)}</a>` },
        { key: 'title', label: 'Job Title' },
        { key: 'jobType', label: 'Type' },
        { key: 'stepsCompletedToday', label: 'Steps Done' },
        { key: 'workingSecondsToday', label: 'Working Time', render: (r) => formatDurationHoursMinutes(r.workingSecondsToday) },
        { key: 'currentStatus', label: 'Status' }
      ],
      rows: da.dailyJobRows,
      emptyTitle: 'No jobs worked on this date.'
    }));
    bodyEl.querySelector('#rep-da-date')?.addEventListener('change', (e) => { if (e.target.value) { repState.dailyDate = e.target.value; renderReportsPage(container); } });
    bodyEl.querySelector('#rep-da-ev')?.addEventListener('change', (e) => { repState.dailyEventFilter = e.target.value; renderReportsPage(container); });
  } else if (repState.tab === 'deadlines') {
    const dl = bundle.deadlines;
    bodyEl.innerHTML = `
      <div class="rep-kpi-grid">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">On-Time Completion Rate</div><div class="rep-stat-tile-val text-success">${fmtPct(dl.onTimeRate)}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Before / On Deadline</div><div class="rep-stat-tile-val">${dl.beforeDeadline} / ${dl.onDeadline}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Completed Late</div><div class="rep-stat-tile-val text-warning">${dl.afterDeadline}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Currently Overdue</div><div class="rep-stat-tile-val text-danger">${dl.currentlyOverdue}</div></div>
      </div>
      <div class="rep-secondary-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr));">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Completed Without Deadline (excluded from %)</div><div class="rep-stat-tile-val">${dl.noDeadline}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Avg. Days Late</div><div class="rep-stat-tile-val">${dl.avgDaysLate !== null ? `${Math.round(dl.avgDaysLate * 10) / 10}d` : '—'}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Avg. Days Early</div><div class="rep-stat-tile-val">${dl.avgDaysEarly !== null ? `${Math.round(dl.avgDaysEarly * 10) / 10}d` : '—'}</div></div>
      </div>
      <div class="rep-charts-grid">
        <section class="card"><div class="card-header"><h2 class="card-title">On-Time vs Late Completions</h2></div><div class="card-body">${renderBarChartSvg({ labels: bundle.trends.labels, series: [{ name: 'On Time', color: '#16a34a', data: bundle.trends.onTimeSeries }, { name: 'Late', color: '#d97706', data: bundle.trends.lateSeries }] })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">Scheduled vs Deadlines Trend</h2></div><div class="card-body">${renderLineChartSvg({ labels: bundle.trends.labels, series: [{ name: 'Scheduled', color: '#2563eb', data: bundle.trends.workloadScheduledSeries }, { name: 'Deadlines', color: '#dc2626', data: bundle.trends.workloadDeadlineSeries }] })}</div></section>
      </div>
      <section class="card"><div class="card-header"><h2 class="card-title">Detailed Deadline Performance (${dl.rows.length})</h2></div><div id="rep-dl-tbl"></div></section>
    `;
    bodyEl.querySelector('#rep-dl-tbl').appendChild(createDataTable({
      columns: [
        { key: 'jobId', label: 'Job ID', render: (r) => `<a href="#/job/${encodeURIComponent(r.id)}" class="job-code-link">${escapeHtml(r.jobId)}</a>` },
        { key: 'title', label: 'Job Title' },
        { key: 'priority', label: 'Priority' },
        { key: 'deadlineDate', label: 'Deadline', render: (r) => `${escapeHtml(formatDate(r.deadlineDate, dateFmt))}${r.deadlineTime ? ` · ${escapeHtml(r.deadlineTime)}` : ''}` },
        { key: 'completedAt', label: 'Actual Completion', render: (r) => r.completedAt ? formatDate(r.completedAt, dateFmt) : '—' },
        { key: 'deltaDays', label: 'Early / Late', render: (r) => r.deltaDays === null ? '—' : (r.state === 'overdue' ? `${r.deltaDays}d overdue` : r.deltaDays > 0 ? `+${r.deltaDays}d late` : `${Math.abs(r.deltaDays)}d early`) },
        { key: 'result', label: 'Result', render: (r) => `<span class="badge ${r.state === 'overdue' ? 'badge-danger' : r.state === 'completed-on-time' ? 'badge-success' : r.state === 'completed-late' ? 'badge-warning' : 'badge-neutral'}">${escapeHtml(r.result)}</span>` }
      ],
      rows: dl.rows,
      pageSize: getPageSize(),
      emptyTitle: 'No deadline records in selected range.'
    }));
  } else if (repState.tab === 'workload') {
    const wl = bundle.workload;
    bodyEl.innerHTML = `
      <div class="rep-kpi-grid" style="grid-template-columns: repeat(5, minmax(0, 1fr));">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Scheduled Today</div><div class="rep-stat-tile-val text-primary">${wl.today}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Tomorrow</div><div class="rep-stat-tile-val">${wl.tomorrow}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Next 7 Days</div><div class="rep-stat-tile-val">${wl.next7}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Next 30 Days</div><div class="rep-stat-tile-val">${wl.next30}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Custom Range Scheduled</div><div class="rep-stat-tile-val">${wl.customRangeScheduled}</div></div>
      </div>
      <div class="rep-secondary-grid">
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Pending (Assigned/Hold)</div><div class="rep-stat-tile-val">${wl.pending}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Active (In Progress)</div><div class="rep-stat-tile-val text-primary">${wl.inProgress}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Urgent Priority</div><div class="rep-stat-tile-val text-warning">${wl.urgent}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Critical Priority</div><div class="rep-stat-tile-val text-danger">${wl.critical}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Overdue Workload</div><div class="rep-stat-tile-val text-danger">${wl.overdue}</div></div>
        <div class="rep-stat-tile"><div class="rep-stat-tile-label">Awaiting Approval</div><div class="rep-stat-tile-val">${wl.awaitingApproval}</div></div>
      </div>
      <section class="card"><div class="card-header"><h2 class="card-title">Daily Scheduled vs Deadlines Workload</h2></div><div class="card-body">${renderBarChartSvg({ labels: bundle.trends.labels, series: [{ name: 'Scheduled', color: '#2563eb', data: bundle.trends.workloadScheduledSeries }, { name: 'Deadlines', color: '#dc2626', data: bundle.trends.workloadDeadlineSeries }] })}</div></section>
    `;
  } else if (repState.tab === 'trends') {
    const tr = bundle.trends;
    bodyEl.innerHTML = `
      <div class="rep-charts-grid">
        <section class="card"><div class="card-header"><h2 class="card-title">A. Jobs Received vs Completed</h2></div><div class="card-body">${renderBarChartSvg({ labels: tr.labels, series: [{ name: 'Received', color: '#2563eb', data: tr.receivedSeries }, { name: 'Completed', color: '#16a34a', data: tr.completedSeries }] })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">B. Monthly Production Trend</h2></div><div class="card-body">${renderBarChartSvg({ labels: tr.monthlyLabels, series: [{ name: 'Received', color: '#0284c7', data: tr.monthlyReceived }, { name: 'Completed', color: '#16a34a', data: tr.monthlyCompleted }] })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">C. Job Backlog Trend (Unfinished)</h2></div><div class="card-body">${renderLineChartSvg({ labels: tr.labels, series: [{ name: 'Backlog', color: '#d97706', data: tr.backlogSeries }] })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">D. Working Hours Trend</h2></div><div class="card-body">${renderLineChartSvg({ labels: tr.labels, series: [{ name: 'Active Hours', color: '#2563eb', data: tr.workingHoursSeries }], valueFormatter: (h) => `${h}h` })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">E. Workflow Completion Trend</h2></div><div class="card-body">${renderBarChartSvg({ labels: tr.labels, series: [{ name: 'Workflows Completed', color: '#7c3aed', data: tr.wfCompletedSeries }] })}</div></section>
        <section class="card"><div class="card-header"><h2 class="card-title">F. Deadline Performance Trend</h2></div><div class="card-body">${renderBarChartSvg({ labels: tr.labels, series: [{ name: 'On Time', color: '#16a34a', data: tr.onTimeSeries }, { name: 'Late', color: '#dc2626', data: tr.lateSeries }] })}</div></section>
      </div>
    `;
  } else if (repState.tab === 'job-report') {
    const q = repState.jobSearchTerm.trim().toLowerCase();
    const matchingChoices = jobChoices.filter((j) => !q || `${j.jobId} ${j.title}`.toLowerCase().includes(q));
    if (!repState.selectedJobId && matchingChoices[0]) {
      repState.selectedJobId = matchingChoices[0].id;
    }
    const single = repState.selectedJobId ? await buildSingleJobReport(repState.selectedJobId) : null;

    bodyEl.innerHTML = `
      <section class="card mb-4 no-print">
        <div class="card-body flex items-center gap-3" style="flex-wrap:wrap;">
          <input id="jr-search" type="search" class="form-control" style="max-width:260px;" placeholder="Filter jobs by ID or title…" value="${escapeHtml(repState.jobSearchTerm)}">
          <select id="jr-select" class="form-control" style="flex:1;min-width:240px;">
            ${matchingChoices.length === 0 ? '<option value="">No matching jobs</option>' : matchingChoices.map((j) => `<option value="${escapeHtml(j.id)}" ${j.id === repState.selectedJobId ? 'selected' : ''}>${escapeHtml(j.jobId)} — ${escapeHtml(j.title)} (${escapeHtml(j.status)})</option>`).join('')}
          </select>
        </div>
      </section>
      <div id="jr-content"></div>
    `;

    const jrContent = bodyEl.querySelector('#jr-content');
    if (!single) {
      jrContent.innerHTML = '<div class="chart-empty">Select a job to generate its individual production report.</div>';
    } else {
      const j = single.job;
      const doneSteps = single.steps.filter((s) => s.status === 'Completed').length;
      const pendingSteps = single.steps.filter((s) => s.status === 'Pending').length;
      const blockedSteps = single.steps.filter((s) => s.status === 'Blocked').length;

      jrContent.innerHTML = `
        <section class="card mb-4">
          <div class="card-header">
            <div>
              <h2 class="card-title"><span class="mono text-primary">${escapeHtml(j.jobId)}</span> — ${escapeHtml(j.title)}</h2>
              <p class="card-subtitle">${escapeHtml(j.jobType)} · Designer: ${escapeHtml(single.designerName)} · Status: <strong>${escapeHtml(j.status)}</strong></p>
            </div>
            <span class="badge ${single.deadlineState.badgeClass}">${escapeHtml(single.deadlineState.label)}</span>
          </div>
          <div class="card-body">
            <div class="info-grid mb-4">
              <div class="prod-stat"><span class="prod-stat-label">Assigned By / Source</span><span style="font-weight:650;">${escapeHtml(j.assignedBy)} · ${escapeHtml(j.source)}</span></div>
              <div class="prod-stat"><span class="prod-stat-label">Received</span><span style="font-weight:650;">${escapeHtml(formatDate(j.receivedDate, dateFmt))} ${escapeHtml(j.receivedTime || '')}</span></div>
              <div class="prod-stat"><span class="prod-stat-label">Deadline</span><span style="font-weight:650;">${j.deadlineDate ? `${escapeHtml(formatDate(j.deadlineDate, dateFmt))} ${escapeHtml(j.deadlineTime || '')}` : 'No Deadline'}</span></div>
              <div class="prod-stat"><span class="prod-stat-label">Total Tracked Working Time</span><span class="mono text-primary" style="font-size:1.15rem;font-weight:800;">${formatDurationHoursMinutes(single.totalTrackedSeconds)}</span></div>
            </div>
            ${j.description ? `<p class="text-secondary mb-3"><strong>Description:</strong> ${escapeHtml(j.description)}</p>` : ''}
            <p class="text-muted" style="font-size:0.8rem;">
              Workflows: <strong>${single.workflows.length}</strong> · Steps Completed: <strong>${doneSteps}</strong> · Pending: <strong>${pendingSteps}</strong> · Blocked: <strong>${blockedSteps}</strong> · Total Duration: <strong>${fmtMs(single.completionInfo.durationMs)}</strong>
            </p>
          </div>
        </section>

        ${single.steps.length > 0 ? `
          <section class="card mb-4">
            <div class="card-header"><h3 class="card-title">Workflow Step Time Breakdown</h3></div>
            <div id="jr-steps-tbl"></div>
          </section>
        ` : ''}

        <section class="card">
          <div class="card-header"><h3 class="card-title">Activity Timeline (${single.activities.length})</h3></div>
          <div class="card-body">
            ${single.activities.length === 0 ? '<p class="text-muted">No activities recorded.</p>' : `<div class="list-stack">${single.activities.map((a) => `<div class="activity-row"><span class="activity-dot"></span><div class="list-item-main"><div class="list-item-title">${escapeHtml(a.title || a.eventType)}</div><div class="list-item-meta">${escapeHtml(a.description)}</div><div class="list-item-meta">${escapeHtml(formatDate(a.date, dateFmt))} · ${escapeHtml(formatTime(a.timestamp, timeFmt))}</div></div></div>`).join('')}</div>`}
          </div>
        </section>
      `;

      const stepMount = jrContent.querySelector('#jr-steps-tbl');
      if (stepMount) {
        stepMount.appendChild(createDataTable({
          columns: [
            { key: 'stepNumber', label: '#' },
            { key: 'title', label: 'Step' },
            { key: 'status', label: 'Status' },
            { key: 'trackedSeconds', label: 'Tracked Time', render: (s) => s.trackedSeconds > 0 ? formatDurationHoursMinutes(s.trackedSeconds) : (s.status === 'Completed' ? 'Manual' : '—') }
          ],
          rows: single.steps,
          pageSize: 50
        }));
      }
    }

    bodyEl.querySelector('#jr-search')?.addEventListener('change', (e) => {
      repState.jobSearchTerm = e.target.value;
      repState.selectedJobId = '';
      renderReportsPage(container);
    });
    bodyEl.querySelector('#jr-select')?.addEventListener('change', (e) => {
      repState.selectedJobId = e.target.value;
      renderReportsPage(container);
    });
  }

  /* ==================== GLOBAL CONTROLS WIRING ==================== */

  container.querySelectorAll('[data-rep-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      repState.tab = btn.dataset.repTab;
      repState.tableSearch = '';
      repState.tablePage = 1;
      renderReportsPage(container);
    });
  });

  container.querySelector('#rep-preset')?.addEventListener('change', (e) => {
    repState.rangePreset = e.target.value;
    repState.tablePage = 1;
    renderReportsPage(container);
  });
  container.querySelector('#rep-apply-custom')?.addEventListener('click', () => {
    repState.customStart = container.querySelector('#rep-custom-start').value;
    repState.customEnd = container.querySelector('#rep-custom-end').value;
    renderReportsPage(container);
  });
  container.querySelector('#rep-period')?.addEventListener('change', (e) => {
    repState.chartPeriod = e.target.value;
    renderReportsPage(container);
  });

  for (const [sel, key] of [
    ['#rf-type', 'jobType'],
    ['#rf-status', 'status'],
    ['#rf-priority', 'priority'],
    ['#rf-source', 'source'],
    ['#rf-tpl', 'workflowTemplateId'],
    ['#rf-wfs', 'workflowStatus'],
    ['#rf-dl', 'deadlineResult'],
    ['#rf-des', 'designerId']
  ]) {
    container.querySelector(sel)?.addEventListener('change', (e) => {
      repState[key] = e.target.value;
      repState.tablePage = 1;
      renderReportsPage(container);
    });
  }
  container.querySelector('#rf-archived')?.addEventListener('change', (e) => {
    repState.includeArchived = e.target.checked;
    renderReportsPage(container);
  });
  container.querySelector('#rep-clear-filters')?.addEventListener('click', () => {
    Object.assign(repState, {
      jobType: '', status: '', priority: '', source: '',
      workflowTemplateId: '', workflowStatus: '', deadlineResult: '',
      designerId: '', includeArchived: true, tableSearch: '', tablePage: 1
    });
    renderReportsPage(container);
  });

  container.querySelector('#rep-print-btn')?.addEventListener('click', () => {
    window.print();
  });

  container.querySelector('#rep-export-xlsx')?.addEventListener('click', async () => {
    const btn = container.querySelector('#rep-export-xlsx');
    btn.disabled = true;
    try {
      const da = repState.tab === 'daily-activity' ? await getDailyActivityData(repState.dailyDate) : null;
      const res = await exportReportExcel(repState.tab, repState, bundle, da);
      showToast({ title: 'Excel Exported', message: `${res.filename} (${res.sheetCount} sheet(s)).`, type: 'success' });
    } catch (err) {
      showToast({ message: err?.message || 'Excel export failed.', type: err?.code === 'NO_RECORDS_TO_EXPORT' ? 'warning' : 'error' });
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelector('#rep-export-pdf')?.addEventListener('click', async () => {
    const btn = container.querySelector('#rep-export-pdf');
    btn.disabled = true;
    try {
      const da = repState.tab === 'daily-activity' ? await getDailyActivityData(repState.dailyDate) : null;
      const res = await exportReportPdf(repState.tab, repState, bundle, da);
      showToast({ title: 'PDF Exported', message: `${res.filename} downloaded.`, type: 'success' });
    } catch (err) {
      showToast({ message: err?.message || 'PDF export failed.', type: err?.code === 'NO_RECORDS_TO_EXPORT' ? 'warning' : 'error' });
    } finally {
      btn.disabled = false;
    }
  });

  // Preserve Phase 4 CSV export for current summary
  container.querySelector('#rep-export-csv')?.addEventListener('click', () => {
    const headers = ['Job ID', 'Job Title', 'Job Type', 'Received', 'Deadline', 'Completed', 'Duration (min)', 'Deadline Result', 'Status'];
    const rows = bundle.completion.rows.map((r) => [
      r.jobId, r.title, r.jobType, r.receivedDate, r.deadlineDate || '',
      r.latestCompletedAt ? toLocalDateKey(r.latestCompletedAt) : '',
      r.durationMs !== null ? Math.round(r.durationMs / 60000) : '',
      r.deadlineResult, r.finalStatus
    ]);
    const csv = [headers.map(csvEscape).join(','), ...rows.map((row) => row.map(csvEscape).join(','))].join('\r\n');
    downloadTextFile(`PREPRESS-DESK-${repState.tab}-${bundle.meta.startDate}-to-${bundle.meta.endDate}.csv`, csv, 'text/csv;charset=utf-8;');
    showToast({ message: `Exported ${rows.length} completed row(s) to CSV.`, type: 'success' });
  });
}
