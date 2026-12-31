/**
 * PREPRESS DESK — job-service.js
 * Complete Phase 2 Job Management Service backed by IndexedDB:
 * atomic sequential Job ID generation (PP-YYYY-0001), CRUD, status transitions,
 * duplicate preparation, archive/restore, reopen, filtering/sorting & live KPI metrics.
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import {
  generateId,
  toLocalDateKey,
  toLocalMonthKey,
  localDateTimeToIso,
  getEffectiveDeadlineMs,
  isJobOverdue,
  formatJobCode,
  getDeadlineState,
  isJobDueTomorrow,
  isJobDueThisWeek,
  getScheduledMs
} from '../core/utilities.js';
import { validateJobInput, validateAttachmentInput } from '../core/validation.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import { buildActivityRecord } from './activity-service.js';
import { buildAttachmentRecord } from './attachment-service.js';
import { getJobSettings } from './settings-service.js';
import {
  matchTemplateForJob,
  buildWorkflowSnapshot,
  checkJobCompletionEligibility
} from './workflow-service.js';
import {
  normalizeJobBagDisplay,
  findOrCreateGroupInTx,
  reconcileGroupMembershipInTx
} from './job-bag-service.js';
import { recordDeletedAudit } from './excel-sync-service.js';

const PRIORITY_RANK = Object.freeze({
  Critical: 4,
  Urgent: 3,
  High: 2,
  Normal: 1
});

/**
 * Extract the maximum numeric suffix used for a given prefix and year across existing job records.
 */
function findMaxSequenceForYear(jobs, prefix, year) {
  const escapedPrefix = String(prefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`^${escapedPrefix}-${year}-(\\d+)$`);
  let max = 0;
  for (const job of jobs) {
    const match = regex.exec(String(job.jobId || ''));
    if (match) {
      const n = parseInt(match[1], 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}

/**
 * Preview the next sequential Job ID WITHOUT reserving/incrementing the persistent counter.
 * Actual reservation happens atomically inside createJob()'s readwrite transaction.
 * @param {number} [year=new Date().getFullYear()]
 * @returns {Promise<string>}
 */
export async function previewNextJobId(year = new Date().getFullYear()) {
  const [{ value: jobSettings }, seqRec, allJobs] = await Promise.all([
    getJobSettings(),
    db.get(STORES.SETTINGS, 'jobIdSequences'),
    db.getAll(STORES.JOBS)
  ]);

  const prefix = jobSettings.jobIdPrefix || 'PP';
  const storedSeq = Number(seqRec?.value?.[String(year)] || 0);
  const maxExisting = findMaxSequenceForYear(allJobs, prefix, year);
  const next = Math.max(storedSeq, maxExisting) + 1;
  return formatJobCode(prefix, year, next);
}

/**
 * Resolve final job type label, ID, and linked templateId (for Phase 3 readiness).
 */
function resolveJobType(data, jobTypes) {
  const rawType = String(data.jobType || '').trim();
  if (rawType === 'Other') {
    const customName = String(data.customJobType || '').trim();
    return {
      jobType: customName || 'Other',
      jobTypeId: 'jt-other',
      customJobType: customName,
      templateId: null
    };
  }
  const matched = jobTypes.find((jt) => jt.name === rawType || jt.id === data.jobTypeId);
  return {
    jobType: matched ? matched.name : rawType,
    jobTypeId: matched ? matched.id : null,
    customJobType: '',
    templateId: matched?.templateId || null
  };
}

/**
 * Resolve final job source label.
 */
function resolveJobSource(data) {
  const rawSource = String(data.source || '').trim();
  if (rawSource === 'Other') {
    return {
      source: String(data.customSource || '').trim() || 'Other',
      customSource: String(data.customSource || '').trim()
    };
  }
  return { source: rawSource, customSource: '' };
}

/**
 * Retrieve jobs from IndexedDB.
 * @param {{ includeArchived?: boolean, onlyArchived?: boolean }} [options]
 * @returns {Promise<object[]>}
 */
export async function getAllJobs({ includeArchived = false, onlyArchived = false } = {}) {
  const jobs = await db.getAll(STORES.JOBS);
  if (onlyArchived) return jobs.filter((job) => Boolean(job.isArchived));
  if (includeArchived) return jobs;
  return jobs.filter((job) => !job.isArchived);
}

/**
 * Retrieve a single job record by primary key ID.
 * @param {string} id
 * @returns {Promise<object|undefined>}
 */
export async function getJobById(id) {
  if (!id) return undefined;
  return db.get(STORES.JOBS, id);
}

/**
 * Create a new persistent job atomically inside a single IndexedDB transaction:
 * allocates sequential PP-YYYY-0001 ID, persists job, persists attachment references,
 * and logs a "Job Created" activity record.
 * @param {object} data
 * @param {object[]} [attachmentsInput=[]]
 * @returns {Promise<object>}
 */
export async function createJob(data, attachmentsInput = []) {
  const { value: jobSettings } = await getJobSettings();
  const requireJobBagNo = Boolean(jobSettings.statusPreferences?.requireJobBagNo);
  const check = validateJobInput(data, { requireJobBagNo });
  if (!check.valid) {
    const err = new Error('Please fix the highlighted fields before saving.');
    err.fieldErrors = check.errors;
    throw err;
  }

  // Validate any non-empty reference attachments if passed programmatically
  const cleanAttachments = [];
  for (let i = 0; i < attachmentsInput.length; i += 1) {
    const att = attachmentsInput[i];
    const hasAnyValue = Boolean(
      String(att.fileName || '').trim()
      || String(att.externalUrl || '').trim()
      || String(att.localPath || '').trim()
      || String(att.description || '').trim()
    );
    if (!hasAnyValue) continue;
    const attCheck = validateAttachmentInput(att);
    if (!attCheck.valid) {
      const firstErr = Object.values(attCheck.errors)[0];
      const err = new Error(`Attachment #${i + 1}: ${firstErr}`);
      err.attachmentErrorIndex = i;
      err.attachmentErrors = attCheck.errors;
      throw err;
    }
    cleanAttachments.push(att);
  }

  const prefix = jobSettings.jobIdPrefix || 'PP';
  const creationYear = new Date().getFullYear();
  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();
  const cleanJobBagNo = normalizeJobBagDisplay(data.jobBagNo);

  const resolvedType = resolveJobType(data, jobSettings.jobTypes);
  const resolvedSource = resolveJobSource(data);

  const receivedTime = data.receivedTime || '00:00';
  const receivedAt = localDateTimeToIso(data.receivedDate, receivedTime) || nowIso;

  const hasDeadline = Boolean(data.deadlineDate);
  const deadlineDate = hasDeadline ? data.deadlineDate : '';
  const deadlineTime = hasDeadline ? (data.deadlineTime || '') : '';
  const deadlineAt = hasDeadline
    ? getEffectiveDeadlineMs({ deadlineDate, deadlineTime })
    : null;

  const recordId = generateId('job');

  let workflowInitialized = false;
  let groupCreated = false;

  const createdJob = await db.runTransaction(
    [
      STORES.SETTINGS,
      STORES.JOBS,
      STORES.JOB_BAG_GROUPS,
      STORES.ATTACHMENTS,
      STORES.ACTIVITY_LOGS,
      STORES.WORKFLOW_TEMPLATES,
      STORES.WORKFLOW_INSTANCES,
      STORES.WORKFLOW_STEPS
    ],
    'readwrite',
    async (tx) => {
      const settingsStore = tx.objectStore(STORES.SETTINGS);
      const jobsStore = tx.objectStore(STORES.JOBS);
      const attStore = tx.objectStore(STORES.ATTACHMENTS);
      const actStore = tx.objectStore(STORES.ACTIVITY_LOGS);
      const tplStore = tx.objectStore(STORES.WORKFLOW_TEMPLATES);
      const wfInstStore = tx.objectStore(STORES.WORKFLOW_INSTANCES);
      const wfStepStore = tx.objectStore(STORES.WORKFLOW_STEPS);

      const seqRec = await db._promisify(settingsStore.get('jobIdSequences'));
      const existingJobs = await db._promisify(jobsStore.getAll());
      const allTemplates = await db._promisify(tplStore.getAll());
      const existingCodes = new Set((existingJobs || []).map((j) => j.jobId));

      const seqMap = { ...(seqRec?.value || {}) };
      const yearKey = String(creationYear);
      const storedSeq = Number(seqMap[yearKey] || 0);
      const maxExisting = findMaxSequenceForYear(existingJobs || [], prefix, creationYear);

      let nextNum = Math.max(storedSeq, maxExisting) + 1;
      let generatedCode = formatJobCode(prefix, creationYear, nextNum);
      while (existingCodes.has(generatedCode)) {
        nextNum += 1;
        generatedCode = formatJobCode(prefix, creationYear, nextNum);
      }

      seqMap[yearKey] = nextNum;
      settingsStore.put({
        key: 'jobIdSequences',
        label: 'Job ID Sequences',
        value: seqMap,
        updatedAt: nowIso
      });

      const matchResult = matchTemplateForJob(allTemplates || [], {
        templateId: resolvedType.templateId,
        jobTypeId: resolvedType.jobTypeId,
        jobType: resolvedType.jobType
      });

      const groupInfo = cleanJobBagNo
        ? await findOrCreateGroupInTx(tx, cleanJobBagNo, recordId, nowIso, designerId)
        : { groupId: null, jobBagNo: '', created: false };
      groupCreated = groupInfo.created;

      const jobRecord = {
        id: recordId,
        jobId: generatedCode,
        jobBagNo: groupInfo.jobBagNo,
        groupId: groupInfo.groupId,
        title: String(data.title).trim(),
        assignedBy: String(data.assignedBy).trim(),
        source: resolvedSource.source,
        customSource: resolvedSource.customSource,
        jobType: resolvedType.jobType,
        jobTypeId: resolvedType.jobTypeId,
        customJobType: resolvedType.customJobType,
        receivedDate: data.receivedDate,
        receivedTime,
        receivedAt,
        deadlineDate,
        deadlineTime,
        deadlineAt,
        priority: data.priority || 'Normal',
        status: 'Assigned',
        description: String(data.description || '').trim(),
        instructions: String(data.instructions || '').trim(),
        remarks: String(data.remarks || '').trim(),
        templateId: matchResult.template?.id || resolvedType.templateId || null,
        workflowSummary: {
          initialized: false,
          totalSteps: 0,
          completedSteps: 0,
          mandatoryTotal: 0,
          progressPercent: 0,
          unconfiguredReason: matchResult.reason || 'Workflow template not configured.'
        },
        isArchived: false,
        archivedAt: null,
        completedAt: null,
        lastCompletedAt: null,
        reopenCount: 0,
        revisionNumber: 1,
        duplicatedFromJobId: data.duplicatedFromJobId || null,
        duplicatedFromJobCode: data.duplicatedFromJobCode || null,
        linkedParentJobId: data.linkedParentJobId || null,
        linkedParentJobCode: data.linkedParentJobCode || null,
        linkedParentJobTitle: data.linkedParentJobTitle || null,
        linkedChildJobId: null,
        linkedChildJobCode: null,
        linkedChildJobTitle: null,
        statusHistory: [
          {
            fromStatus: null,
            toStatus: 'Assigned',
            changedAt: nowIso,
            changedBy: designerId,
            note: data.duplicatedFromJobCode
              ? `Duplicated from ${data.duplicatedFromJobCode}`
              : 'Initial job registration'
          }
        ],
        designerId,
        assignedDesignerId: designerId,
        createdBy: designerId,
        updatedBy: designerId,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      // Auto-initialize independent workflow snapshot when template is active & has configured steps
      let wfSnapshot = null;
      if (matchResult.template && !matchResult.reason) {
        wfSnapshot = buildWorkflowSnapshot(jobRecord, matchResult.template, {
          isPrimary: true,
          nowIso,
          designerId
        });
        jobRecord.workflowSummary = wfSnapshot.summary;
        workflowInitialized = true;
      }

      jobsStore.add(jobRecord);

      if (wfSnapshot) {
        wfInstStore.add(wfSnapshot.instanceRecord);
        for (const stepRec of wfSnapshot.stepRecords) {
          wfStepStore.add(stepRec);
        }
      }

      for (const att of cleanAttachments) {
        attStore.add(buildAttachmentRecord(recordId, att));
      }

      const eventType = data.duplicatedFromJobCode ? 'Job Duplicated' : 'Job Created';
      const desc = data.duplicatedFromJobCode
        ? `Created duplicate job ${generatedCode} from ${data.duplicatedFromJobCode}: "${jobRecord.title}".`
        : `Registered new job ${generatedCode}: "${jobRecord.title}" (${jobRecord.jobType}).`;

      actStore.add(buildActivityRecord({
        jobId: recordId,
        jobCode: generatedCode,
        jobTitle: jobRecord.title,
        eventType,
        description: desc,
        designerId,
        metadata: {
          priority: jobRecord.priority,
          source: jobRecord.source,
          attachmentsAdded: cleanAttachments.length
        }
      }));

      if (wfSnapshot) {
        actStore.add(buildActivityRecord({
          jobId: recordId,
          jobCode: generatedCode,
          jobTitle: jobRecord.title,
          eventType: 'Workflow Initialized',
          description: `Automatically initialized "${matchResult.template.name}" (v${matchResult.template.version || 1}, ${wfSnapshot.stepRecords.length} steps).`,
          designerId,
          metadata: {
            workflowId: wfSnapshot.instanceRecord.id,
            templateId: matchResult.template.id,
            templateVersion: matchResult.template.version || 1
          }
        }));
      }

      return jobRecord;
    }
  );

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'create', job: createdJob });
  if (createdJob.groupId) {
    events.emit(APP_EVENTS.JOB_BAGS_CHANGED, { action: groupCreated ? 'create' : 'link', groupId: createdJob.groupId, jobId: createdJob.id });
  }
  if (workflowInitialized) {
    events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'auto-init', jobId: createdJob.id });
  }
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: createdJob.id });
  return createdJob;
}

/**
 * Edit an existing job without modifying Job ID, createdAt, or historical logs.
 * @param {string} id
 * @param {object} data
 * @returns {Promise<object>}
 */
export async function updateJob(id, data) {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');

  const { value: jobSettings } = await getJobSettings();
  const requireJobBagNo = Boolean(jobSettings.statusPreferences?.requireJobBagNo);
  const check = validateJobInput({
    ...data,
    receivedDate: data.receivedDate || existing.receivedDate,
    receivedTime: data.receivedTime || existing.receivedTime
  }, { requireJobBagNo });
  if (!check.valid) {
    const err = new Error('Please fix the highlighted fields before saving.');
    err.fieldErrors = check.errors;
    throw err;
  }

  const resolvedType = resolveJobType(data, jobSettings.jobTypes);
  const resolvedSource = resolveJobSource(data);
  const cleanJobBagNo = data.jobBagNo !== undefined ? normalizeJobBagDisplay(data.jobBagNo) : normalizeJobBagDisplay(existing.jobBagNo);

  const hasDeadline = Boolean(data.deadlineDate);
  const deadlineDate = hasDeadline ? data.deadlineDate : '';
  const deadlineTime = hasDeadline ? (data.deadlineTime || '') : '';
  const deadlineAt = hasDeadline
    ? getEffectiveDeadlineMs({ deadlineDate, deadlineTime })
    : null;

  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();

  const nextReceivedDate = data.receivedDate || existing.receivedDate || '';
  const nextReceivedTime = data.receivedTime !== undefined ? String(data.receivedTime || '').trim() : (existing.receivedTime || '');
  const nextReceivedAt = nextReceivedDate
    ? localDateTimeToIso(nextReceivedDate, nextReceivedTime || '09:00')
    : existing.receivedAt;

  const updated = {
    ...existing,
    jobBagNo: cleanJobBagNo,
    title: String(data.title).trim(),
    assignedBy: String(data.assignedBy).trim(),
    source: resolvedSource.source,
    customSource: resolvedSource.customSource,
    jobType: resolvedType.jobType,
    jobTypeId: resolvedType.jobTypeId,
    customJobType: resolvedType.customJobType,
    templateId: resolvedType.templateId ?? existing.templateId,
    receivedDate: nextReceivedDate,
    receivedTime: nextReceivedTime,
    receivedAt: nextReceivedAt || existing.receivedAt,
    deadlineDate,
    deadlineTime,
    deadlineAt,
    priority: data.priority || existing.priority,
    description: String(data.description || '').trim(),
    instructions: String(data.instructions || '').trim(),
    remarks: String(data.remarks || '').trim(),
    revisionNumber: Number(existing.revisionNumber || 1) + 1,
    updatedBy: designerId,
    updatedAt: nowIso
  };

  // Preserve immutable fields explicitly
  updated.id = existing.id;
  updated.jobId = existing.jobId;
  updated.createdAt = existing.createdAt;
  updated.createdBy = existing.createdBy;
  updated.statusHistory = Array.isArray(existing.statusHistory) ? existing.statusHistory : [];

  const changedFields = [];
  for (const [key, label] of [
    ['jobBagNo', 'Job Bag No.'],
    ['title', 'Title'],
    ['assignedBy', 'Assigned By'],
    ['source', 'Source'],
    ['jobType', 'Job Type'],
    ['deadlineDate', 'Deadline Date'],
    ['deadlineTime', 'Deadline Time'],
    ['priority', 'Priority'],
    ['description', 'Description'],
    ['instructions', 'Instructions'],
    ['remarks', 'Remarks']
  ]) {
    if (String(existing[key] || '') !== String(updated[key] || '')) {
      changedFields.push(label);
    }
  }

  const bagChanged = normalizeJobBagDisplay(existing.jobBagNo) !== cleanJobBagNo;
  await db.runTransaction([STORES.JOBS, STORES.JOB_BAG_GROUPS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    const grpInfo = await reconcileGroupMembershipInTx(tx, existing.id, existing.jobBagNo, cleanJobBagNo, nowIso, designerId);
    updated.groupId = grpInfo.groupId;
    updated.jobBagNo = grpInfo.jobBagNo;
    tx.objectStore(STORES.JOBS).put(updated);
    const actStore = tx.objectStore(STORES.ACTIVITY_LOGS);
    actStore.add(buildActivityRecord({
      jobId: updated.id,
      jobCode: updated.jobId,
      jobTitle: updated.title,
      eventType: 'Job Updated',
      description: changedFields.length > 0
        ? `Updated ${changedFields.join(', ')} (rev ${updated.revisionNumber}).`
        : `Saved job record without field changes (rev ${updated.revisionNumber}).`,
      designerId,
      metadata: { changedFields, revisionNumber: updated.revisionNumber }
    }));

    if (String(existing.priority || '') !== String(updated.priority || '')) {
      actStore.add(buildActivityRecord({
        jobId: updated.id,
        jobCode: updated.jobId,
        jobTitle: updated.title,
        eventType: 'Job Priority Changed',
        description: `Priority changed from "${existing.priority}" to "${updated.priority}".`,
        designerId,
        metadata: { fromPriority: existing.priority, toPriority: updated.priority }
      }));
    }
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'update', job: updated });
  if (bagChanged) {
    events.emit(APP_EVENTS.JOB_BAGS_CHANGED, { action: 'update', groupId: updated.groupId, jobId: updated.id });
  }
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.id });
  return updated;
}

/**
 * Update a job's overall status while recording previous status, new status, timestamp & history.
 * Enforces mandatory workflow step & pending approval completion guard unless explicitly overridden.
 * @param {string} id
 * @param {string} newStatus
 * @param {string} [note='']
 * @param {{ overrideIncomplete?: boolean }} [options]
 * @returns {Promise<object>}
 */
export async function changeJobStatus(id, newStatus, note = '', { overrideIncomplete = false, completedAtOverride = null, workQuantity = undefined } = {}) {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');
  const hasQtyUpdate = workQuantity !== undefined;
  if (existing.status === newStatus && !completedAtOverride && !hasQtyUpdate) return existing;

  if (newStatus === 'Completed' && !overrideIncomplete) {
    const eligibility = await checkJobCompletionEligibility(id);
    if (!eligibility.canComplete) {
      const err = new Error('Mandatory workflow steps or approval gates remain incomplete.');
      err.code = 'COMPLETION_BLOCKED';
      err.completionBlockers = eligibility.blockers;
      throw err;
    }
  }

  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();
  const effectiveCompletedIso = (newStatus === 'Completed' && completedAtOverride && !Number.isNaN(new Date(completedAtOverride).getTime()))
    ? new Date(completedAtOverride).toISOString()
    : nowIso;
  const prevStatus = existing.status;

  let nextQty = existing.workQuantity ?? null;
  if (hasQtyUpdate) {
    const rawQty = String(workQuantity ?? '').trim();
    if (rawQty === '') nextQty = newStatus === 'Completed' ? 1 : (existing.workQuantity ?? null);
    else {
      const parsedQty = Number(rawQty);
      nextQty = Number.isFinite(parsedQty) && parsedQty >= 1 ? parsedQty : 1;
    }
  } else if (newStatus === 'Completed' && (nextQty === null || nextQty === undefined || nextQty === '')) {
    nextQty = 1;
  }

  const historyEntry = {
    fromStatus: prevStatus,
    toStatus: newStatus,
    changedAt: nowIso,
    completedAt: newStatus === 'Completed' ? effectiveCompletedIso : null,
    workQuantity: newStatus === 'Completed' ? nextQty : null,
    changedBy: designerId,
    note: String(note || '').trim(),
    overrideAuthorized: Boolean(newStatus === 'Completed' && overrideIncomplete)
  };

  const updated = {
    ...existing,
    status: newStatus,
    workQuantity: nextQty,
    completedAt: newStatus === 'Completed' ? effectiveCompletedIso : existing.completedAt,
    actualCompletedAt: newStatus === 'Completed' ? effectiveCompletedIso : (existing.actualCompletedAt || null),
    lastCompletedAt: newStatus === 'Completed' ? effectiveCompletedIso : existing.lastCompletedAt,
    revisionNumber: Number(existing.revisionNumber || 1) + 1,
    statusHistory: [...(existing.statusHistory || []), historyEntry],
    updatedBy: designerId,
    updatedAt: nowIso
  };

  let completionTimingEvent = null;
  if (newStatus === 'Completed') {
    const dlState = getDeadlineState({ ...updated, status: 'Completed', actualCompletedAt: effectiveCompletedIso });
    if (dlState.state === 'completed-on-time') completionTimingEvent = 'Job Completed On Time';
    else if (dlState.state === 'completed-late') completionTimingEvent = 'Job Completed Late';
  }

  const eventType = newStatus === 'Completed'
    ? (overrideIncomplete ? 'Job Completed (Authorized Override)' : (completionTimingEvent || 'Job Completed'))
    : newStatus === 'On Hold'
      ? 'Job Placed On Hold'
      : newStatus === 'Cancelled'
        ? 'Job Cancelled'
        : 'Job Status Changed';

  await db.runTransaction([STORES.JOBS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.JOBS).put(updated);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.id,
      jobCode: updated.jobId,
      jobTitle: updated.title,
      eventType,
      description: `Status changed from "${prevStatus}" to "${newStatus}"${overrideIncomplete ? ' [Authorized Override]' : ''}${note ? ` — ${note}` : ''}.`,
      designerId,
      metadata: { fromStatus: prevStatus, toStatus: newStatus, note, overrideIncomplete }
    }));
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'status', job: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.id });
  return updated;
}

/**
 * Archive a job (soft hide from active list while retaining all data and history).
 * @param {string} id
 * @returns {Promise<object>}
 */
export async function archiveJob(id) {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');
  if (existing.isArchived) return existing;

  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();

  const updated = {
    ...existing,
    isArchived: true,
    archivedAt: nowIso,
    updatedBy: designerId,
    updatedAt: nowIso
  };

  await db.runTransaction([STORES.JOBS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.JOBS).put(updated);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.id,
      jobCode: updated.jobId,
      jobTitle: updated.title,
      eventType: 'Job Archived',
      description: `Archived job ${updated.jobId}. Record, attachments, and history are preserved.`,
      designerId
    }));
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'archive', job: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.id });
  return updated;
}

/**
 * Restore an archived job back into the active list.
 * @param {string} id
 * @returns {Promise<object>}
 */
export async function restoreJob(id) {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');
  if (!existing.isArchived) return existing;

  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();

  const updated = {
    ...existing,
    isArchived: false,
    archivedAt: null,
    updatedBy: designerId,
    updatedAt: nowIso
  };

  await db.runTransaction([STORES.JOBS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.JOBS).put(updated);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.id,
      jobCode: updated.jobId,
      jobTitle: updated.title,
      eventType: 'Job Restored',
      description: `Restored archived job ${updated.jobId} to active jobs.`,
      designerId
    }));
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'restore', job: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.id });
  return updated;
}

/**
 * Permanently delete an ARCHIVED job and its linked child records from IndexedDB.
 * - Strictly refuses to delete active (non-archived) jobs.
 * - Snapshots the deleted job into `deletedRecordsAudit` (synced to Excel).
 * - Cleans up workflows, steps, time sessions, attachments, job images, rework records,
 *   rework history, notifications, deadline history, and updates/prunes Job Bag Group.
 * - Preserves `activityLogs` and monotonic `settings.jobIdSequences` (ID never reused).
 * @param {string} id
 * @param {{ reason?: string }} [options]
 */
export async function permanentlyDeleteArchivedJob(id, { reason = '' } = {}) {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');
  if (!existing.isArchived) {
    throw new Error('Only archived jobs can be permanently deleted. Archive the job first.');
  }

  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();

  // Save permanent deletion audit snapshot BEFORE removing records
  await recordDeletedAudit({
    entityType: 'jobs',
    recordId: existing.id,
    jobId: existing.jobId,
    jobBagNo: existing.jobBagNo || '',
    operation: 'DELETE',
    snapshot: {
      id: existing.id,
      jobId: existing.jobId,
      jobBagNo: existing.jobBagNo || '',
      title: existing.title,
      jobType: existing.jobType,
      assignedBy: existing.assignedBy,
      status: existing.status,
      priority: existing.priority,
      receivedDate: existing.receivedDate,
      deadlineDate: existing.deadlineDate,
      archivedAt: existing.archivedAt,
      createdAt: existing.createdAt
    },
    reason: String(reason || '').trim() || 'Permanently deleted from Archived Jobs'
  });

  const deleteByIndex = async (tx, storeName, indexName, keyVal) => {
    const store = tx.objectStore(storeName);
    const rows = (await db._promisify(store.index(indexName).getAll(keyVal))) || [];
    for (const r of rows) {
      const pk = storeName === STORES.JOB_IMAGES ? r.imageId : r.id;
      if (pk !== undefined) store.delete(pk);
    }
    return rows.length;
  };

  const storesInTx = [
    STORES.JOBS,
    STORES.JOB_BAG_GROUPS,
    STORES.WORKFLOW_INSTANCES,
    STORES.WORKFLOW_STEPS,
    STORES.TIME_SESSIONS,
    STORES.ATTACHMENTS,
    STORES.JOB_IMAGES,
    STORES.REWORK_RECORDS,
    STORES.REWORK_HISTORY,
    STORES.NOTIFICATIONS,
    STORES.DEADLINE_HISTORY,
    STORES.ACTIVITY_LOGS
  ];

  await db.runTransaction(storesInTx, 'readwrite', async (tx) => {
    // Clean linked child records
    await deleteByIndex(tx, STORES.WORKFLOW_INSTANCES, 'jobId', id);
    await deleteByIndex(tx, STORES.WORKFLOW_STEPS, 'jobId', id);
    await deleteByIndex(tx, STORES.TIME_SESSIONS, 'jobId', id);
    await deleteByIndex(tx, STORES.ATTACHMENTS, 'jobId', id);
    await deleteByIndex(tx, STORES.JOB_IMAGES, 'jobId', id);
    await deleteByIndex(tx, STORES.REWORK_RECORDS, 'originalJobId', id);
    await deleteByIndex(tx, STORES.REWORK_HISTORY, 'originalJobId', id);
    await deleteByIndex(tx, STORES.NOTIFICATIONS, 'jobId', id);
    await deleteByIndex(tx, STORES.DEADLINE_HISTORY, 'jobId', id);

    // Update or remove Job Bag Group membership
    if (existing.groupId) {
      const grpStore = tx.objectStore(STORES.JOB_BAG_GROUPS);
      const grp = await db._promisify(grpStore.get(existing.groupId));
      if (grp) {
        const nextIds = (grp.associatedJobIds || []).filter((jid) => jid !== id);
        if (nextIds.length === 0) {
          grpStore.delete(grp.id);
        } else {
          grpStore.put({
            ...grp,
            associatedJobIds: nextIds,
            totalJobs: nextIds.length,
            updatedAt: nowIso
          });
        }
      }
    }

    // Delete job record itself
    tx.objectStore(STORES.JOBS).delete(id);

    // Preserve activity log trail
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: existing.id,
      jobCode: existing.jobId,
      jobTitle: existing.title,
      eventType: 'Job Permanently Deleted',
      description: `Permanently deleted archived job ${existing.jobId} ("${existing.title}") and linked child records. Job ID sequence preserved.`,
      designerId
    }));
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'DELETE', jobId: id });
  events.emit(APP_EVENTS.JOB_BAGS_CHANGED, { action: 'UPDATE', groupId: existing.groupId || null });
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'DELETE', jobId: id });
  events.emit(APP_EVENTS.REWORK_CHANGED, { action: 'DELETE', jobId: id });
  events.emit(APP_EVENTS.JOB_IMAGES_CHANGED, { action: 'DELETE', jobId: id });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: id });
  return { deletedJobId: existing.jobId };
}

/**
 * Create a new independent CTP Setup job linked bidirectionally to an approved Artwork Development job.
 * - Both jobs retain unique Job IDs (`PP-YYYY-XXXX`) and share the same `Job Bag No.` (if set).
 * - Automatically initializes the 4-Step CTP Setup Workflow on the new job.
 * - Prevents accidental duplicate linked CTP job creation.
 */
export async function createLinkedCtpJobFromArtwork(artworkJobId) {
  const artworkJob = await db.get(STORES.JOBS, artworkJobId);
  if (!artworkJob) throw new Error('Original Artwork Development job not found.');

  // Return existing linked CTP job if already created
  if (artworkJob.linkedChildJobId) {
    const existingChild = await db.get(STORES.JOBS, artworkJob.linkedChildJobId);
    if (existingChild) {
      return { job: existingChild, alreadyExisted: true };
    }
  }

  const now = new Date();
  const receivedDate = toLocalDateKey(now);
  const receivedTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const baseTitle = String(artworkJob.title || 'Artwork Job').trim();
  const ctpTitle = /ctp\s*setup/i.test(baseTitle) ? baseTitle : `${baseTitle} — CTP Setup`;

  const newCtpJob = await createJob({
    jobBagNo: artworkJob.jobBagNo || '',
    title: ctpTitle,
    assignedBy: artworkJob.assignedBy || 'Production',
    source: artworkJob.source || 'Direct Instruction',
    customSource: artworkJob.customSource || '',
    jobType: 'CTP Setup',
    receivedDate,
    receivedTime,
    deadlineDate: artworkJob.deadlineDate || '',
    deadlineTime: artworkJob.deadlineTime || '',
    priority: artworkJob.priority || 'Normal',
    description: `Linked CTP Setup job created from approved Artwork Development job ${artworkJob.jobId} (${artworkJob.title}).${artworkJob.description ? `\n\n${artworkJob.description}` : ''}`,
    instructions: artworkJob.instructions || '',
    remarks: `Auto-linked to Artwork Development job ${artworkJob.jobId}.`,
    linkedParentJobId: artworkJob.id,
    linkedParentJobCode: artworkJob.jobId,
    linkedParentJobTitle: artworkJob.title
  });

  // Update parent Artwork job with bidirectional link to new CTP Setup job
  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();
  const latestArt = await db.get(STORES.JOBS, artworkJobId);
  if (latestArt) {
    const updatedArt = {
      ...latestArt,
      linkedChildJobId: newCtpJob.id,
      linkedChildJobCode: newCtpJob.jobId,
      linkedChildJobTitle: newCtpJob.title,
      updatedBy: designerId,
      updatedAt: nowIso
    };
    await db.runTransaction([STORES.JOBS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
      tx.objectStore(STORES.JOBS).put(updatedArt);
      tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
        jobId: updatedArt.id,
        jobCode: updatedArt.jobId,
        jobTitle: updatedArt.title,
        eventType: 'Linked CTP Setup Job Created',
        description: `Created linked CTP Setup job ${newCtpJob.jobId} ("${newCtpJob.title}") from approved Artwork Development.`,
        designerId,
        metadata: { linkedChildJobId: newCtpJob.id, linkedChildJobCode: newCtpJob.jobId }
      }));
    });
    events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'UPDATE', job: updatedArt });
    events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updatedArt.id });
  }

  return { job: newCtpJob, alreadyExisted: false };
}

/**
 * Reopen a Completed or Cancelled job while preserving original completion history.
 * @param {string} id
 * @param {string} [targetStatus='In Progress']
 * @param {string} [reason='']
 * @returns {Promise<object>}
 */
export async function reopenJob(id, targetStatus = 'In Progress', reason = '') {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');

  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();
  const prevStatus = existing.status;
  const priorCompletedAt = existing.completedAt || existing.lastCompletedAt || null;

  const updated = {
    ...existing,
    status: targetStatus,
    completedAt: null,
    actualCompletedAt: null,
    lastCompletedAt: priorCompletedAt,
    reopenCount: Number(existing.reopenCount || 0) + 1,
    revisionNumber: Number(existing.revisionNumber || 1) + 1,
    statusHistory: [
      ...(existing.statusHistory || []),
      {
        fromStatus: prevStatus,
        toStatus: targetStatus,
        changedAt: nowIso,
        changedBy: designerId,
        note: reason ? `Reopened: ${reason}` : 'Reopened job'
      }
    ],
    updatedBy: designerId,
    updatedAt: nowIso
  };

  await db.runTransaction([STORES.JOBS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.JOBS).put(updated);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.id,
      jobCode: updated.jobId,
      jobTitle: updated.title,
      eventType: 'Job Reopened',
      description: `Reopened job from "${prevStatus}" to "${targetStatus}" (reopen #${updated.reopenCount})${reason ? ` — ${reason}` : ''}. Original history preserved.`,
      designerId,
      metadata: { previousCompletedAt: priorCompletedAt, reopenCount: updated.reopenCount, reason }
    }));
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'reopen', job: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.id });
  return updated;
}

/**
 * Save or clear a job's schedule WITHOUT modifying its original receivedDate or deadline.
 */
export async function updateJobSchedule(id, {
  scheduledStartDate = '',
  scheduledStartTime = '',
  scheduledEndDate = '',
  scheduledEndTime = '',
  expectedDurationMinutes = null,
  schedulingNotes = ''
} = {}) {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');

  const isClearing = !scheduledStartDate;
  const startAt = isClearing ? null : getScheduledMs(scheduledStartDate, scheduledStartTime, false);
  const effectiveEndDate = isClearing ? '' : (scheduledEndDate || scheduledStartDate);
  const endAt = isClearing ? null : getScheduledMs(effectiveEndDate, scheduledEndTime, true);

  if (!isClearing && endAt !== null && startAt !== null && endAt < startAt) {
    throw new Error('Scheduled end date/time cannot be earlier than scheduled start.');
  }

  const wasScheduled = Boolean(existing.scheduledStartDate || existing.scheduledStartAt);
  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();

  const updated = {
    ...existing,
    scheduledStartDate: isClearing ? '' : scheduledStartDate,
    scheduledStartTime: isClearing ? '' : scheduledStartTime,
    scheduledEndDate: isClearing ? '' : effectiveEndDate,
    scheduledEndTime: isClearing ? '' : scheduledEndTime,
    scheduledStartAt: startAt,
    scheduledEndAt: endAt,
    expectedDurationMinutes: isClearing ? null : (Number(expectedDurationMinutes) > 0 ? Math.round(Number(expectedDurationMinutes)) : null),
    schedulingNotes: isClearing ? '' : String(schedulingNotes || '').trim(),
    revisionNumber: Number(existing.revisionNumber || 1) + 1,
    updatedBy: designerId,
    updatedAt: nowIso
  };

  const eventType = isClearing ? 'Schedule Removed' : (wasScheduled ? 'Schedule Updated' : 'Job Scheduled');
  const desc = isClearing
    ? `Cleared scheduled production window for ${updated.jobId} (deadline unchanged).`
    : `${wasScheduled ? 'Updated' : 'Set'} schedule for ${updated.jobId}: ${scheduledStartDate}${scheduledStartTime ? ` ${scheduledStartTime}` : ''} → ${effectiveEndDate}${scheduledEndTime ? ` ${scheduledEndTime}` : ''}.`;

  await db.runTransaction([STORES.JOBS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.JOBS).put(updated);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.id,
      jobCode: updated.jobId,
      jobTitle: updated.title,
      eventType,
      description: desc,
      designerId,
      metadata: { scheduledStartAt: startAt, scheduledEndAt: endAt }
    }));
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'schedule', job: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.id });
  return updated;
}

/**
 * Change a job's deadline while permanently recording the previous deadline in deadlineHistory.
 */
export async function changeJobDeadline(id, { deadlineDate = '', deadlineTime = '', reason = '' } = {}) {
  const existing = await db.get(STORES.JOBS, id);
  if (!existing) throw new Error('Job record not found.');
  if (deadlineTime && !deadlineDate) {
    throw new Error('Select a deadline date when specifying a deadline time.');
  }

  const nextAt = deadlineDate ? getEffectiveDeadlineMs({ deadlineDate, deadlineTime }) : null;
  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();

  const historyRec = {
    id: generateId('dlh'),
    jobId: existing.id,
    jobCode: existing.jobId,
    previousDeadlineDate: existing.deadlineDate || '',
    previousDeadlineTime: existing.deadlineTime || '',
    previousDeadlineAt: existing.deadlineAt ?? null,
    newDeadlineDate: deadlineDate || '',
    newDeadlineTime: deadlineDate ? (deadlineTime || '') : '',
    newDeadlineAt: nextAt,
    changedAt: nowIso,
    changedBy: designerId,
    reason: String(reason || '').trim(),
    createdAt: nowIso
  };

  const updated = {
    ...existing,
    deadlineDate: deadlineDate || '',
    deadlineTime: deadlineDate ? (deadlineTime || '') : '',
    deadlineAt: nextAt,
    revisionNumber: Number(existing.revisionNumber || 1) + 1,
    updatedBy: designerId,
    updatedAt: nowIso
  };

  const prevLabel = existing.deadlineDate ? `${existing.deadlineDate}${existing.deadlineTime ? ` ${existing.deadlineTime}` : ''}` : 'No Deadline';
  const nextLabel = deadlineDate ? `${deadlineDate}${deadlineTime ? ` ${deadlineTime}` : ''}` : 'No Deadline';

  await db.runTransaction([STORES.JOBS, STORES.DEADLINE_HISTORY, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.JOBS).put(updated);
    tx.objectStore(STORES.DEADLINE_HISTORY).add(historyRec);
    tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
      jobId: updated.id,
      jobCode: updated.jobId,
      jobTitle: updated.title,
      eventType: 'Deadline Changed',
      description: `Deadline changed from "${prevLabel}" to "${nextLabel}"${reason ? ` — Reason: ${reason}` : ''}. Previous deadline preserved.`,
      designerId,
      metadata: { previousDeadline: prevLabel, newDeadline: nextLabel, reason }
    }));
  });

  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'deadline', job: updated });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: updated.id });
  return updated;
}

/**
 * Apply multi-criteria search, filters, and sorting to an array of jobs without mutating them.
 * @param {object[]} jobs
 * @param {object} filters
 * @returns {object[]}
 */
export function filterAndSortJobs(jobs, filters = {}) {
  const {
    query = '',
    jobType = '',
    status = '',
    priority = '',
    source = '',
    deadlineCondition = '',
    receivedFrom = '',
    receivedTo = '',
    deadlineFrom = '',
    deadlineTo = '',
    preset = '',
    sortBy = 'newest'
  } = filters;

  const q = String(query || '').trim().toLowerCase();
  const nowMs = Date.now();

  const filtered = jobs.filter((job) => {
    if (q) {
      const hay = [job.jobId, job.jobBagNo, job.title, job.assignedBy, job.jobType, job.description, job.source]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    if (jobType && job.jobType !== jobType) return false;
    if (status && job.status !== status) return false;
    if (priority && job.priority !== priority) return false;
    if (source && job.source !== source) return false;

    if (deadlineCondition) {
      const dl = getDeadlineState(job, nowMs);
      if (deadlineCondition === 'due-today' && dl.state !== 'due-today') return false;
      else if (deadlineCondition === 'due-tomorrow' && !isJobDueTomorrow(job, nowMs)) return false;
      else if (deadlineCondition === 'due-this-week' && !isJobDueThisWeek(job, nowMs)) return false;
      else if (deadlineCondition === 'upcoming' && dl.state !== 'upcoming' && dl.state !== 'due-soon') return false;
      else if (deadlineCondition === 'overdue' && dl.state !== 'overdue') return false;
      else if (deadlineCondition === 'completed-on-time' && dl.state !== 'completed-on-time') return false;
      else if (deadlineCondition === 'completed-late' && dl.state !== 'completed-late') return false;
      else if (deadlineCondition === 'no-deadline' && dl.state !== 'no-deadline') return false;
    }

    if (receivedFrom && (!job.receivedDate || job.receivedDate < receivedFrom)) return false;
    if (receivedTo && (!job.receivedDate || job.receivedDate > receivedTo)) return false;

    if (deadlineFrom && (!job.deadlineDate || job.deadlineDate < deadlineFrom)) return false;
    if (deadlineTo && (!job.deadlineDate || job.deadlineDate > deadlineTo)) return false;

    if (preset === 'pending' && job.status !== 'Assigned' && job.status !== 'On Hold') return false;
    if (preset === 'in-progress' && job.status !== 'In Progress') return false;
    if (preset === 'overdue' && !isJobOverdue(job, nowMs)) return false;
    if (preset === 'awaiting-approval' && job.status !== 'Awaiting Approval') return false;

    return true;
  });

  return filtered.sort((a, b) => {
    switch (sortBy) {
      case 'oldest':
      case 'received-date':
        return String(a.receivedDate || a.createdAt || '').localeCompare(String(b.receivedDate || b.createdAt || ''));
      case 'deadline':
      case 'deadline-asc': {
        const da = getEffectiveDeadlineMs(a) ?? Number.MAX_SAFE_INTEGER;
        const dbMs = getEffectiveDeadlineMs(b) ?? Number.MAX_SAFE_INTEGER;
        return da - dbMs;
      }
      case 'deadline-desc': {
        const da = getEffectiveDeadlineMs(a) ?? -1;
        const dbMs = getEffectiveDeadlineMs(b) ?? -1;
        return dbMs - da;
      }
      case 'scheduled-start': {
        const sa = typeof a.scheduledStartAt === 'number' ? a.scheduledStartAt : Number.MAX_SAFE_INTEGER;
        const sb = typeof b.scheduledStartAt === 'number' ? b.scheduledStartAt : Number.MAX_SAFE_INTEGER;
        return sa - sb;
      }
      case 'priority': {
        const pa = PRIORITY_RANK[a.priority] || 0;
        const pb = PRIORITY_RANK[b.priority] || 0;
        if (pb !== pa) return pb - pa;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      }
      case 'title':
        return String(a.title || '').localeCompare(String(b.title || ''));
      case 'newest':
      default:
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    }
  });
}

/**
 * Compute all Dashboard KPI metrics strictly from live IndexedDB records.
 */
export async function getDashboardMetrics(nowMs = Date.now()) {
  const jobs = await getAllJobs({ includeArchived: false });
  const todayKey = toLocalDateKey(nowMs);
  const monthKey = toLocalMonthKey(nowMs);

  let receivedToday = 0;
  let completedToday = 0;
  let assignedJobs = 0;
  let pendingJobs = 0;
  let inProgressJobs = 0;
  let awaitingApproval = 0;
  let overdueJobs = 0;
  let completedThisMonth = 0;
  let pendingFromPreviousDays = 0;
  let onHoldJobs = 0;
  let totalCompleted = 0;
  let completionDurationSum = 0;
  let completionDurationCount = 0;

  for (const job of jobs) {
    if (job.receivedDate === todayKey) receivedToday += 1;

    const doneAt = job.actualCompletedAt || job.completedAt || null;
    const completedDateKey = doneAt ? toLocalDateKey(doneAt) : '';
    const completedMonthKey = doneAt ? toLocalMonthKey(doneAt) : '';

    if (job.status === 'Completed') {
      totalCompleted += 1;
      if (completedDateKey === todayKey) completedToday += 1;
      if (completedMonthKey === monthKey) completedThisMonth += 1;
      const startRef = job.receivedAt || job.createdAt || null;
      if (startRef && doneAt) {
        const diff = new Date(doneAt).getTime() - new Date(startRef).getTime();
        if (diff >= 0) {
          completionDurationSum += diff;
          completionDurationCount += 1;
        }
      }
    }

    if (job.status === 'Assigned') assignedJobs += 1;
    if (job.status === 'Assigned' || job.status === 'On Hold') {
      pendingJobs += 1;
      if (job.receivedDate && job.receivedDate < todayKey) {
        pendingFromPreviousDays += 1;
      }
    }
    if (job.status === 'On Hold') onHoldJobs += 1;
    if (job.status === 'In Progress') inProgressJobs += 1;
    if (job.status === 'Awaiting Approval') awaitingApproval += 1;
    if (isJobOverdue(job, nowMs)) overdueJobs += 1;
  }

  const nonCancelled = jobs.filter((j) => j.status !== 'Cancelled').length;
  const completionRate = nonCancelled > 0 ? Math.round((totalCompleted / nonCancelled) * 100) : null;
  const avgCompletionMs = completionDurationCount > 0
    ? Math.round(completionDurationSum / completionDurationCount)
    : null;

  return {
    totalJobs: jobs.length,
    receivedToday,
    completedToday,
    totalCompleted,
    assignedJobs,
    pendingJobs,
    inProgressJobs,
    awaitingApproval,
    overdueJobs,
    completedThisMonth,
    pendingFromPreviousDays,
    onHoldJobs,
    completionRate,
    avgCompletionMs
  };
}

/**
 * Return upcoming incomplete jobs ordered chronologically by deadline, marking overdue status.
 */
export async function getUpcomingDeadlines(limit = 6) {
  const nowMs = Date.now();
  const jobs = await getAllJobs({ includeArchived: false });
  return jobs
    .filter((j) => j.status !== 'Completed' && j.status !== 'Cancelled' && getEffectiveDeadlineMs(j) !== null)
    .map((j) => ({
      ...j,
      _deadlineMs: getEffectiveDeadlineMs(j),
      _isOverdue: isJobOverdue(j, nowMs)
    }))
    .sort((a, b) => a._deadlineMs - b._deadlineMs)
    .slice(0, limit);
}

/**
 * Compute notification entries for overdue jobs and jobs due within the next 24 hours.
 */
export async function getDeadlineNotifications() {
  const nowMs = Date.now();
  const next24hMs = nowMs + 24 * 60 * 60 * 1000;
  const jobs = await getAllJobs({ includeArchived: false });
  const items = [];

  for (const job of jobs) {
    if (job.status === 'Completed' || job.status === 'Cancelled') continue;
    const deadlineMs = getEffectiveDeadlineMs(job);
    if (deadlineMs === null) continue;

    if (deadlineMs < nowMs) {
      items.push({
        id: job.id,
        jobId: job.jobId,
        title: job.title,
        level: 'overdue',
        deadlineDate: job.deadlineDate,
        deadlineTime: job.deadlineTime || ''
      });
    } else if (deadlineMs <= next24hMs) {
      items.push({
        id: job.id,
        jobId: job.jobId,
        title: job.title,
        level: 'due-soon',
        deadlineDate: job.deadlineDate,
        deadlineTime: job.deadlineTime || ''
      });
    }
  }

  return items.sort((a, b) => (a.level === b.level ? 0 : a.level === 'overdue' ? -1 : 1));
}
