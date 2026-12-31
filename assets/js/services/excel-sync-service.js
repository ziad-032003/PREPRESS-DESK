/**
 * PREPRESS DESK — excel-sync-service.js
 * Automatic Excel Database Mirror Synchronization Engine (PREPRESS_DESK_DATABASE.xlsx).
 * - IndexedDB remains the SINGLE AUTHORITATIVE MASTER DATABASE.
 * - Every committed data change queues an idempotent operation in `excelSyncQueue`.
 * - Serialized debounced writer builds a 13-sheet analytics-ready workbook with named Excel Tables.
 * - Uses File System Access API when authorized, gracefully falling back to manual export.
 * - Detects external workbook edits via lastModified timestamp and NEVER silently overwrites IndexedDB.
 */

import { db, STORES, APP_VERSION, DB_VERSION, DEFAULT_DESIGNER_ID } from '../core/database.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import {
  generateId,
  pad2,
  toLocalDateKey,
  getDeadlineState,
  isJobOverdue,
  formatDurationHoursMinutes
} from '../core/utilities.js';
import { computeSessionDurationsMs } from './timer-service.js';
import { buildXlsxBytes } from './xlsx-writer.js';

export const EXCEL_DB_FILENAME = 'PREPRESS_DESK_DATABASE.xlsx';
const HANDLE_SETTINGS_KEY = 'excelDbFolderHandle';
const META_SETTINGS_KEY = 'excelSync';

let syncInFlight = false;
let debounceTimer = null;
let listenersAttached = false;

function formatTimestamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function isExcelFolderApiSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export async function getExcelSyncMeta() {
  const rec = await db.get(STORES.SETTINGS, META_SETTINGS_KEY);
  const v = rec?.value || {};
  const queue = await db.getAll(STORES.EXCEL_SYNC_QUEUE).catch(() => []);
  const pendingCount = queue.filter((q) => q.syncStatus === 'pending' || q.syncStatus === 'syncing').length;
  const failedCount = queue.filter((q) => q.syncStatus === 'failed').length;
  return {
    enabled: v.enabled !== false,
    fileName: v.fileName || EXCEL_DB_FILENAME,
    folderName: v.folderName || '',
    lastSyncedAt: v.lastSyncedAt || null,
    lastFileModifiedMs: v.lastFileModifiedMs || null,
    lastFileSize: v.lastFileSize || null,
    lastSyncOperation: v.lastSyncOperation || '',
    syncStatus: v.syncStatus || 'Disconnected',
    lastError: v.lastError || '',
    pendingCount,
    failedCount,
    folderApiSupported: isExcelFolderApiSupported()
  };
}

async function saveExcelSyncMeta(patch) {
  const curRec = await db.get(STORES.SETTINGS, META_SETTINGS_KEY);
  const nextVal = {
    ...(curRec?.value || {
      enabled: true,
      fileName: EXCEL_DB_FILENAME,
      folderName: '',
      lastSyncedAt: null,
      lastFileModifiedMs: null,
      lastFileSize: null,
      lastSyncOperation: '',
      syncStatus: 'Disconnected',
      lastError: ''
    }),
    ...patch
  };
  await db.put(STORES.SETTINGS, {
    key: META_SETTINGS_KEY,
    label: 'Excel Database Mirror Status',
    value: nextVal,
    updatedAt: new Date().toISOString()
  });
  events.emit(APP_EVENTS.EXCEL_SYNC_CHANGED, nextVal);
  return nextVal;
}

/**
 * Append a permanent deletion/removal audit record and queue Excel sync.
 */
export async function recordDeletedAudit({ entityType, recordId, jobId = '', jobBagNo = '', operation = 'DELETE', snapshot = null, reason = '' }) {
  const nowIso = new Date().toISOString();
  const auditRec = {
    id: generateId('del'),
    entityType,
    recordId: String(recordId || ''),
    jobId: String(jobId || ''),
    jobBagNo: String(jobBagNo || ''),
    operation,
    previousSnapshot: snapshot ? JSON.stringify(snapshot).slice(0, 4000) : '',
    deletedAt: nowIso,
    reason: String(reason || '').trim(),
    createdBy: state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID
  };
  await db.put(STORES.DELETED_RECORDS_AUDIT, auditRec);
  await enqueueSyncOperation(entityType, recordId, operation);
  events.emit(APP_EVENTS.AUDIT_LOGGED, auditRec);
  return auditRec;
}

/**
 * Persist a sync operation inside excelSyncQueue (survives browser restart).
 */
export async function enqueueSyncOperation(entityType, recordId = 'all', operationType = 'UPSERT') {
  const nowIso = new Date().toISOString();
  const op = {
    id: generateId('sync'),
    entityType: String(entityType || 'database'),
    recordId: String(recordId || 'all'),
    operationType: String(operationType || 'UPSERT').toUpperCase(),
    createdAt: nowIso,
    updatedAt: nowIso,
    retryCount: 0,
    syncStatus: 'pending',
    lastError: ''
  };
  await db.put(STORES.EXCEL_SYNC_QUEUE, op);
  events.emit(APP_EVENTS.EXCEL_SYNC_CHANGED, { queued: op });
  scheduleBackgroundSync();
  return op;
}

function scheduleBackgroundSync() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    flushExcelSyncQueue({ silent: true }).catch(() => {});
  }, 600);
}

/**
 * Attach global event listeners so every committed IndexedDB mutation queues an Excel sync automatically.
 */
export function initExcelSyncListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  const hook = (ev, entityType) => {
    events.on(ev, (payload) => {
      const action = String(payload?.action || 'UPSERT').toUpperCase();
      const opType = ['DELETE', 'ARCHIVE', 'RESTORE', 'CREATE', 'UPDATE'].includes(action)
        ? (action === 'CREATE' ? 'INSERT' : action)
        : 'UPSERT';
      const recId = payload?.job?.id || payload?.jobId || payload?.rework?.id || payload?.reworkId || payload?.groupId || payload?.session?.id || payload?.id || 'batch';
      enqueueSyncOperation(entityType, recId, opType).catch(() => {});
    });
  };

  hook(APP_EVENTS.JOBS_CHANGED, 'jobs');
  hook(APP_EVENTS.JOB_BAGS_CHANGED, 'jobBagGroups');
  hook(APP_EVENTS.WORKFLOW_CHANGED, 'workflow');
  hook(APP_EVENTS.REWORK_CHANGED, 'rework');
  hook(APP_EVENTS.TIMER_CHANGED, 'timeSessions');
  hook(APP_EVENTS.ACTIVITY_LOGGED, 'activityLogs');
  hook(APP_EVENTS.JOB_IMAGES_CHANGED, 'jobImages');
  hook(APP_EVENTS.NOTIFICATIONS_CHANGED, 'notifications');
}

/**
 * Build all 13 structured, analytics-ready master worksheets with named Excel Tables.
 * Zero merged cells inside tables; row 1 = header, row 2+ = pure typed records.
 */
export async function buildMasterDatabaseSheets({ lastSyncOperation = 'SYNC' } = {}) {
  const [
    jobs, groups, templates, instances, steps,
    reworks, reworkHist, sessions, activities,
    notifications, settings, deletedAudits, jobImages
  ] = await Promise.all([
    db.getAll(STORES.JOBS),
    db.getAll(STORES.JOB_BAG_GROUPS),
    db.getAll(STORES.WORKFLOW_TEMPLATES),
    db.getAll(STORES.WORKFLOW_INSTANCES),
    db.getAll(STORES.WORKFLOW_STEPS),
    db.getAll(STORES.REWORK_RECORDS),
    db.getAll(STORES.REWORK_HISTORY),
    db.getAll(STORES.TIME_SESSIONS),
    db.getAll(STORES.ACTIVITY_LOGS),
    db.getAll(STORES.NOTIFICATIONS),
    db.getAll(STORES.SETTINGS),
    db.getAll(STORES.DELETED_RECORDS_AUDIT),
    db.getAll(STORES.JOB_IMAGES).catch(() => [])
  ]);

  const nowMs = Date.now();
  const nowTs = formatTimestamp(new Date(nowMs).toISOString());
  const jobMap = new Map(jobs.map((j) => [j.id, j]));
  const wfMap = new Map(instances.map((w) => [w.id, w]));

  // Sheet 1: Jobs (tblJobs)
  const jobsRows = [...jobs]
    .sort((a, b) => String(a.jobId || '').localeCompare(String(b.jobId || '')))
    .map((j) => [
      j.jobId || '',
      j.jobBagNo || '',
      j.groupId || '',
      j.title || '',
      j.assignedBy || '',
      j.source || '',
      j.jobType || '',
      j.receivedDate || '',
      j.receivedTime || '',
      j.deadlineDate ? `${j.deadlineDate}${j.deadlineTime ? ` ${j.deadlineTime}` : ''}` : '',
      j.priority || '',
      j.description || '',
      j.instructions || '',
      j.remarks || '',
      j.status || '',
      Number(j.workflowSummary?.progressPercent ?? j.workflowSummary?.percent ?? 0),
      formatTimestamp(j.createdAt),
      formatTimestamp(j.updatedAt),
      formatTimestamp(j.actualCompletedAt || j.completedAt),
      j.createdBy || '',
      j.updatedBy || '',
      j.isArchived ? 'Archived' : 'Active'
    ]);

  // Sheet 2: Job Bag Groups (tblJobBagGroups)
  const groupRows = [...groups]
    .sort((a, b) => String(a.jobBagNo || '').localeCompare(String(b.jobBagNo || '')))
    .map((g) => {
      const assoc = jobs.filter((j) => String(j.jobBagNo || '').trim() === String(g.jobBagNo || '').trim() && !j.isArchived);
      return [
        g.id || '',
        g.jobBagNo || '',
        assoc.length,
        assoc.filter((j) => j.status === 'Completed').length,
        assoc.filter((j) => j.status === 'In Progress' || j.status === 'Awaiting Approval').length,
        assoc.filter((j) => j.status === 'Assigned' || j.status === 'On Hold').length,
        assoc.filter((j) => isJobOverdue(j, nowMs)).length,
        formatTimestamp(g.createdAt),
        formatTimestamp(g.updatedAt),
        g.remarks || '',
        g.recordState || 'active'
      ];
    });

  // Sheet 3: Workflow (tblWorkflow — trackable Main Steps ONLY; never informational sub-options!)
  const stepSecondsMap = new Map();
  for (const s of sessions) {
    if (s.status === 'Cancelled' || !s.workflowStepId) continue;
    const { activeMs } = computeSessionDurationsMs(s, nowMs);
    stepSecondsMap.set(s.workflowStepId, (stepSecondsMap.get(s.workflowStepId) || 0) + Math.round(activeMs / 1000));
  }
  const wfRows = [...steps]
    .sort((a, b) => String(a.jobId || '').localeCompare(String(b.jobId || '')) || Number(a.stepNumber || a.order || 0) - Number(b.stepNumber || b.order || 0))
    .map((st) => {
      const wf = wfMap.get(st.workflowId);
      const j = jobMap.get(st.jobId);
      return [
        st.workflowId || '',
        j?.jobId || st.jobCode || st.jobId || '',
        j?.jobBagNo || '',
        st.templateId || wf?.templateId || '',
        Number(wf?.templateVersion || 1),
        st.id || '',
        st.title || st.name || '',
        st.status || '',
        formatTimestamp(st.startedAt),
        formatTimestamp(st.completedAt),
        formatDurationHoursMinutes(stepSecondsMap.get(st.id) || 0),
        st.remarks || ''
      ];
    });

  // Sheet 4: Workflow Templates (tblWorkflowTemplates)
  const tplRows = templates.map((t) => [
    t.id || '',
    t.name || '',
    Number(t.version || 1),
    (t.steps || []).map((s) => `${s.order}. ${s.name}`).join(' | '),
    (t.steps || []).map((s) => (s.subOptions || []).length > 0 ? `${s.name}: ${(s.subOptions || []).join('; ')}` : '').filter(Boolean).join(' || '),
    (t.steps || []).map((s) => (s.qcChecklist || []).join('; ')).filter(Boolean).join(' || '),
    t.isActive !== false ? 'Active' : 'Disabled',
    formatTimestamp(t.createdAt),
    formatTimestamp(t.updatedAt)
  ]);

  // Sheet 5: Rework & Corrections (tblRework)
  const rwSecsMap = new Map();
  for (const s of sessions) {
    if (!s.reworkId || s.status === 'Cancelled') continue;
    const { activeMs } = computeSessionDurationsMs(s, nowMs);
    rwSecsMap.set(s.reworkId, (rwSecsMap.get(s.reworkId) || 0) + Math.round(activeMs / 1000));
  }
  const rwRows = [...reworks]
    .sort((a, b) => String(a.reworkRefNo || '').localeCompare(String(b.reworkRefNo || '')))
    .map((r) => [
      r.reworkRefNo || '',
      r.jobCode || jobMap.get(r.originalJobId)?.jobId || '',
      r.jobBagNo || '',
      r.correctionType || '',
      r.description || '',
      r.reason || '',
      (r.affectedColours || []).join(', '),
      r.requestedBy || '',
      r.priority || '',
      r.status || '',
      formatTimestamp(r.receivedAt),
      formatTimestamp(r.startedAt),
      formatTimestamp(r.completedAt),
      formatDurationHoursMinutes(rwSecsMap.get(r.id) || 0),
      r.remarks || '',
      formatTimestamp(r.createdAt),
      formatTimestamp(r.updatedAt),
      r.recordState || 'active'
    ]);

  // Sheet 6: Rework History (tblReworkHistory)
  const rwhRows = [...reworkHist]
    .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')))
    .map((h) => [
      h.id || '',
      h.reworkRefNo || '',
      h.jobCode || jobMap.get(h.originalJobId)?.jobId || '',
      h.jobBagNo || '',
      h.eventType || '',
      h.previousValue || '',
      h.newValue || '',
      h.description || '',
      formatTimestamp(h.timestamp),
      h.createdBy || ''
    ]);

  // Sheet 7: Time Sessions (tblTimeSessions)
  const tsRows = [...sessions]
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
    .map((s) => {
      const j = jobMap.get(s.jobId);
      const { activeMs } = computeSessionDurationsMs(s, nowMs);
      return [
        s.id || '',
        j?.jobId || s.jobCode || s.jobId || '',
        j?.jobBagNo || s.jobBagNo || '',
        s.reworkRefNo || '',
        s.workflowStepId || '',
        formatTimestamp(s.startedAt),
        formatTimestamp(s.pausedAt),
        formatTimestamp(s.resumedAt),
        formatTimestamp(s.completedAt),
        formatDurationHoursMinutes(activeMs / 1000),
        s.status || ''
      ];
    });

  // Sheet 8: Activity Log (tblActivityLog)
  const actRows = [...activities]
    .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')))
    .map((a) => {
      const j = jobMap.get(a.jobId);
      return [
        a.activityId || a.id || '',
        j?.jobId || a.jobCode || '',
        j?.jobBagNo || '',
        a.metadata?.reworkRefNo || '',
        a.eventType || '',
        a.description || '',
        formatTimestamp(a.timestamp),
        a.designerId || ''
      ];
    });

  // Sheet 9: Schedules & Deadlines (tblSchedules)
  const schRows = jobs
    .filter((j) => j.scheduledStartDate || j.deadlineDate)
    .map((j) => [
      j.jobId || '',
      j.jobBagNo || '',
      j.title || '',
      j.priority || '',
      j.status || '',
      j.scheduledStartDate || '',
      j.scheduledStartTime || '',
      j.scheduledEndDate || '',
      j.scheduledEndTime || '',
      j.expectedDurationMinutes ? Number(j.expectedDurationMinutes) : '',
      j.deadlineDate || '',
      j.deadlineTime || '',
      getDeadlineState(j, nowMs).label,
      j.schedulingNotes || ''
    ]);

  // Sheet 10: Notifications (tblNotifications)
  const ntfRows = [...notifications]
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .map((n) => [
      n.id || '',
      n.jobId ? (jobMap.get(n.jobId)?.jobId || n.jobId) : '',
      n.notificationType || '',
      n.title || '',
      n.description || '',
      n.isRead ? 'Read' : 'Unread',
      formatTimestamp(n.createdAt)
    ]);

  // Sheet 11: Settings (tblSettings)
  const setRows = settings
    .filter((s) => s.key !== HANDLE_SETTINGS_KEY && s.key !== 'backupFolderHandle')
    .map((s) => [s.key || '', s.label || '', formatTimestamp(s.updatedAt), JSON.stringify(s.value ?? {})]);

  // Sheet 12: Database Metadata
  const metaRows = [
    ['Database Schema Version', DB_VERSION],
    ['Application Version', APP_VERSION],
    ['Workbook Format Version', '2.0 (Structured Excel Tables)'],
    ['Primary Database', 'IndexedDB (PrepressDeskDB)'],
    ['Workbook Filename', EXCEL_DB_FILENAME],
    ['Workbook Generated Timestamp', nowTs],
    ['Last Successful Sync Timestamp', nowTs],
    ['Last Sync Operation', lastSyncOperation],
    ['Total Jobs', jobs.length],
    ['Total Job Bag Groups', groups.length],
    ['Total Workflow Instances', instances.length],
    ['Total Workflow Steps', steps.length],
    ['Total Rework Records', reworks.length],
    ['Total Rework History Events', reworkHist.length],
    ['Total Time Sessions', sessions.length],
    ['Total Activity Logs', activities.length],
    ['Total Notifications', notifications.length],
    ['Total Job Images', jobImages.length],
    ['Total Deleted Audit Records', deletedAudits.length]
  ];

  // Sheet 13: Deleted Records & Audit (tblDeletedRecords)
  const delRows = [...deletedAudits]
    .sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')))
    .map((d) => [
      d.id || '',
      d.entityType || '',
      d.recordId || '',
      d.jobId || '',
      d.jobBagNo || '',
      d.operation || '',
      d.previousSnapshot || '',
      formatTimestamp(d.deletedAt),
      d.reason || '',
      d.createdBy || ''
    ]);

  return [
    {
      name: 'Jobs',
      tableName: 'tblJobs',
      headers: ['Job ID', 'Job Bag No.', 'Group ID', 'Job Title', 'Job Assigned By', 'Job Source', 'Job Type', 'Received Date', 'Received Time', 'Deadline', 'Priority', 'Description', 'Additional Instructions', 'Remarks', 'Status', 'Progress', 'Created Timestamp', 'Updated Timestamp', 'Completed Timestamp', 'Created By', 'Updated By', 'Record State'],
      rows: jobsRows
    },
    {
      name: 'Job Bag Groups',
      tableName: 'tblJobBagGroups',
      headers: ['Group ID', 'Job Bag No.', 'Total Jobs', 'Completed Jobs', 'In Progress Jobs', 'Pending Jobs', 'Overdue Jobs', 'Created Timestamp', 'Updated Timestamp', 'Group Remarks', 'Record State'],
      rows: groupRows
    },
    {
      name: 'Workflow',
      tableName: 'tblWorkflow',
      headers: ['Workflow Instance ID', 'Job ID', 'Job Bag No.', 'Template ID', 'Template Version', 'Main Step ID', 'Main Step Name', 'Status', 'Start Timestamp', 'Completion Timestamp', 'Tracked Duration', 'Remarks'],
      rows: wfRows
    },
    {
      name: 'Workflow Templates',
      tableName: 'tblWorkflowTemplates',
      headers: ['Template ID', 'Template Name', 'Template Version', 'Main Step Structure', 'Informational Sub-options', 'Final QC Checklist', 'Template Status', 'Created Timestamp', 'Updated Timestamp'],
      rows: tplRows
    },
    {
      name: 'Rework & Corrections',
      tableName: 'tblRework',
      headers: ['Rework Reference No.', 'Original Job ID', 'Job Bag No.', 'Correction Type', 'Description', 'Reason', 'Affected Colour / Plate', 'Requested By', 'Priority', 'Status', 'Request Received Timestamp', 'Work Started Timestamp', 'Work Completed Timestamp', 'Tracked Duration', 'Remarks', 'Created Timestamp', 'Updated Timestamp', 'Record State'],
      rows: rwRows
    },
    {
      name: 'Rework History',
      tableName: 'tblReworkHistory',
      headers: ['History ID', 'Rework Reference No.', 'Original Job ID', 'Job Bag No.', 'Event Type', 'Previous Value', 'New Value', 'Description', 'Timestamp', 'Created By'],
      rows: rwhRows
    },
    {
      name: 'Time Sessions',
      tableName: 'tblTimeSessions',
      headers: ['Session ID', 'Job ID', 'Job Bag No.', 'Rework Reference No.', 'Workflow Step ID', 'Start Timestamp', 'Pause Timestamp', 'Resume Timestamp', 'End Timestamp', 'Active Duration', 'Session Status'],
      rows: tsRows
    },
    {
      name: 'Activity Log',
      tableName: 'tblActivityLog',
      headers: ['Activity ID', 'Job ID', 'Job Bag No.', 'Rework Reference No.', 'Activity Type', 'Description', 'Timestamp', 'Created By'],
      rows: actRows
    },
    {
      name: 'Schedules & Deadlines',
      tableName: 'tblSchedules',
      headers: ['Job ID', 'Job Bag No.', 'Job Title', 'Priority', 'Status', 'Scheduled Start Date', 'Scheduled Start Time', 'Scheduled End Date', 'Scheduled End Time', 'Expected (min)', 'Deadline Date', 'Deadline Time', 'Deadline Condition', 'Scheduling Notes'],
      rows: schRows
    },
    {
      name: 'Notifications',
      tableName: 'tblNotifications',
      headers: ['Notification ID', 'Job ID', 'Type', 'Title', 'Description', 'Status', 'Created Timestamp'],
      rows: ntfRows
    },
    {
      name: 'Settings',
      tableName: 'tblSettings',
      headers: ['Key', 'Label', 'Updated Timestamp', 'Value JSON'],
      rows: setRows
    },
    {
      name: 'Database Metadata',
      headers: ['Property', 'Value'],
      rows: metaRows
    },
    {
      name: 'Job Images',
      tableName: 'tblJobImages',
      headers: ['Image ID', 'Job ID', 'Job Bag No.', 'Image Type', 'File Name', 'MIME Type', 'File Size', 'Uploaded Timestamp', 'Updated Timestamp', 'Image Storage Reference', 'Record State'],
      rows: [...jobImages]
        .sort((a, b) => String(a.uploadedAt || '').localeCompare(String(b.uploadedAt || '')))
        .map((img) => {
          const job = jobMap.get(img.jobId);
          return [
            img.imageId || '',
            job?.jobId || img.jobCode || img.jobId || '',
            job?.jobBagNo || img.jobBagNo || '',
            img.imageType || '',
            img.fileName || '',
            img.mimeType || '',
            Number(img.fileSize || 0),
            formatTimestamp(img.uploadedAt),
            formatTimestamp(img.updatedAt),
            `indexeddb://PrepressDeskDB/jobImages/${img.imageId}`,
            img.recordState || 'active'
          ];
        })
    },
    {
      name: 'Deleted Records & Audit',
      tableName: 'tblDeletedRecords',
      headers: ['Audit ID', 'Entity Type', 'Record ID', 'Job ID', 'Job Bag No.', 'Operation', 'Previous Snapshot', 'Deletion Timestamp', 'Reason', 'Created By'],
      rows: delRows
    }
  ];
}

/**
 * Connect (or reconnect) a user-authorized local folder to store PREPRESS_DESK_DATABASE.xlsx.
 */
export async function connectExcelDatabaseFolder() {
  if (!isExcelFolderApiSupported()) {
    throw new Error('File System Access API is not supported in this browser. Use "Export Excel Database" for manual download fallback.');
  }
  const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
  await db.put(STORES.SETTINGS, {
    key: HANDLE_SETTINGS_KEY,
    label: 'Excel Mirror Folder Handle',
    value: { handle, name: handle.name || 'Data Folder' },
    updatedAt: new Date().toISOString()
  });

  // Check if PREPRESS_DESK_DATABASE.xlsx already exists and verify external edits
  let existingInfo = { exists: false, lastModified: null, size: 0 };
  try {
    const fileHandle = await handle.getFileHandle(EXCEL_DB_FILENAME, { create: false });
    const file = await fileHandle.getFile();
    existingInfo = { exists: true, lastModified: file.lastModified, size: file.size };
  } catch {
    existingInfo = { exists: false, lastModified: null, size: 0 };
  }

  await saveExcelSyncMeta({
    folderName: handle.name || 'Data Folder',
    syncStatus: existingInfo.exists ? 'Pending' : 'Syncing',
    lastError: ''
  });

  const syncRes = await flushExcelSyncQueue({ forceOverwrite: !existingInfo.exists, silent: false });
  return { folderName: handle.name || 'Data Folder', existingInfo, syncRes };
}

/**
 * Serialized writer processing excelSyncQueue into PREPRESS_DESK_DATABASE.xlsx.
 */
export async function flushExcelSyncQueue({ forceOverwrite = false, silent = false } = {}) {
  if (syncInFlight) return { status: 'busy' };
  syncInFlight = true;

  try {
    const handleRec = await db.get(STORES.SETTINGS, HANDLE_SETTINGS_KEY);
    const metaRec = await db.get(STORES.SETTINGS, META_SETTINGS_KEY);
    const meta = metaRec?.value || {};
    const folderHandle = handleRec?.value?.handle || null;

    if (!folderHandle || !isExcelFolderApiSupported()) {
      await saveExcelSyncMeta({ syncStatus: 'Disconnected', lastError: folderHandle ? 'Browser lacks File System Access API.' : 'No data folder connected.' });
      return { status: 'disconnected' };
    }

    let perm = await folderHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted' && !silent) {
      perm = await folderHandle.requestPermission({ mode: 'readwrite' });
    }
    if (perm !== 'granted') {
      await saveExcelSyncMeta({ syncStatus: 'Pending', lastError: 'Folder write permission needed — click Reconnect Excel Database.' });
      return { status: 'permission-needed' };
    }

    // External modification guard (never silently overwrite an externally edited workbook)
    try {
      const existingFh = await folderHandle.getFileHandle(EXCEL_DB_FILENAME, { create: false });
      const existingFile = await existingFh.getFile();
      if (!forceOverwrite && meta.lastFileModifiedMs && existingFile.lastModified > meta.lastFileModifiedMs + 2000) {
        await saveExcelSyncMeta({
          syncStatus: 'Failed',
          lastError: 'External modification detected in PREPRESS_DESK_DATABASE.xlsx. Sync paused to protect your edits — use Reconnect / Sync Now to overwrite from IndexedDB master.'
        });
        return { status: 'external-conflict' };
      }
    } catch {
      // File doesn't exist yet; will create below
    }

    await saveExcelSyncMeta({ syncStatus: 'Syncing', lastError: '' });

    const queue = await db.getAll(STORES.EXCEL_SYNC_QUEUE);
    const pendingOps = queue.filter((q) => q.syncStatus !== 'synced');
    const lastOpLabel = pendingOps.length > 0 ? `${pendingOps[pendingOps.length - 1].operationType} ${pendingOps[pendingOps.length - 1].entityType}` : 'FULL SYNC';

    const sheets = await buildMasterDatabaseSheets({ lastSyncOperation: lastOpLabel });
    const bytes = buildXlsxBytes(sheets, { title: 'PREPRESS DESK Master Database Mirror' });

    const fileHandle = await folderHandle.getFileHandle(EXCEL_DB_FILENAME, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(bytes);
    await writable.close();

    // Verify write succeeded
    const verifiedFile = await fileHandle.getFile();
    if (!verifiedFile || verifiedFile.size === 0) {
      throw new Error('Write verification failed: Excel file size is 0 bytes.');
    }

    // Mark queued items synced only AFTER verified write
    if (pendingOps.length > 0) {
      await db.runTransaction([STORES.EXCEL_SYNC_QUEUE], 'readwrite', async (tx) => {
        const qStore = tx.objectStore(STORES.EXCEL_SYNC_QUEUE);
        for (const op of pendingOps) {
          qStore.delete(op.id);
        }
      });
    }

    const nowIso = new Date().toISOString();
    await saveExcelSyncMeta({
      syncStatus: 'Synced',
      lastSyncedAt: nowIso,
      lastFileModifiedMs: verifiedFile.lastModified,
      lastFileSize: verifiedFile.size,
      lastSyncOperation: lastOpLabel,
      lastError: ''
    });

    return { status: 'synced', bytes: verifiedFile.size, processedOps: pendingOps.length, syncedAt: nowIso };
  } catch (err) {
    const queue = await db.getAll(STORES.EXCEL_SYNC_QUEUE).catch(() => []);
    const pending = queue.filter((q) => q.syncStatus !== 'synced');
    for (const op of pending.slice(0, 20)) {
      await db.put(STORES.EXCEL_SYNC_QUEUE, {
        ...op,
        retryCount: Number(op.retryCount || 0) + 1,
        syncStatus: 'failed',
        lastError: err?.message || 'Excel write failed',
        updatedAt: new Date().toISOString()
      }).catch(() => {});
    }
    await saveExcelSyncMeta({
      syncStatus: 'Failed',
      lastError: err?.message || 'Unable to write PREPRESS_DESK_DATABASE.xlsx.'
    });
    return { status: 'failed', error: err?.message || 'Write failed' };
  } finally {
    syncInFlight = false;
  }
}

/**
 * Fallback direct download of PREPRESS_DESK_DATABASE.xlsx (works in all browsers).
 */
export async function downloadMasterDatabaseExcel() {
  const sheets = await buildMasterDatabaseSheets({ lastSyncOperation: 'MANUAL EXPORT' });
  const bytes = buildXlsxBytes(sheets, { title: 'PREPRESS DESK Master Database Mirror' });
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = EXCEL_DB_FILENAME;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { filename: EXCEL_DB_FILENAME, byteLength: bytes.byteLength, sheetCount: sheets.length };
}
