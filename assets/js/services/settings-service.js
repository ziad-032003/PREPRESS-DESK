/**
 * PREPRESS DESK — settings-service.js
 * Persistent management for Job Settings: Job Types, Job Sources, Prefix & Defaults.
 * Never erases historical job type/source names stored on existing job records.
 */

import { db, STORES } from '../core/database.js';
import { state } from '../core/state.js';
import { events, APP_EVENTS } from '../core/events.js';
import { generateId } from '../core/utilities.js';

/**
 * Load the normalized 'jobs' settings record from IndexedDB.
 */
export async function getJobSettings() {
  const rec = await db.get(STORES.SETTINGS, 'jobs');
  const val = rec?.value || {};
  const normalizedSources = (val.jobSources || []).map((s, idx) => (
    typeof s === 'string'
      ? { id: `src-${idx}-${s.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: s, isDefault: true, isActive: true }
      : s
  ));
  return {
    record: rec,
    value: {
      jobIdPrefix: val.jobIdPrefix || 'PP',
      defaultPriority: val.defaultPriority || 'Normal',
      defaultJobSource: val.defaultJobSource || 'Email',
      jobTypes: Array.isArray(val.jobTypes) ? val.jobTypes : [],
      jobSources: normalizedSources,
      statusPreferences: val.statusPreferences || { showArchivedInList: false, defaultDeadlineTime: '' }
    }
  };
}

async function saveJobSettings(nextValue) {
  const nowIso = new Date().toISOString();
  const updatedRecord = {
    key: 'jobs',
    label: 'Job Settings',
    value: nextValue,
    updatedAt: nowIso
  };
  await db.put(STORES.SETTINGS, updatedRecord);

  const currentSettings = { ...(state.get('settings') || {}) };
  currentSettings.jobs = updatedRecord;
  state.set({ settings: currentSettings });
  events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'jobs', value: nextValue });
  return updatedRecord;
}

/**
 * Update job defaults (prefix, default priority, default source, requireJobBagNo).
 */
export async function updateJobDefaults({ jobIdPrefix, defaultPriority, defaultJobSource, requireJobBagNo }) {
  const { value } = await getJobSettings();
  const cleanPrefix = String(jobIdPrefix || 'PP').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanPrefix || cleanPrefix.length > 6) {
    throw new Error('Job ID prefix must be 1–6 alphanumeric characters.');
  }
  return saveJobSettings({
    ...value,
    jobIdPrefix: cleanPrefix,
    defaultPriority: defaultPriority || value.defaultPriority,
    defaultJobSource: defaultJobSource || value.defaultJobSource,
    statusPreferences: {
      ...(value.statusPreferences || {}),
      requireJobBagNo: requireJobBagNo !== undefined ? Boolean(requireJobBagNo) : Boolean(value.statusPreferences?.requireJobBagNo)
    }
  });
}

/**
 * Add a custom Job Type.
 */
export async function addJobType(name) {
  const clean = String(name || '').trim();
  if (!clean) throw new Error('Enter a job type name.');

  const { value } = await getJobSettings();
  const dup = value.jobTypes.some((jt) => jt.name.toLowerCase() === clean.toLowerCase());
  if (dup) throw new Error(`Job type "${clean}" already exists.`);

  const newType = {
    id: generateId('jt'),
    name: clean,
    templateId: null,
    isDefault: false,
    isActive: true
  };
  const nextTypes = [...value.jobTypes];
  // Insert custom types before "Other" when present
  const otherIdx = nextTypes.findIndex((t) => t.name === 'Other');
  if (otherIdx >= 0) nextTypes.splice(otherIdx, 0, newType);
  else nextTypes.push(newType);

  await saveJobSettings({ ...value, jobTypes: nextTypes });
  return newType;
}

/**
 * Rename an existing Job Type (preserves historical names on existing job records).
 */
export async function updateJobType(typeId, newName) {
  const clean = String(newName || '').trim();
  if (!clean) throw new Error('Job type name cannot be empty.');

  const { value } = await getJobSettings();
  const target = value.jobTypes.find((jt) => jt.id === typeId);
  if (!target) throw new Error('Job type not found.');
  if (target.isDefault && target.name === 'Other') {
    throw new Error('The built-in "Other" option cannot be renamed.');
  }
  const dup = value.jobTypes.some((jt) => jt.id !== typeId && jt.name.toLowerCase() === clean.toLowerCase());
  if (dup) throw new Error(`Another job type named "${clean}" already exists.`);

  const nextTypes = value.jobTypes.map((jt) => (
    jt.id === typeId ? { ...jt, name: clean } : jt
  ));
  await saveJobSettings({ ...value, jobTypes: nextTypes });
}

/**
 * Disable or restore a Job Type without removing it from historical records.
 */
export async function toggleJobTypeActive(typeId, isActive) {
  const { value } = await getJobSettings();
  const target = value.jobTypes.find((jt) => jt.id === typeId);
  if (!target) throw new Error('Job type not found.');
  if (target.name === 'Other' && !isActive) {
    throw new Error('The "Other" fallback option must remain enabled.');
  }

  const nextTypes = value.jobTypes.map((jt) => (
    jt.id === typeId ? { ...jt, isActive: Boolean(isActive) } : jt
  ));
  await saveJobSettings({ ...value, jobTypes: nextTypes });
}

/**
 * Add a custom Job Source.
 */
export async function addJobSource(name) {
  const clean = String(name || '').trim();
  if (!clean) throw new Error('Enter a job source name.');

  const { value } = await getJobSettings();
  const dup = value.jobSources.some((src) => src.name.toLowerCase() === clean.toLowerCase());
  if (dup) throw new Error(`Job source "${clean}" already exists.`);

  const newSource = {
    id: generateId('src'),
    name: clean,
    isDefault: false,
    isActive: true
  };
  const nextSources = [...value.jobSources];
  const otherIdx = nextSources.findIndex((s) => s.name === 'Other');
  if (otherIdx >= 0) nextSources.splice(otherIdx, 0, newSource);
  else nextSources.push(newSource);

  await saveJobSettings({ ...value, jobSources: nextSources });
  return newSource;
}

/**
 * Rename an existing Job Source.
 */
export async function updateJobSource(sourceId, newName) {
  const clean = String(newName || '').trim();
  if (!clean) throw new Error('Job source name cannot be empty.');

  const { value } = await getJobSettings();
  const target = value.jobSources.find((src) => src.id === sourceId);
  if (!target) throw new Error('Job source not found.');
  if (target.isDefault && target.name === 'Other') {
    throw new Error('The built-in "Other" option cannot be renamed.');
  }
  const dup = value.jobSources.some((src) => src.id !== sourceId && src.name.toLowerCase() === clean.toLowerCase());
  if (dup) throw new Error(`Another job source named "${clean}" already exists.`);

  const nextSources = value.jobSources.map((src) => (
    src.id === sourceId ? { ...src, name: clean } : src
  ));
  await saveJobSettings({ ...value, jobSources: nextSources });
}

/**
 * Disable or restore a Job Source.
 */
export async function toggleJobSourceActive(sourceId, isActive) {
  const { value } = await getJobSettings();
  const target = value.jobSources.find((src) => src.id === sourceId);
  if (!target) throw new Error('Job source not found.');
  if (target.name === 'Other' && !isActive) {
    throw new Error('The "Other" fallback option must remain enabled.');
  }

  const nextSources = value.jobSources.map((src) => (
    src.id === sourceId ? { ...src, isActive: Boolean(isActive) } : src
  ));
  await saveJobSettings({ ...value, jobSources: nextSources });
}

/**
 * Load persistent Time Tracking settings.
 */
export async function getTimerSettings() {
  const rec = await db.get(STORES.SETTINGS, 'timer');
  const val = rec?.value || {};
  return {
    enableAutomaticTimers: val.enableAutomaticTimers !== false,
    singleActiveTimer: true,
    confirmBeforeSwitch: val.confirmBeforeSwitch !== false,
    displayFormat: val.displayFormat === 'HH:MM' ? 'HH:MM' : 'HH:MM:SS',
    allowManualTimeAdjustment: val.allowManualTimeAdjustment !== false,
    requireReasonForAdjustment: val.requireReasonForAdjustment !== false
  };
}

/**
 * Save persistent Time Tracking settings without deleting historical time records.
 */
export async function updateTimerSettings({ enableAutomaticTimers, confirmBeforeSwitch, displayFormat }) {
  const current = await getTimerSettings();
  const nextValue = {
    ...current,
    enableAutomaticTimers: Boolean(enableAutomaticTimers),
    confirmBeforeSwitch: Boolean(confirmBeforeSwitch),
    displayFormat: displayFormat === 'HH:MM' ? 'HH:MM' : 'HH:MM:SS'
  };
  const updatedRecord = {
    key: 'timer',
    label: 'Timer Settings',
    value: nextValue,
    updatedAt: new Date().toISOString()
  };
  await db.put(STORES.SETTINGS, updatedRecord);

  const currentSettings = { ...(state.get('settings') || {}) };
  currentSettings.timer = updatedRecord;
  state.set({ settings: currentSettings });
  events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'timer', value: nextValue });
  return updatedRecord;
}

/**
 * Load persistent Notification Settings.
 */
export async function getNotificationSettings() {
  const rec = await db.get(STORES.SETTINGS, 'notifications');
  const val = rec?.value || {};
  return {
    enableInApp: val.enableInApp !== false,
    enableDeadlineReminders: val.enableDeadlineReminders !== false,
    enableScheduleReminders: val.enableScheduleReminders !== false,
    showOverdueNotifications: val.showOverdueNotifications !== false,
    autoMarkReadOnOpen: Boolean(val.autoMarkReadOnOpen),
    enableDesktopNotifications: Boolean(val.enableDesktopNotifications),
    reminderLeadHours: Array.isArray(val.reminderLeadHours) && val.reminderLeadHours.length > 0
      ? val.reminderLeadHours.map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => b - a)
      : [24, 12, 2],
    remindAtDeadline: val.remindAtDeadline !== false,
    remindWhenOverdue: val.remindWhenOverdue !== false,
    highPriorityLeadHours: Number(val.highPriorityLeadHours || 24)
  };
}

/**
 * Save persistent Notification Settings.
 */
export async function updateNotificationSettings(patch) {
  const current = await getNotificationSettings();
  const nextValue = {
    ...current,
    ...patch
  };
  const updatedRecord = {
    key: 'notifications',
    label: 'Notification Settings',
    value: nextValue,
    updatedAt: new Date().toISOString()
  };
  await db.put(STORES.SETTINGS, updatedRecord);

  const currentSettings = { ...(state.get('settings') || {}) };
  currentSettings.notifications = updatedRecord;
  state.set({ settings: currentSettings });
  events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'notifications', value: nextValue });
  return updatedRecord;
}

/**
 * Load persistent Reporting preferences.
 */
export async function getReportingSettings() {
  const rec = await db.get(STORES.SETTINGS, 'reporting');
  const val = rec?.value || {};
  return {
    defaultDateRange: val.defaultDateRange || '30d',
    defaultPageSize: Number(val.defaultPageSize || 10),
    defaultChartPeriod: val.defaultChartPeriod || 'daily'
  };
}

/**
 * Save persistent Reporting preferences.
 */
export async function updateReportingSettings(patch) {
  const current = await getReportingSettings();
  const nextValue = {
    ...current,
    ...patch
  };
  const updatedRecord = {
    key: 'reporting',
    label: 'Reporting Preferences',
    value: nextValue,
    updatedAt: new Date().toISOString()
  };
  await db.put(STORES.SETTINGS, updatedRecord);

  const currentSettings = { ...(state.get('settings') || {}) };
  currentSettings.reporting = updatedRecord;
  state.set({ settings: currentSettings });
  events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'reporting', value: nextValue });
  return updatedRecord;
}

/**
 * Load persistent Backup & Export preferences (Phase 7).
 */
export async function getBackupExportSettings() {
  const rec = await db.get(STORES.SETTINGS, 'database');
  const val = rec?.value || {};
  const freq = ['daily', 'weekly', 'monthly'].includes(val.backupFrequency) ? val.backupFrequency : 'weekly';
  return {
    autoSafetyBackupBeforeRestore: val.autoSafetyBackupBeforeRestore !== false,
    autoBackupEnabled: val.autoBackupEnabled !== false,
    backupFrequency: freq,
    backupReminderEnabled: val.backupReminderEnabled !== false,
    backupReminderDays: freq === 'daily' ? 1 : freq === 'monthly' ? 30 : 7,
    lastBackupAt: val.lastBackupAt || null,
    lastBackupReminderKey: val.lastBackupReminderKey || null,
    defaultExportFormat: ['xlsx', 'pdf', 'csv'].includes(val.defaultExportFormat) ? val.defaultExportFormat : 'xlsx',
    defaultReportOrientation: val.defaultReportOrientation === 'landscape' ? 'landscape' : 'portrait',
    includeArchivedInExports: val.includeArchivedInExports !== false,
    includeCancelledInExports: val.includeCancelledInExports !== false,
    includeActivityLogsInFullExport: val.includeActivityLogsInFullExport !== false,
    backupFolderName: String(val.backupFolderName || '')
  };
}

/**
 * Save persistent Backup & Export preferences (Phase 7).
 */
export async function updateBackupExportSettings(patch) {
  const current = await getBackupExportSettings();
  const mergedFreq = ['daily', 'weekly', 'monthly'].includes(patch.backupFrequency)
    ? patch.backupFrequency
    : current.backupFrequency;
  const nextValue = {
    ...current,
    ...patch,
    backupFrequency: mergedFreq,
    backupReminderDays: mergedFreq === 'daily' ? 1 : mergedFreq === 'monthly' ? 30 : 7
  };
  const updatedRecord = {
    key: 'database',
    label: 'Database & Export Preferences',
    value: nextValue,
    updatedAt: new Date().toISOString()
  };
  await db.put(STORES.SETTINGS, updatedRecord);

  const currentSettings = { ...(state.get('settings') || {}) };
  currentSettings.database = updatedRecord;
  state.set({ settings: currentSettings });
  events.emit(APP_EVENTS.SETTINGS_UPDATED, { key: 'database', value: nextValue });
  return updatedRecord;
}

/**
 * Save/read/clear optional FileSystemDirectoryHandle in IndexedDB settings store.
 * Never included inside portable JSON backups.
 */
export async function saveBackupFolderHandle(handle) {
  if (!handle) {
    await db.delete(STORES.SETTINGS, 'backupFolderHandle');
    await updateBackupExportSettings({ backupFolderName: '' });
    return;
  }
  await db.put(STORES.SETTINGS, {
    key: 'backupFolderHandle',
    label: 'Backup Folder Handle',
    value: { handle, name: handle.name || 'Selected Folder' },
    updatedAt: new Date().toISOString()
  });
  await updateBackupExportSettings({ backupFolderName: handle.name || 'Selected Folder' });
}

export async function getBackupFolderHandle() {
  try {
    const rec = await db.get(STORES.SETTINGS, 'backupFolderHandle');
    return rec?.value?.handle || null;
  } catch {
    return null;
  }
}
