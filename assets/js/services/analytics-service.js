/**
 * PREPRESS DESK — analytics-service.js
 * Centralized Phase 6 Reports & Analytics Calculation Engine.
 * - Single cached DB snapshot invalidated automatically on data events (no stale stats).
 * - Reuses timer-service.js & utilities.js math (zero duplicate calculation systems).
 * - Mathematically safe against NaN, Infinity, undefined, empty DB, midnight sessions,
 *   reopened jobs, cancelled jobs, archived jobs & linked workflow stages.
 */

import { db, STORES } from '../core/database.js';
import { events, APP_EVENTS } from '../core/events.js';
import {
  toLocalDateKey,
  shiftLocalDateKey,
  getEffectiveDeadlineMs,
  getDeadlineState,
  getDaysRemainingInfo
} from '../core/utilities.js';
import { computeSessionDurationsMs, allocateSessionMsToDate } from './timer-service.js';

/* ==========================================================================
   Snapshot Cache (Auto-Invalidated on Any Relevant DB Event)
   ========================================================================== */

let cachedSnapshot = null;

export function invalidateAnalyticsCache() {
  cachedSnapshot = null;
}

for (const ev of [
  APP_EVENTS.JOBS_CHANGED,
  APP_EVENTS.WORKFLOW_CHANGED,
  APP_EVENTS.TIMER_CHANGED,
  APP_EVENTS.ACTIVITY_LOGGED,
  APP_EVENTS.NOTIFICATIONS_CHANGED,
  APP_EVENTS.SETTINGS_UPDATED
]) {
  events.on(ev, invalidateAnalyticsCache);
}

async function loadSnapshot() {
  if (cachedSnapshot) return cachedSnapshot;
  const [jobs, templates, instances, steps, sessions, activities, deadlineHistory, designers] = await Promise.all([
    db.getAll(STORES.JOBS),
    db.getAll(STORES.WORKFLOW_TEMPLATES),
    db.getAll(STORES.WORKFLOW_INSTANCES),
    db.getAll(STORES.WORKFLOW_STEPS),
    db.getAll(STORES.TIME_SESSIONS),
    db.getAll(STORES.ACTIVITY_LOGS),
    db.getAll(STORES.DEADLINE_HISTORY),
    db.getAll(STORES.DESIGNERS)
  ]);

  cachedSnapshot = {
    jobs,
    templates,
    instances,
    steps,
    sessions,
    activities,
    deadlineHistory,
    designers,
    loadedAt: Date.now()
  };
  return cachedSnapshot;
}

/* ==========================================================================
   Math & Date-Range Helpers
   ========================================================================== */

export const DATE_RANGE_PRESETS = Object.freeze([
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 Days' },
  { key: '30d', label: 'Last 30 Days' },
  { key: 'this-week', label: 'This Week' },
  { key: 'last-week', label: 'Last Week' },
  { key: 'this-month', label: 'This Month' },
  { key: 'last-month', label: 'Last Month' },
  { key: 'this-year', label: 'This Year' },
  { key: 'last-year', label: 'Last Year' },
  { key: 'all-time', label: 'All Time' },
  { key: 'custom', label: 'Custom Range' }
]);

export function safePercent(num, den) {
  if (!den || den <= 0 || !Number.isFinite(num) || !Number.isFinite(den)) return null;
  return Math.round((num / den) * 1000) / 10;
}

export function safeAverage(values = []) {
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (clean.length === 0) return null;
  return clean.reduce((a, b) => a + b, 0) / clean.length;
}

function getMondayStart(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const diff = dt.getDay() === 0 ? -6 : 1 - dt.getDay();
  dt.setDate(dt.getDate() + diff);
  return toLocalDateKey(dt);
}

/**
 * Resolve any of the 12 preset keys into local [startDate, endDate] YYYY-MM-DD strings.
 */
export function resolveDateRange(presetKey, customStart = '', customEnd = '', snapshot = null) {
  const today = toLocalDateKey();
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();

  switch (presetKey) {
    case 'today': return { startDate: today, endDate: today, label: 'Today' };
    case 'yesterday': {
      const yest = shiftLocalDateKey(today, -1);
      return { startDate: yest, endDate: yest, label: 'Yesterday' };
    }
    case '7d': return { startDate: shiftLocalDateKey(today, -6), endDate: today, label: 'Last 7 Days' };
    case '30d': return { startDate: shiftLocalDateKey(today, -29), endDate: today, label: 'Last 30 Days' };
    case 'this-week': {
      const start = getMondayStart(today);
      return { startDate: start, endDate: shiftLocalDateKey(start, 6), label: 'This Week' };
    }
    case 'last-week': {
      const start = shiftLocalDateKey(getMondayStart(today), -7);
      return { startDate: start, endDate: shiftLocalDateKey(start, 6), label: 'Last Week' };
    }
    case 'month':
    case 'this-month': return { startDate: toLocalDateKey(new Date(y, m, 1)), endDate: toLocalDateKey(new Date(y, m + 1, 0)), label: 'This Month' };
    case 'last-month': return { startDate: toLocalDateKey(new Date(y, m - 1, 1)), endDate: toLocalDateKey(new Date(y, m, 0)), label: 'Last Month' };
    case 'this-year': return { startDate: `${y}-01-01`, endDate: `${y}-12-31`, label: 'This Year' };
    case 'last-year': return { startDate: `${y - 1}-01-01`, endDate: `${y - 1}-12-31`, label: 'Last Year' };
    case 'all-time': {
      const dates = [];
      if (snapshot) {
        snapshot.jobs.forEach((j) => { if (j.receivedDate) dates.push(j.receivedDate); });
        snapshot.sessions.forEach((s) => { if (s.date) dates.push(s.date); });
        snapshot.activities.forEach((a) => { if (a.date) dates.push(a.date); });
      }
      dates.sort();
      return { startDate: dates[0] || today, endDate: dates[dates.length - 1] > today ? dates[dates.length - 1] : today, label: 'All Time' };
    }
    case 'custom': {
      const s = customStart && /^\d{4}-\d{2}-\d{2}$/.test(customStart) ? customStart : shiftLocalDateKey(today, -29);
      const e = customEnd && /^\d{4}-\d{2}-\d{2}$/.test(customEnd) ? customEnd : today;
      return s <= e ? { startDate: s, endDate: e, label: 'Custom Range' } : { startDate: e, endDate: s, label: 'Custom Range' };
    }
    default: return { startDate: shiftLocalDateKey(today, -29), endDate: today, label: 'Last 30 Days' };
  }
}

function getBucketKey(dateKey, period = 'daily') {
  if (!dateKey) return '';
  if (period === 'monthly') return dateKey.slice(0, 7);
  if (period === 'weekly') return getMondayStart(dateKey);
  return dateKey;
}

function enumerateBuckets(startDate, endDate, period = 'daily') {
  const keys = [];
  const seen = new Set();
  let cursor = startDate;
  let guard = 0;
  const maxSteps = period === 'daily' ? 92 : 400;

  // If daily range exceeds 92 days, step cleanly from endDate - 91 to avoid giant SVGs
  if (period === 'daily' && shiftLocalDateKey(endDate, -91) > startDate) {
    cursor = shiftLocalDateKey(endDate, -91);
  }

  while (cursor <= endDate && guard < maxSteps) {
    const bk = getBucketKey(cursor, period);
    if (!seen.has(bk)) {
      seen.add(bk);
      keys.push(bk);
    }
    cursor = shiftLocalDateKey(cursor, period === 'monthly' ? 25 : period === 'weekly' ? 7 : 1);
    guard += 1;
  }
  const lastKey = getBucketKey(endDate, period);
  if (!seen.has(lastKey)) keys.push(lastKey);
  return keys;
}

function formatBucketLabel(key, period) {
  if (period === 'monthly') {
    const [yy, mm] = key.split('-');
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${names[Number(mm) - 1] || mm} '${yy.slice(2)}`;
  }
  return key.slice(5); // MM-DD
}

/* ==========================================================================
   Job Completion Timestamps (Never uses updatedAt!)
   ========================================================================== */

export function getJobCompletionInfo(job) {
  const historyDone = (job.statusHistory || []).filter((h) => h.toStatus === 'Completed' && h.changedAt);
  historyDone.sort((a, b) => String(a.changedAt).localeCompare(String(b.changedAt)));

  const firstCompletedAt = historyDone[0]?.changedAt || (job.status === 'Completed' ? (job.lastCompletedAt || job.completedAt || job.actualCompletedAt) : null);
  const latestCompletedAt = job.status === 'Completed'
    ? (job.actualCompletedAt || job.completedAt || job.lastCompletedAt || historyDone[historyDone.length - 1]?.changedAt || null)
    : null;

  const receivedMs = job.receivedAt
    ? new Date(job.receivedAt).getTime()
    : (job.createdAt ? new Date(job.createdAt).getTime() : NaN);
  const latestDoneMs = latestCompletedAt ? new Date(latestCompletedAt).getTime() : NaN;
  const durationMs = (!Number.isNaN(receivedMs) && !Number.isNaN(latestDoneMs) && latestDoneMs >= receivedMs)
    ? latestDoneMs - receivedMs
    : null;

  return {
    firstCompletedAt,
    latestCompletedAt,
    durationMs,
    wasReopened: Number(job.reopenCount || 0) > 0 || historyDone.length > 1
  };
}

function allocateSessionMsInRange(session, startDate, endDate, nowMs) {
  if (!session || session.status === 'Cancelled') return 0;
  const segs = Array.isArray(session.sessionSegments) ? session.sessionSegments : (Array.isArray(session.segments) ? session.segments : []);
  if (segs.length === 0) {
    return (session.date >= startDate && session.date <= endDate)
      ? Math.max(0, Number(session.activeDurationSeconds || 0) * 1000)
      : 0;
  }

  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const rangeStartMs = new Date(sy, sm - 1, sd, 0, 0, 0, 0).getTime();
  const rangeEndMs = new Date(ey, em - 1, ed + 1, 0, 0, 0, 0).getTime();

  let total = 0;
  for (const seg of segs) {
    const a = new Date(seg.start).getTime();
    const b = seg.end ? new Date(seg.end).getTime() : (session.status === 'Running' ? nowMs : NaN);
    if (Number.isNaN(a) || Number.isNaN(b) || b <= a) continue;
    const lo = Math.max(a, rangeStartMs);
    const hi = Math.min(b, rangeEndMs);
    if (hi > lo) total += hi - lo;
  }
  return Math.max(0, total);
}

/* ==========================================================================
   Main Full Reports Bundle Builder
   ========================================================================== */

/**
 * Compute all Phase 6 Analytics & Reports sections from one cached DB snapshot.
 * @param {object} filters
 */
export async function computeAnalyticsBundle(filters = {}) {
  const snap = await loadSnapshot();
  const nowMs = Date.now();
  const { startDate, endDate, label: rangeLabel } = resolveDateRange(
    filters.rangePreset || '30d',
    filters.customStart,
    filters.customEnd,
    snap
  );
  const trendPeriod = filters.chartPeriod || 'daily';

  // Index primary workflow per job for filtering
  const primaryWfByJob = new Map();
  const workflowsByJob = new Map();
  for (const wf of snap.instances) {
    if (!workflowsByJob.has(wf.jobId)) workflowsByJob.set(wf.jobId, []);
    workflowsByJob.get(wf.jobId).push(wf);
    if (wf.isPrimary) primaryWfByJob.set(wf.jobId, wf);
  }

  const jobMap = new Map(snap.jobs.map((j) => [j.id, j]));
  const templateMap = new Map(snap.templates.map((t) => [t.id, t]));
  const designerMap = new Map(snap.designers.map((d) => [d.id, d.name]));

  // Shared non-date attribute filter predicate
  const matchesAttr = (job) => {
    if (!job) return false;
    if (filters.includeArchived === false && job.isArchived) return false;
    if (filters.jobType && job.jobType !== filters.jobType) return false;
    if (filters.status && job.status !== filters.status) return false;
    if (filters.priority && job.priority !== filters.priority) return false;
    if (filters.source && job.source !== filters.source) return false;
    if (filters.designerId && job.assignedDesignerId !== filters.designerId && job.designerId !== filters.designerId) return false;
    if (filters.deadlineResult) {
      const dl = getDeadlineState(job, nowMs);
      if (dl.state !== filters.deadlineResult) return false;
    }
    if (filters.workflowTemplateId) {
      const jWfs = workflowsByJob.get(job.id) || [];
      if (!jWfs.some((w) => w.templateId === filters.workflowTemplateId)) return false;
    }
    if (filters.workflowStatus) {
      const jWfs = workflowsByJob.get(job.id) || [];
      if (!jWfs.some((w) => w.status === filters.workflowStatus)) return false;
    }
    return true;
  };

  // Jobs received inside [startDate, endDate] matching filters (includes archived for historical reporting)
  const attrMatchedJobs = snap.jobs.filter(matchesAttr);
  const matchedJobIds = new Set(attrMatchedJobs.map((j) => j.id));
  const receivedInRange = attrMatchedJobs.filter((j) => {
    const rd = j.receivedDate || (j.createdAt ? toLocalDateKey(j.createdAt) : '');
    return rd >= startDate && rd <= endDate;
  });

  // Jobs completed inside [startDate, endDate] matching filters (strictly actual completion date!)
  const completedInRange = attrMatchedJobs.filter((j) => {
    if (j.status !== 'Completed') return false;
    const { latestCompletedAt } = getJobCompletionInfo(j);
    if (!latestCompletedAt) return false;
    const dk = toLocalDateKey(latestCompletedAt);
    return dk >= startDate && dk <= endDate;
  });

  /* ---------- 1. Overview KPIs & Secondary Stats ---------- */
  const nonCancelledReceived = receivedInRange.filter((j) => j.status !== 'Cancelled');
  const cancelledCount = receivedInRange.filter((j) => j.status === 'Cancelled').length;
  const activeReceivedCount = receivedInRange.filter((j) => j.status === 'In Progress').length;
  const pendingReceivedCount = receivedInRange.filter((j) => j.status === 'Assigned' || j.status === 'On Hold').length;
  const onHoldReceivedCount = receivedInRange.filter((j) => j.status === 'On Hold').length;
  const awaitingApprovalCount = receivedInRange.filter((j) => j.status === 'Awaiting Approval').length;
  const overdueCurrentCount = attrMatchedJobs.filter((j) => getDeadlineState(j, nowMs).isOverdue).length;

  const completionDurationsMs = completedInRange.map((j) => getJobCompletionInfo(j).durationMs).filter((d) => d !== null);
  const avgCompletionMs = safeAverage(completionDurationsMs);

  // Active working time across matching jobs in [startDate, endDate] (midnight-split, pause excluded)
  let totalActiveRangeMs = 0;
  const activeDaysSet = new Set();
  const filteredSessions = [];
  for (const s of snap.sessions) {
    if (!matchedJobIds.has(s.jobId)) continue;
    const rangeMs = allocateSessionMsInRange(s, startDate, endDate, nowMs);
    if (rangeMs > 0 || (s.date >= startDate && s.date <= endDate)) {
      const { activeMs, pausedMs } = computeSessionDurationsMs(s, nowMs);
      filteredSessions.push({
        ...s,
        rangeActiveMs: rangeMs,
        totalActiveMs: activeMs,
        totalPausedMs: pausedMs,
        job: jobMap.get(s.jobId)
      });
      if (rangeMs > 0) {
        totalActiveRangeMs += rangeMs;
        // Mark local days directly from each active segment (avoids O(sessions × 366) scans)
        const segs = Array.isArray(s.sessionSegments) ? s.sessionSegments : (Array.isArray(s.segments) ? s.segments : []);
        if (segs.length === 0) {
          if (s.date && s.date >= startDate && s.date <= endDate) activeDaysSet.add(s.date);
        } else {
          for (const seg of segs) {
            const aMs = new Date(seg.start).getTime();
            const bMs = seg.end ? new Date(seg.end).getTime() : (s.status === 'Running' ? nowMs : NaN);
            if (Number.isNaN(aMs) || Number.isNaN(bMs) || bMs <= aMs) continue;
            const segStartKey = toLocalDateKey(aMs);
            const segEndKey = toLocalDateKey(bMs);
            let cur = segStartKey < startDate ? startDate : segStartKey;
            const endBound = segEndKey > endDate ? endDate : segEndKey;
            let guard = 0;
            while (cur <= endBound && guard < 366) {
              activeDaysSet.add(cur);
              cur = shiftLocalDateKey(cur, 1);
              guard += 1;
            }
          }
        }
      }
    }
  }

  const completedOnTimeArr = [];
  const completedLateArr = [];
  const completedNoDeadlineArr = [];
  let completedBeforeDeadline = 0;
  let completedOnDeadlineDay = 0;

  for (const job of completedInRange) {
    const dl = getDeadlineState(job, nowMs);
    if (dl.state === 'no-deadline') {
      completedNoDeadlineArr.push(job);
    } else if (dl.state === 'completed-on-time') {
      completedOnTimeArr.push(job);
      const { latestCompletedAt } = getJobCompletionInfo(job);
      if (latestCompletedAt && job.deadlineDate) {
        const doneDate = toLocalDateKey(latestCompletedAt);
        if (doneDate < job.deadlineDate) completedBeforeDeadline += 1;
        else completedOnDeadlineDay += 1;
      }
    } else if (dl.state === 'completed-late') {
      completedLateArr.push(job);
    }
  }

  const completedWithDeadlineCount = completedOnTimeArr.length + completedLateArr.length;
  const totalWorkingDays = activeDaysSet.size;
  const avgDailyWorkingSeconds = totalWorkingDays > 0 ? Math.round((totalActiveRangeMs / 1000) / totalWorkingDays) : null;

  /* ---------- 2. Job Production Breakdowns ---------- */
  const groupCount = (list, keyFn) => {
    const m = {};
    for (const item of list) {
      const k = keyFn(item) || 'Unspecified';
      m[k] = (m[k] || 0) + 1;
    }
    return Object.entries(m).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  };

  const typeStatsMap = new Map();
  for (const job of receivedInRange) {
    const key = job.jobType || 'Other';
    if (!typeStatsMap.has(key)) typeStatsMap.set(key, { jobType: key, total: 0, completed: 0, pending: 0, cancelled: 0, durations: [] });
    const entry = typeStatsMap.get(key);
    entry.total += 1;
    if (job.status === 'Completed') {
      entry.completed += 1;
      const d = getJobCompletionInfo(job).durationMs;
      if (d !== null) entry.durations.push(d);
    } else if (job.status === 'Cancelled') {
      entry.cancelled += 1;
    } else {
      entry.pending += 1;
    }
  }
  const jobTypeBreakdown = [...typeStatsMap.values()].map((r) => ({
    ...r,
    avgCompletionMs: safeAverage(r.durations)
  })).sort((a, b) => b.total - a.total);

  const priorityBreakdown = ['Normal', 'High', 'Urgent', 'Critical'].map((p) => {
    const count = receivedInRange.filter((j) => j.priority === p).length;
    return { label: p, value: count, percent: safePercent(count, receivedInRange.length) };
  });

  const sourceBreakdown = groupCount(receivedInRange, (j) => j.source || 'Unspecified');
  const statusBreakdown = groupCount(receivedInRange, (j) => j.status || 'Assigned');

  /* ---------- 3. Job Completion Performance ---------- */
  const completionRows = completedInRange.map((job) => {
    const info = getJobCompletionInfo(job);
    const dl = getDeadlineState(job, nowMs);
    return {
      id: job.id,
      jobId: job.jobId,
      title: job.title,
      jobType: job.jobType,
      receivedDate: job.receivedDate,
      deadlineDate: job.deadlineDate,
      deadlineTime: job.deadlineTime || '',
      firstCompletedAt: info.firstCompletedAt,
      latestCompletedAt: info.latestCompletedAt,
      wasReopened: info.wasReopened,
      durationMs: info.durationMs,
      deadlineResult: dl.label,
      deadlineState: dl.state,
      isArchived: Boolean(job.isArchived),
      finalStatus: job.status
    };
  }).sort((a, b) => String(b.latestCompletedAt || '').localeCompare(String(a.latestCompletedAt || '')));

  const fastestJobs = [...completionRows].filter((r) => r.durationMs !== null).sort((a, b) => a.durationMs - b.durationMs).slice(0, 5);
  const longestJobs = [...completionRows].filter((r) => r.durationMs !== null).sort((a, b) => b.durationMs - a.durationMs).slice(0, 5);

  /* ---------- 4. Workflow Performance Report ---------- */
  const matchedInstances = snap.instances.filter((wf) => {
    if (!matchedJobIds.has(wf.jobId)) return false;
    if (filters.workflowTemplateId && wf.templateId !== filters.workflowTemplateId) return false;
    if (filters.workflowStatus && wf.status !== filters.workflowStatus) return false;
    const wfDate = wf.createdAt ? toLocalDateKey(wf.createdAt) : '';
    const updDate = wf.updatedAt ? toLocalDateKey(wf.updatedAt) : '';
    return (wfDate >= startDate && wfDate <= endDate) || (updDate >= startDate && updDate <= endDate) || filters.rangePreset === 'all-time';
  });

  const wfSessionSecondsMap = new Map();
  for (const s of snap.sessions) {
    if (s.status === 'Cancelled' || !s.workflowInstanceId) continue;
    const { activeMs } = computeSessionDurationsMs(s, nowMs);
    wfSessionSecondsMap.set(s.workflowInstanceId, (wfSessionSecondsMap.get(s.workflowInstanceId) || 0) + Math.round(activeMs / 1000));
  }

  let wfCompleted = 0;
  let wfActive = 0;
  let wfPending = 0;
  let wfBlocked = 0;
  let wfTotalTrackedSec = 0;
  const wfPctList = [];
  const wfElapsedList = [];
  const wfByTemplate = new Map();

  for (const wf of matchedInstances) {
    const pct = Number(wf.progress?.percent || 0);
    wfPctList.push(pct);
    const trackedSec = wfSessionSecondsMap.get(wf.id) || 0;
    wfTotalTrackedSec += trackedSec;

    if (wf.status === 'Completed') wfCompleted += 1;
    else if (wf.status === 'Blocked') wfBlocked += 1;
    else if (wf.status === 'Pending') wfPending += 1;
    else wfActive += 1;

    let elapsedMs = null;
    if (wf.status === 'Completed' && wf.createdAt && wf.completedAt) {
      const diff = new Date(wf.completedAt).getTime() - new Date(wf.createdAt).getTime();
      if (diff >= 0) {
        elapsedMs = diff;
        wfElapsedList.push(diff);
      }
    }

    const tName = templateMap.get(wf.templateId)?.name || wf.name || 'Custom';
    if (!wfByTemplate.has(tName)) {
      wfByTemplate.set(tName, { templateName: tName, total: 0, completed: 0, active: 0, pcts: [], elapsed: [], trackedSeconds: 0 });
    }
    const entry = wfByTemplate.get(tName);
    entry.total += 1;
    if (wf.status === 'Completed') entry.completed += 1;
    else if (wf.status !== 'Pending') entry.active += 1;
    entry.pcts.push(pct);
    if (elapsedMs !== null) entry.elapsed.push(elapsedMs);
    entry.trackedSeconds += trackedSec;
  }

  const templateBreakdown = [...wfByTemplate.values()].map((r) => ({
    templateName: r.templateName,
    total: r.total,
    completed: r.completed,
    active: r.active,
    avgPercent: safeAverage(r.pcts),
    avgElapsedMs: safeAverage(r.elapsed),
    trackedSeconds: r.trackedSeconds
  })).sort((a, b) => b.total - a.total);

  // Step Analysis across matched workflow instances
  const wfIdSet = new Set(matchedInstances.map((w) => w.id));
  const stepStats = new Map();
  for (const st of snap.steps) {
    if (!wfIdSet.has(st.workflowId)) continue;
    const title = st.title || st.name || 'Unnamed Step';
    if (!stepStats.has(title)) {
      stepStats.set(title, { title, totalTrackedSec: 0, sessionCount: 0, blockedCount: 0, pausedCount: 0, completedCount: 0, skippedCount: 0 });
    }
    const rec = stepStats.get(title);
    if (st.status === 'Blocked') rec.blockedCount += 1;
    if (st.status === 'Paused') rec.pausedCount += 1;
    if (st.status === 'Completed') rec.completedCount += 1;
    if (st.status === 'Skipped') rec.skippedCount += 1;
  }
  for (const s of snap.sessions) {
    if (s.status === 'Cancelled' || !wfIdSet.has(s.workflowInstanceId)) continue;
    const title = s.stepTitle || 'Unnamed Step';
    if (!stepStats.has(title)) {
      stepStats.set(title, { title, totalTrackedSec: 0, sessionCount: 0, blockedCount: 0, pausedCount: 0, completedCount: 0, skippedCount: 0 });
    }
    const rec = stepStats.get(title);
    const { activeMs } = computeSessionDurationsMs(s, nowMs);
    rec.totalTrackedSec += Math.round(activeMs / 1000);
    rec.sessionCount += 1;
  }

  const stepAnalysisRows = [...stepStats.values()].map((r) => ({
    ...r,
    avgSeconds: r.sessionCount > 0 ? Math.round(r.totalTrackedSec / r.sessionCount) : null
  }));
  const stepsWithTime = stepAnalysisRows.filter((r) => r.sessionCount > 0);
  const mostTimeConsumingSteps = [...stepsWithTime].sort((a, b) => b.totalTrackedSec - a.totalTrackedSec).slice(0, 5);
  const fastestSteps = [...stepsWithTime].sort((a, b) => (a.avgSeconds || 0) - (b.avgSeconds || 0)).slice(0, 5);
  const frequentlyBlockedSteps = [...stepAnalysisRows].filter((r) => r.blockedCount > 0).sort((a, b) => b.blockedCount - a.blockedCount).slice(0, 5);
  const frequentlyPausedSteps = [...stepAnalysisRows].filter((r) => r.pausedCount > 0).sort((a, b) => b.pausedCount - a.pausedCount).slice(0, 5);

  /* ---------- 5. Time Tracking Analytics ---------- */
  const completedNonZeroSessions = filteredSessions.filter((s) => s.status === 'Completed' && s.totalActiveMs > 0);
  const longestSession = completedNonZeroSessions.length > 0
    ? [...completedNonZeroSessions].sort((a, b) => b.totalActiveMs - a.totalActiveMs)[0]
    : null;
  const shortestSession = completedNonZeroSessions.length > 0
    ? [...completedNonZeroSessions].sort((a, b) => a.totalActiveMs - b.totalActiveMs)[0]
    : null;

  const timeByTypeSec = {};
  for (const s of filteredSessions) {
    if (s.rangeActiveMs <= 0) continue;
    const typeName = s.job?.jobType || s.jobType || 'Other';
    timeByTypeSec[typeName] = (timeByTypeSec[typeName] || 0) + Math.round(s.rangeActiveMs / 1000);
  }

  /* ---------- 6. Deadline & Scheduling Performance ---------- */
  const deadlineRows = attrMatchedJobs
    .filter((j) => getEffectiveDeadlineMs(j) !== null)
    .filter((j) => {
      const dd = j.deadlineDate || toLocalDateKey(getEffectiveDeadlineMs(j));
      return (dd >= startDate && dd <= endDate) || filters.rangePreset === 'all-time';
    })
    .map((j) => {
      const dl = getDeadlineState(j, nowMs);
      const info = getJobCompletionInfo(j);
      const dlMs = getEffectiveDeadlineMs(j);
      let deltaDays = null;
      if (j.status === 'Completed' && info.latestCompletedAt && dlMs !== null) {
        const diffDays = (new Date(info.latestCompletedAt).getTime() - dlMs) / 86400000;
        deltaDays = Math.round(diffDays * 10) / 10;
      } else if (dl.isOverdue) {
        deltaDays = getDaysRemainingInfo(j, nowMs).overdueDays;
      }
      return {
        id: j.id,
        jobId: j.jobId,
        title: j.title,
        priority: j.priority,
        deadlineDate: j.deadlineDate,
        deadlineTime: j.deadlineTime || '',
        completedAt: info.latestCompletedAt,
        deltaDays,
        result: dl.label,
        state: dl.state
      };
    });

  const lateDeltas = deadlineRows.filter((r) => r.state === 'completed-late' && r.deltaDays !== null).map((r) => Math.max(0, r.deltaDays));
  const earlyDeltas = deadlineRows.filter((r) => r.state === 'completed-on-time' && r.deltaDays !== null).map((r) => Math.abs(Math.min(0, r.deltaDays)));

  /* ---------- 7. Production Trends (Bucketed by Daily / Weekly / Monthly) ---------- */
  const buckets = enumerateBuckets(startDate, endDate, trendPeriod);
  const labels = buckets.map((b) => formatBucketLabel(b, trendPeriod));
  const receivedSeries = buckets.map(() => 0);
  const completedSeries = buckets.map(() => 0);
  const backlogSeries = buckets.map(() => 0);
  const workingHoursSeries = buckets.map(() => 0);
  const wfCompletedSeries = buckets.map(() => 0);
  const onTimeSeries = buckets.map(() => 0);
  const lateSeries = buckets.map(() => 0);
  const workloadScheduledSeries = buckets.map(() => 0);
  const workloadDeadlineSeries = buckets.map(() => 0);

  const bucketIdx = new Map(buckets.map((b, i) => [b, i]));

  for (const j of attrMatchedJobs) {
    const rb = getBucketKey(j.receivedDate || '', trendPeriod);
    if (bucketIdx.has(rb)) receivedSeries[bucketIdx.get(rb)] += 1;
    if (j.status === 'Completed') {
      const { latestCompletedAt } = getJobCompletionInfo(j);
      if (latestCompletedAt) {
        const cb = getBucketKey(toLocalDateKey(latestCompletedAt), trendPeriod);
        if (bucketIdx.has(cb)) {
          completedSeries[bucketIdx.get(cb)] += 1;
          const ds = getDeadlineState(j, nowMs).state;
          if (ds === 'completed-on-time') onTimeSeries[bucketIdx.get(cb)] += 1;
          else if (ds === 'completed-late') lateSeries[bucketIdx.get(cb)] += 1;
        }
      }
    }
    if (j.scheduledStartDate) {
      const sb = getBucketKey(j.scheduledStartDate, trendPeriod);
      if (bucketIdx.has(sb)) workloadScheduledSeries[bucketIdx.get(sb)] += 1;
    }
    if (j.deadlineDate) {
      const dbk = getBucketKey(j.deadlineDate, trendPeriod);
      if (bucketIdx.has(dbk)) workloadDeadlineSeries[bucketIdx.get(dbk)] += 1;
    }
  }

  for (const wf of snap.instances) {
    if (!matchedJobIds.has(wf.jobId) || wf.status !== 'Completed' || !wf.completedAt) continue;
    const wb = getBucketKey(toLocalDateKey(wf.completedAt), trendPeriod);
    if (bucketIdx.has(wb)) wfCompletedSeries[bucketIdx.get(wb)] += 1;
  }

  // Exact midnight-allocated working hours per bucket
  for (let i = 0; i < buckets.length; i += 1) {
    const bk = buckets[i];
    const bStart = trendPeriod === 'monthly' ? `${bk}-01` : bk;
    const bEnd = trendPeriod === 'monthly'
      ? toLocalDateKey(new Date(Number(bk.slice(0, 4)), Number(bk.slice(5, 7)), 0))
      : trendPeriod === 'weekly' ? shiftLocalDateKey(bk, 6) : bk;
    let ms = 0;
    for (const s of snap.sessions) {
      if (!matchedJobIds.has(s.jobId)) continue;
      ms += allocateSessionMsInRange(s, bStart, bEnd, nowMs);
    }
    workingHoursSeries[i] = Math.round((ms / 3600000) * 100) / 100;

    // Backlog: non-cancelled jobs received <= bEnd and not yet completed by bEnd
    backlogSeries[i] = attrMatchedJobs.filter((j) => {
      if (j.status === 'Cancelled' || j.isArchived) return false;
      const rd = j.receivedDate || (j.createdAt ? toLocalDateKey(j.createdAt) : '');
      if (!rd || rd > bEnd) return false;
      if (j.status !== 'Completed') return true;
      const { latestCompletedAt } = getJobCompletionInfo(j);
      return latestCompletedAt ? toLocalDateKey(latestCompletedAt) > bEnd : false;
    }).length;
  }

  // Monthly production summary (independent of daily/weekly toggle)
  const monthlyBuckets = enumerateBuckets(shiftLocalDateKey(endDate, -150), endDate, 'monthly');
  const monthlyLabels = monthlyBuckets.map((b) => formatBucketLabel(b, 'monthly'));
  const monthlyReceived = monthlyBuckets.map((b) => attrMatchedJobs.filter((j) => (j.receivedDate || '').slice(0, 7) === b).length);
  const monthlyCompleted = monthlyBuckets.map((b) => attrMatchedJobs.filter((j) => j.status === 'Completed' && (getJobCompletionInfo(j).latestCompletedAt ? toLocalDateKey(getJobCompletionInfo(j).latestCompletedAt).slice(0, 7) === b : false)).length);

  /* ---------- 8. Workload Analysis (Today / Tomorrow / Next 7 / Next 30) ---------- */
  const todayKey = toLocalDateKey(nowMs);
  const countScheduledOverlap = (sKey, eKey) => attrMatchedJobs.filter((j) => !j.isArchived && j.status !== 'Completed' && j.status !== 'Cancelled' && j.scheduledStartDate && j.scheduledStartDate <= eKey && (j.scheduledEndDate || j.scheduledStartDate) >= sKey).length;

  const avgWorkflowPctRaw = safeAverage(wfPctList);
  const avgWorkflowPercent = avgWorkflowPctRaw !== null ? Math.round(avgWorkflowPctRaw * 10) / 10 : null;

  return {
    meta: { startDate, endDate, rangeLabel, trendPeriod, totalDbJobs: snap.jobs.length, designers: snap.designers, templates: snap.templates, designerMap },
    overview: {
      totalReceived: receivedInRange.length,
      totalCompleted: completedInRange.length,
      inProgress: activeReceivedCount,
      pending: pendingReceivedCount,
      onHold: onHoldReceivedCount,
      awaitingApproval: awaitingApprovalCount,
      cancelled: cancelledCount,
      overdue: overdueCurrentCount,
      avgCompletionMs,
      totalActiveSeconds: Math.round(totalActiveRangeMs / 1000),
      completionRate: safePercent(completedInRange.length, nonCancelledReceived.length),
      onTimeRate: safePercent(completedOnTimeArr.length, completedWithDeadlineCount),
      lateRate: safePercent(completedLateArr.length, completedWithDeadlineCount),
      avgWorkflowPercent,
      totalWorkingDays,
      avgDailyWorkingSeconds
    },
    production: { jobTypeBreakdown, priorityBreakdown, sourceBreakdown, statusBreakdown },
    completion: {
      rows: completionRows,
      fastestJobs,
      longestJobs,
      completedOnTime: completedOnTimeArr.length,
      completedLate: completedLateArr.length,
      completedNoDeadline: completedNoDeadlineArr.length
    },
    workflows: {
      total: matchedInstances.length,
      completed: wfCompleted,
      active: wfActive,
      pending: wfPending,
      blocked: wfBlocked,
      avgPercent: safeAverage(wfPctList),
      avgElapsedMs: safeAverage(wfElapsedList),
      totalTrackedSeconds: wfTotalTrackedSec,
      templateBreakdown,
      mostTimeConsumingSteps,
      fastestSteps,
      frequentlyBlockedSteps,
      frequentlyPausedSteps,
      stepAnalysisRows
    },
    timeTracking: {
      totalSeconds: Math.round(totalActiveRangeMs / 1000),
      totalMinutes: Math.round(totalActiveRangeMs / 60000),
      avgDailySeconds: avgDailyWorkingSeconds,
      avgPerCompletedJobSeconds: completedInRange.length > 0 ? Math.round((totalActiveRangeMs / 1000) / completedInRange.length) : null,
      longestSession,
      shortestSession,
      byType: Object.entries(timeByTypeSec).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value),
      sessions: filteredSessions.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
    },
    deadlines: {
      totalWithDeadline: deadlineRows.length,
      beforeDeadline: completedBeforeDeadline,
      onDeadline: completedOnDeadlineDay,
      afterDeadline: completedLateArr.length,
      noDeadline: completedNoDeadlineArr.length,
      currentlyOverdue: overdueCurrentCount,
      upcomingCount: attrMatchedJobs.filter((j) => { const s = getDeadlineState(j, nowMs).state; return s === 'upcoming' || s === 'due-soon' || s === 'due-today'; }).length,
      onTimeRate: safePercent(completedOnTimeArr.length, completedWithDeadlineCount),
      avgDaysLate: safeAverage(lateDeltas),
      avgDaysEarly: safeAverage(earlyDeltas),
      rows: deadlineRows
    },
    workload: {
      today: countScheduledOverlap(todayKey, todayKey),
      tomorrow: countScheduledOverlap(shiftLocalDateKey(todayKey, 1), shiftLocalDateKey(todayKey, 1)),
      next7: countScheduledOverlap(todayKey, shiftLocalDateKey(todayKey, 6)),
      next30: countScheduledOverlap(todayKey, shiftLocalDateKey(todayKey, 29)),
      customRangeScheduled: countScheduledOverlap(startDate, endDate),
      pending: attrMatchedJobs.filter((j) => !j.isArchived && (j.status === 'Assigned' || j.status === 'On Hold')).length,
      inProgress: attrMatchedJobs.filter((j) => !j.isArchived && j.status === 'In Progress').length,
      urgent: attrMatchedJobs.filter((j) => !j.isArchived && j.status !== 'Completed' && j.status !== 'Cancelled' && j.priority === 'Urgent').length,
      critical: attrMatchedJobs.filter((j) => !j.isArchived && j.status !== 'Completed' && j.status !== 'Cancelled' && j.priority === 'Critical').length,
      overdue: overdueCurrentCount,
      awaitingApproval: attrMatchedJobs.filter((j) => !j.isArchived && j.status === 'Awaiting Approval').length
    },
    trends: {
      labels,
      receivedSeries,
      completedSeries,
      backlogSeries,
      workingHoursSeries,
      wfCompletedSeries,
      onTimeSeries,
      lateSeries,
      workloadScheduledSeries,
      workloadDeadlineSeries,
      monthlyLabels,
      monthlyReceived,
      monthlyCompleted
    }
  };
}

/**
 * Build standalone Individual Job Detail Report (Section 11).
 */
export async function buildSingleJobReport(jobId) {
  const snap = await loadSnapshot();
  const job = snap.jobs.find((j) => j.id === jobId);
  if (!job) return null;

  const workflows = snap.instances.filter((w) => w.jobId === job.id);
  const steps = snap.steps.filter((s) => s.jobId === job.id).sort((a, b) => Number(a.stepNumber || a.order || 0) - Number(b.stepNumber || b.order || 0));
  const sessions = snap.sessions.filter((s) => s.jobId === job.id && s.status !== 'Cancelled');
  const activities = snap.activities.filter((a) => a.jobId === job.id).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  const deadlineHistory = snap.deadlineHistory.filter((d) => d.jobId === job.id).sort((a, b) => String(b.changedAt).localeCompare(String(a.changedAt)));

  const stepSecondsMap = new Map();
  let totalTrackedMs = 0;
  for (const s of sessions) {
    const { activeMs } = computeSessionDurationsMs(s, Date.now());
    totalTrackedMs += activeMs;
    stepSecondsMap.set(s.workflowStepId, (stepSecondsMap.get(s.workflowStepId) || 0) + Math.round(activeMs / 1000));
  }

  return {
    job,
    workflows,
    steps: steps.map((st) => ({ ...st, trackedSeconds: stepSecondsMap.get(st.id) || 0 })),
    totalTrackedSeconds: Math.round(totalTrackedMs / 1000),
    completionInfo: getJobCompletionInfo(job),
    deadlineState: getDeadlineState(job),
    activities,
    deadlineHistory,
    designerName: snap.designers.find((d) => d.id === job.assignedDesignerId)?.name || 'Local Designer'
  };
}

/**
 * Lightweight list of all jobs for the Individual Job Report selector.
 */
export async function getReportJobChoices() {
  const snap = await loadSnapshot();
  return [...snap.jobs].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}
