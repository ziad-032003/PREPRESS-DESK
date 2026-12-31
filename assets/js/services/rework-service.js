/**
 * PREPRESS DESK — rework-service.js
 * Post-Completion Correction & Rework Tracking Engine.
 * - Automatic monotonic RW-YYYY-0001 reference numbering (never reused)
 * - Multiple correction/rework records under one original job (never creates a new original job)
 * - Specific affected colour / plate multi-entry tracking (e.g., Black, PMS 185 C)
 * - Full chronological reworkHistory audit with previous/new values
 * - Separate rework timer tracking using timeSessions (reworkId set) under the single-active-timer rule
 * - NEVER modifies original job status, completedAt, actualCompletedAt, or original workflow!
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import {
  generateId,
  toLocalDateKey,
  localDateTimeToIso
} from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import { buildActivityRecord } from './activity-service.js';
import { getActiveOrPausedSessions, computeSessionDurationsMs } from './timer-service.js';

export const CORRECTION_TYPES = Object.freeze([
  'Artwork Correction',
  'Text / Spelling Correction',
  'Colour Correction',
  'Dieline Correction',
  'Imposition / Setup Correction',
  'CTP Plate Re-output',
  'Plate Replacement',
  'Printing Setup Correction',
  'Other'
]);

export const REWORK_STATUSES = Object.freeze([
  'Requested',
  'In Progress',
  'On Hold',
  'Completed',
  'Cancelled'
]);

export const COMMON_COLOURS = Object.freeze([
  'Cyan',
  'Magenta',
  'Yellow',
  'Black',
  'PMS 185 C',
  'White',
  'Varnish'
]);

function currentDesignerId() {
  return state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
}

function formatReworkRef(year, num) {
  return `RW-${year}-${String(num).padStart(4, '0')}`;
}

function findMaxReworkSeqForYear(records, year) {
  const rx = new RegExp(`^RW-${year}-(\\d+)$`);
  let max = 0;
  for (const r of records) {
    const m = rx.exec(String(r.reworkRefNo || ''));
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}

export async function previewNextReworkRef(year = new Date().getFullYear()) {
  const [seqRec, all] = await Promise.all([
    db.get(STORES.SETTINGS, 'reworkIdSequences'),
    db.getAll(STORES.REWORK_RECORDS)
  ]);
  const stored = Number(seqRec?.value?.[String(year)] || 0);
  const maxExisting = findMaxReworkSeqForYear(all, year);
  return formatReworkRef(year, Math.max(stored, maxExisting) + 1);
}

function normalizeColours(input) {
  const arr = Array.isArray(input)
    ? input
    : String(input || '').split(',');
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function buildReworkHistoryEntry({
  reworkId,
  reworkRefNo,
  originalJobId,
  jobCode,
  jobBagNo,
  eventType,
  description,
  previousValue = '',
  newValue = '',
  designerId = currentDesignerId()
}) {
  const now = new Date();
  return {
    id: generateId('rwh'),
    reworkId,
    reworkRefNo,
    originalJobId,
    jobCode: jobCode || '',
    jobBagNo: jobBagNo || '',
    eventType,
    previousValue: String(previousValue ?? ''),
    newValue: String(newValue ?? ''),
    description: String(description || ''),
    date: toLocalDateKey(now),
    timestamp: now.toISOString(),
    createdBy: designerId
  };
}

/**
 * Create a new post-completion correction / rework record linked to an existing job.
 * Preserves the original job's status, completion timestamp, and workflow untouched!
 */
export async function createReworkRecord(job, input = {}) {
  if (!job?.id) throw new Error('Original job record is required.');
  const correctionType = String(input.correctionType || '').trim();
  if (!CORRECTION_TYPES.includes(correctionType)) {
    throw new Error('Select a valid correction / rework type.');
  }
  const description = String(input.description || '').trim();
  if (!description) throw new Error('Correction description is required.');
  const requestedBy = String(input.requestedBy || '').trim();
  if (!requestedBy) throw new Error('Requested By is required.');

  const affectedColours = normalizeColours(input.affectedColours);
  const priority = ['Normal', 'High', 'Urgent', 'Critical'].includes(input.priority) ? input.priority : 'Normal';
  const status = REWORK_STATUSES.includes(input.status) ? input.status : 'Requested';
  const receivedDate = input.receivedDate || toLocalDateKey();
  const receivedTime = input.receivedTime || new Date().toTimeString().slice(0, 5);
  const receivedAt = localDateTimeToIso(receivedDate, receivedTime) || new Date().toISOString();
  const year = new Date().getFullYear();
  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();
  const reworkId = generateId('rw');

  const created = await db.runTransaction(
    [STORES.SETTINGS, STORES.REWORK_RECORDS, STORES.REWORK_HISTORY, STORES.ACTIVITY_LOGS],
    'readwrite',
    async (tx) => {
      const settingsStore = tx.objectStore(STORES.SETTINGS);
      const rwStore = tx.objectStore(STORES.REWORK_RECORDS);
      const histStore = tx.objectStore(STORES.REWORK_HISTORY);
      const actStore = tx.objectStore(STORES.ACTIVITY_LOGS);

      const seqRec = await db._promisify(settingsStore.get('reworkIdSequences'));
      const existingAll = (await db._promisify(rwStore.getAll())) || [];
      const existingRefs = new Set(existingAll.map((r) => r.reworkRefNo));
      const seqMap = { ...(seqRec?.value || {}) };
      const yrKey = String(year);
      let nextNum = Math.max(Number(seqMap[yrKey] || 0), findMaxReworkSeqForYear(existingAll, year)) + 1;
      let refNo = formatReworkRef(year, nextNum);
      while (existingRefs.has(refNo)) {
        nextNum += 1;
        refNo = formatReworkRef(year, nextNum);
      }
      seqMap[yrKey] = nextNum;
      settingsStore.put({ key: 'reworkIdSequences', label: 'Rework Reference Sequences', value: seqMap, updatedAt: nowIso });

      const record = {
        id: reworkId,
        reworkRefNo: refNo,
        originalJobId: job.id,
        jobCode: job.jobId,
        jobTitle: job.title,
        jobBagNo: job.jobBagNo || '',
        groupId: job.groupId || null,
        correctionType,
        description,
        reason: String(input.reason || '').trim(),
        affectedColours,
        requestedBy,
        receivedDate,
        receivedTime,
        receivedAt,
        priority,
        status,
        startedAt: input.startedAt || (status === 'In Progress' ? nowIso : null),
        completedAt: input.completedAt || (status === 'Completed' ? nowIso : null),
        remarks: String(input.remarks || '').trim(),
        attachmentRefs: Array.isArray(input.attachmentRefs) ? input.attachmentRefs : [],
        recordState: 'active',
        designerId,
        createdBy: designerId,
        updatedBy: designerId,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      rwStore.add(record);
      histStore.add(buildReworkHistoryEntry({
        reworkId,
        reworkRefNo: refNo,
        originalJobId: job.id,
        jobCode: job.jobId,
        jobBagNo: job.jobBagNo || '',
        eventType: 'Record Created',
        newValue: `${correctionType} (${status})`,
        description: `Created rework ${refNo} for ${job.jobId}: ${description}${affectedColours.length ? ` [Colours: ${affectedColours.join(', ')}]` : ''}.`,
        designerId
      }));
      histStore.add(buildReworkHistoryEntry({
        reworkId,
        reworkRefNo: refNo,
        originalJobId: job.id,
        jobCode: job.jobId,
        jobBagNo: job.jobBagNo || '',
        eventType: 'Request Received',
        newValue: `${receivedDate} ${receivedTime}`,
        description: `Requested by ${requestedBy}. Original job status (${job.status}) preserved.`,
        designerId
      }));

      actStore.add(buildActivityRecord({
        jobId: job.id,
        jobCode: job.jobId,
        jobTitle: job.title,
        category: 'job',
        eventType: 'Rework Created',
        description: `Added ${refNo} (${correctionType}) — ${description}${affectedColours.length ? ` · Colours: ${affectedColours.join(', ')}` : ''}.`,
        designerId,
        metadata: { reworkId, reworkRefNo: refNo, correctionType, affectedColours }
      }));

      return record;
    }
  );

  events.emit(APP_EVENTS.REWORK_CHANGED, { action: 'create', rework: created });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: job.id, reworkId: created.id });
  return created;
}

/**
 * Update an existing rework record and write exact before/after audit entries to reworkHistory.
 */
export async function updateReworkRecord(reworkId, patch = {}) {
  const existing = await db.get(STORES.REWORK_RECORDS, reworkId);
  if (!existing) throw new Error('Rework record not found.');

  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();
  const nextColours = patch.affectedColours !== undefined
    ? normalizeColours(patch.affectedColours)
    : (existing.affectedColours || []);
  const nextStatus = patch.status && REWORK_STATUSES.includes(patch.status) ? patch.status : existing.status;

  const updated = {
    ...existing,
    correctionType: patch.correctionType && CORRECTION_TYPES.includes(patch.correctionType) ? patch.correctionType : existing.correctionType,
    description: patch.description !== undefined ? String(patch.description).trim() : existing.description,
    reason: patch.reason !== undefined ? String(patch.reason).trim() : existing.reason,
    affectedColours: nextColours,
    requestedBy: patch.requestedBy !== undefined ? String(patch.requestedBy).trim() : existing.requestedBy,
    priority: patch.priority && ['Normal', 'High', 'Urgent', 'Critical'].includes(patch.priority) ? patch.priority : existing.priority,
    status: nextStatus,
    startedAt: patch.startedAt !== undefined ? patch.startedAt : (nextStatus === 'In Progress' && !existing.startedAt ? nowIso : existing.startedAt),
    completedAt: patch.completedAt !== undefined ? patch.completedAt : (nextStatus === 'Completed' && !existing.completedAt ? nowIso : existing.completedAt),
    remarks: patch.remarks !== undefined ? String(patch.remarks).trim() : existing.remarks,
    updatedBy: designerId,
    updatedAt: nowIso
  };

  const historyEntries = [];
  if (existing.status !== updated.status) {
    const evType = updated.status === 'Completed'
      ? 'Work Completed'
      : updated.status === 'Cancelled'
        ? 'Correction Cancelled'
        : updated.status === 'In Progress' && !existing.startedAt
          ? 'Work Started'
          : 'Status Changed';
    historyEntries.push(buildReworkHistoryEntry({
      reworkId: existing.id,
      reworkRefNo: existing.reworkRefNo,
      originalJobId: existing.originalJobId,
      jobCode: existing.jobCode,
      jobBagNo: existing.jobBagNo,
      eventType: evType,
      previousValue: existing.status,
      newValue: updated.status,
      description: `Status changed from "${existing.status}" to "${updated.status}".`,
      designerId
    }));
  }

  const prevCols = (existing.affectedColours || []).join(', ');
  const newCols = (updated.affectedColours || []).join(', ');
  if (prevCols !== newCols) {
    historyEntries.push(buildReworkHistoryEntry({
      reworkId: existing.id,
      reworkRefNo: existing.reworkRefNo,
      originalJobId: existing.originalJobId,
      jobCode: existing.jobCode,
      jobBagNo: existing.jobBagNo,
      eventType: 'Affected Colour Changed',
      previousValue: prevCols || 'None',
      newValue: newCols || 'None',
      description: `Affected colours updated from "${prevCols || 'None'}" to "${newCols || 'None'}".`,
      designerId
    }));
  }

  if (String(existing.remarks || '') !== String(updated.remarks || '')) {
    historyEntries.push(buildReworkHistoryEntry({
      reworkId: existing.id,
      reworkRefNo: existing.reworkRefNo,
      originalJobId: existing.originalJobId,
      jobCode: existing.jobCode,
      jobBagNo: existing.jobBagNo,
      eventType: 'Remarks Added',
      previousValue: existing.remarks || '',
      newValue: updated.remarks || '',
      description: `Updated remarks on ${existing.reworkRefNo}.`,
      designerId
    }));
  }

  await db.runTransaction([STORES.REWORK_RECORDS, STORES.REWORK_HISTORY, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.REWORK_RECORDS).put(updated);
    const histStore = tx.objectStore(STORES.REWORK_HISTORY);
    for (const h of historyEntries) histStore.add(h);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.originalJobId,
      jobCode: updated.jobCode,
      jobTitle: updated.jobTitle,
      eventType: existing.status !== updated.status && updated.status === 'Completed' ? 'Rework Completed' : 'Rework Updated',
      description: `Updated ${updated.reworkRefNo} (${updated.correctionType}) — Status: ${updated.status}.`,
      designerId,
      metadata: { reworkId: updated.id, reworkRefNo: updated.reworkRefNo }
    }));
  });

  events.emit(APP_EVENTS.REWORK_CHANGED, { action: 'update', rework: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.originalJobId, reworkId: updated.id });
  return updated;
}

/* ==========================================================================
   Separate Rework Timer Controls (One Active Timer Rule)
   ========================================================================== */

export async function startReworkTimer(reworkId) {
  const rw = await db.get(STORES.REWORK_RECORDS, reworkId);
  if (!rw) throw new Error('Rework record not found.');

  const activeList = await getActiveOrPausedSessions();
  const existing = activeList[0] || null;
  if (existing && existing.reworkId === reworkId && existing.status === 'Running') return existing;
  if (existing && existing.reworkId !== reworkId) {
    const err = new Error('Another timer session is already active. Pause or complete it before starting this rework timer.');
    err.code = 'TIMER_CONFLICT';
    err.existingSession = existing;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();
  const designerId = currentDesignerId();

  if (existing && existing.reworkId === reworkId && existing.status === 'Paused') {
    const pauseSegs = (existing.pauseSegments || []).map((seg) => (!seg.end ? { ...seg, end: nowIso } : { ...seg }));
    const activeSegs = [...(existing.sessionSegments || []), { start: nowIso, end: null }];
    const resumed = { ...existing, status: 'Running', resumedAt: nowIso, pauseSegments: pauseSegs, sessionSegments: activeSegs, updatedAt: nowIso };
    await db.runTransaction([STORES.TIME_SESSIONS, STORES.REWORK_RECORDS, STORES.REWORK_HISTORY], 'readwrite', async (tx) => {
      tx.objectStore(STORES.TIME_SESSIONS).put(resumed);
      tx.objectStore(STORES.REWORK_RECORDS).put({ ...rw, status: 'In Progress', updatedAt: nowIso });
      tx.objectStore(STORES.REWORK_HISTORY).add(buildReworkHistoryEntry({
        reworkId: rw.id, reworkRefNo: rw.reworkRefNo, originalJobId: rw.originalJobId,
        jobCode: rw.jobCode, jobBagNo: rw.jobBagNo, eventType: 'Work Resumed',
        description: `Resumed rework timer on ${rw.reworkRefNo}.`, designerId
      }));
    });
    events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'resume', session: resumed });
    events.emit(APP_EVENTS.REWORK_CHANGED, { action: 'timer-resume', reworkId });
    return resumed;
  }

  const session = {
    id: generateId('ts'),
    jobId: rw.originalJobId,
    jobCode: rw.jobCode,
    jobTitle: rw.jobTitle,
    jobType: `Rework: ${rw.correctionType}`,
    jobBagNo: rw.jobBagNo || '',
    workflowInstanceId: null,
    workflowStepId: null,
    reworkId: rw.id,
    reworkRefNo: rw.reworkRefNo,
    stepNumber: 0,
    stepTitle: `${rw.reworkRefNo} — ${rw.correctionType}`,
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
    createdAt: nowIso,
    updatedAt: nowIso
  };

  await db.runTransaction([STORES.TIME_SESSIONS, STORES.REWORK_RECORDS, STORES.REWORK_HISTORY], 'readwrite', async (tx) => {
    tx.objectStore(STORES.TIME_SESSIONS).add(session);
    tx.objectStore(STORES.REWORK_RECORDS).put({ ...rw, status: 'In Progress', startedAt: rw.startedAt || nowIso, updatedAt: nowIso });
    tx.objectStore(STORES.REWORK_HISTORY).add(buildReworkHistoryEntry({
      reworkId: rw.id, reworkRefNo: rw.reworkRefNo, originalJobId: rw.originalJobId,
      jobCode: rw.jobCode, jobBagNo: rw.jobBagNo, eventType: 'Work Started',
      description: `Started rework timer on ${rw.reworkRefNo}.`, designerId
    }));
  });

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'start', session });
  events.emit(APP_EVENTS.REWORK_CHANGED, { action: 'timer-start', reworkId });
  return session;
}

export async function pauseReworkTimer(reworkId) {
  const rw = await db.get(STORES.REWORK_RECORDS, reworkId);
  const sessions = await db.getAllByIndex(STORES.TIME_SESSIONS, 'reworkId', reworkId);
  const active = sessions.find((s) => s.status === 'Running');
  if (!active || !rw) return null;

  const nowIso = new Date().toISOString();
  const activeSegs = (active.sessionSegments || []).map((seg) => (!seg.end ? { ...seg, end: nowIso } : { ...seg }));
  const pauseSegs = [...(active.pauseSegments || []), { start: nowIso, end: null }];
  const draft = { ...active, status: 'Paused', pausedAt: nowIso, sessionSegments: activeSegs, pauseSegments: pauseSegs, updatedAt: nowIso };
  const { activeMs, pausedMs } = computeSessionDurationsMs(draft, Date.now());
  draft.activeDurationSeconds = Math.round(activeMs / 1000);
  draft.pausedDurationSeconds = Math.round(pausedMs / 1000);

  await db.runTransaction([STORES.TIME_SESSIONS, STORES.REWORK_RECORDS, STORES.REWORK_HISTORY], 'readwrite', async (tx) => {
    tx.objectStore(STORES.TIME_SESSIONS).put(draft);
    tx.objectStore(STORES.REWORK_RECORDS).put({ ...rw, status: 'On Hold', updatedAt: nowIso });
    tx.objectStore(STORES.REWORK_HISTORY).add(buildReworkHistoryEntry({
      reworkId: rw.id, reworkRefNo: rw.reworkRefNo, originalJobId: rw.originalJobId,
      jobCode: rw.jobCode, jobBagNo: rw.jobBagNo, eventType: 'Work Paused',
      description: `Paused rework timer on ${rw.reworkRefNo} (${draft.activeDurationSeconds}s active).`
    }));
  });

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'pause', session: draft });
  events.emit(APP_EVENTS.REWORK_CHANGED, { action: 'timer-pause', reworkId });
  return draft;
}

export async function completeReworkTimer(reworkId, { markCompleted = true } = {}) {
  const rw = await db.get(STORES.REWORK_RECORDS, reworkId);
  if (!rw) throw new Error('Rework record not found.');
  const sessions = await db.getAllByIndex(STORES.TIME_SESSIONS, 'reworkId', reworkId);
  const active = sessions.find((s) => s.status === 'Running' || s.status === 'Paused');
  const nowIso = new Date().toISOString();

  await db.runTransaction([STORES.TIME_SESSIONS, STORES.REWORK_RECORDS, STORES.REWORK_HISTORY], 'readwrite', async (tx) => {
    if (active) {
      const activeSegs = (active.sessionSegments || []).map((seg) => (!seg.end ? { ...seg, end: nowIso } : { ...seg }));
      const pauseSegs = (active.pauseSegments || []).map((seg) => (!seg.end ? { ...seg, end: nowIso } : { ...seg }));
      const doneSession = { ...active, status: 'Completed', completedAt: nowIso, sessionSegments: activeSegs, pauseSegments: pauseSegs, updatedAt: nowIso };
      const { activeMs, pausedMs } = computeSessionDurationsMs(doneSession, Date.now());
      doneSession.activeDurationSeconds = Math.round(activeMs / 1000);
      doneSession.pausedDurationSeconds = Math.round(pausedMs / 1000);
      tx.objectStore(STORES.TIME_SESSIONS).put(doneSession);
    }
    if (markCompleted) {
      tx.objectStore(STORES.REWORK_RECORDS).put({ ...rw, status: 'Completed', startedAt: rw.startedAt || nowIso, completedAt: nowIso, updatedAt: nowIso });
      tx.objectStore(STORES.REWORK_HISTORY).add(buildReworkHistoryEntry({
        reworkId: rw.id, reworkRefNo: rw.reworkRefNo, originalJobId: rw.originalJobId,
        jobCode: rw.jobCode, jobBagNo: rw.jobBagNo, eventType: 'Work Completed',
        previousValue: rw.status, newValue: 'Completed',
        description: active ? `Completed rework timer & marked ${rw.reworkRefNo} Completed.` : `Marked ${rw.reworkRefNo} Completed manually (no timer recorded).`
      }));
    }
  });

  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'complete', reworkId });
  events.emit(APP_EVENTS.REWORK_CHANGED, { action: 'complete', reworkId });
}

/* ==========================================================================
   Queries & Dashboard Counts
   ========================================================================== */

export async function getAllReworkRecords({ includeDeleted = false } = {}) {
  const [records, sessions] = await Promise.all([
    db.getAll(STORES.REWORK_RECORDS),
    db.getAll(STORES.TIME_SESSIONS)
  ]);

  const secsByRework = new Map();
  const activeByRework = new Map();
  const nowMs = Date.now();
  for (const s of sessions) {
    if (!s.reworkId || s.status === 'Cancelled') continue;
    const { activeMs } = computeSessionDurationsMs(s, nowMs);
    secsByRework.set(s.reworkId, (secsByRework.get(s.reworkId) || 0) + Math.round(activeMs / 1000));
    if (s.status === 'Running' || s.status === 'Paused') activeByRework.set(s.reworkId, s);
  }

  return records
    .filter((r) => includeDeleted || r.recordState !== 'deleted')
    .map((r) => ({
      ...r,
      trackedSeconds: secsByRework.get(r.id) || 0,
      activeSession: activeByRework.get(r.id) || null
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function getReworkRecordsForJob(jobId) {
  const all = await getAllReworkRecords();
  return all.filter((r) => r.originalJobId === jobId);
}

export async function getReworkHistory(reworkId) {
  const rows = await db.getAllByIndex(STORES.REWORK_HISTORY, 'reworkId', reworkId);
  return rows.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
}

export async function getReworkDashboardCounts() {
  const all = await getAllReworkRecords();
  return {
    totalCorrections: all.length,
    activeReworks: all.filter((r) => ['Requested', 'In Progress', 'On Hold'].includes(r.status)).length,
    completedReworks: all.filter((r) => r.status === 'Completed').length,
    plateReoutputs: all.filter((r) => r.correctionType === 'CTP Plate Re-output').length
  };
}
