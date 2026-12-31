/**
 * PREPRESS DESK — schedule-service.js
 * Schedule conflict detection (non-blocking warnings), workload overview metrics,
 * and deadline history queries.
 */

import { db, STORES } from '../core/database.js';
import {
  getScheduledMs,
  toLocalDateKey,
  shiftLocalDateKey,
  getDeadlineState
} from '../core/utilities.js';

/**
 * Compute start/end epoch ms for an existing job's scheduled window (if any).
 */
export function getJobScheduleWindow(job) {
  if (!job?.scheduledStartDate && !job?.scheduledStartAt) return null;
  const startMs = typeof job.scheduledStartAt === 'number'
    ? job.scheduledStartAt
    : getScheduledMs(job.scheduledStartDate, job.scheduledStartTime, false);
  if (startMs === null) return null;

  const endMs = typeof job.scheduledEndAt === 'number'
    ? job.scheduledEndAt
    : (job.scheduledEndDate
      ? getScheduledMs(job.scheduledEndDate, job.scheduledEndTime, true)
      : startMs + Math.max(60, Number(job.expectedDurationMinutes || 60)) * 60000);

  return { startMs, endMs: Math.max(startMs + 60000, endMs || startMs + 3600000) };
}

/**
 * Detect overlapping scheduled jobs for a proposed [startMs, endMs] window.
 * Warns only — never automatically blocks intentional overlapping schedules.
 */
export async function detectScheduleConflicts(proposedStartMs, proposedEndMs, excludeJobId = null) {
  if (!proposedStartMs || !proposedEndMs || proposedEndMs <= proposedStartMs) return [];

  const jobs = await db.getAll(STORES.JOBS);
  const conflicts = [];

  for (const job of jobs) {
    if (job.isArchived || job.id === excludeJobId) continue;
    if (job.status === 'Completed' || job.status === 'Cancelled') continue;
    const win = getJobScheduleWindow(job);
    if (!win) continue;

    // Two intervals [a, b] and [c, d] overlap when a < d && c < b
    if (proposedStartMs < win.endMs && win.startMs < proposedEndMs) {
      conflicts.push({
        job,
        existingStartMs: win.startMs,
        existingEndMs: win.endMs,
        isHighPriority: ['High', 'Urgent', 'Critical'].includes(job.priority)
      });
    }
  }

  return conflicts.sort((a, b) => a.existingStartMs - b.existingStartMs);
}

/**
 * Retrieve persistent deadline history for a specific job record ID, newest first.
 */
export async function getDeadlineHistoryForJob(jobId) {
  const rows = await db.getAllByIndex(STORES.DEADLINE_HISTORY, 'jobId', jobId);
  return rows.sort((a, b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')));
}

/**
 * Compute live Workload Overview counts per Phase 5 Section 11.
 */
export async function getWorkloadOverview(nowMs = Date.now()) {
  const jobs = (await db.getAll(STORES.JOBS)).filter((j) => !j.isArchived);
  const today = toLocalDateKey(nowMs);
  const tomorrow = shiftLocalDateKey(today, 1);
  const next7End = shiftLocalDateKey(today, 6);
  const next30End = shiftLocalDateKey(today, 29);

  let scheduledToday = 0;
  let scheduledTomorrow = 0;
  let scheduledNext7 = 0;
  let scheduledNext30 = 0;
  let pendingTotal = 0;
  let overdueTotal = 0;
  let urgentCriticalTotal = 0;
  let awaitingApprovalTotal = 0;

  const overlapsDateRange = (job, startKey, endKey) => {
    const sd = job.scheduledStartDate;
    const ed = job.scheduledEndDate || sd;
    if (!sd) return false;
    return sd <= endKey && ed >= startKey;
  };

  for (const job of jobs) {
    const active = job.status !== 'Completed' && job.status !== 'Cancelled';
    if (active) {
      if (overlapsDateRange(job, today, today)) scheduledToday += 1;
      if (overlapsDateRange(job, tomorrow, tomorrow)) scheduledTomorrow += 1;
      if (overlapsDateRange(job, today, next7End)) scheduledNext7 += 1;
      if (overlapsDateRange(job, today, next30End)) scheduledNext30 += 1;
      if (job.status === 'Assigned' || job.status === 'On Hold') pendingTotal += 1;
      if (job.status === 'Awaiting Approval') awaitingApprovalTotal += 1;
      if (job.priority === 'Urgent' || job.priority === 'Critical') urgentCriticalTotal += 1;
      if (getDeadlineState(job, nowMs).isOverdue) overdueTotal += 1;
    }
  }

  return {
    scheduledToday,
    scheduledTomorrow,
    scheduledNext7,
    scheduledNext30,
    pendingTotal,
    overdueTotal,
    urgentCriticalTotal,
    awaitingApprovalTotal
  };
}
