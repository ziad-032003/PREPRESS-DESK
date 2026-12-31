/**
 * PREPRESS DESK — report-service.js
 * Database-derived Analytics, Daily Activity aggregation, and Date-Range Time Reports.
 * Uses exact midnight-splitting active segment calculations from timer-service.js.
 */

import { db, STORES } from '../core/database.js';
import { toLocalDateKey, shiftLocalDateKey, getDeadlineState, getDaysRemainingInfo } from '../core/utilities.js';
import { allocateSessionMsToDate, computeSessionDurationsMs } from './timer-service.js';

/**
 * Compute date-window job counts for dashboard range selector.
 */
export async function getAnalyticsSummary(rangeKey = '7d') {
  const now = new Date();
  const endDate = toLocalDateKey(now);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (rangeKey === '7d') start.setDate(start.getDate() - 6);
  else if (rangeKey === '30d') start.setDate(start.getDate() - 29);
  else if (rangeKey === 'month') start.setDate(1);

  const startDate = toLocalDateKey(start);
  const jobs = await db.getAll(STORES.JOBS);
  const activeJobs = jobs.filter((j) => !j.isArchived);

  let jobsInRange = 0;
  let completedInRange = 0;
  const typeDistribution = {};

  for (const job of activeJobs) {
    if (job.receivedDate >= startDate && job.receivedDate <= endDate) {
      jobsInRange += 1;
      const typeKey = job.jobType || 'Other';
      typeDistribution[typeKey] = (typeDistribution[typeKey] || 0) + 1;
    }
    const doneAt = job.actualCompletedAt || job.completedAt || null;
    if (job.status === 'Completed' && doneAt) {
      const doneKey = toLocalDateKey(doneAt);
      if (doneKey >= startDate && doneKey <= endDate) {
        completedInRange += 1;
      }
    }
  }

  return { rangeKey, startDate, endDate, jobsInRange, completedInRange, typeDistribution };
}

/**
 * Build complete live Daily Activity summary for a specific local calendar date YYYY-MM-DD.
 * Properly splits sessions crossing midnight across calendar dates!
 */
export async function getDailyActivityData(dateKey = toLocalDateKey(), nowMs = Date.now()) {
  const [jobs, sessions, activities, steps, workflows] = await Promise.all([
    db.getAll(STORES.JOBS),
    db.getAll(STORES.TIME_SESSIONS),
    db.getAllByIndex(STORES.ACTIVITY_LOGS, 'date', dateKey),
    db.getAll(STORES.WORKFLOW_STEPS),
    db.getAll(STORES.WORKFLOW_INSTANCES)
  ]);

  const jobMap = new Map(jobs.map((j) => [j.id, j]));
  const stepMap = new Map(steps.map((s) => [s.id, s]));
  const wfByJob = new Map();
  for (const wf of workflows) {
    if (wf.isPrimary) wfByJob.set(wf.jobId, wf);
  }

  // Exact midnight-allocated working seconds per job and per job type
  let totalActiveMs = 0;
  const timeByJobMs = new Map();
  const timeByTypeMs = {};
  const touchedJobIds = new Set();

  for (const session of sessions) {
    const msForDay = allocateSessionMsToDate(session, dateKey, nowMs);
    if (msForDay > 0) {
      totalActiveMs += msForDay;
      touchedJobIds.add(session.jobId);
      timeByJobMs.set(session.jobId, (timeByJobMs.get(session.jobId) || 0) + msForDay);
      const job = jobMap.get(session.jobId);
      const typeKey = job?.jobType || session.jobType || 'Other';
      timeByTypeMs[typeKey] = (timeByTypeMs[typeKey] || 0) + msForDay;
    }
  }

  // Activities on target date
  const sortedActivities = activities
    .map((a) => ({
      ...a,
      stepTitle: a.workflowStepId ? (stepMap.get(a.workflowStepId)?.title || a.metadata?.stepTitle || '') : (a.metadata?.stepTitle || '')
    }))
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));

  for (const a of sortedActivities) {
    if (a.jobId) touchedJobIds.add(a.jobId);
  }

  // Steps completed on target date (local calendar date)
  const completedStepsByJob = new Map();
  let stepsCompletedToday = 0;
  for (const step of steps) {
    if (step.status === 'Completed' && step.completedAt && toLocalDateKey(step.completedAt) === dateKey) {
      stepsCompletedToday += 1;
      touchedJobIds.add(step.jobId);
      completedStepsByJob.set(step.jobId, (completedStepsByJob.get(step.jobId) || 0) + 1);
    }
  }

  let jobsCompletedToday = 0;
  let jobsStillInProgress = 0;
  const dailyJobRows = [];

  for (const jobId of touchedJobIds) {
    const job = jobMap.get(jobId);
    if (!job) continue;
    const doneAt = job.actualCompletedAt || job.completedAt || null;
    if (job.status === 'Completed' && doneAt && toLocalDateKey(doneAt) === dateKey) {
      jobsCompletedToday += 1;
    }
    if (job.status === 'In Progress' || job.status === 'Paused' || job.status === 'Awaiting Approval') {
      jobsStillInProgress += 1;
    }
    const wf = wfByJob.get(jobId);
    dailyJobRows.push({
      id: job.id,
      jobId: job.jobId,
      title: job.title,
      jobType: job.jobType,
      workflowStatus: wf?.status || (job.workflowSummary?.initialized ? job.workflowSummary.status : 'Not Initialized'),
      workflowProgress: wf ? Number(wf.progress?.percent || 0) : null,
      stepsCompletedToday: completedStepsByJob.get(jobId) || 0,
      workingSecondsToday: Math.round((timeByJobMs.get(jobId) || 0) / 1000),
      currentStatus: job.status
    });
  }

  dailyJobRows.sort((a, b) => b.workingSecondsToday - a.workingSecondsToday || String(a.jobId).localeCompare(String(b.jobId)));

  const typeBreakdown = Object.entries(timeByTypeMs)
    .map(([jobType, ms]) => ({ jobType, seconds: Math.round(ms / 1000) }))
    .sort((a, b) => b.seconds - a.seconds);

  return {
    dateKey,
    summary: {
      totalJobsWorkedOn: dailyJobRows.length,
      jobsCompleted: jobsCompletedToday,
      jobsStillInProgress,
      totalWorkingSeconds: Math.round(totalActiveMs / 1000),
      stepsCompleted: stepsCompletedToday,
      totalActivities: sortedActivities.length
    },
    typeBreakdown,
    dailyJobRows,
    timeline: sortedActivities
  };
}

/**
 * Compute workflow-level time summary map for Workflow Center.
 */
export async function getWorkflowTimeMetricsMap(nowMs = Date.now()) {
  const [sessions, steps, activities] = await Promise.all([
    db.getAll(STORES.TIME_SESSIONS),
    db.getAll(STORES.WORKFLOW_STEPS),
    db.getAll(STORES.ACTIVITY_LOGS)
  ]);

  const map = new Map();
  const ensure = (wfId) => {
    if (!map.has(wfId)) {
      map.set(wfId, {
        totalSeconds: 0,
        completedSessions: 0,
        manuallyCompletedSteps: 0,
        manuallyAdjustedCount: 0,
        lastActivityAt: null,
        byStep: new Map()
      });
    }
    return map.get(wfId);
  };

  for (const session of sessions) {
    if (session.status === 'Cancelled' || !session.workflowInstanceId) continue;
    const entry = ensure(session.workflowInstanceId);
    const { activeMs } = computeSessionDurationsMs(session, nowMs);
    const secs = Math.round(activeMs / 1000);
    entry.totalSeconds += secs;
    if (session.status === 'Completed') entry.completedSessions += 1;
    if (session.isManuallyAdjusted) entry.manuallyAdjustedCount += 1;

    const prevStep = entry.byStep.get(session.workflowStepId) || { seconds: 0, sessions: 0, adjusted: 0 };
    entry.byStep.set(session.workflowStepId, {
      seconds: prevStep.seconds + secs,
      sessions: prevStep.sessions + 1,
      adjusted: prevStep.adjusted + (session.isManuallyAdjusted ? 1 : 0)
    });
  }

  for (const step of steps) {
    if (step.status === 'Completed') {
      const entry = ensure(step.workflowId);
      const stepTime = entry.byStep.get(step.id);
      if (!stepTime || stepTime.sessions === 0) {
        entry.manuallyCompletedSteps += 1;
      }
    }
  }

  for (const act of activities) {
    if (!act.workflowInstanceId) continue;
    const entry = ensure(act.workflowInstanceId);
    if (!entry.lastActivityAt || String(act.timestamp) > String(entry.lastActivityAt)) {
      entry.lastActivityAt = act.timestamp;
    }
  }

  return map;
}

/**
 * Compute all Phase 4 Reports across an inclusive local date range [startDate, endDate].
 */
export async function getDateRangeReports(startDate, endDate, nowMs = Date.now()) {
  const [jobs, sessions, steps, activities] = await Promise.all([
    db.getAll(STORES.JOBS),
    db.getAll(STORES.TIME_SESSIONS),
    db.getAll(STORES.WORKFLOW_STEPS),
    db.getAll(STORES.ACTIVITY_LOGS)
  ]);

  const jobMap = new Map(jobs.map((j) => [j.id, j]));

  // Enumerate all dates in range (capped safely at 180 days)
  const dailyRows = [];
  let cursor = startDate;
  let guard = 0;
  let rangeTotalSeconds = 0;
  let rangeStepsCompleted = 0;
  let rangeActivitiesCount = 0;
  const rangeJobsWorked = new Set();

  while (cursor <= endDate && guard < 180) {
    let dayMs = 0;
    const dayJobs = new Set();
    for (const s of sessions) {
      const ms = allocateSessionMsToDate(s, cursor, nowMs);
      if (ms > 0) {
        dayMs += ms;
        dayJobs.add(s.jobId);
        rangeJobsWorked.add(s.jobId);
      }
    }
    const dayActivities = activities.filter((a) => a.date === cursor);
    dayActivities.forEach((a) => { if (a.jobId) dayJobs.add(a.jobId); });
    const daySteps = steps.filter((st) => st.status === 'Completed' && st.completedAt && toLocalDateKey(st.completedAt) === cursor);
    daySteps.forEach((st) => dayJobs.add(st.jobId));

    const secs = Math.round(dayMs / 1000);
    if (secs > 0 || daySteps.length > 0 || dayActivities.length > 0) {
      dailyRows.push({
        date: cursor,
        jobsWorkedOn: dayJobs.size,
        workingSeconds: secs,
        stepsCompleted: daySteps.length,
        activitiesRecorded: dayActivities.length
      });
    }

    rangeTotalSeconds += secs;
    rangeStepsCompleted += daySteps.length;
    rangeActivitiesCount += dayActivities.length;
    cursor = shiftLocalDateKey(cursor, 1);
    guard += 1;
  }

  // Job-wise report inside range
  const jobAgg = new Map();
  for (const s of sessions) {
    if (s.status === 'Cancelled') continue;
    let c = startDate;
    let g = 0;
    let msInRange = 0;
    while (c <= endDate && g < 180) {
      msInRange += allocateSessionMsToDate(s, c, nowMs);
      c = shiftLocalDateKey(c, 1);
      g += 1;
    }
    if (msInRange > 0) {
      const prev = jobAgg.get(s.jobId) || { seconds: 0, completedSteps: 0 };
      prev.seconds += Math.round(msInRange / 1000);
      jobAgg.set(s.jobId, prev);
    }
  }
  for (const st of steps) {
    if (st.status === 'Completed' && st.completedAt) {
      const dk = toLocalDateKey(st.completedAt);
      if (dk >= startDate && dk <= endDate) {
        const prev = jobAgg.get(st.jobId) || { seconds: 0, completedSteps: 0 };
        prev.completedSteps += 1;
        jobAgg.set(st.jobId, prev);
      }
    }
  }

  const jobRows = [];
  for (const [jobId, agg] of jobAgg.entries()) {
    const job = jobMap.get(jobId);
    if (!job) continue;
    jobRows.push({
      id: job.id,
      jobId: job.jobId,
      title: job.title,
      jobType: job.jobType,
      totalSeconds: agg.seconds,
      completedSteps: agg.completedSteps
    });
  }
  jobRows.sort((a, b) => b.totalSeconds - a.totalSeconds);

  // Workflow Step-wise report inside range
  const stepAgg = new Map();
  const sessionStepIdsInRange = new Set();
  for (const s of sessions) {
    if (s.status === 'Cancelled') continue;
    let c = startDate;
    let g = 0;
    let msInRange = 0;
    while (c <= endDate && g < 180) {
      msInRange += allocateSessionMsToDate(s, c, nowMs);
      c = shiftLocalDateKey(c, 1);
      g += 1;
    }
    if (msInRange > 0) {
      sessionStepIdsInRange.add(s.workflowStepId);
      const name = s.stepTitle || 'Unnamed Step';
      const prev = stepAgg.get(name) || { stepName: name, sessions: 0, totalSeconds: 0, manualCompletions: 0 };
      prev.sessions += 1;
      prev.totalSeconds += Math.round(msInRange / 1000);
      stepAgg.set(name, prev);
    }
  }
  for (const st of steps) {
    if (st.status === 'Completed' && st.completedAt) {
      const dk = toLocalDateKey(st.completedAt);
      if (dk >= startDate && dk <= endDate && !sessionStepIdsInRange.has(st.id)) {
        const name = st.title || st.name || 'Unnamed Step';
        const prev = stepAgg.get(name) || { stepName: name, sessions: 0, totalSeconds: 0, manualCompletions: 0 };
        prev.manualCompletions += 1;
        stepAgg.set(name, prev);
      }
    }
  }

  const stepRows = [...stepAgg.values()]
    .map((r) => ({
      ...r,
      avgSeconds: r.sessions > 0 ? Math.round(r.totalSeconds / r.sessions) : 0
    }))
    .sort((a, b) => b.totalSeconds - a.totalSeconds || b.manualCompletions - a.manualCompletions);

  return {
    startDate,
    endDate,
    summary: {
      totalSeconds: rangeTotalSeconds,
      jobsWorkedOn: rangeJobsWorked.size,
      stepsCompleted: rangeStepsCompleted,
      activitiesRecorded: rangeActivitiesCount
    },
    dailyRows: dailyRows.sort((a, b) => b.date.localeCompare(a.date)),
    jobRows,
    stepRows
  };
}

/**
 * Compute Phase 5 Deadline Performance, Overdue, Scheduling & Upcoming Workload reports.
 */
export async function getPhase5DeadlineAndScheduleReports(nowMs = Date.now()) {
  const jobs = (await db.getAll(STORES.JOBS)).filter((j) => !j.isArchived);
  const today = toLocalDateKey(nowMs);
  const weekEnd = shiftLocalDateKey(today, 6);
  const monthKey = today.slice(0, 7);

  let completedTotal = 0;
  let completedOnTime = 0;
  let completedLate = 0;
  const overdueRows = [];
  let scheduledCount = 0;
  let unscheduledCount = 0;
  let scheduledThisWeek = 0;
  let scheduledThisMonth = 0;

  for (const job of jobs) {
    const dl = getDeadlineState(job, nowMs);
    if (job.status === 'Completed') {
      completedTotal += 1;
      if (dl.state === 'completed-on-time') completedOnTime += 1;
      else if (dl.state === 'completed-late') completedLate += 1;
    }

    if (dl.isOverdue) {
      const rem = getDaysRemainingInfo(job, nowMs);
      overdueRows.push({
        id: job.id,
        jobId: job.jobId,
        title: job.title,
        deadlineDate: job.deadlineDate,
        deadlineTime: job.deadlineTime || '',
        daysOverdue: rem.overdueDays,
        priority: job.priority,
        status: job.status
      });
    }

    if (job.scheduledStartDate) {
      scheduledCount += 1;
      const sd = job.scheduledStartDate;
      const ed = job.scheduledEndDate || sd;
      if (sd <= weekEnd && ed >= today) scheduledThisWeek += 1;
      if (sd.slice(0, 7) === monthKey || ed.slice(0, 7) === monthKey) scheduledThisMonth += 1;
    } else if (job.status !== 'Completed' && job.status !== 'Cancelled') {
      unscheduledCount += 1;
    }
  }

  overdueRows.sort((a, b) => b.daysOverdue - a.daysOverdue);
  const onTimeEligible = completedOnTime + completedLate;
  const onTimePercent = onTimeEligible > 0 ? Math.round((completedOnTime / onTimeEligible) * 100) : null;

  // Upcoming 14-day workload breakdown
  const upcomingWorkload = [];
  for (let i = 0; i < 14; i += 1) {
    const dk = shiftLocalDateKey(today, i);
    const activeDayJobs = jobs.filter((j) => j.status !== 'Completed' && j.status !== 'Cancelled');
    const scheduled = activeDayJobs.filter((j) => j.scheduledStartDate && j.scheduledStartDate <= dk && (j.scheduledEndDate || j.scheduledStartDate) >= dk);
    const deadlines = activeDayJobs.filter((j) => j.deadlineDate === dk);
    const priorityCounts = {};
    for (const j of [...scheduled, ...deadlines]) {
      priorityCounts[j.priority] = (priorityCounts[j.priority] || 0) + 1;
    }
    upcomingWorkload.push({
      date: dk,
      scheduledCount: scheduled.length,
      deadlineCount: deadlines.length,
      prioritySummary: Object.entries(priorityCounts).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'
    });
  }

  return {
    deadlinePerformance: { completedTotal, completedOnTime, completedLate, onTimePercent },
    overdueRows,
    schedulingSummary: { scheduledCount, unscheduledCount, scheduledThisWeek, scheduledThisMonth },
    upcomingWorkload
  };
}
