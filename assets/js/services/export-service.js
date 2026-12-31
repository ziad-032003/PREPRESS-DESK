/**
 * PREPRESS DESK — export-service.js
 * Centralized Phase 7 Excel (.xlsx) and PDF (.pdf) Export Service.
 * Reuses Phase 6 analytics-service.js, report-service.js, timer-service.js & utilities.js
 * so exports NEVER diverge from on-screen metrics or filters.
 */

import { db, STORES } from '../core/database.js';
import { state } from '../core/state.js';
import {
  toLocalDateKey,
  formatDate,
  formatTime,
  formatDurationShort,
  formatDurationHoursMinutes,
  getDeadlineState,
  getDaysRemainingInfo
} from '../core/utilities.js';
import { computeSessionDurationsMs } from './timer-service.js';
import { computeAnalyticsBundle, buildSingleJobReport, getJobCompletionInfo } from './analytics-service.js';
import { getDailyActivityData } from './report-service.js';
import { getBackupExportSettings } from './settings-service.js';
import { downloadXlsx } from './xlsx-writer.js';
import { downloadPdfReport } from './pdf-writer.js';

export function sanitizeExportFilename(name) {
  return String(name || 'PREPRESS_DESK_EXPORT')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
}

export function buildExportFilename(baseName, ext = 'xlsx', dateKey = toLocalDateKey()) {
  const clean = sanitizeExportFilename(baseName.toUpperCase());
  const cleanExt = String(ext).replace(/^\./, '').toLowerCase();
  return `PREPRESS_DESK_${clean}_${dateKey}.${cleanExt}`;
}

function getFmtPrefs() {
  const g = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  return { dateFmt: g.dateFormat || 'DD MMM YYYY', timeFmt: g.timeFormat || '12h' };
}

function roundMinutes(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '';
  return Math.round((ms / 60000) * 100) / 100;
}

function formatDeadlineDelta(deltaDays, dlState) {
  if (deltaDays === null || deltaDays === undefined || !Number.isFinite(deltaDays)) return { early: '', late: '' };
  if (dlState === 'overdue') return { early: '', late: Math.abs(deltaDays) };
  if (deltaDays > 0) return { early: '', late: deltaDays };
  if (deltaDays < 0) return { early: Math.abs(deltaDays), late: '' };
  return { early: 0, late: 0 };
}

function assertHasRecords(count, label) {
  if (!count || count <= 0) {
    const err = new Error(`No ${label} match the current filters — export cancelled to avoid creating an empty file.`);
    err.code = 'NO_RECORDS_TO_EXPORT';
    throw err;
  }
}

/* ==========================================================================
   1. ALL JOBS EXCEL EXPORT
   ========================================================================== */

export async function exportAllJobsExcel(jobsList = null, { filtersText = 'All records', filenameBase = 'ALL_JOBS' } = {}) {
  const prefs = await getBackupExportSettings();
  const { dateFmt, timeFmt } = getFmtPrefs();
  let rowsSource = jobsList;

  if (!Array.isArray(rowsSource)) {
    rowsSource = await db.getAll(STORES.JOBS);
    rowsSource = rowsSource.filter((j) => {
      if (!prefs.includeArchivedInExports && j.isArchived) return false;
      if (!prefs.includeCancelledInExports && j.status === 'Cancelled') return false;
      return true;
    });
  }

  assertHasRecords(rowsSource.length, 'jobs');

  const rows = rowsSource.map((j) => {
    const dl = getDeadlineState(j);
    const rem = getDaysRemainingInfo(j);
    const comp = getJobCompletionInfo(j);
    return [
      j.jobId || '',
      j.title || '',
      j.jobType || '',
      j.assignedBy || '',
      j.source || '',
      j.receivedDate ? formatDate(j.receivedDate, dateFmt) : '',
      j.receivedTime || '',
      j.deadlineDate ? formatDate(j.deadlineDate, dateFmt) : '',
      j.deadlineTime || '',
      j.scheduledStartDate ? formatDate(j.scheduledStartDate, dateFmt) : '',
      j.scheduledEndDate ? formatDate(j.scheduledEndDate, dateFmt) : '',
      j.priority || '',
      j.status || '',
      Number(j.workflowSummary?.progressPercent ?? j.workflowSummary?.percent ?? 0),
      dl.label,
      rem.days !== null ? rem.days : '',
      comp.latestCompletedAt ? formatDate(comp.latestCompletedAt, dateFmt) : '',
      comp.latestCompletedAt ? formatTime(comp.latestCompletedAt, timeFmt) : '',
      j.isArchived ? 'Yes' : 'No',
      j.description || '',
      j.remarks || ''
    ];
  });

  const filename = buildExportFilename(filenameBase, 'xlsx');
  const res = downloadXlsx(filename, [{
    name: 'All Jobs',
    title: 'PREPRESS DESK — All Jobs Export',
    subtitle: `Generated: ${formatDate(new Date(), dateFmt)} ${formatTime(new Date(), timeFmt)} | Filters: ${filtersText} | Records: ${rows.length}`,
    headers: [
      'Job ID', 'Job Title', 'Job Type', 'Assigned By', 'Source',
      'Received Date', 'Received Time', 'Deadline Date', 'Deadline Time',
      'Scheduled Start', 'Scheduled End', 'Priority', 'Status',
      'Workflow %', 'Deadline Condition', 'Days Remaining',
      'Completed Date', 'Completed Time', 'Archived', 'Description', 'Remarks'
    ],
    rows
  }], { title: 'PREPRESS DESK — All Jobs' });

  return { filename, count: rows.length, ...res };
}

/* ==========================================================================
   2. COMPLETE PRODUCTION DATA WORKBOOK (UP TO 13 WORKSHEETS)
   ========================================================================== */

export async function exportCompleteProductionWorkbook({ onProgress = null } = {}) {
  const prefs = await getBackupExportSettings();
  const { dateFmt, timeFmt } = getFmtPrefs();
  const tick = async (msg) => {
    if (typeof onProgress === 'function') onProgress(msg);
    await new Promise((r) => setTimeout(r, 0));
  };

  await tick('Reading IndexedDB stores…');
  const [
    allJobs, templates, instances, steps, sessions, activities,
    deadlineHistory, notifications, settings
  ] = await Promise.all([
    db.getAll(STORES.JOBS),
    db.getAll(STORES.WORKFLOW_TEMPLATES),
    db.getAll(STORES.WORKFLOW_INSTANCES),
    db.getAll(STORES.WORKFLOW_STEPS),
    db.getAll(STORES.TIME_SESSIONS),
    db.getAll(STORES.ACTIVITY_LOGS),
    db.getAll(STORES.DEADLINE_HISTORY),
    db.getAll(STORES.NOTIFICATIONS),
    db.getAll(STORES.SETTINGS)
  ]);

  const jobs = allJobs.filter((j) => {
    if (!prefs.includeArchivedInExports && j.isArchived) return false;
    if (!prefs.includeCancelledInExports && j.status === 'Cancelled') return false;
    return true;
  });

  const jobMap = new Map(allJobs.map((j) => [j.id, j]));
  const jobIdSet = new Set(jobs.map((j) => j.id));
  const tplMap = new Map(templates.map((t) => [t.id, t]));
  const wfMap = new Map(instances.map((w) => [w.id, w]));
  const stepMap = new Map(steps.map((s) => [s.id, s]));

  await tick('Computing Phase 6 summary metrics…');
  const bundle = await computeAnalyticsBundle({
    rangePreset: 'all-time',
    includeArchived: prefs.includeArchivedInExports
  });
  const ov = bundle.overview;
  const nowStr = `${formatDate(new Date(), dateFmt)} ${formatTime(new Date(), timeFmt)}`;
  const sheets = [];

  // 1. Summary
  sheets.push({
    name: 'Summary',
    title: 'PREPRESS DESK — Complete Production Summary',
    subtitle: `Generated: ${nowStr} | Range: All Time (${bundle.meta.startDate} to ${bundle.meta.endDate})`,
    headers: ['Metric', 'Value', 'Notes'],
    rows: [
      ['Total Jobs Included', jobs.length, `Archived included: ${prefs.includeArchivedInExports ? 'Yes' : 'No'} | Cancelled included: ${prefs.includeCancelledInExports ? 'Yes' : 'No'}`],
      ['Total Jobs Received (All Time)', ov.totalReceived, 'Includes active and archived per preference'],
      ['Total Jobs Completed', ov.totalCompleted, 'Actual completion timestamp'],
      ['Jobs In Progress', ov.inProgress, ''],
      ['Jobs Pending', ov.pending, `On Hold: ${ov.onHold}`],
      ['Awaiting Approval', ov.awaitingApproval, ''],
      ['Overdue Jobs', ov.overdue, 'Excludes Completed & Cancelled'],
      ['Cancelled Jobs', ov.cancelled, 'Tracked separately from completion %'],
      ['Completion Rate (%)', ov.completionRate !== null ? ov.completionRate : '', 'Completed / Non-cancelled received * 100'],
      ['On-Time Completion Rate (%)', ov.onTimeRate !== null ? ov.onTimeRate : '', 'Excludes jobs without valid deadlines'],
      ['Total Active Working Hours', formatDurationHoursMinutes(ov.totalActiveSeconds), 'Excludes paused intervals'],
      ['Total Active Working Minutes', Math.round(ov.totalActiveSeconds / 60), 'Numeric minutes'],
      ['Workflow Templates', templates.length, ''],
      ['Workflow Instances', instances.filter((w) => jobIdSet.has(w.jobId)).length, ''],
      ['Workflow Steps', steps.filter((s) => jobIdSet.has(s.jobId)).length, ''],
      ['Time Sessions', sessions.filter((s) => jobIdSet.has(s.jobId)).length, ''],
      ['Activity Log Records', prefs.includeActivityLogsInFullExport ? activities.length : 0, prefs.includeActivityLogsInFullExport ? 'Included' : 'Excluded by Export Preference']
    ]
  });

  // 2. All Jobs
  if (jobs.length > 0) {
    sheets.push({
      name: 'All Jobs',
      headers: ['Job ID', 'Title', 'Job Type', 'Assigned By', 'Source', 'Received Date', 'Received Time', 'Deadline Date', 'Deadline Time', 'Priority', 'Status', 'Workflow %', 'Deadline State', 'Completed Date', 'Archived', 'Description', 'Remarks'],
      rows: jobs.map((j) => {
        const comp = getJobCompletionInfo(j);
        return [
          j.jobId || '', j.title || '', j.jobType || '', j.assignedBy || '', j.source || '',
          j.receivedDate ? formatDate(j.receivedDate, dateFmt) : '', j.receivedTime || '',
          j.deadlineDate ? formatDate(j.deadlineDate, dateFmt) : '', j.deadlineTime || '',
          j.priority || '', j.status || '', Number(j.workflowSummary?.progressPercent ?? j.workflowSummary?.percent ?? 0),
          getDeadlineState(j).label,
          comp.latestCompletedAt ? formatDate(comp.latestCompletedAt, dateFmt) : '',
          j.isArchived ? 'Yes' : 'No', j.description || '', j.remarks || ''
        ];
      })
    });
  }

  // 3. Job History (job-level events)
  const jobHistory = activities.filter((a) => (a.category || 'job') === 'job' && (!a.jobId || jobIdSet.has(a.jobId)));
  if (prefs.includeActivityLogsInFullExport && jobHistory.length > 0) {
    sheets.push({
      name: 'Job History',
      headers: ['Date', 'Time', 'Job ID', 'Event Type', 'Title', 'Description'],
      rows: jobHistory.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).map((a) => [
        a.date ? formatDate(a.date, dateFmt) : '', formatTime(a.timestamp, timeFmt, true),
        jobMap.get(a.jobId)?.jobId || a.jobCode || '', a.eventType || '', a.title || '', a.description || ''
      ])
    });
  }

  // 4. Workflow Templates
  if (templates.length > 0) {
    sheets.push({
      name: 'Workflow Templates',
      headers: ['Template ID', 'Code', 'Template Name', 'Job Type', 'Version', 'Active', 'Total Steps', 'Description'],
      rows: templates.map((t) => [
        t.id || '', t.code || '', t.name || '', t.jobTypeName || '', Number(t.version || 1),
        t.isActive !== false ? 'Yes' : 'No', Array.isArray(t.steps) ? t.steps.length : 0, t.description || ''
      ])
    });
  }

  // 5. Workflow Instances
  const filtInstances = instances.filter((w) => jobIdSet.has(w.jobId));
  if (filtInstances.length > 0) {
    sheets.push({
      name: 'Workflow Instances',
      headers: ['Workflow ID', 'Job ID', 'Job Title', 'Workflow Name', 'Template', 'Version', 'Primary', 'Status', 'Progress %', 'Mandatory Done', 'Mandatory Total', 'Created Date', 'Completed Date'],
      rows: filtInstances.map((w) => {
        const j = jobMap.get(w.jobId);
        return [
          w.id || '', j?.jobId || w.jobId || '', j?.title || '', w.name || '',
          tplMap.get(w.templateId)?.name || '', Number(w.templateVersion || 1),
          w.isPrimary !== false ? 'Yes' : 'No', w.status || '', Number(w.progress?.percent || 0),
          Number(w.progress?.mandatoryCompleted || 0), Number(w.progress?.mandatoryTotal || 0),
          w.createdAt ? formatDate(w.createdAt, dateFmt) : '',
          w.completedAt ? formatDate(w.completedAt, dateFmt) : ''
        ];
      })
    });
  }

  // 6. Workflow Steps
  const filtSteps = steps.filter((s) => jobIdSet.has(s.jobId));
  if (filtSteps.length > 0) {
    sheets.push({
      name: 'Workflow Steps',
      headers: ['Job ID', 'Workflow', 'Step #', 'Step Title', 'Mandatory', 'Status', 'Started Date', 'Started Time', 'Completed Date', 'Completed Time', 'Remarks'],
      rows: filtSteps.sort((a, b) => String(a.jobId).localeCompare(String(b.jobId)) || Number(a.stepNumber || a.order || 0) - Number(b.stepNumber || b.order || 0)).map((s) => [
        jobMap.get(s.jobId)?.jobId || s.jobId || '',
        wfMap.get(s.workflowId)?.name || '',
        Number(s.stepNumber || s.order || 0),
        s.title || s.name || '',
        s.isMandatory !== false ? 'Yes' : 'No',
        s.status || '',
        s.startedAt ? formatDate(s.startedAt, dateFmt) : '',
        s.startedAt ? formatTime(s.startedAt, timeFmt) : '',
        s.completedAt ? formatDate(s.completedAt, dateFmt) : '',
        s.completedAt ? formatTime(s.completedAt, timeFmt) : '',
        s.remarks || ''
      ])
    });
  }

  // 7. Workflow History
  const wfHistory = activities.filter((a) => (a.category === 'workflow' || a.category === 'approval') && (!a.jobId || jobIdSet.has(a.jobId)));
  if (prefs.includeActivityLogsInFullExport && wfHistory.length > 0) {
    sheets.push({
      name: 'Workflow History',
      headers: ['Date', 'Time', 'Job ID', 'Category', 'Event Type', 'Step', 'Description'],
      rows: wfHistory.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).map((a) => [
        a.date ? formatDate(a.date, dateFmt) : '', formatTime(a.timestamp, timeFmt, true),
        jobMap.get(a.jobId)?.jobId || a.jobCode || '', a.category || '',
        a.eventType || '', stepMap.get(a.workflowStepId)?.title || a.metadata?.stepTitle || '', a.description || ''
      ])
    });
  }

  // 8. Time Sessions
  const filtSessions = sessions.filter((s) => jobIdSet.has(s.jobId));
  if (filtSessions.length > 0) {
    const nowMs = Date.now();
    sheets.push({
      name: 'Time Sessions',
      headers: ['Date', 'Job ID', 'Job Title', 'Job Type', 'Step', 'Start Time', 'End Time', 'Active (min)', 'Paused (min)', 'Active (HH:MM)', 'Status', 'Manually Adjusted', 'Adjustment Reason'],
      rows: filtSessions.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || ''))).map((s) => {
        const durs = computeSessionDurationsMs(s, nowMs);
        const j = jobMap.get(s.jobId);
        return [
          s.date ? formatDate(s.date, dateFmt) : (s.startedAt ? formatDate(s.startedAt, dateFmt) : ''),
          j?.jobId || s.jobCode || '', j?.title || '', j?.jobType || '',
          stepMap.get(s.workflowStepId)?.title || s.stepTitle || '',
          s.startedAt ? formatTime(s.startedAt, timeFmt, true) : '',
          s.completedAt ? formatTime(s.completedAt, timeFmt, true) : '',
          roundMinutes(durs.activeMs), roundMinutes(durs.pausedMs),
          formatDurationHoursMinutes(durs.activeMs / 1000),
          s.status || '', s.isManuallyAdjusted ? 'Yes' : 'No', s.adjustmentReason || ''
        ];
      })
    });
  }

  // 9. Activity Logs
  if (prefs.includeActivityLogsInFullExport && activities.length > 0) {
    sheets.push({
      name: 'Activity Logs',
      headers: ['Activity ID', 'Date', 'Time', 'Category', 'Event Type', 'Job ID', 'Title', 'Description', 'Duration (sec)', 'Adjusted'],
      rows: activities.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).map((a) => [
        a.activityId || a.id || '', a.date ? formatDate(a.date, dateFmt) : '', formatTime(a.timestamp, timeFmt, true),
        a.category || '', a.eventType || '', jobMap.get(a.jobId)?.jobId || a.jobCode || '',
        a.title || '', a.description || '', typeof a.durationSeconds === 'number' ? a.durationSeconds : '',
        a.isManuallyAdjusted ? 'Yes' : 'No'
      ])
    });
  }

  // 10. Calendar & Schedules
  const scheduledOrDeadline = jobs.filter((j) => j.scheduledStartDate || j.deadlineDate);
  if (scheduledOrDeadline.length > 0) {
    sheets.push({
      name: 'Calendar & Schedules',
      headers: ['Job ID', 'Job Title', 'Job Type', 'Priority', 'Status', 'Scheduled Start', 'Start Time', 'Scheduled End', 'End Time', 'Expected (min)', 'Deadline Date', 'Deadline Time', 'Deadline Condition', 'Scheduling Notes'],
      rows: scheduledOrDeadline.map((j) => [
        j.jobId || '', j.title || '', j.jobType || '', j.priority || '', j.status || '',
        j.scheduledStartDate ? formatDate(j.scheduledStartDate, dateFmt) : '', j.scheduledStartTime || '',
        j.scheduledEndDate ? formatDate(j.scheduledEndDate, dateFmt) : '', j.scheduledEndTime || '',
        j.expectedDurationMinutes ? Number(j.expectedDurationMinutes) : '',
        j.deadlineDate ? formatDate(j.deadlineDate, dateFmt) : '', j.deadlineTime || '',
        getDeadlineState(j).label, j.schedulingNotes || ''
      ])
    });
  }

  // 11. Deadline History
  const filtDlHist = deadlineHistory.filter((d) => jobIdSet.has(d.jobId));
  if (filtDlHist.length > 0) {
    sheets.push({
      name: 'Deadline History',
      headers: ['Job ID', 'Changed Date', 'Changed Time', 'Previous Deadline', 'New Deadline', 'Reason'],
      rows: filtDlHist.sort((a, b) => String(b.changedAt).localeCompare(String(a.changedAt))).map((d) => [
        jobMap.get(d.jobId)?.jobId || d.jobId || '',
        d.changedAt ? formatDate(d.changedAt, dateFmt) : '',
        d.changedAt ? formatTime(d.changedAt, timeFmt) : '',
        d.previousDeadlineDate || 'None', d.newDeadlineDate || 'None', d.reason || ''
      ])
    });
  }

  // 12. Notifications
  if (notifications.length > 0) {
    sheets.push({
      name: 'Notifications',
      headers: ['Date', 'Time', 'Type', 'Title', 'Description', 'Job ID', 'Read'],
      rows: notifications.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map((n) => [
        n.createdAt ? formatDate(n.createdAt, dateFmt) : '',
        n.createdAt ? formatTime(n.createdAt, timeFmt) : '',
        n.notificationType || '', n.title || '', n.description || '',
        n.jobId ? (jobMap.get(n.jobId)?.jobId || n.jobId) : '',
        n.isRead ? 'Yes' : 'No'
      ])
    });
  }

  // 13. Settings (sanitized JSON representation; omits browser directory handle)
  const cleanSettings = settings.filter((s) => s.key !== 'backupFolderHandle');
  if (cleanSettings.length > 0) {
    sheets.push({
      name: 'Settings',
      headers: ['Key', 'Label', 'Updated Date', 'Configuration JSON'],
      rows: cleanSettings.map((s) => [
        s.key || '', s.label || '', s.updatedAt ? formatDate(s.updatedAt, dateFmt) : '',
        JSON.stringify(s.value ?? {})
      ])
    });
  }

  await tick('Packaging Excel workbook (.xlsx)…');
  const filename = buildExportFilename('COMPLETE_EXPORT', 'xlsx');
  const res = downloadXlsx(filename, sheets, { title: 'PREPRESS DESK — Complete Production Data Export' });
  return { filename, sheetCount: sheets.length, ...res };
}

/* ==========================================================================
   3. INDIVIDUAL JOB EXCEL & PDF EXPORTS
   ========================================================================== */

export async function exportSingleJobExcel(jobId) {
  const single = await buildSingleJobReport(jobId);
  if (!single) throw new Error('Job record not found for export.');
  const { dateFmt, timeFmt } = getFmtPrefs();
  const j = single.job;
  const sessions = await db.getAllByIndex(STORES.TIME_SESSIONS, 'jobId', j.id);
  const stepMap = new Map(single.steps.map((s) => [s.id, s]));
  const wfMap = new Map(single.workflows.map((w) => [w.id, w]));

  const sheets = [];

  // Sheet 1: Job Overview
  sheets.push({
    name: 'Job Overview',
    title: `PREPRESS DESK — Job Report: ${j.jobId}`,
    subtitle: `${j.title} | Generated: ${formatDate(new Date(), dateFmt)} ${formatTime(new Date(), timeFmt)}`,
    headers: ['Field', 'Value'],
    rows: [
      ['Job ID', j.jobId || ''],
      ['Job Title', j.title || ''],
      ['Job Type', j.jobType || ''],
      ['Assigned By', j.assignedBy || ''],
      ['Job Source', j.source || ''],
      ['Designer', single.designerName || ''],
      ['Received Date', j.receivedDate ? formatDate(j.receivedDate, dateFmt) : ''],
      ['Received Time', j.receivedTime || ''],
      ['Deadline Date', j.deadlineDate ? formatDate(j.deadlineDate, dateFmt) : 'No Deadline'],
      ['Deadline Time', j.deadlineTime || ''],
      ['Deadline Condition', single.deadlineState.label],
      ['Scheduled Start', j.scheduledStartDate ? `${formatDate(j.scheduledStartDate, dateFmt)} ${j.scheduledStartTime || ''}`.trim() : 'Unscheduled'],
      ['Scheduled End', j.scheduledEndDate ? `${formatDate(j.scheduledEndDate, dateFmt)} ${j.scheduledEndTime || ''}`.trim() : ''],
      ['Priority', j.priority || ''],
      ['Status', j.status || ''],
      ['Total Tracked Working Time', formatDurationHoursMinutes(single.totalTrackedSeconds)],
      ['Total Tracked Minutes', Math.round(single.totalTrackedSeconds / 60)],
      ['Completed Date', single.completionInfo.latestCompletedAt ? formatDate(single.completionInfo.latestCompletedAt, dateFmt) : ''],
      ['Total Job Duration (min)', single.completionInfo.durationMs !== null ? roundMinutes(single.completionInfo.durationMs) : ''],
      ['Description', j.description || ''],
      ['Instructions', j.instructions || ''],
      ['Remarks', j.remarks || '']
    ]
  });

  // Sheet 2: Workflow
  if (single.steps.length > 0) {
    sheets.push({
      name: 'Workflow',
      headers: ['Workflow Name', 'Workflow Status', 'Step #', 'Step Name', 'Mandatory', 'Step Status', 'Start Date', 'Start Time', 'Completion Date', 'Completion Time', 'Active (min)', 'Remarks'],
      rows: single.steps.map((s) => {
        const wf = wfMap.get(s.workflowId);
        return [
          wf?.name || '', wf?.status || '', Number(s.stepNumber || s.order || 0),
          s.title || s.name || '', s.isMandatory !== false ? 'Yes' : 'No', s.status || '',
          s.startedAt ? formatDate(s.startedAt, dateFmt) : '',
          s.startedAt ? formatTime(s.startedAt, timeFmt) : '',
          s.completedAt ? formatDate(s.completedAt, dateFmt) : '',
          s.completedAt ? formatTime(s.completedAt, timeFmt) : '',
          s.trackedSeconds > 0 ? Math.round((s.trackedSeconds / 60) * 100) / 100 : (s.status === 'Completed' ? 'Manual' : ''),
          s.remarks || ''
        ];
      })
    });
  }

  // Sheet 3: Time Tracking
  if (sessions.length > 0) {
    const nowMs = Date.now();
    sheets.push({
      name: 'Time Tracking',
      headers: ['Date', 'Step', 'Start Time', 'End Time', 'Active (min)', 'Paused (min)', 'Session Status', 'Manually Adjusted', 'Adjustment Reason'],
      rows: sessions.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || ''))).map((s) => {
        const durs = computeSessionDurationsMs(s, nowMs);
        return [
          s.date ? formatDate(s.date, dateFmt) : (s.startedAt ? formatDate(s.startedAt, dateFmt) : ''),
          stepMap.get(s.workflowStepId)?.title || s.stepTitle || '',
          s.startedAt ? formatTime(s.startedAt, timeFmt, true) : '',
          s.completedAt ? formatTime(s.completedAt, timeFmt, true) : '',
          roundMinutes(durs.activeMs), roundMinutes(durs.pausedMs),
          s.status || '', s.isManuallyAdjusted ? 'Yes' : 'No', s.adjustmentReason || ''
        ];
      })
    });
  }

  // Sheet 4: Activity History
  if (single.activities.length > 0) {
    sheets.push({
      name: 'Activity History',
      headers: ['Date', 'Time', 'Category', 'Event Type', 'Title', 'Description'],
      rows: single.activities.map((a) => [
        a.date ? formatDate(a.date, dateFmt) : '', formatTime(a.timestamp, timeFmt, true),
        a.category || '', a.eventType || '', a.title || '', a.description || ''
      ])
    });
  }

  // Sheet 5: Approval & Deadline History
  const approvalEvents = single.activities.filter((a) => a.category === 'approval');
  if (approvalEvents.length > 0 || single.deadlineHistory.length > 0) {
    const rows = [
      ...approvalEvents.map((a) => ['Approval', a.date ? formatDate(a.date, dateFmt) : '', formatTime(a.timestamp, timeFmt), a.eventType || '', a.description || '']),
      ...single.deadlineHistory.map((d) => ['Deadline Change', d.changedAt ? formatDate(d.changedAt, dateFmt) : '', d.changedAt ? formatTime(d.changedAt, timeFmt) : '', `${d.previousDeadlineDate || 'None'} → ${d.newDeadlineDate || 'None'}`, d.reason || ''])
    ];
    sheets.push({
      name: 'Approval & Deadline History',
      headers: ['Record Type', 'Date', 'Time', 'Summary', 'Reason / Details'],
      rows
    });
  }

  const filename = buildExportFilename(`JOB_${j.jobId}`, 'xlsx');
  const res = downloadXlsx(filename, sheets, { title: `PREPRESS DESK — ${j.jobId}` });
  return { filename, sheetCount: sheets.length, ...res };
}

export async function exportSingleJobPdf(jobId, { orientation = null } = {}) {
  const single = await buildSingleJobReport(jobId);
  if (!single) throw new Error('Job record not found for PDF export.');
  const prefs = await getBackupExportSettings();
  const { dateFmt, timeFmt } = getFmtPrefs();
  const j = single.job;
  const sessions = await db.getAllByIndex(STORES.TIME_SESSIONS, 'jobId', j.id);
  const stepMap = new Map(single.steps.map((s) => [s.id, s]));
  const doneSteps = single.steps.filter((s) => s.status === 'Completed').length;
  const pct = single.workflows[0]?.progress?.percent ?? 0;

  const sections = [
    {
      type: 'text',
      heading: 'Job Overview',
      items: [
        { label: 'Job ID / Type', value: `${j.jobId}  ·  ${j.jobType}` },
        { label: 'Job Title', value: j.title },
        { label: 'Assigned By / Source', value: `${j.assignedBy || '—'}  ·  ${j.source || '—'}` },
        { label: 'Designer', value: single.designerName || '—' },
        { label: 'Received', value: `${formatDate(j.receivedDate, dateFmt)} ${j.receivedTime || ''}`.trim() },
        { label: 'Deadline', value: j.deadlineDate ? `${formatDate(j.deadlineDate, dateFmt)} ${j.deadlineTime || ''} (${single.deadlineState.label})` : 'No Deadline' },
        { label: 'Completion Details', value: single.completionInfo.latestCompletedAt ? `${formatDate(single.completionInfo.latestCompletedAt, dateFmt)} ${formatTime(single.completionInfo.latestCompletedAt, timeFmt)} (${formatDurationShort(single.completionInfo.durationMs || 0)})` : 'Not completed' },
        { label: 'Description', value: j.description || '—' },
        { label: 'Instructions', value: j.instructions || '—' },
        { label: 'Remarks', value: j.remarks || '—' }
      ]
    }
  ];

  if (single.steps.length > 0) {
    sections.push({
      type: 'table',
      heading: `Workflow Step Details (${doneSteps}/${single.steps.length} done)`,
      columns: [
        { label: '#', flex: 0.4, align: 'right' },
        { label: 'Step Title', flex: 2.8 },
        { label: 'Status', flex: 1.0 },
        { label: 'Tracked Time', flex: 1.0, align: 'right' },
        { label: 'Remarks', flex: 1.8 }
      ],
      rows: single.steps.map((s) => [
        String(s.stepNumber || s.order || ''),
        s.title || s.name || '',
        s.status || '',
        s.trackedSeconds > 0 ? formatDurationHoursMinutes(s.trackedSeconds) : (s.status === 'Completed' ? 'Manual' : '—'),
        s.remarks || ''
      ])
    });
  }

  if (sessions.length > 0) {
    const nowMs = Date.now();
    sections.push({
      type: 'table',
      heading: `Time Tracking Summary (${sessions.length} session(s))`,
      columns: [
        { label: 'Date', flex: 1.0 },
        { label: 'Step', flex: 2.2 },
        { label: 'Start', flex: 0.9 },
        { label: 'End', flex: 0.9 },
        { label: 'Active', flex: 0.8, align: 'right' },
        { label: 'Paused', flex: 0.8, align: 'right' },
        { label: 'Status', flex: 0.9 }
      ],
      rows: sessions.map((s) => {
        const durs = computeSessionDurationsMs(s, nowMs);
        return [
          s.date ? formatDate(s.date, dateFmt) : '',
          stepMap.get(s.workflowStepId)?.title || s.stepTitle || '',
          s.startedAt ? formatTime(s.startedAt, timeFmt) : '',
          s.completedAt ? formatTime(s.completedAt, timeFmt) : '—',
          formatDurationHoursMinutes(durs.activeMs / 1000),
          formatDurationHoursMinutes(durs.pausedMs / 1000),
          s.isManuallyAdjusted ? `${s.status} (Adj)` : (s.status || '')
        ];
      })
    });
  }

  const approvals = single.activities.filter((a) => a.category === 'approval');
  if (approvals.length > 0 || single.deadlineHistory.length > 0) {
    sections.push({
      type: 'table',
      heading: 'Approval & Deadline History',
      columns: [
        { label: 'Type', flex: 1.0 },
        { label: 'Date', flex: 1.1 },
        { label: 'Change / Decision', flex: 1.8 },
        { label: 'Reason / Details', flex: 2.1 }
      ],
      rows: [
        ...approvals.map((a) => ['Approval', formatDate(a.date, dateFmt), a.eventType || '', a.description || '']),
        ...single.deadlineHistory.map((d) => ['Deadline', formatDate(d.changedAt, dateFmt), `${d.previousDeadlineDate || 'None'} → ${d.newDeadlineDate || 'None'}`, d.reason || ''])
      ]
    });
  }

  sections.push({
    type: 'table',
    heading: `Activity Timeline (${single.activities.length})`,
    columns: [
      { label: 'Date & Time', flex: 1.3 },
      { label: 'Event', flex: 1.4 },
      { label: 'Description', flex: 3.3 }
    ],
    rows: single.activities.slice(0, 60).map((a) => [
      `${formatDate(a.date, dateFmt)} ${formatTime(a.timestamp, timeFmt)}`,
      a.eventType || a.title || '',
      a.description || ''
    ])
  });

  const filename = buildExportFilename(`JOB_${j.jobId}`, 'pdf');
  const res = await downloadPdfReport(filename, {
    title: `${j.jobId} — ${j.title}`,
    orientation: orientation || prefs.defaultReportOrientation || 'portrait',
    dateRange: `${formatDate(j.receivedDate, dateFmt)} → ${single.completionInfo.latestCompletedAt ? formatDate(single.completionInfo.latestCompletedAt, dateFmt) : 'Ongoing'}`,
    generatedAt: `${formatDate(new Date(), dateFmt)} ${formatTime(new Date(), timeFmt)}`,
    kpis: [
      { label: 'Status', value: j.status || '—', accent: j.status === 'Completed' ? '#16a34a' : '#2563eb' },
      { label: 'Priority', value: j.priority || '—', accent: j.priority === 'Critical' ? '#dc2626' : '#d97706' },
      { label: 'Workflow Progress', value: `${pct}%`, accent: '#2563eb' },
      { label: 'Tracked Time', value: formatDurationHoursMinutes(single.totalTrackedSeconds), accent: '#0284c7' }
    ],
    sections
  });

  return { filename, ...res };
}

/* ==========================================================================
   4. CONTEXT-AWARE REPORT EXCEL & PDF EXPORTS (MATCHES ACTIVE FILTERS!)
   ========================================================================== */

const REPORT_TITLES = {
  overview: { base: 'PRODUCTION_REPORT', title: 'Job Production & Overview Report', wide: false },
  production: { base: 'PRODUCTION_REPORT', title: 'Job Production Report', wide: false },
  completion: { base: 'COMPLETION_REPORT', title: 'Job Completion Performance Report', wide: true },
  workflows: { base: 'WORKFLOW_REPORT', title: 'Workflow Performance Report', wide: true },
  time: { base: 'TIME_TRACKING', title: 'Time Tracking Report', wide: true },
  'daily-activity': { base: 'DAILY_ACTIVITY', title: 'Daily Activity Report', wide: true },
  deadlines: { base: 'DEADLINE_REPORT', title: 'Deadline Performance Report', wide: true },
  workload: { base: 'WORKLOAD_REPORT', title: 'Workload Analysis Report', wide: false },
  trends: { base: 'PRODUCTION_TRENDS', title: 'Production Trends Report', wide: true }
};

export async function exportReportExcel(tabKey, repState = {}, bundle = null, dailyData = null) {
  if (tabKey === 'job-report') {
    if (!repState.selectedJobId) throw new Error('Select a job first to export its report.');
    return exportSingleJobExcel(repState.selectedJobId);
  }

  const activeBundle = bundle || await computeAnalyticsBundle(repState);
  const meta = REPORT_TITLES[tabKey] || REPORT_TITLES.overview;
  const { dateFmt, timeFmt } = getFmtPrefs();
  const rangeStr = `${formatDate(activeBundle.meta.startDate, dateFmt)} – ${formatDate(activeBundle.meta.endDate, dateFmt)}`;
  const filtersText = buildFiltersText(repState, activeBundle);
  const ov = activeBundle.overview;
  const sheets = [];

  if (tabKey === 'overview' || tabKey === 'production') {
    assertHasRecords(ov.totalReceived + ov.totalCompleted + activeBundle.production.jobTypeBreakdown.length, 'production records');
    sheets.push({
      name: 'Summary',
      title: `PREPRESS DESK — ${meta.title}`,
      subtitle: `Range: ${rangeStr} | Filters: ${filtersText}`,
      headers: ['Metric', 'Value'],
      rows: [
        ['Total Jobs Received', ov.totalReceived],
        ['Total Jobs Completed', ov.totalCompleted],
        ['In Progress', ov.inProgress],
        ['Pending', ov.pending],
        ['On Hold', ov.onHold],
        ['Awaiting Approval', ov.awaitingApproval],
        ['Cancelled', ov.cancelled],
        ['Overdue', ov.overdue],
        ['Completion Rate (%)', ov.completionRate !== null ? ov.completionRate : ''],
        ['On-Time Rate (%)', ov.onTimeRate !== null ? ov.onTimeRate : ''],
        ['Total Active Hours', formatDurationHoursMinutes(ov.totalActiveSeconds)]
      ]
    });
    if (activeBundle.production.jobTypeBreakdown.length > 0) {
      sheets.push({
        name: 'By Job Type',
        headers: ['Job Type', 'Total Received', 'Completed', 'Pending / Active', 'Cancelled', 'Avg. Completion (min)'],
        rows: activeBundle.production.jobTypeBreakdown.map((r) => [
          r.jobType, r.total, r.completed, r.pending, r.cancelled, roundMinutes(r.avgCompletionMs)
        ])
      });
    }
    if (activeBundle.production.priorityBreakdown.length > 0) {
      sheets.push({
        name: 'By Priority',
        headers: ['Priority', 'Count'],
        rows: activeBundle.production.priorityBreakdown.map((p) => [p.label, p.value])
      });
    }
    if (activeBundle.production.sourceBreakdown.length > 0) {
      sheets.push({
        name: 'By Source',
        headers: ['Source', 'Count'],
        rows: activeBundle.production.sourceBreakdown.map((s) => [s.label, s.value])
      });
    }
  } else if (tabKey === 'completion') {
    assertHasRecords(activeBundle.completion.rows.length, 'completed jobs');
    sheets.push({
      name: 'Completion Report',
      title: `PREPRESS DESK — ${meta.title}`,
      subtitle: `Range: ${rangeStr} | Filters: ${filtersText}`,
      headers: ['Job ID', 'Job Title', 'Job Type', 'Received Date', 'Deadline Date', 'Completed Date', 'Duration (min)', 'Deadline Result', 'Final Status'],
      rows: activeBundle.completion.rows.map((r) => [
        r.jobId, r.title, r.jobType, formatDate(r.receivedDate, dateFmt),
        r.deadlineDate ? formatDate(r.deadlineDate, dateFmt) : '',
        r.latestCompletedAt ? formatDate(r.latestCompletedAt, dateFmt) : '',
        roundMinutes(r.durationMs), r.deadlineResult, r.finalStatus
      ])
    });
  } else if (tabKey === 'workflows') {
    assertHasRecords(activeBundle.workflows.total, 'workflow instances');
    sheets.push({
      name: 'Workflow Summary',
      title: `PREPRESS DESK — ${meta.title}`,
      subtitle: `Range: ${rangeStr} | Filters: ${filtersText}`,
      headers: ['Workflow Template', 'Instances', 'Completed', 'Active', 'Avg. Completion %', 'Avg. Elapsed (min)', 'Tracked Active Time', 'Tracked Active (min)'],
      rows: activeBundle.workflows.templateBreakdown.map((r) => [
        r.templateName, r.total, r.completed, r.active,
        r.avgPercent !== null ? Math.round(r.avgPercent * 10) / 10 : '',
        roundMinutes(r.avgElapsedMs),
        formatDurationHoursMinutes(r.trackedSeconds),
        Math.round((r.trackedSeconds / 60) * 100) / 100
      ])
    });
    if (activeBundle.workflows.stepAnalysisRows?.length > 0) {
      sheets.push({
        name: 'Step Analysis',
        headers: ['Step Title', 'Total Tracked (min)', 'Avg. Tracked (min)', 'Blocked Count', 'Paused Count'],
        rows: activeBundle.workflows.stepAnalysisRows.map((s) => [
          s.title, Math.round(((s.totalTrackedSec || 0) / 60) * 100) / 100,
          s.avgSeconds ? Math.round((s.avgSeconds / 60) * 100) / 100 : '',
          Number(s.blockedCount || 0), Number(s.pausedCount || 0)
        ])
      });
    }
  } else if (tabKey === 'time') {
    assertHasRecords(activeBundle.timeTracking.sessions.length, 'time sessions');
    sheets.push({
      name: 'Time Sessions',
      title: `PREPRESS DESK — ${meta.title}`,
      subtitle: `Range: ${rangeStr} | Filters: ${filtersText} | Active Total: ${formatDurationHoursMinutes(activeBundle.timeTracking.totalSeconds)}`,
      headers: ['Date', 'Job ID', 'Job Title', 'Workflow / Job Type', 'Workflow Step', 'Start Time', 'End Time', 'Active Duration (min)', 'Paused Duration (min)', 'Active (HH:MM)', 'Session Status', 'Adjusted'],
      rows: activeBundle.timeTracking.sessions.map((s) => [
        formatDate(s.date, dateFmt), s.jobCode || '', s.jobTitle || '', s.jobType || '',
        s.stepTitle || '', s.startedAt ? formatTime(s.startedAt, timeFmt, true) : '',
        s.completedAt ? formatTime(s.completedAt, timeFmt, true) : '',
        roundMinutes(s.totalActiveMs), roundMinutes(s.totalPausedMs),
        formatDurationHoursMinutes((s.totalActiveMs || 0) / 1000),
        s.status || '', s.isManuallyAdjusted ? 'Yes' : 'No'
      ])
    });
    if (activeBundle.timeTracking.byType.length > 0) {
      sheets.push({
        name: 'By Workflow Type',
        headers: ['Workflow / Job Type', 'Active Minutes', 'Active (HH:MM)'],
        rows: activeBundle.timeTracking.byType.map((t) => [t.label, Math.round((t.value / 60) * 100) / 100, formatDurationHoursMinutes(t.value)])
      });
    }
  } else if (tabKey === 'daily-activity') {
    const da = dailyData || await getDailyActivityData(repState.dailyDate || toLocalDateKey());
    assertHasRecords(da.dailyJobRows.length + da.timeline.length, 'daily activity records');
    sheets.push({
      name: 'Daily Summary',
      title: `PREPRESS DESK — Daily Activity (${formatDate(repState.dailyDate || toLocalDateKey(), dateFmt)})`,
      headers: ['Job ID', 'Job Title', 'Job Type', 'Steps Completed Today', 'Working Time (min)', 'Working Time', 'Current Status'],
      rows: da.dailyJobRows.map((r) => [
        r.jobId, r.title, r.jobType, Number(r.stepsCompletedToday || 0),
        Math.round(((r.workingSecondsToday || 0) / 60) * 100) / 100,
        formatDurationHoursMinutes(r.workingSecondsToday || 0), r.currentStatus
      ])
    });
    if (da.timeline.length > 0) {
      sheets.push({
        name: 'Timeline',
        headers: ['Time', 'Job ID', 'Event Type', 'Title', 'Description'],
        rows: da.timeline.map((a) => [formatTime(a.timestamp, timeFmt, true), a.jobCode || '', a.eventType || '', a.title || '', a.description || ''])
      });
    }
  } else if (tabKey === 'deadlines') {
    assertHasRecords(activeBundle.deadlines.rows.length, 'deadline records');
    sheets.push({
      name: 'Deadline Performance',
      title: `PREPRESS DESK — ${meta.title}`,
      subtitle: `Range: ${rangeStr} | Filters: ${filtersText} | On-Time Rate: ${activeBundle.deadlines.onTimeRate ?? '—'}%`,
      headers: ['Job ID', 'Job Title', 'Priority', 'Deadline Date', 'Deadline Time', 'Completion Date', 'Days Early', 'Days Late', 'Deadline Result'],
      rows: activeBundle.deadlines.rows.map((r) => {
        const dl = formatDeadlineDelta(r.deltaDays, r.state);
        return [
          r.jobId, r.title, r.priority, formatDate(r.deadlineDate, dateFmt), r.deadlineTime || '',
          r.completedAt ? formatDate(r.completedAt, dateFmt) : '',
          dl.early, dl.late, r.result
        ];
      })
    });
  } else if (tabKey === 'workload') {
    const wl = activeBundle.workload;
    sheets.push({
      name: 'Workload Report',
      title: `PREPRESS DESK — ${meta.title}`,
      subtitle: `Range: ${rangeStr} | Filters: ${filtersText}`,
      headers: ['Category', 'Job Count'],
      rows: [
        ['Scheduled Today', wl.today],
        ['Scheduled Tomorrow', wl.tomorrow],
        ['Scheduled Next 7 Days', wl.next7],
        ['Scheduled Next 30 Days', wl.next30],
        ['Scheduled in Custom Range', wl.customRangeScheduled],
        ['Pending (Assigned / On Hold)', wl.pending],
        ['Active (In Progress)', wl.inProgress],
        ['Urgent Priority', wl.urgent],
        ['Critical Priority', wl.critical],
        ['Overdue Workload', wl.overdue],
        ['Awaiting Approval', wl.awaitingApproval]
      ]
    });
  } else if (tabKey === 'trends') {
    const tr = activeBundle.trends;
    assertHasRecords(tr.labels.length, 'trend buckets');
    sheets.push({
      name: 'Production Trends',
      title: `PREPRESS DESK — ${meta.title}`,
      subtitle: `Range: ${rangeStr} | Period: ${activeBundle.meta.trendPeriod}`,
      headers: ['Period', 'Received', 'Completed', 'Backlog', 'Active Hours', 'Workflows Completed', 'On Time', 'Late', 'Scheduled', 'Deadlines'],
      rows: tr.labels.map((lbl, i) => [
        lbl, tr.receivedSeries[i] || 0, tr.completedSeries[i] || 0, tr.backlogSeries[i] || 0,
        tr.workingHoursSeries[i] || 0, tr.wfCompletedSeries[i] || 0,
        tr.onTimeSeries[i] || 0, tr.lateSeries[i] || 0,
        tr.workloadScheduledSeries[i] || 0, tr.workloadDeadlineSeries[i] || 0
      ])
    });
  }

  const filename = buildExportFilename(meta.base, 'xlsx');
  const res = downloadXlsx(filename, sheets, { title: `PREPRESS DESK — ${meta.title}` });
  return { filename, sheetCount: sheets.length, ...res };
}

export async function exportReportPdf(tabKey, repState = {}, bundle = null, dailyData = null, { orientation = null } = {}) {
  if (tabKey === 'job-report') {
    if (!repState.selectedJobId) throw new Error('Select a job first to export its PDF report.');
    return exportSingleJobPdf(repState.selectedJobId, { orientation });
  }

  const prefs = await getBackupExportSettings();
  const activeBundle = bundle || await computeAnalyticsBundle(repState);
  const meta = REPORT_TITLES[tabKey] || REPORT_TITLES.overview;
  const { dateFmt, timeFmt } = getFmtPrefs();
  const rangeStr = `${formatDate(activeBundle.meta.startDate, dateFmt)} – ${formatDate(activeBundle.meta.endDate, dateFmt)}`;
  const filtersText = buildFiltersText(repState, activeBundle);
  const ov = activeBundle.overview;
  const chosenOrientation = orientation || (meta.wide ? 'landscape' : prefs.defaultReportOrientation);

  let kpis = [];
  const sections = [];

  if (tabKey === 'overview' || tabKey === 'production') {
    assertHasRecords(ov.totalReceived + ov.totalCompleted, 'production records');
    kpis = [
      { label: 'Total Received', value: String(ov.totalReceived), accent: '#2563eb' },
      { label: 'Completed', value: String(ov.totalCompleted), accent: '#16a34a' },
      { label: 'Overdue', value: String(ov.overdue), accent: '#dc2626' },
      { label: 'Active Hours', value: formatDurationHoursMinutes(ov.totalActiveSeconds), accent: '#0284c7' }
    ];
    sections.push({
      type: 'bars',
      heading: 'Jobs by Type',
      items: activeBundle.production.jobTypeBreakdown.map((r) => ({ label: r.jobType, value: r.total, color: '#2563eb' }))
    });
    sections.push({
      type: 'table',
      heading: 'Job Type Production Summary',
      columns: [
        { label: 'Job Type', flex: 2.2 },
        { label: 'Total', flex: 0.8, align: 'right' },
        { label: 'Completed', flex: 0.9, align: 'right' },
        { label: 'Pending / Active', flex: 1.0, align: 'right' },
        { label: 'Cancelled', flex: 0.8, align: 'right' },
        { label: 'Avg. Time', flex: 1.0, align: 'right' }
      ],
      rows: activeBundle.production.jobTypeBreakdown.map((r) => [
        r.jobType, String(r.total), String(r.completed), String(r.pending), String(r.cancelled),
        r.avgCompletionMs !== null ? formatDurationShort(r.avgCompletionMs) : '—'
      ])
    });
  } else if (tabKey === 'completion') {
    assertHasRecords(activeBundle.completion.rows.length, 'completed jobs');
    kpis = [
      { label: 'Completed', value: String(activeBundle.completion.rows.length), accent: '#16a34a' },
      { label: 'On Time', value: String(activeBundle.completion.completedOnTime), accent: '#2563eb' },
      { label: 'Completed Late', value: String(activeBundle.completion.completedLate), accent: '#d97706' },
      { label: 'No Deadline', value: String(activeBundle.completion.completedNoDeadline), accent: '#64748b' }
    ];
    sections.push({
      type: 'table',
      heading: 'Completed Jobs Detail',
      columns: [
        { label: 'Job ID', flex: 1.1 }, { label: 'Title', flex: 2.1 }, { label: 'Type', flex: 1.2 },
        { label: 'Received', flex: 0.95 }, { label: 'Deadline', flex: 0.95 }, { label: 'Completed', flex: 0.95 },
        { label: 'Duration', flex: 0.8, align: 'right' }, { label: 'Result', flex: 1.15 }
      ],
      rows: activeBundle.completion.rows.map((r) => [
        r.jobId, r.title, r.jobType, formatDate(r.receivedDate, dateFmt),
        r.deadlineDate ? formatDate(r.deadlineDate, dateFmt) : 'None',
        r.latestCompletedAt ? formatDate(r.latestCompletedAt, dateFmt) : '—',
        r.durationMs !== null ? formatDurationShort(r.durationMs) : '—', r.deadlineResult
      ])
    });
  } else if (tabKey === 'workflows') {
    assertHasRecords(activeBundle.workflows.total, 'workflow instances');
    const w = activeBundle.workflows;
    kpis = [
      { label: 'Workflows', value: String(w.total), accent: '#2563eb' },
      { label: 'Completed', value: String(w.completed), accent: '#16a34a' },
      { label: 'Blocked', value: String(w.blocked), accent: '#dc2626' },
      { label: 'Tracked Time', value: formatDurationHoursMinutes(w.totalTrackedSeconds), accent: '#0284c7' }
    ];
    sections.push({
      type: 'table',
      heading: 'Performance by Workflow Template',
      columns: [
        { label: 'Template', flex: 2.3 }, { label: 'Instances', flex: 0.8, align: 'right' },
        { label: 'Done', flex: 0.7, align: 'right' }, { label: 'Active', flex: 0.7, align: 'right' },
        { label: 'Avg %', flex: 0.8, align: 'right' }, { label: 'Avg Elapsed', flex: 1.0, align: 'right' },
        { label: 'Tracked', flex: 1.0, align: 'right' }
      ],
      rows: w.templateBreakdown.map((r) => [
        r.templateName, String(r.total), String(r.completed), String(r.active),
        r.avgPercent !== null ? `${Math.round(r.avgPercent * 10) / 10}%` : '—',
        r.avgElapsedMs !== null ? formatDurationShort(r.avgElapsedMs) : '—',
        formatDurationHoursMinutes(r.trackedSeconds)
      ])
    });
  } else if (tabKey === 'time') {
    const tt = activeBundle.timeTracking;
    assertHasRecords(tt.sessions.length, 'time sessions');
    kpis = [
      { label: 'Active Hours', value: formatDurationHoursMinutes(tt.totalSeconds), accent: '#2563eb' },
      { label: 'Active Minutes', value: `${tt.totalMinutes}m`, accent: '#0284c7' },
      { label: 'Sessions', value: String(tt.sessions.length), accent: '#64748b' },
      { label: 'Avg Daily', value: tt.avgDailySeconds !== null ? formatDurationHoursMinutes(tt.avgDailySeconds) : '—', accent: '#16a34a' }
    ];
    sections.push({
      type: 'bars',
      heading: 'Time by Workflow / Job Type',
      items: tt.byType.map((t) => ({ label: t.label, value: t.value, display: formatDurationHoursMinutes(t.value), color: '#0284c7' }))
    });
    sections.push({
      type: 'table',
      heading: 'Detailed Time Sessions',
      columns: [
        { label: 'Date', flex: 0.9 }, { label: 'Job ID', flex: 1.0 }, { label: 'Title', flex: 1.6 },
        { label: 'Step', flex: 1.5 }, { label: 'Start', flex: 0.75 }, { label: 'End', flex: 0.75 },
        { label: 'Active', flex: 0.75, align: 'right' }, { label: 'Paused', flex: 0.75, align: 'right' }, { label: 'Status', flex: 0.8 }
      ],
      rows: tt.sessions.map((s) => [
        formatDate(s.date, dateFmt), s.jobCode || '', s.jobTitle || '', s.stepTitle || '',
        s.startedAt ? formatTime(s.startedAt, timeFmt) : '',
        s.completedAt ? formatTime(s.completedAt, timeFmt) : '—',
        formatDurationHoursMinutes((s.totalActiveMs || 0) / 1000),
        formatDurationHoursMinutes((s.totalPausedMs || 0) / 1000),
        s.status || ''
      ])
    });
  } else if (tabKey === 'daily-activity') {
    const da = dailyData || await getDailyActivityData(repState.dailyDate || toLocalDateKey());
    assertHasRecords(da.dailyJobRows.length + da.timeline.length, 'daily activity records');
    kpis = [
      { label: 'Jobs Worked On', value: String(da.summary.totalJobsWorkedOn), accent: '#2563eb' },
      { label: 'Completed', value: String(da.summary.jobsCompleted), accent: '#16a34a' },
      { label: 'Working Hours', value: formatDurationHoursMinutes(da.summary.totalWorkingSeconds), accent: '#0284c7' },
      { label: 'Activities', value: String(da.summary.totalActivities), accent: '#64748b' }
    ];
    sections.push({
      type: 'table',
      heading: 'Daily Job Work Summary',
      columns: [
        { label: 'Job ID', flex: 1.1 }, { label: 'Title', flex: 2.3 }, { label: 'Type', flex: 1.2 },
        { label: 'Steps Done', flex: 0.8, align: 'right' }, { label: 'Working Time', flex: 1.0, align: 'right' }, { label: 'Status', flex: 1.0 }
      ],
      rows: da.dailyJobRows.map((r) => [
        r.jobId, r.title, r.jobType, String(r.stepsCompletedToday || 0),
        formatDurationHoursMinutes(r.workingSecondsToday || 0), r.currentStatus
      ])
    });
  } else if (tabKey === 'deadlines') {
    const dl = activeBundle.deadlines;
    assertHasRecords(dl.rows.length, 'deadline records');
    kpis = [
      { label: 'On-Time Rate', value: dl.onTimeRate !== null ? `${dl.onTimeRate}%` : '—', accent: '#16a34a' },
      { label: 'Before / On Time', value: `${dl.beforeDeadline} / ${dl.onDeadline}`, accent: '#2563eb' },
      { label: 'Completed Late', value: String(dl.afterDeadline), accent: '#d97706' },
      { label: 'Overdue Now', value: String(dl.currentlyOverdue), accent: '#dc2626' }
    ];
    sections.push({
      type: 'table',
      heading: 'Detailed Deadline Performance',
      columns: [
        { label: 'Job ID', flex: 1.1 }, { label: 'Title', flex: 2.1 }, { label: 'Priority', flex: 0.8 },
        { label: 'Deadline', flex: 1.0 }, { label: 'Completed', flex: 1.0 }, { label: 'Early/Late', flex: 0.9, align: 'right' }, { label: 'Result', flex: 1.2 }
      ],
      rows: dl.rows.map((r) => [
        r.jobId, r.title, r.priority, formatDate(r.deadlineDate, dateFmt),
        r.completedAt ? formatDate(r.completedAt, dateFmt) : '—',
        r.deltaDays === null ? '—' : (r.state === 'overdue' ? `${r.deltaDays}d late` : r.deltaDays > 0 ? `+${r.deltaDays}d` : `${Math.abs(r.deltaDays)}d early`),
        r.result
      ])
    });
  } else if (tabKey === 'workload' || tabKey === 'trends') {
    const wl = activeBundle.workload;
    kpis = [
      { label: 'Scheduled Today', value: String(wl.today), accent: '#2563eb' },
      { label: 'Next 7 Days', value: String(wl.next7), accent: '#0284c7' },
      { label: 'Overdue', value: String(wl.overdue), accent: '#dc2626' },
      { label: 'Active Jobs', value: String(wl.inProgress), accent: '#d97706' }
    ];
    sections.push({
      type: 'bars',
      heading: 'Workload Breakdown',
      items: [
        { label: 'Scheduled Today', value: wl.today, color: '#2563eb' },
        { label: 'Scheduled Next 7 Days', value: wl.next7, color: '#0284c7' },
        { label: 'Pending (Assigned/Hold)', value: wl.pending, color: '#64748b' },
        { label: 'Active (In Progress)', value: wl.inProgress, color: '#16a34a' },
        { label: 'Urgent Priority', value: wl.urgent, color: '#d97706' },
        { label: 'Critical Priority', value: wl.critical, color: '#dc2626' },
        { label: 'Overdue Workload', value: wl.overdue, color: '#dc2626' }
      ]
    });
  }

  const filename = buildExportFilename(meta.base, 'pdf');
  const res = await downloadPdfReport(filename, {
    title: meta.title,
    orientation: chosenOrientation,
    dateRange: tabKey === 'daily-activity' ? formatDate(repState.dailyDate || toLocalDateKey(), dateFmt) : rangeStr,
    generatedAt: `${formatDate(new Date(), dateFmt)} ${formatTime(new Date(), timeFmt)}`,
    filtersText,
    kpis,
    sections
  });
  return { filename, ...res };
}

function buildFiltersText(repState, bundle) {
  const parts = [];
  if (repState.jobType) parts.push(`Job Type: ${repState.jobType}`);
  if (repState.status) parts.push(`Status: ${repState.status}`);
  if (repState.priority) parts.push(`Priority: ${repState.priority}`);
  if (repState.source) parts.push(`Source: ${repState.source}`);
  if (repState.workflowTemplateId) {
    const tName = bundle?.meta?.templates?.find((t) => t.id === repState.workflowTemplateId)?.name || repState.workflowTemplateId;
    parts.push(`Template: ${tName}`);
  }
  if (repState.workflowStatus) parts.push(`WF Status: ${repState.workflowStatus}`);
  if (repState.deadlineResult) parts.push(`Deadline: ${repState.deadlineResult}`);
  if (repState.designerId) parts.push(`Designer: ${bundle?.meta?.designerMap?.get(repState.designerId) || repState.designerId}`);
  if (repState.includeArchived === false) parts.push('Archived excluded');
  return parts.length > 0 ? parts.join(' · ') : 'None';
}
