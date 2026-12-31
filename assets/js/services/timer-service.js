/**
 * PREPRESS DESK — timer-service.js
 * Persistent timestamp-driven Time Tracking Engine (IndexedDB is the sole source of truth).
 * Enforces strictly AT MOST ONE Running or Paused session at any instant.
 * Supports midnight-crossing active-segment allocation & auditable manual time adjustments.
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import {
  generateId,
  toLocalDateKey,
  localDateTimeToIso,
  parseLocalDateTimeMs
} from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import { buildActivityRecord } from './activity-service.js';
import { computeWorkflowProgress } from './workflow-service.js';

function currentDesignerId() {
  return state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
}

/* ==========================================================================
   Exact Timestamp Calculation Helpers
   ========================================================================== */

/**
 * Return normalized segments array for a session (compatible with legacy .segments or .sessionSegments).
 */
export function getSessionSegments(session) {
  if (!session) return [];
  if (Array.isArray(session.sessionSegments)) return session.sessionSegments;
  if (Array.isArray(session.segments)) return session.segments;
  return [];
}

/**
 * Compute exact active and paused durations (ms) strictly from persisted segment timestamps.
 * Never relies on an in-memory JS interval counter.
 * @param {object} session
 * @param {number} [nowMs=Date.now()]
 * @returns {{ activeMs: number, pausedMs: number }}
 */
export function computeSessionDurationsMs(session, nowMs = Date.now()) {
  if (!session) return { activeMs: 0, pausedMs: 0 };

  const activeSegs = getSessionSegments(session);
  const pauseSegs = Array.isArray(session.pauseSegments) ? session.pauseSegments : [];
  let activeMs = 0;
  let pausedMs = 0;

  if (activeSegs.length > 0) {
    for (const seg of activeSegs) {
      const s = new Date(seg.start).getTime();
      const e = seg.end
        ? new Date(seg.end).getTime()
        : (session.status === 'Running' ? nowMs : NaN);
      if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
        activeMs += e - s;
      }
    }
  } else if (typeof session.activeDurationSeconds === 'number') {
    activeMs = Math.max(0, session.activeDurationSeconds * 1000);
  }

  if (pauseSegs.length > 0) {
    for (const seg of pauseSegs) {
      const s = new Date(seg.start).getTime();
      const e = seg.end
        ? new Date(seg.end).getTime()
        : (session.status === 'Paused' ? nowMs : NaN);
      if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
        pausedMs += e - s;
      }
    }
  } else if (typeof session.pausedDurationSeconds === 'number') {
    pausedMs = Math.max(0, session.pausedDurationSeconds * 1000);
  }

  return {
    activeMs: Math.max(0, activeMs),
    pausedMs: Math.max(0, pausedMs)
  };
}

/**
 * Allocate a session's active working time (ms) strictly to one local calendar date YYYY-MM-DD.
 * Handles sessions crossing midnight cleanly by intersecting every active segment with [00:00, 24:00) local.
 * @param {object} session
 * @param {string} targetDateKey
 * @param {number} [nowMs=Date.now()]
 * @returns {number}
 */
export function allocateSessionMsToDate(session, targetDateKey, nowMs = Date.now()) {
  if (!session || session.status === 'Cancelled') return 0;
  if (!targetDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(targetDateKey)) return 0;

  const [y, m, d] = targetDateKey.split('-').map(Number);
  const dayStartMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const dayEndMs = new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime();

  const segs = getSessionSegments(session);
  if (segs.length === 0) {
    // Fallback for sessions without segments
    if (session.date === targetDateKey) {
      return Math.max(0, (Number(session.activeDurationSeconds || 0) * 1000));
    }
    return 0;
  }

  let overlapMs = 0;
  for (const seg of segs) {
    const segStart = new Date(seg.start).getTime();
    const segEnd = seg.end
      ? new Date(seg.end).getTime()
      : (session.status === 'Running' ? nowMs : NaN);
    if (Number.isNaN(segStart) || Number.isNaN(segEnd) || segEnd <= segStart) continue;

    const start = Math.max(segStart, dayStartMs);
    const end = Math.min(segEnd, dayEndMs);
    if (end > start) overlapMs += end - start;
  }

  return Math.max(0, overlapMs);
}

/* ==========================================================================
   Active Session Queries & Inconsistency Detection
   ========================================================================== */

/**
 * Retrieve ALL sessions currently in Running or Paused state (normally 0 or 1).
 * @returns {Promise<object[]>}
 */
export async function getActiveOrPausedSessions() {
  const all = await db.getAll(STORES.TIME_SESSIONS);
  return all
    .filter((s) => s.status === 'Running' || s.status === 'Paused' || s.status === 'running' || s.status === 'paused')
    .sort((a, b) => String(b.updatedAt || b.startedAt || '').localeCompare(String(a.updatedAt || a.startedAt || '')));
}

/**
 * Retrieve the single active (Running or Paused) timer session, if any.
 */
export async function getActiveSession() {
  const active = await getActiveOrPausedSessions();
  return active[0] || null;
}

/**
 * Calculate total active working milliseconds recorded across ALL sessions intersecting targetDateKey.
 * Handles midnight-crossing segments accurately.
 * @param {string} [dateKey=toLocalDateKey()]
 * @param {number} [nowMs=Date.now()]
 * @returns {Promise<number>}
 */
export async function getActiveProductionMsForDate(dateKey = toLocalDateKey(), nowMs = Date.now()) {
  const sessions = await db.getAll(STORES.TIME_SESSIONS);
  let totalMs = 0;
  for (const s of sessions) {
    totalMs += allocateSessionMsToDate(s, dateKey, nowMs);
  }
  return Math.max(0, totalMs);
}

export async function getAllTimeSessions() {
  return db.getAll(STORES.TIME_SESSIONS);
}

export async function getSessionsForStep(stepId) {
  const rows = await db.getAllByIndex(STORES.TIME_SESSIONS, 'workflowStepId', stepId);
  return rows.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}

export async function getSessionsForWorkflow(workflowInstanceId) {
  const rows = await db.getAllByIndex(STORES.TIME_SESSIONS, 'workflowInstanceId', workflowInstanceId);
  return rows.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}

export async function getSessionsForJob(jobId) {
  const rows = await db.getAllByIndex(STORES.TIME_SESSIONS, 'jobId', jobId);
  return rows.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}

/* ==========================================================================
   Internal Helpers for Atomic Finalization
   ========================================================================== */

function closeOpenSegments(session, nowIso) {
  const activeSegs = getSessionSegments(session).map((seg) => (
    !seg.end ? { ...seg, end: nowIso } : { ...seg }
  ));
  const pauseSegs = (Array.isArray(session.pauseSegments) ? session.pauseSegments : []).map((seg) => (
    !seg.end ? { ...seg, end: nowIso } : { ...seg }
  ));
  return { activeSegs, pauseSegs };
}

async function recalcAndPutWorkflow(tx, wfId, updatedStep, extraStatusOverride = null) {
  const wfStore = tx.objectStore(STORES.WORKFLOW_INSTANCES);
  const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
  const jobStore = tx.objectStore(STORES.JOBS);

  const wf = await db._promisify(wfStore.get(wfId));
  if (!wf) return null;

  const allSteps = await db._promisify(stepStore.index('workflowId').getAll(wfId));
  const patchedSteps = allSteps.map((s) => (s.id === updatedStep.id ? updatedStep : s));
  const prog = computeWorkflowProgress(patchedSteps, wf.approvalState);
  const nowIso = updatedStep.updatedAt;
  const designerId = currentDesignerId();

  const updatedWf = {
    ...wf,
    status: prog.workflowStatus,
    progress: prog,
    currentStepTitle: prog.currentStepTitle,
    completedAt: prog.workflowStatus === 'Completed' ? (wf.completedAt || nowIso) : null,
    updatedBy: designerId,
    updatedAt: nowIso
  };
  wfStore.put(updatedWf);

  const job = await db._promisify(jobStore.get(wf.jobId));
  if (job) {
    const nextJob = {
      ...job,
      workflowSummary: wf.isPrimary
        ? {
          initialized: true,
          workflowId: updatedWf.id,
          workflowName: updatedWf.name,
          status: prog.workflowStatus,
          totalSteps: prog.totalSteps,
          completedSteps: prog.mandatoryCompleted,
          mandatoryTotal: prog.mandatoryTotal,
          progressPercent: prog.percent,
          unconfiguredReason: null
        }
        : job.workflowSummary,
      updatedBy: designerId,
      updatedAt: nowIso
    };
    if (extraStatusOverride && job.status === 'Assigned') {
      nextJob.status = extraStatusOverride.toStatus;
      nextJob.statusHistory = [
        ...(job.statusHistory || []),
        {
          fromStatus: job.status,
          toStatus: extraStatusOverride.toStatus,
          changedAt: nowIso,
          changedBy: designerId,
          note: extraStatusOverride.note
        }
      ];
    }
    jobStore.put(nextJob);
  }
  return updatedWf;
}

/* ==========================================================================
   Core Timer Actions: Start, Pause, Resume, Complete, Cancel
   ========================================================================== */

/**
 * Start a new persistent timer session on a workflow step.
 * Enforces strictly ONE Running/Paused session at a time:
 * - If conflict exists and conflictAction is null, throws error with code 'TIMER_CONFLICT'.
 * - 'complete-current': finalizes old session & marks old step Completed, then starts new.
 * - 'pause-current': suspends old session cleanly (closed as Completed partial segment tagged
 *   endedReason:'suspended_for_switch') and marks old step Paused, then starts new!
 */
export async function startTimerForStep(stepId, { conflictAction = null } = {}) {
  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');

  const activeList = await getActiveOrPausedSessions();
  if (activeList.length > 1) {
    const err = new Error('Multiple active/paused timer sessions were detected. Resolve them in the recovery banner first.');
    err.code = 'TIMER_INCONSISTENT';
    err.sessions = activeList;
    throw err;
  }

  const existingActive = activeList[0] || null;
  if (existingActive && existingActive.workflowStepId === stepId && existingActive.status === 'Paused') {
    return resumeActiveTimer(existingActive.id);
  }
  if (existingActive && existingActive.workflowStepId === stepId && existingActive.status === 'Running') {
    return existingActive;
  }

  if (existingActive && !conflictAction) {
    const err = new Error('Another timer session already exists. What would you like to do?');
    err.code = 'TIMER_CONFLICT';
    err.existingSession = existingActive;
    throw err;
  }

  const [instance, job] = await Promise.all([
    db.get(STORES.WORKFLOW_INSTANCES, step.workflowId),
    db.get(STORES.JOBS, step.jobId)
  ]);

  if (!instance || !job) throw new Error('Associated job or workflow instance not found.');

  const nowIso = new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();
  const designerId = currentDesignerId();

  const newSession = {
    id: generateId('ts'),
    jobId: job.id,
    jobCode: job.jobId,
    jobTitle: job.title,
    jobType: job.jobType,
    workflowInstanceId: instance.id,
    workflowStepId: step.id,
    stepNumber: step.stepNumber || step.order,
    stepTitle: step.title || step.name,
    designerId,
    startedAt: nowIso,
    pausedAt: null,
    resumedAt: null,
    completedAt: null,
    date: toLocalDateKey(nowMs),
    activeDurationSeconds: 0,
    pausedDurationSeconds: 0,
    status: 'Running',
    sessionSegments: [{ start: nowIso, end: null }],
    pauseSegments: [],
    isManuallyAdjusted: false,
    adjustmentReason: '',
    originalSnapshot: null,
    adjustmentHistory: [],
    endedReason: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  await db.runTransaction(
    [STORES.TIME_SESSIONS, STORES.WORKFLOW_STEPS, STORES.WORKFLOW_INSTANCES, STORES.JOBS, STORES.ACTIVITY_LOGS],
    'readwrite',
    async (tx) => {
      const tsStore = tx.objectStore(STORES.TIME_SESSIONS);
      const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
      const actStore = tx.objectStore(STORES.ACTIVITY_LOGS);

      // Handle conflict before inserting new session
      if (existingActive) {
        const { activeSegs, pauseSegs } = closeOpenSegments(existingActive, nowIso);
        const closedDraft = {
          ...existingActive,
          status: 'Completed',
          sessionSegments: activeSegs,
          pauseSegments: pauseSegs,
          completedAt: nowIso,
          endedReason: conflictAction === 'complete-current' ? 'completed_for_switch' : 'suspended_for_switch',
          updatedAt: nowIso
        };
        const { activeMs, pausedMs } = computeSessionDurationsMs(closedDraft, nowMs);
        closedDraft.activeDurationSeconds = Math.round(activeMs / 1000);
        closedDraft.pausedDurationSeconds = Math.round(pausedMs / 1000);
        tsStore.put(closedDraft);

        const prevStep = await db._promisify(stepStore.get(existingActive.workflowStepId));
        if (prevStep) {
          const nextPrevStatus = conflictAction === 'complete-current' ? 'Completed' : 'Paused';
          const updatedPrevStep = {
            ...prevStep,
            status: nextPrevStatus,
            pausedAt: nextPrevStatus === 'Paused' ? nowIso : prevStep.pausedAt,
            completedAt: nextPrevStatus === 'Completed' ? nowIso : prevStep.completedAt,
            updatedAt: nowIso
          };
          stepStore.put(updatedPrevStep);
          await recalcAndPutWorkflow(tx, prevStep.workflowId, updatedPrevStep);

          actStore.add(buildActivityRecord({
            jobId: closedDraft.jobId,
            jobCode: closedDraft.jobCode,
            jobTitle: closedDraft.jobTitle,
            workflowInstanceId: closedDraft.workflowInstanceId,
            workflowStepId: closedDraft.workflowStepId,
            timeSessionId: closedDraft.id,
            eventType: conflictAction === 'complete-current' ? 'Timer Completed' : 'Timer Paused',
            description: conflictAction === 'complete-current'
              ? `Completed timer & step "${closedDraft.stepTitle}" before starting "${newSession.stepTitle}".`
              : `Suspended timer segment & paused step "${closedDraft.stepTitle}" before starting "${newSession.stepTitle}".`,
            durationSeconds: closedDraft.activeDurationSeconds,
            designerId
          }));

          actStore.add(buildActivityRecord({
            jobId: closedDraft.jobId,
            jobCode: closedDraft.jobCode,
            jobTitle: closedDraft.jobTitle,
            workflowInstanceId: closedDraft.workflowInstanceId,
            workflowStepId: closedDraft.workflowStepId,
            timeSessionId: closedDraft.id,
            eventType: conflictAction === 'complete-current' ? 'Workflow Step Completed' : 'Workflow Step Paused',
            description: `${conflictAction === 'complete-current' ? 'Completed' : 'Paused'} step ${prevStep.stepNumber} "${prevStep.title}".`,
            durationSeconds: closedDraft.activeDurationSeconds,
            designerId
          }));
        }
      }

      // Insert new running session
      tsStore.add(newSession);

      // Update target step -> In Progress
      const isResumeStep = step.status === 'Paused';
      const updatedStep = {
        ...step,
        status: 'In Progress',
        startedAt: step.startedAt || nowIso,
        resumedAt: isResumeStep ? nowIso : step.resumedAt,
        blockedReason: '',
        updatedAt: nowIso
      };
      stepStore.put(updatedStep);
      await recalcAndPutWorkflow(tx, instance.id, updatedStep, {
        toStatus: 'In Progress',
        note: `Started timer on step ${updatedStep.stepNumber}: ${updatedStep.title}`
      });

      actStore.add(buildActivityRecord({
        jobId: job.id,
        jobCode: job.jobId,
        jobTitle: job.title,
        workflowInstanceId: instance.id,
        workflowStepId: step.id,
        timeSessionId: newSession.id,
        eventType: 'Timer Started',
        description: `Started timer for step ${step.stepNumber} "${step.title}" in ${instance.name}.`,
        designerId
      }));

      actStore.add(buildActivityRecord({
        jobId: job.id,
        jobCode: job.jobId,
        jobTitle: job.title,
        workflowInstanceId: instance.id,
        workflowStepId: step.id,
        timeSessionId: newSession.id,
        eventType: isResumeStep ? 'Workflow Step Resumed' : 'Workflow Step Started',
        description: `${isResumeStep ? 'Resumed' : 'Started'} step ${step.stepNumber} "${step.title}".`,
        designerId
      }));
    }
  );

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'start', session: newSession });
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'step-started', jobId: job.id, workflowId: instance.id });
  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'timer-start', jobId: job.id });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: job.id });
  return newSession;
}

/**
 * Pause the currently running timer session and its workflow step.
 */
export async function pauseActiveTimer(sessionId) {
  const session = await db.get(STORES.TIME_SESSIONS, sessionId);
  if (!session) throw new Error('Timer session not found.');
  if (session.status !== 'Running') return session;

  const nowIso = new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();
  const designerId = currentDesignerId();

  const activeSegs = getSessionSegments(session).map((seg) => (
    !seg.end ? { ...seg, end: nowIso } : { ...seg }
  ));
  const pauseSegs = [...(session.pauseSegments || []), { start: nowIso, end: null }];

  const updated = {
    ...session,
    status: 'Paused',
    pausedAt: nowIso,
    sessionSegments: activeSegs,
    pauseSegments: pauseSegs,
    updatedAt: nowIso
  };
  const { activeMs, pausedMs } = computeSessionDurationsMs(updated, nowMs);
  updated.activeDurationSeconds = Math.round(activeMs / 1000);
  updated.pausedDurationSeconds = Math.round(pausedMs / 1000);

  await db.runTransaction(
    [STORES.TIME_SESSIONS, STORES.WORKFLOW_STEPS, STORES.WORKFLOW_INSTANCES, STORES.JOBS, STORES.ACTIVITY_LOGS],
    'readwrite',
    async (tx) => {
      tx.objectStore(STORES.TIME_SESSIONS).put(updated);
      const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
      const step = await db._promisify(stepStore.get(updated.workflowStepId));
      if (step && step.status === 'In Progress') {
        const updatedStep = { ...step, status: 'Paused', pausedAt: nowIso, updatedAt: nowIso };
        stepStore.put(updatedStep);
        await recalcAndPutWorkflow(tx, step.workflowId, updatedStep);
      }

      tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
        jobId: updated.jobId,
        jobCode: updated.jobCode,
        jobTitle: updated.jobTitle,
        workflowInstanceId: updated.workflowInstanceId,
        workflowStepId: updated.workflowStepId,
        timeSessionId: updated.id,
        eventType: 'Timer Paused',
        description: `Paused timer on step ${updated.stepNumber} "${updated.stepTitle}".`,
        durationSeconds: updated.activeDurationSeconds,
        designerId
      }));
    }
  );

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'pause', session: updated });
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'step-paused', jobId: updated.jobId });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.jobId });
  return updated;
}

/**
 * Resume a Paused timer session (continues accumulating active time, excludes paused interval).
 */
export async function resumeActiveTimer(sessionId) {
  const session = await db.get(STORES.TIME_SESSIONS, sessionId);
  if (!session) throw new Error('Timer session not found.');
  if (session.status !== 'Paused') return session;

  const nowIso = new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();
  const designerId = currentDesignerId();

  const pauseSegs = (session.pauseSegments || []).map((seg) => (
    !seg.end ? { ...seg, end: nowIso } : { ...seg }
  ));
  const activeSegs = [...getSessionSegments(session), { start: nowIso, end: null }];

  const updated = {
    ...session,
    status: 'Running',
    resumedAt: nowIso,
    sessionSegments: activeSegs,
    pauseSegments: pauseSegs,
    updatedAt: nowIso
  };
  const { activeMs, pausedMs } = computeSessionDurationsMs(updated, nowMs);
  updated.activeDurationSeconds = Math.round(activeMs / 1000);
  updated.pausedDurationSeconds = Math.round(pausedMs / 1000);

  await db.runTransaction(
    [STORES.TIME_SESSIONS, STORES.WORKFLOW_STEPS, STORES.WORKFLOW_INSTANCES, STORES.JOBS, STORES.ACTIVITY_LOGS],
    'readwrite',
    async (tx) => {
      tx.objectStore(STORES.TIME_SESSIONS).put(updated);
      const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
      const step = await db._promisify(stepStore.get(updated.workflowStepId));
      if (step) {
        const updatedStep = { ...step, status: 'In Progress', resumedAt: nowIso, updatedAt: nowIso };
        stepStore.put(updatedStep);
        await recalcAndPutWorkflow(tx, step.workflowId, updatedStep);
      }

      tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
        jobId: updated.jobId,
        jobCode: updated.jobCode,
        jobTitle: updated.jobTitle,
        workflowInstanceId: updated.workflowInstanceId,
        workflowStepId: updated.workflowStepId,
        timeSessionId: updated.id,
        eventType: 'Timer Resumed',
        description: `Resumed timer on step ${updated.stepNumber} "${updated.stepTitle}".`,
        durationSeconds: updated.activeDurationSeconds,
        designerId
      }));
    }
  );

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'resume', session: updated });
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'step-resumed', jobId: updated.jobId });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.jobId });
  return updated;
}

/**
 * Complete an active/paused timer session and (optionally) mark its workflow step Completed.
 */
export async function completeActiveTimer(sessionId, { completeStepFlag = true } = {}) {
  const session = await db.get(STORES.TIME_SESSIONS, sessionId);
  if (!session) throw new Error('Timer session not found.');
  if (session.status === 'Completed' || session.status === 'Cancelled') return session;

  const nowIso = new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();
  const designerId = currentDesignerId();

  const { activeSegs, pauseSegs } = closeOpenSegments(session, nowIso);
  const updated = {
    ...session,
    status: 'Completed',
    completedAt: nowIso,
    sessionSegments: activeSegs,
    pauseSegments: pauseSegs,
    endedReason: 'completed',
    updatedAt: nowIso
  };
  const { activeMs, pausedMs } = computeSessionDurationsMs(updated, nowMs);
  updated.activeDurationSeconds = Math.round(activeMs / 1000);
  updated.pausedDurationSeconds = Math.round(pausedMs / 1000);

  await db.runTransaction(
    [STORES.TIME_SESSIONS, STORES.WORKFLOW_STEPS, STORES.WORKFLOW_INSTANCES, STORES.JOBS, STORES.ACTIVITY_LOGS],
    'readwrite',
    async (tx) => {
      tx.objectStore(STORES.TIME_SESSIONS).put(updated);
      const actStore = tx.objectStore(STORES.ACTIVITY_LOGS);

      let completedWf = null;
      if (completeStepFlag) {
        const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
        const step = await db._promisify(stepStore.get(updated.workflowStepId));
        if (step) {
          const updatedStep = {
            ...step,
            status: 'Completed',
            startedAt: step.startedAt || updated.startedAt,
            completedAt: nowIso,
            blockedReason: '',
            updatedAt: nowIso
          };
          stepStore.put(updatedStep);
          completedWf = await recalcAndPutWorkflow(tx, step.workflowId, updatedStep);

          actStore.add(buildActivityRecord({
            jobId: updated.jobId,
            jobCode: updated.jobCode,
            jobTitle: updated.jobTitle,
            workflowInstanceId: updated.workflowInstanceId,
            workflowStepId: updated.workflowStepId,
            timeSessionId: updated.id,
            eventType: 'Workflow Step Completed',
            description: `Completed step ${step.stepNumber} "${step.title}".`,
            durationSeconds: updated.activeDurationSeconds,
            designerId
          }));

          if (completedWf?.status === 'Completed') {
            actStore.add(buildActivityRecord({
              jobId: updated.jobId,
              jobCode: updated.jobCode,
              jobTitle: updated.jobTitle,
              workflowInstanceId: completedWf.id,
              eventType: 'Workflow Completed',
              description: `All mandatory steps completed in "${completedWf.name}".`,
              designerId
            }));
          }
        }
      }

      actStore.add(buildActivityRecord({
        jobId: updated.jobId,
        jobCode: updated.jobCode,
        jobTitle: updated.jobTitle,
        workflowInstanceId: updated.workflowInstanceId,
        workflowStepId: updated.workflowStepId,
        timeSessionId: updated.id,
        eventType: 'Timer Completed',
        description: `Completed timer for step ${updated.stepNumber} "${updated.stepTitle}".`,
        durationSeconds: updated.activeDurationSeconds,
        designerId,
        metadata: {
          activeDurationSeconds: updated.activeDurationSeconds,
          pausedDurationSeconds: updated.pausedDurationSeconds
        }
      }));
    }
  );

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'complete', session: updated });
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'step-completed', jobId: updated.jobId });
  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'timer-complete', jobId: updated.jobId });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.jobId });
  return updated;
}

/**
 * Cancel an active or inconsistent timer session safely (retains record as Cancelled).
 */
export async function cancelActiveTimer(sessionId, reason = 'Cancelled by user') {
  const session = await db.get(STORES.TIME_SESSIONS, sessionId);
  if (!session) throw new Error('Timer session not found.');

  const nowIso = new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();
  const designerId = currentDesignerId();

  const { activeSegs, pauseSegs } = closeOpenSegments(session, nowIso);
  const updated = {
    ...session,
    status: 'Cancelled',
    completedAt: nowIso,
    sessionSegments: activeSegs,
    pauseSegments: pauseSegs,
    endedReason: reason,
    updatedAt: nowIso
  };
  const { activeMs, pausedMs } = computeSessionDurationsMs(updated, nowMs);
  updated.activeDurationSeconds = Math.round(activeMs / 1000);
  updated.pausedDurationSeconds = Math.round(pausedMs / 1000);

  await db.runTransaction([STORES.TIME_SESSIONS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.TIME_SESSIONS).put(updated);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.jobId,
      jobCode: updated.jobCode,
      jobTitle: updated.jobTitle,
      workflowInstanceId: updated.workflowInstanceId,
      workflowStepId: updated.workflowStepId,
      timeSessionId: updated.id,
      eventType: 'Timer Cancelled',
      description: `Cancelled timer session for step ${updated.stepNumber} "${updated.stepTitle}" — ${reason}.`,
      durationSeconds: updated.activeDurationSeconds,
      designerId
    }));
  });

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'cancel', session: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.jobId });
  return updated;
}

/**
 * Adjust a completed time session manually while preserving original snapshot & full before/after audit log.
 */
export async function adjustTimeSession(sessionId, { workingDate, startTime, endTime, durationMinutes, reason }) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('An adjustment reason is required.');

  const session = await db.get(STORES.TIME_SESSIONS, sessionId);
  if (!session) throw new Error('Time session not found.');

  if (!workingDate || !/^\d{4}-\d{2}-\d{2}$/.test(workingDate)) {
    throw new Error('Select a valid working date.');
  }
  const startMs = parseLocalDateTimeMs(workingDate, startTime || '09:00');
  const endMs = parseLocalDateTimeMs(workingDate, endTime || '09:30');
  if (startMs === null || endMs === null) {
    throw new Error('Enter valid start and end times.');
  }

  let correctedDurationSeconds = Math.round(Number(durationMinutes) * 60);
  let effectiveEndMs = endMs;
  if (!Number.isFinite(correctedDurationSeconds) || correctedDurationSeconds <= 0) {
    if (endMs <= startMs) {
      throw new Error('End time must be after start time (or enter a valid duration in minutes).');
    }
    correctedDurationSeconds = Math.round((endMs - startMs) / 1000);
  } else {
    effectiveEndMs = startMs + correctedDurationSeconds * 1000;
  }

  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();

  const beforeState = {
    date: session.date,
    startedAt: session.startedAt,
    completedAt: session.completedAt,
    activeDurationSeconds: session.activeDurationSeconds,
    pausedDurationSeconds: session.pausedDurationSeconds
  };

  const originalSnapshot = session.originalSnapshot || {
    ...beforeState,
    sessionSegments: getSessionSegments(session)
  };

  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(effectiveEndMs).toISOString();

  const afterState = {
    date: workingDate,
    startedAt: startIso,
    completedAt: endIso,
    activeDurationSeconds: correctedDurationSeconds,
    pausedDurationSeconds: 0
  };

  const updated = {
    ...session,
    date: workingDate,
    startedAt: startIso,
    completedAt: endIso,
    activeDurationSeconds: correctedDurationSeconds,
    pausedDurationSeconds: 0,
    sessionSegments: [{ start: startIso, end: endIso }],
    pauseSegments: [],
    isManuallyAdjusted: true,
    adjustmentReason: cleanReason,
    originalSnapshot,
    adjustmentHistory: [
      ...(session.adjustmentHistory || []),
      {
        adjustedAt: nowIso,
        adjustedBy: designerId,
        before: beforeState,
        after: afterState,
        reason: cleanReason
      }
    ],
    updatedAt: nowIso
  };

  await db.runTransaction([STORES.TIME_SESSIONS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.TIME_SESSIONS).put(updated);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.jobId,
      jobCode: updated.jobCode,
      jobTitle: updated.jobTitle,
      workflowInstanceId: updated.workflowInstanceId,
      workflowStepId: updated.workflowStepId,
      timeSessionId: updated.id,
      eventType: 'Time Manually Adjusted',
      description: `Adjusted time for step ${updated.stepNumber} "${updated.stepTitle}" from ${Math.round((beforeState.activeDurationSeconds || 0) / 60)}m to ${Math.round(correctedDurationSeconds / 60)}m — Reason: ${cleanReason}.`,
      durationSeconds: correctedDurationSeconds,
      isManuallyAdjusted: true,
      designerId,
      metadata: { before: beforeState, after: afterState, reason: cleanReason }
    }));
  });

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'adjusted', session: updated });
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'time-adjusted', jobId: updated.jobId });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.jobId });
  return updated;
}
