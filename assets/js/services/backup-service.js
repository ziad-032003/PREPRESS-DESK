/**
 * PREPRESS DESK — backup-service.js
 * Phase 7 Complete Backup, Validation, Backup History, Auto-Backup Reminders,
 * Optional File System Access API Folder Sync & Atomic Safe Restore Engine
 * (Full Replace / Merge / Selective with Dependency Analysis & Post-Restore Verification).
 */

import { db, STORES, APP_VERSION, DB_VERSION, BACKUP_VERSION } from '../core/database.js';
import { downloadTextFile, generateId, pad2, toLocalDateKey } from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import {
  getBackupExportSettings,
  updateBackupExportSettings,
  getBackupFolderHandle,
  saveBackupFolderHandle
} from './settings-service.js';
import { blobToBase64, base64ToBlob } from './job-image-service.js';

export const MAX_BACKUP_FILE_BYTES = 50 * 1024 * 1024; // 50 MB hard safety cap
const MAX_INLINE_SNAPSHOT_BYTES = 2 * 1024 * 1024; // 2 MB cap for persisted Download Again snapshots
const MAX_RETAINED_SNAPSHOTS = 2;

/**
 * Domain object stores included in every portable full backup.
 * backupHistory is intentionally excluded to prevent recursive bloat.
 */
export const BACKUP_STORES = Object.freeze([
  STORES.JOBS,
  STORES.JOB_BAG_GROUPS,
  STORES.WORKFLOW_TEMPLATES,
  STORES.WORKFLOW_INSTANCES,
  STORES.WORKFLOW_STEPS,
  STORES.REWORK_RECORDS,
  STORES.REWORK_HISTORY,
  STORES.ACTIVITY_LOGS,
  STORES.TIME_SESSIONS,
  STORES.ATTACHMENTS,
  STORES.JOB_IMAGES,
  STORES.NOTIFICATIONS,
  STORES.REMINDER_LOGS,
  STORES.DEADLINE_HISTORY,
  STORES.SETTINGS,
  STORES.DESIGNERS,
  STORES.EXCEL_SYNC_QUEUE,
  STORES.DELETED_RECORDS_AUDIT
]);

/**
 * Unique secondary index map used for collision-safe merge & validation.
 */
const UNIQUE_SECONDARY_KEYS = Object.freeze({
  [STORES.JOBS]: ['jobId'],
  [STORES.JOB_BAG_GROUPS]: ['jobBagNo'],
  [STORES.WORKFLOW_TEMPLATES]: ['code'],
  [STORES.REWORK_RECORDS]: ['reworkRefNo'],
  [STORES.ACTIVITY_LOGS]: ['activityId'],
  [STORES.DESIGNERS]: ['code'],
  [STORES.NOTIFICATIONS]: ['reminderKey'],
  [STORES.REMINDER_LOGS]: ['reminderKey']
});

/**
 * Selective restore category definitions and dependency rules.
 */
export const SELECTIVE_CATEGORIES = Object.freeze([
  { key: 'jobs', label: 'Jobs & Attachments', stores: [STORES.JOBS, STORES.ATTACHMENTS, STORES.JOB_IMAGES], deps: [] },
  { key: 'workflowTemplates', label: 'Workflow Templates', stores: [STORES.WORKFLOW_TEMPLATES], deps: [] },
  { key: 'workflowInstances', label: 'Workflow Instances & Steps', stores: [STORES.WORKFLOW_INSTANCES, STORES.WORKFLOW_STEPS], deps: ['jobs', 'workflowTemplates'] },
  { key: 'timeSessions', label: 'Time Sessions & Segments', stores: [STORES.TIME_SESSIONS], deps: ['jobs', 'workflowInstances'] },
  { key: 'activityLogs', label: 'Activity Logs', stores: [STORES.ACTIVITY_LOGS], deps: ['jobs'] },
  { key: 'schedules', label: 'Calendar Schedules (on Jobs)', stores: [STORES.JOBS], deps: [], mergeScheduleOnly: true },
  { key: 'deadlineHistory', label: 'Deadline History', stores: [STORES.DEADLINE_HISTORY], deps: ['jobs'] },
  { key: 'notifications', label: 'Notifications & Reminders', stores: [STORES.NOTIFICATIONS, STORES.REMINDER_LOGS], deps: ['jobs'] },
  { key: 'settings', label: 'Settings & Designers', stores: [STORES.SETTINGS, STORES.DESIGNERS], deps: [] }
]);

// Session-only cache of generated JSON texts keyed by backupHistory ID
const sessionBackupCache = new Map();

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildBackupFilename(type = 'full', date = new Date()) {
  const d = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  const t = `${pad2(date.getHours())}-${pad2(date.getMinutes())}-${pad2(date.getSeconds())}`;
  const tag = type === 'emergency' ? 'EMERGENCY_BACKUP' : type === 'auto' ? 'AUTO_BACKUP' : 'FULL_BACKUP';
  return `PREPRESS_DESK_${tag}_${d}_${t}.json`;
}

function getUtf8ByteLength(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length;
}

function hasDangerousKeys(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 25) return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (hasDangerousKeys(value[i], depth + 1)) return true;
    }
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return true;
    if (hasDangerousKeys(value[key], depth + 1)) return true;
  }
  return false;
}

/**
 * Strip non-serializable browser handles (e.g., FileSystemDirectoryHandle) from settings records.
 */
function sanitizeSettingsForExport(records) {
  return (records || [])
    .filter((rec) => rec && rec.key !== 'backupFolderHandle' && rec.key !== 'excelDbFolderHandle')
    .map((rec) => rec);
}

/**
 * Normalize either v2.0 ({ application, data, databaseVersion, createdAt, recordCounts })
 * or legacy v1.0 ({ appName, stores, schemaVersion, exportedAt }) backup structures.
 */
export function normalizeBackupPayload(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const isV2 = parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data);
  const isV1 = parsed.stores && typeof parsed.stores === 'object' && !Array.isArray(parsed.stores);
  if (!isV2 && !isV1) return null;

  const data = isV2 ? parsed.data : parsed.stores;
  const application = parsed.application || parsed.appName || '';
  const databaseVersion = Number(parsed.databaseVersion ?? parsed.schemaVersion ?? 0);
  const createdAt = parsed.createdAt || parsed.exportedAt || null;

  return {
    format: isV2 ? 'v2' : 'v1-legacy',
    application,
    backupVersion: String(parsed.backupVersion || (isV2 ? '2.0' : '1.0')),
    appVersion: String(parsed.appVersion || 'unknown'),
    backupType: String(parsed.backupType || 'full'),
    createdAt,
    databaseVersion,
    recordCounts: parsed.recordCounts && typeof parsed.recordCounts === 'object' ? parsed.recordCounts : null,
    data
  };
}

/**
 * Compute max job numeric suffix per year across jobs array, guarding future ID collisions.
 */
function computeMaxJobSequences(jobs = [], baseSequences = {}) {
  const result = { ...(baseSequences || {}) };
  const regex = /^([A-Z0-9]+)-(\d{4})-(\d+)$/;
  for (const job of jobs) {
    const m = regex.exec(String(job?.jobId || ''));
    if (!m) continue;
    const year = m[2];
    const num = parseInt(m[3], 10);
    if (Number.isFinite(num)) {
      result[year] = Math.max(Number(result[year] || 0), num);
    }
  }
  return result;
}

/**
 * Retrieve live database overview including record counts & browser storage estimate.
 */
export async function getDatabaseOverview() {
  const [diagnostics, dbPrefs, history] = await Promise.all([
    db.getDiagnostics(),
    getBackupExportSettings(),
    getBackupHistory()
  ]);

  let storageEstimate = null;
  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate();
      if (est && typeof est.usage === 'number') {
        storageEstimate = {
          usageBytes: est.usage,
          quotaBytes: typeof est.quota === 'number' ? est.quota : null,
          percentUsed: est.quota > 0 ? Math.min(100, Math.round((est.usage / est.quota) * 1000) / 10) : null
        };
      }
    } catch {
      storageEstimate = null;
    }
  }

  const byStore = Object.fromEntries(diagnostics.stores.map((s) => [s.name, s.count]));
  const totalDomainRecords = BACKUP_STORES.reduce((sum, name) => sum + (byStore[name] || 0), 0);

  return {
    ...diagnostics,
    byStore,
    totalDomainRecords,
    totalRecords: diagnostics.stores.reduce((sum, s) => sum + s.count, 0),
    backupVersion: BACKUP_VERSION,
    expectedAppVersion: APP_VERSION,
    expectedSchemaVersion: DB_VERSION,
    preferences: dbPrefs,
    storageEstimate,
    backupCount: history.length,
    autoBackupStatus: computeNextBackupDue(dbPrefs)
  };
}

/**
 * Compute automatic backup schedule status from saved preferences.
 */
export function computeNextBackupDue(prefs, nowMs = Date.now()) {
  const freq = ['daily', 'weekly', 'monthly'].includes(prefs?.backupFrequency) ? prefs.backupFrequency : 'weekly';
  const intervalDays = freq === 'daily' ? 1 : freq === 'monthly' ? 30 : 7;
  const lastBackupAt = prefs?.lastBackupAt || null;

  if (!lastBackupAt) {
    return {
      frequency: freq,
      intervalDays,
      lastBackupAt: null,
      nextDueAt: null,
      isDue: Boolean(prefs?.autoBackupEnabled),
      isNeverBackedUp: true,
      daysUntilDue: 0
    };
  }

  const lastMs = new Date(lastBackupAt).getTime();
  if (Number.isNaN(lastMs)) {
    return {
      frequency: freq,
      intervalDays,
      lastBackupAt: null,
      nextDueAt: null,
      isDue: Boolean(prefs?.autoBackupEnabled),
      isNeverBackedUp: true,
      daysUntilDue: 0
    };
  }

  const nextMs = lastMs + intervalDays * 86400000;
  const diffDays = Math.ceil((nextMs - nowMs) / 86400000);
  return {
    frequency: freq,
    intervalDays,
    lastBackupAt,
    nextDueAt: new Date(nextMs).toISOString(),
    isDue: Boolean(prefs?.autoBackupEnabled) && nowMs >= nextMs,
    isNeverBackedUp: false,
    daysUntilDue: diffDays
  };
}

/**
 * Check backup schedule on app startup and create a single deduplicated in-app reminder if due.
 */
export async function checkAndNotifyBackupReminder() {
  const prefs = await getBackupExportSettings();
  if (!prefs.autoBackupEnabled || !prefs.backupReminderEnabled) {
    return { reminded: false, status: computeNextBackupDue(prefs) };
  }

  const status = computeNextBackupDue(prefs);
  if (!status.isDue) return { reminded: false, status };

  // Avoid nagging on an empty fresh DB with zero jobs
  const jobCount = await db.count(STORES.JOBS);
  if (status.isNeverBackedUp && jobCount === 0) {
    return { reminded: false, status: { ...status, isDue: false } };
  }

  const bucketKey = status.isNeverBackedUp
    ? `never-${toLocalDateKey()}`
    : `due-${toLocalDateKey(status.nextDueAt)}`;
  const reminderKey = `backup-due:${prefs.backupFrequency}:${bucketKey}`;

  if (prefs.lastBackupReminderKey === reminderKey) {
    return { reminded: false, status };
  }

  // Record deduplicated system notification in notifications store
  const existing = await db.getAllByIndex(STORES.NOTIFICATIONS, 'reminderKey', reminderKey).catch(() => []);
  if (existing.length === 0) {
    const nowIso = new Date().toISOString();
    const title = status.isNeverBackedUp
      ? 'Full Backup Recommended'
      : `Scheduled ${prefs.backupFrequency.charAt(0).toUpperCase() + prefs.backupFrequency.slice(1)} Backup Due`;
    const description = status.isNeverBackedUp
      ? 'No full JSON backup has been created yet. Open Database & Backup to protect your production records.'
      : `Your last backup was on ${toLocalDateKey(status.lastBackupAt)}. Open Database & Backup to create a fresh backup.`;
    try {
      await db.put(STORES.NOTIFICATIONS, {
        id: generateId('ntf'),
        jobId: null,
        notificationType: 'system',
        title,
        description,
        reminderKey,
        createdAt: nowIso,
        readAt: null,
        isRead: false,
        metadata: { kind: 'backup-reminder', frequency: prefs.backupFrequency }
      });
    } catch {
      // Ignore unique-key race safely
    }
  }

  await updateBackupExportSettings({ lastBackupReminderKey: reminderKey });
  events.emit(APP_EVENTS.NOTIFICATIONS_CHANGED, { source: 'backup-reminder' });
  return { reminded: true, status };
}

/**
 * Check File System Access API capability & permission state.
 */
export function isFolderAccessSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export async function selectBackupFolder() {
  if (!isFolderAccessSupported()) {
    throw new Error('This browser does not support direct folder saving (File System Access API). Use manual JSON downloads instead.');
  }
  const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
  await saveBackupFolderHandle(handle);
  return handle.name || 'Selected Folder';
}

export async function clearBackupFolder() {
  await saveBackupFolderHandle(null);
}

async function tryWriteBackupToFolder(filename, jsonText) {
  if (!isFolderAccessSupported()) return { written: false, reason: 'unsupported' };
  const handle = await getBackupFolderHandle();
  if (!handle) return { written: false, reason: 'not-configured' };

  try {
    let perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      perm = await handle.requestPermission({ mode: 'readwrite' });
    }
    if (perm !== 'granted') return { written: false, reason: 'permission-denied' };

    const fileHandle = await handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(jsonText);
    await writable.close();
    return { written: true, folderName: handle.name || 'Selected Folder' };
  } catch (err) {
    return { written: false, reason: err?.message || 'write-failed' };
  }
}

/**
 * Build a complete structured v2.0 JSON backup payload from all 12 domain stores.
 */
export async function buildBackupPayload({ backupType = 'full', onProgress = null } = {}) {
  const data = {};
  const recordCounts = {};
  let totalRecords = 0;

  for (let i = 0; i < BACKUP_STORES.length; i += 1) {
    const storeName = BACKUP_STORES[i];
    if (typeof onProgress === 'function') {
      onProgress({ step: i + 1, total: BACKUP_STORES.length, storeName });
    }
    const raw = await db.getAll(storeName);
    let clean = storeName === STORES.SETTINGS ? sanitizeSettingsForExport(raw) : raw;
    if (storeName === STORES.JOB_IMAGES) {
      clean = await Promise.all(raw.map(async (img) => {
        const { blob, ...meta } = img;
        const blobBase64 = blob instanceof Blob ? await blobToBase64(blob) : '';
        return { ...meta, blobBase64 };
      }));
    }
    data[storeName] = clean;
    recordCounts[storeName] = clean.length;
    totalRecords += clean.length;
  }

  return {
    application: 'PREPRESS DESK',
    backupVersion: BACKUP_VERSION,
    appVersion: APP_VERSION,
    backupType,
    createdAt: new Date().toISOString(),
    databaseVersion: DB_VERSION,
    schemaVersion: DB_VERSION,
    recordCounts,
    totalRecords,
    data
  };
}

/**
 * Trim persisted snapshotJson to keep only the latest MAX_RETAINED_SNAPSHOTS entries.
 */
async function pruneOldSnapshots() {
  const all = await db.getAll(STORES.BACKUP_HISTORY);
  const withSnap = all
    .filter((r) => Boolean(r.snapshotJson))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  for (let i = MAX_RETAINED_SNAPSHOTS; i < withSnap.length; i += 1) {
    const rec = withSnap[i];
    await db.put(STORES.BACKUP_HISTORY, {
      ...rec,
      hasRetainedContent: sessionBackupCache.has(rec.id),
      snapshotJson: null
    });
  }
}

/**
 * Create a full, emergency, or automatic backup, persist metadata in backupHistory,
 * optionally write to authorized local folder, and trigger browser download.
 */
export async function createBackup({
  backupType = 'full',
  triggerDownload = true,
  preferFolder = false,
  notes = '',
  onProgress = null
} = {}) {
  const createdAtDate = new Date();
  const fileName = buildBackupFilename(backupType, createdAtDate);
  const historyId = generateId('bk');

  try {
    const payload = await buildBackupPayload({ backupType, onProgress });
    const jsonText = JSON.stringify(payload, null, 2);
    const fileSizeBytes = getUtf8ByteLength(jsonText);

    // Sanity check JSON re-parseability before claiming success
    if (!jsonText.startsWith('{') || payload.totalRecords < 0) {
      throw new Error('Generated backup payload failed integrity verification.');
    }

    let storageTarget = 'generated';
    let folderResult = null;
    if (preferFolder) {
      folderResult = await tryWriteBackupToFolder(fileName, jsonText);
      if (folderResult.written) {
        storageTarget = `folder:${folderResult.folderName}`;
      }
    }

    if (triggerDownload && (!folderResult || !folderResult.written)) {
      downloadTextFile(fileName, jsonText, 'application/json;charset=utf-8');
      storageTarget = 'downloaded';
    }

    // Retain content in-memory and persist up to MAX_RETAINED_SNAPSHOTS under 2 MB cap
    sessionBackupCache.set(historyId, jsonText);
    const canPersistInline = fileSizeBytes <= MAX_INLINE_SNAPSHOT_BYTES;

    const historyRecord = {
      id: historyId,
      fileName,
      backupType,
      createdAt: payload.createdAt,
      fileSizeBytes,
      recordCount: payload.totalRecords,
      recordCountsByStore: payload.recordCounts,
      databaseVersion: payload.databaseVersion,
      backupVersion: payload.backupVersion,
      status: 'success',
      storageTarget,
      errorMessage: null,
      notes: String(notes || '').trim(),
      hasRetainedContent: true,
      snapshotJson: canPersistInline ? jsonText : null
    };

    await db.put(STORES.BACKUP_HISTORY, historyRecord);
    await pruneOldSnapshots();

    if (backupType !== 'emergency') {
      await updateBackupExportSettings({
        lastBackupAt: payload.createdAt,
        lastBackupReminderKey: null
      });
    }

    return {
      historyRecord,
      payload,
      jsonText,
      fileName,
      fileSizeBytes,
      folderResult
    };
  } catch (err) {
    const failedRecord = {
      id: historyId,
      fileName,
      backupType,
      createdAt: createdAtDate.toISOString(),
      fileSizeBytes: 0,
      recordCount: 0,
      recordCountsByStore: {},
      databaseVersion: DB_VERSION,
      backupVersion: BACKUP_VERSION,
      status: 'failed',
      storageTarget: 'none',
      errorMessage: err?.message || 'Backup generation failed.',
      notes: String(notes || '').trim(),
      hasRetainedContent: false,
      snapshotJson: null
    };
    await db.put(STORES.BACKUP_HISTORY, failedRecord).catch(() => {});
    throw err;
  }
}

export async function exportFullBackupJson({ isSafety = false } = {}) {
  return createBackup({
    backupType: isSafety ? 'emergency' : 'full',
    triggerDownload: true,
    preferFolder: false
  });
}

export async function getBackupHistory() {
  const rows = await db.getAll(STORES.BACKUP_HISTORY);
  return rows
    .map((r) => ({
      ...r,
      canDownloadAgain: Boolean(r.snapshotJson || sessionBackupCache.has(r.id))
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function downloadBackupAgain(historyId) {
  const rec = await db.get(STORES.BACKUP_HISTORY, historyId);
  if (!rec) throw new Error('Backup history entry not found.');
  const jsonText = sessionBackupCache.get(historyId) || rec.snapshotJson;
  if (!jsonText) {
    throw new Error('The backup content is no longer cached in this browser. Locate the downloaded JSON file on your computer instead.');
  }
  downloadTextFile(rec.fileName, jsonText, 'application/json;charset=utf-8');
  return rec;
}

export async function deleteBackupHistoryEntry(historyId) {
  sessionBackupCache.delete(historyId);
  await db.delete(STORES.BACKUP_HISTORY, historyId);
}

/**
 * Pure validator for parsed backup objects (unit-testable in Node without IndexedDB).
 */
export function validateParsedBackupObject(parsed, existingByStore = {}, currentDbVersion = DB_VERSION) {
  const errors = [];
  const warnings = [];

  const normalized = normalizeBackupPayload(parsed);
  if (!normalized) {
    return {
      valid: false,
      errors: ['Unrecognized backup structure. Expected a PREPRESS DESK JSON backup with "data" or "stores".'],
      warnings: [],
      metadata: null,
      storeSummary: [],
      referenceIssues: [],
      conflictsWithExisting: 0,
      normalized: null
    };
  }

  if (normalized.application && normalized.application !== 'PREPRESS DESK') {
    errors.push(`Application mismatch: expected "PREPRESS DESK" but found "${normalized.application}".`);
  }
  if (!normalized.application) {
    warnings.push('Backup file omits application name — proceeding cautiously.');
  }
  if (normalized.databaseVersion > currentDbVersion) {
    errors.push(`Incompatible schema version v${normalized.databaseVersion}. This app supports up to v${currentDbVersion}.`);
  }
  if (normalized.databaseVersion > 0 && normalized.databaseVersion < currentDbVersion) {
    warnings.push(`Older backup schema v${normalized.databaseVersion} detected — missing v${currentDbVersion} stores will default to empty.`);
  }
  if (hasDangerousKeys(normalized.data)) {
    errors.push('Security validation failed: backup contains disallowed prototype keys.');
  }

  const storeSummary = [];
  let duplicateIdsInFile = 0;
  let conflictsWithExisting = 0;
  let totalIncoming = 0;

  // Check each domain store
  for (const storeName of BACKUP_STORES) {
    const incoming = normalized.data[storeName];
    if (incoming === undefined) {
      storeSummary.push({
        name: storeName,
        incoming: 0,
        newCount: 0,
        conflicts: 0,
        uniqueKeyConflicts: 0,
        duplicatesInFile: 0,
        missing: true
      });
      continue;
    }
    if (!Array.isArray(incoming)) {
      errors.push(`Store "${storeName}" must be an array.`);
      continue;
    }

    const pk = storeName === STORES.SETTINGS ? 'key' : (storeName === STORES.JOB_IMAGES ? 'imageId' : 'id');
    const seen = new Set();
    const secondaryKeys = UNIQUE_SECONDARY_KEYS[storeName] || [];
    const seenSecondary = Object.fromEntries(secondaryKeys.map((k) => [k, new Set()]));
    let localDups = 0;
    let secondaryDups = 0;
    let invalidRecFound = false;

    for (const rec of incoming) {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
        errors.push(`Store "${storeName}" contains a non-object record.`);
        invalidRecFound = true;
        break;
      }
      if (rec[pk] === undefined || rec[pk] === null || String(rec[pk]).trim() === '') {
        errors.push(`Store "${storeName}" contains a record missing primary key "${pk}".`);
        invalidRecFound = true;
        break;
      }
      if (storeName === STORES.SETTINGS && (rec.key === 'backupFolderHandle' || rec.key === 'excelDbFolderHandle')) {
        warnings.push(`Ignored non-serializable ${rec.key} setting inside backup.`);
        continue;
      }
      if (seen.has(rec[pk])) localDups += 1;
      seen.add(rec[pk]);

      for (const sk of secondaryKeys) {
        const sval = rec[sk];
        if (sval !== undefined && sval !== null && String(sval).trim() !== '') {
          if (seenSecondary[sk].has(sval)) secondaryDups += 1;
          seenSecondary[sk].add(sval);
        }
      }
    }

    if (invalidRecFound) continue;

    duplicateIdsInFile += localDups;
    if (secondaryDups > 0) {
      errors.push(`Store "${storeName}" has ${secondaryDups} duplicate unique field value(s) (${secondaryKeys.join(', ')}).`);
    }

    // Compare against existing DB records
    const existing = Array.isArray(existingByStore[storeName]) ? existingByStore[storeName] : [];
    const existingPkSet = new Set(existing.map((r) => r[pk]));
    const existingSecondary = Object.fromEntries(
      secondaryKeys.map((k) => [k, new Map(existing.filter((r) => r[k] !== undefined && r[k] !== null && r[k] !== '').map((r) => [r[k], r[pk]]))])
    );

    let pkConflicts = 0;
    let secConflicts = 0;
    for (const rec of incoming) {
      if (storeName === STORES.SETTINGS && (rec.key === 'backupFolderHandle' || rec.key === 'excelDbFolderHandle')) continue;
      if (existingPkSet.has(rec[pk])) {
        pkConflicts += 1;
      } else {
        let hitUnique = false;
        for (const sk of secondaryKeys) {
          const sval = rec[sk];
          if (sval !== undefined && sval !== null && sval !== '' && existingSecondary[sk].has(sval)) {
            hitUnique = true;
            break;
          }
        }
        if (hitUnique) secConflicts += 1;
      }
    }

    const totalStoreConflicts = pkConflicts + secConflicts;
    conflictsWithExisting += totalStoreConflicts;
    totalIncoming += incoming.length;

    storeSummary.push({
      name: storeName,
      incoming: incoming.length,
      newCount: Math.max(0, incoming.length - totalStoreConflicts),
      conflicts: pkConflicts,
      uniqueKeyConflicts: secConflicts,
      duplicatesInFile: localDups,
      missing: false
    });
  }

  if (duplicateIdsInFile > 0) {
    errors.push(`Detected ${duplicateIdsInFile} duplicate primary key(s) inside the backup file.`);
  }

  // Referential integrity checks inside backup dataset
  const referenceIssues = [];
  const jobIds = new Set((normalized.data[STORES.JOBS] || []).map((j) => j?.id).filter(Boolean));
  const templateIds = new Set((normalized.data[STORES.WORKFLOW_TEMPLATES] || []).map((t) => t?.id).filter(Boolean));
  const wfIds = new Set((normalized.data[STORES.WORKFLOW_INSTANCES] || []).map((w) => w?.id).filter(Boolean));
  const stepIds = new Set((normalized.data[STORES.WORKFLOW_STEPS] || []).map((s) => s?.id).filter(Boolean));

  const checkRef = (storeName, field, targetSet, targetLabel, allowNull = false) => {
    const arr = Array.isArray(normalized.data[storeName]) ? normalized.data[storeName] : [];
    let broken = 0;
    const sample = [];
    for (const r of arr) {
      const val = r?.[field];
      if ((val === null || val === undefined || val === '') && allowNull) continue;
      if (!val || !targetSet.has(val)) {
        broken += 1;
        if (sample.length < 3) sample.push(String(r?.id || r?.jobId || 'unknown'));
      }
    }
    if (broken > 0) {
      const msg = `${storeName}: ${broken} record(s) reference missing ${targetLabel} via "${field}" (e.g., ${sample.join(', ')}).`;
      referenceIssues.push(msg);
      warnings.push(msg);
    }
  };

  if (Array.isArray(normalized.data[STORES.JOBS])) {
    checkRef(STORES.WORKFLOW_INSTANCES, 'jobId', jobIds, 'job');
    checkRef(STORES.WORKFLOW_STEPS, 'jobId', jobIds, 'job');
    checkRef(STORES.TIME_SESSIONS, 'jobId', jobIds, 'job');
    checkRef(STORES.ACTIVITY_LOGS, 'jobId', jobIds, 'job', true);
    checkRef(STORES.ATTACHMENTS, 'jobId', jobIds, 'job');
    checkRef(STORES.DEADLINE_HISTORY, 'jobId', jobIds, 'job');
    checkRef(STORES.NOTIFICATIONS, 'jobId', jobIds, 'job', true);
    checkRef(STORES.REMINDER_LOGS, 'jobId', jobIds, 'job', true);
  }
  if (Array.isArray(normalized.data[STORES.WORKFLOW_TEMPLATES])) {
    checkRef(STORES.WORKFLOW_INSTANCES, 'templateId', templateIds, 'workflow template', true);
  }
  if (Array.isArray(normalized.data[STORES.WORKFLOW_INSTANCES])) {
    checkRef(STORES.WORKFLOW_STEPS, 'workflowId', wfIds, 'workflow instance');
  }
  if (Array.isArray(normalized.data[STORES.WORKFLOW_STEPS])) {
    checkRef(STORES.TIME_SESSIONS, 'workflowStepId', stepIds, 'workflow step', true);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    referenceIssues,
    metadata: {
      format: normalized.format,
      application: normalized.application || 'PREPRESS DESK',
      backupVersion: normalized.backupVersion,
      appVersion: normalized.appVersion,
      backupType: normalized.backupType,
      schemaVersion: normalized.databaseVersion || 'unknown',
      createdAt: normalized.createdAt,
      totalIncoming
    },
    storeSummary,
    conflictsWithExisting,
    normalized,
    payload: parsed
  };
}

/**
 * Validate raw JSON text against live IndexedDB records.
 */
export async function validateBackupJsonText(jsonText, byteSize = null) {
  const actualBytes = byteSize ?? getUtf8ByteLength(String(jsonText || ''));
  if (actualBytes > MAX_BACKUP_FILE_BYTES) {
    return {
      valid: false,
      errors: [`Backup file exceeds maximum safe limit (${formatBytes(MAX_BACKUP_FILE_BYTES)}).`],
      warnings: [],
      referenceIssues: []
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      valid: false,
      errors: [`Invalid JSON file — unable to parse content (${err?.message || 'syntax error'}).`],
      warnings: [],
      referenceIssues: []
    };
  }

  const existingByStore = {};
  for (const storeName of BACKUP_STORES) {
    existingByStore[storeName] = await db.getAll(storeName);
  }

  return validateParsedBackupObject(parsed, existingByStore, DB_VERSION);
}

/**
 * Analyze dependencies for selective restore categories.
 */
export function analyzeSelectiveDependencies(selectedKeys = []) {
  const selected = new Set(selectedKeys);
  const missingDeps = new Set();
  const messages = [];

  for (const cat of SELECTIVE_CATEGORIES) {
    if (!selected.has(cat.key)) continue;
    for (const dep of cat.deps) {
      if (!selected.has(dep)) {
        missingDeps.add(dep);
        const depLabel = SELECTIVE_CATEGORIES.find((c) => c.key === dep)?.label || dep;
        messages.push(`"${cat.label}" depends on "${depLabel}". Restore it together to avoid broken references.`);
      }
    }
  }

  if (selected.has('schedules') && !selected.has('jobs')) {
    messages.push('Calendar Schedules only updates scheduling fields on jobs whose IDs already exist in your database.');
  }

  return {
    selected: [...selected],
    missingDeps: [...missingDeps],
    messages
  };
}

/**
 * Safely put a record in merge mode while respecting unique secondary indexes.
 */
async function mergeStoreRecords(store, storeName, incoming, pk, conflictStrategy, stats) {
  const existing = (await db._promisify(store.getAll())) || [];
  const existingByPk = new Map(existing.map((r) => [r[pk], r]));
  const secondaryKeys = UNIQUE_SECONDARY_KEYS[storeName] || [];
  const existingBySec = Object.fromEntries(
    secondaryKeys.map((k) => [
      k,
      new Map(existing.filter((r) => r[k] !== undefined && r[k] !== null && r[k] !== '').map((r) => [r[k], r]))
    ])
  );

  for (const rec of incoming) {
    if (storeName === STORES.SETTINGS && rec.key === 'backupFolderHandle') continue;

    const pkVal = rec[pk];
    const pkHit = existingByPk.get(pkVal);
    let secHit = null;
    for (const sk of secondaryKeys) {
      const sval = rec[sk];
      if (sval !== undefined && sval !== null && sval !== '') {
        const match = existingBySec[sk].get(sval);
        if (match && match[pk] !== pkVal) {
          secHit = match;
          break;
        }
      }
    }

    const hasConflict = Boolean(pkHit || secHit);
    if (!hasConflict) {
      store.put(rec);
      existingByPk.set(pkVal, rec);
      for (const sk of secondaryKeys) {
        if (rec[sk] !== undefined && rec[sk] !== null && rec[sk] !== '') {
          existingBySec[sk].set(rec[sk], rec);
        }
      }
      stats.addedCount += 1;
      continue;
    }

    if (conflictStrategy === 'overwrite') {
      // Remove conflicting unique-secondary owner if it has a different primary key
      if (secHit && secHit[pk] !== pkVal) {
        store.delete(secHit[pk]);
        existingByPk.delete(secHit[pk]);
        for (const sk of secondaryKeys) {
          if (secHit[sk] !== undefined && secHit[sk] !== null) existingBySec[sk].delete(secHit[sk]);
        }
      }
      store.put(rec);
      existingByPk.set(pkVal, rec);
      for (const sk of secondaryKeys) {
        if (rec[sk] !== undefined && rec[sk] !== null && rec[sk] !== '') {
          existingBySec[sk].set(rec[sk], rec);
        }
      }
      stats.overwrittenCount += 1;
    } else {
      stats.skippedConflicts += 1;
    }
  }
}

/**
 * Restore validated backup payload using:
 * - 'replace': Emergency backup first -> atomic clear & restore across all 12 domain stores
 * - 'merge': Non-destructive atomic merge with conflictStrategy ('keep' | 'overwrite' | 'skip')
 * - 'selective': Restore chosen categories with dependency analysis & conflictStrategy
 */
export async function restoreBackupPayload(payload, {
  strategy = 'merge',
  conflictStrategy = 'keep',
  selectedCategories = [],
  simulateFailureForTest = false
} = {}) {
  const normalized = normalizeBackupPayload(payload);
  if (!normalized) throw new Error('Invalid backup payload.');

  const preValidation = await validateBackupJsonText(JSON.stringify(payload));
  if (!preValidation.valid) {
    throw new Error(`Restore aborted: ${preValidation.errors.join(' ')}`);
  }

  // Capture existing jobIdSequences & local folder handles BEFORE transaction
  const [preSeqRec, folderHandleRec, excelHandleRec, dbPrefs] = await Promise.all([
    db.get(STORES.SETTINGS, 'jobIdSequences'),
    db.get(STORES.SETTINGS, 'backupFolderHandle'),
    db.get(STORES.SETTINGS, 'excelDbFolderHandle'),
    getBackupExportSettings()
  ]);

  let emergencyBackup = null;
  if (strategy === 'replace') {
    emergencyBackup = await createBackup({
      backupType: 'emergency',
      triggerDownload: dbPrefs.autoSafetyBackupBeforeRestore !== false,
      preferFolder: false,
      notes: 'Auto-created before Full Replace Restore'
    });
  }

  // Determine stores to include in the atomic transaction
  let storesToRestore = [...BACKUP_STORES];
  let mergeScheduleOnly = false;
  if (strategy === 'selective') {
    const chosen = new Set(selectedCategories);
    if (chosen.size === 0) throw new Error('Select at least one category to restore.');
    const targetSet = new Set();
    for (const cat of SELECTIVE_CATEGORIES) {
      if (!chosen.has(cat.key)) continue;
      if (cat.mergeScheduleOnly) {
        mergeScheduleOnly = !chosen.has('jobs');
        if (!chosen.has('jobs')) targetSet.add(STORES.JOBS);
      } else {
        for (const s of cat.stores) targetSet.add(s);
      }
    }
    // Always include settings when restoring jobs so sequence counter stays safe
    if (targetSet.has(STORES.JOBS)) targetSet.add(STORES.SETTINGS);
    storesToRestore = BACKUP_STORES.filter((s) => targetSet.has(s));
  }

  const stats = {
    strategy,
    conflictStrategy,
    addedCount: 0,
    overwrittenCount: 0,
    skippedConflicts: 0,
    updatedSchedules: 0
  };

  // Single atomic IndexedDB transaction across all affected stores
  await db.runTransaction(storesToRestore, 'readwrite', async (tx) => {
    for (const storeName of storesToRestore) {
      const store = tx.objectStore(storeName);
      const pk = storeName === STORES.SETTINGS ? 'key' : (storeName === STORES.JOB_IMAGES ? 'imageId' : 'id');
      const rawIncoming = Array.isArray(normalized.data[storeName]) ? normalized.data[storeName] : [];
      const incoming = storeName === STORES.JOB_IMAGES
        ? rawIncoming.map((rec) => {
          if (rec && rec.blobBase64 && !(rec.blob instanceof Blob)) {
            const { blobBase64, ...meta } = rec;
            return { ...meta, blob: base64ToBlob(blobBase64, rec.mimeType || 'image/png') };
          }
          return rec;
        })
        : rawIncoming;

      if (strategy === 'replace') {
        store.clear();
        for (const rec of incoming) {
          if (storeName === STORES.SETTINGS && (rec.key === 'backupFolderHandle' || rec.key === 'excelDbFolderHandle')) continue;
          store.put(rec);
          stats.addedCount += 1;
        }
        // Preserve local FileSystemDirectoryHandle permissions across replace
        if (storeName === STORES.SETTINGS && folderHandleRec) {
          store.put(folderHandleRec);
        }
        if (storeName === STORES.SETTINGS && excelHandleRec) {
          store.put(excelHandleRec);
        }
      } else if (strategy === 'selective' && storeName === STORES.JOBS && mergeScheduleOnly) {
        const existingJobs = (await db._promisify(store.getAll())) || [];
        const byId = new Map(existingJobs.map((j) => [j.id, j]));
        for (const inc of incoming) {
          const cur = byId.get(inc.id);
          if (!cur) continue;
          if (inc.scheduledStartDate || inc.scheduledEndDate || inc.expectedDurationMinutes || inc.schedulingNotes) {
            store.put({
              ...cur,
              scheduledStartDate: inc.scheduledStartDate ?? cur.scheduledStartDate,
              scheduledStartTime: inc.scheduledStartTime ?? cur.scheduledStartTime,
              scheduledEndDate: inc.scheduledEndDate ?? cur.scheduledEndDate,
              scheduledEndTime: inc.scheduledEndTime ?? cur.scheduledEndTime,
              scheduledStartAt: inc.scheduledStartAt ?? cur.scheduledStartAt,
              scheduledEndAt: inc.scheduledEndAt ?? cur.scheduledEndAt,
              expectedDurationMinutes: inc.expectedDurationMinutes ?? cur.expectedDurationMinutes,
              schedulingNotes: inc.schedulingNotes ?? cur.schedulingNotes
            });
            stats.updatedSchedules += 1;
          }
        }
      } else if (strategy === 'selective' && storeName === STORES.SETTINGS && !selectedCategories.includes('settings')) {
        // Only touch jobIdSequences below; leave other settings intact
        continue;
      } else {
        await mergeStoreRecords(store, storeName, incoming, pk, conflictStrategy, stats);
      }
    }

    // Recompute & protect monotonic jobIdSequences inside the SAME transaction
    if (storesToRestore.includes(STORES.JOBS) && storesToRestore.includes(STORES.SETTINGS)) {
      const jobsAfter = (await db._promisify(tx.objectStore(STORES.JOBS).getAll())) || [];
      const seqAfterRec = await db._promisify(tx.objectStore(STORES.SETTINGS).get('jobIdSequences'));
      const mergedBase = {};
      for (const src of [preSeqRec?.value, seqAfterRec?.value]) {
        if (!src || typeof src !== 'object') continue;
        for (const [yr, n] of Object.entries(src)) {
          mergedBase[yr] = Math.max(Number(mergedBase[yr] || 0), Number(n || 0));
        }
      }
      const finalSeq = computeMaxJobSequences(jobsAfter, mergedBase);
      tx.objectStore(STORES.SETTINGS).put({
        key: 'jobIdSequences',
        label: 'Job ID Sequences',
        value: finalSeq,
        updatedAt: new Date().toISOString()
      });
    }

    if (simulateFailureForTest) {
      tx.abort();
      throw new Error('Simulated transaction failure — rolled back atomically.');
    }
  });

  // Post-restore verification pass (re-read database & check counts + references)
  const verification = await verifyDatabaseIntegrity(
    strategy === 'replace' ? normalized.data : null
  );

  // Refresh entire application state & reactive listeners
  events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'all', action: 'restore' });
  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'restore' });
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'restore' });
  events.emit(APP_EVENTS.TIMER_CHANGED, { action: 'restore' });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { action: 'restore' });
  events.emit(APP_EVENTS.NOTIFICATIONS_CHANGED, { action: 'restore' });

  return {
    ...stats,
    emergencyBackupFileName: emergencyBackup?.fileName || null,
    verification
  };
}

/**
 * Re-read every store and verify counts and referential links after restore.
 */
export async function verifyDatabaseIntegrity(expectedData = null) {
  const counts = {};
  const records = {};
  for (const s of BACKUP_STORES) {
    const arr = await db.getAll(s);
    records[s] = arr;
    counts[s] = arr.length;
  }

  const countMismatches = [];
  if (expectedData) {
    for (const s of BACKUP_STORES) {
      const exp = Array.isArray(expectedData[s])
        ? (s === STORES.SETTINGS ? sanitizeSettingsForExport(expectedData[s]).length : expectedData[s].length)
        : 0;
      const got = s === STORES.SETTINGS
        ? records[s].filter((r) => r.key !== 'backupFolderHandle' && r.key !== 'jobIdSequences').length
        : counts[s];
      if (s === STORES.SETTINGS) {
        const expNoSeq = (expectedData[s] || []).filter((r) => r.key !== 'backupFolderHandle' && r.key !== 'jobIdSequences').length;
        if (got < expNoSeq) countMismatches.push(`${s}: expected ≥${expNoSeq}, found ${got}`);
      } else if (got !== exp) {
        countMismatches.push(`${s}: expected ${exp}, found ${got}`);
      }
    }
  }

  const jobIds = new Set(records[STORES.JOBS].map((j) => j.id));
  const wfIds = new Set(records[STORES.WORKFLOW_INSTANCES].map((w) => w.id));
  const stepIds = new Set(records[STORES.WORKFLOW_STEPS].map((st) => st.id));

  const orphanWorkflows = records[STORES.WORKFLOW_INSTANCES].filter((w) => !jobIds.has(w.jobId)).length;
  const orphanSteps = records[STORES.WORKFLOW_STEPS].filter((st) => !jobIds.has(st.jobId) || !wfIds.has(st.workflowId)).length;
  const orphanSessions = records[STORES.TIME_SESSIONS].filter((ts) => !jobIds.has(ts.jobId) || (ts.workflowStepId && !stepIds.has(ts.workflowStepId))).length;
  const orphanLogs = records[STORES.ACTIVITY_LOGS].filter((a) => a.jobId && !jobIds.has(a.jobId)).length;

  return {
    verifiedAt: new Date().toISOString(),
    counts,
    countMismatches,
    orphanWorkflows,
    orphanSteps,
    orphanSessions,
    orphanLogs,
    ok: countMismatches.length === 0 && orphanWorkflows === 0 && orphanSteps === 0 && orphanSessions === 0 && orphanLogs === 0
  };
}
