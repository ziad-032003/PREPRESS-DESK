/**
 * PREPRESS DESK — activity-service.js
 * Centralized append-only Activity Log Engine (single shared activityLogs store).
 * Supports automatic categorization across Job, Workflow, Timer, Approval, Attachment & Manual Notes.
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import { generateId, toLocalDateKey, localDateTimeToIso } from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';

/**
 * Derive activity category cleanly from eventType so Phase 1–3 records classify automatically.
 * @param {string} eventType
 * @param {string} [source]
 * @returns {'job'|'workflow'|'timer'|'approval'|'attachment'|'manual'}
 */
export function inferActivityCategory(eventType, source = 'system') {
  if (source === 'manual') return 'manual';
  const t = String(eventType || '').toLowerCase();
  if (t.includes('manual activity note')) return 'manual';
  if (t.includes('timer') || t.includes('time manually adjusted')) return 'timer';
  if (t.includes('approval') || t.includes('approved') || t.includes('rejected') || t.includes('resubmitted') || t.includes('ctp stage')) return 'approval';
  if (t.includes('attachment')) return 'attachment';
  if (t.includes('schedule') || t.includes('deadline') || t.includes('overdue') || t.includes('notification')) return 'job';
  if (t.includes('workflow') || t.includes('step')) return 'workflow';
  return 'job';
}

/**
 * Build a normalized activity log record object (usable inside multi-store transactions).
 * @param {object} entry
 * @returns {object}
 */
export function buildActivityRecord(entry) {
  const now = entry.timestamp ? new Date(entry.timestamp) : new Date();
  const safeNow = Number.isNaN(now.getTime()) ? new Date() : now;
  const iso = safeNow.toISOString();
  const eventType = String(entry.eventType || 'Activity');
  const source = entry.source || 'system';
  const category = entry.category || inferActivityCategory(eventType, source);

  return {
    id: generateId('act'),
    activityId: `ACT-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    jobId: entry.jobId ?? null,
    jobCode: entry.jobCode || '',
    jobTitle: entry.jobTitle || '',
    workflowInstanceId: entry.workflowInstanceId ?? null,
    workflowStepId: entry.workflowStepId ?? null,
    timeSessionId: entry.timeSessionId ?? null,
    designerId: entry.designerId || state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID,
    category,
    eventType,
    title: String(entry.title || eventType),
    description: String(entry.description || ''),
    date: entry.date || toLocalDateKey(safeNow),
    timestamp: iso,
    durationSeconds: typeof entry.durationSeconds === 'number' ? Math.max(0, Math.round(entry.durationSeconds)) : null,
    isManuallyAdjusted: Boolean(entry.isManuallyAdjusted),
    metadata: entry.metadata || {},
    source,
    createdAt: new Date().toISOString()
  };
}

/**
 * Append a new chronological activity log entry (never overwrites prior entries).
 * @param {object} entry
 * @returns {Promise<object>}
 */
export async function logActivity(entry) {
  const record = buildActivityRecord(entry);
  await db.add(STORES.ACTIVITY_LOGS, record);
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, record);
  return record;
}

/**
 * Add a permanent manual activity note tied to a job (and optional workflow step).
 */
export async function addManualActivityNote({
  job,
  workflowInstanceId = null,
  workflowStepId = null,
  stepTitle = '',
  title,
  description,
  localDate,
  localTime
}) {
  const cleanTitle = String(title || '').trim();
  const cleanDesc = String(description || '').trim();
  if (!cleanTitle) throw new Error('Note title is required.');
  if (!cleanDesc) throw new Error('Note description is required.');

  const dateKey = localDate || toLocalDateKey();
  const iso = localDateTimeToIso(dateKey, localTime || '12:00') || new Date().toISOString();

  return logActivity({
    jobId: job.id,
    jobCode: job.jobId,
    jobTitle: job.title,
    workflowInstanceId,
    workflowStepId: workflowStepId || null,
    category: 'manual',
    source: 'manual',
    eventType: 'Manual Activity Note Added',
    title: cleanTitle,
    description: cleanDesc,
    date: dateKey,
    timestamp: iso,
    metadata: { stepTitle }
  });
}

/**
 * Retrieve latest activity log entries ordered newest-first.
 * @param {number} [limit=10]
 * @returns {Promise<object[]>}
 */
export async function getRecentActivities(limit = 10) {
  const logs = await db.getAll(STORES.ACTIVITY_LOGS);
  return logs
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
    .slice(0, limit);
}

/**
 * Retrieve all activity log entries strictly belonging to one job record ID.
 * @param {string} jobRecordId
 * @param {'desc'|'asc'} [sortDir='desc']
 * @returns {Promise<object[]>}
 */
export async function getActivitiesByJobId(jobRecordId, sortDir = 'desc') {
  const logs = await db.getAllByIndex(STORES.ACTIVITY_LOGS, 'jobId', jobRecordId);
  return logs.sort((a, b) => (
    sortDir === 'asc'
      ? String(a.timestamp).localeCompare(String(b.timestamp))
      : String(b.timestamp).localeCompare(String(a.timestamp))
  ));
}

/**
 * Retrieve all activity log entries for a specific local calendar date YYYY-MM-DD.
 * @param {string} dateKey
 * @returns {Promise<object[]>}
 */
export async function getActivitiesForDate(dateKey) {
  const logs = await db.getAllByIndex(STORES.ACTIVITY_LOGS, 'date', dateKey);
  return logs.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
}

/**
 * Retrieve all activity log entries within an inclusive YYYY-MM-DD local date range.
 */
export async function getActivitiesInRange(startDate, endDate) {
  const logs = await db.getAll(STORES.ACTIVITY_LOGS);
  return logs
    .filter((a) => a.date >= startDate && a.date <= endDate)
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
}

/**
 * Count total activity log records.
 * @returns {Promise<number>}
 */
export async function getActivityCount() {
  return db.count(STORES.ACTIVITY_LOGS);
}
