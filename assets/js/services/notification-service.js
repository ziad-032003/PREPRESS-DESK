/**
 * PREPRESS DESK — notification-service.js
 * Persistent in-app notification & deadline/schedule reminder evaluation engine.
 * Guarantees duplicate prevention via unique reminderKey across notifications & reminderLogs.
 * Notifications remain completely separate from activityLogs (deleting a notification never deletes history).
 */

import { db, STORES } from '../core/database.js';
import {
  generateId,
  getEffectiveDeadlineMs,
  toLocalDateKey,
  formatDate
} from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import { buildActivityRecord } from './activity-service.js';
import { getNotificationSettings } from './settings-service.js';
import { getJobScheduleWindow } from './schedule-service.js';

let evaluationRunning = false;

/**
 * Retrieve all persistent notifications ordered newest first.
 */
export async function getAllNotifications() {
  const rows = await db.getAll(STORES.NOTIFICATIONS);
  return rows.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/**
 * Return count of unread notifications.
 */
export async function getUnreadNotificationCount() {
  const rows = await db.getAll(STORES.NOTIFICATIONS);
  return rows.filter((n) => !n.isRead).length;
}

/**
 * Attempt to fire an optional browser desktop notification (only if already granted & enabled).
 */
function maybeShowDesktopNotification(settings, notif) {
  if (!settings.enableDesktopNotifications) return;
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (window.Notification.permission !== 'granted') return;
  try {
    new window.Notification(notif.title, { body: notif.description });
  } catch {
    // Ignore desktop notification errors silently
  }
}

/**
 * Evaluate all active jobs for approaching deadlines, due today, overdue,
 * high-priority near-deadline, and approaching/missed scheduled tasks.
 * Uses deterministic unique reminderKey deduplication — safe to run repeatedly and on startup.
 */
export async function evaluateReminders({ nowMs = Date.now() } = {}) {
  if (evaluationRunning) return { created: 0 };
  evaluationRunning = true;

  try {
    const settings = await getNotificationSettings();
    if (!settings.enableInApp) return { created: 0 };

    const [jobs, existingNotifs, existingReminders] = await Promise.all([
      db.getAll(STORES.JOBS),
      db.getAll(STORES.NOTIFICATIONS),
      db.getAll(STORES.REMINDER_LOGS)
    ]);

    const seenKeys = new Set([
      ...existingNotifs.map((n) => n.reminderKey),
      ...existingReminders.map((r) => r.reminderKey)
    ]);

    const dateFmt = state.getSetting('general', { dateFormat: 'DD MMM YYYY' }).dateFormat || 'DD MMM YYYY';
    const todayKey = toLocalDateKey(nowMs);
    const toCreate = [];

    for (const job of jobs) {
      if (job.isArchived || job.status === 'Completed' || job.status === 'Cancelled') continue;

      const deadlineMs = getEffectiveDeadlineMs(job);
      if (deadlineMs !== null && settings.enableDeadlineReminders) {
        const diffHours = (deadlineMs - nowMs) / 3600000;
        const dlLabel = `${formatDate(job.deadlineDate || deadlineMs, dateFmt)}${job.deadlineTime ? ` at ${job.deadlineTime}` : ''}`;

        // Overdue reminder
        if (diffHours < 0 && settings.remindWhenOverdue && settings.showOverdueNotifications) {
          const key = `dl:${job.id}:${deadlineMs}:overdue`;
          if (!seenKeys.has(key)) {
            toCreate.push({
              job,
              notificationType: 'overdue',
              reminderType: 'deadline-overdue',
              reminderKey: key,
              scheduledTriggerAt: new Date(deadlineMs).toISOString(),
              title: `Job Overdue — ${job.jobId}`,
              description: `"${job.title}" passed its deadline (${dlLabel}) and is still ${job.status}.`,
              activityEvent: 'Job Became Overdue'
            });
            seenKeys.add(key);
          }
        } else {
          // Due Today reminder
          if ((job.deadlineDate || toLocalDateKey(deadlineMs)) === todayKey) {
            const key = `dl:${job.id}:${deadlineMs}:due-today`;
            if (!seenKeys.has(key)) {
              toCreate.push({
                job,
                notificationType: 'deadline',
                reminderType: 'deadline-today',
                reminderKey: key,
                scheduledTriggerAt: new Date(deadlineMs).toISOString(),
                title: `Due Today — ${job.jobId}`,
                description: `"${job.title}" is due today (${dlLabel}).`,
                activityEvent: 'Deadline Reminder Generated'
              });
              seenKeys.add(key);
            }
          }

          // Configurable lead-hour threshold reminders (e.g., 24h, 12h, 2h) — emit tightest crossed threshold
          for (const hours of settings.reminderLeadHours) {
            if (diffHours <= hours && diffHours > 0) {
              const key = `dl:${job.id}:${deadlineMs}:${hours}h`;
              if (!seenKeys.has(key)) {
                toCreate.push({
                  job,
                  notificationType: 'deadline',
                  reminderType: `deadline-${hours}h`,
                  reminderKey: key,
                  scheduledTriggerAt: new Date(deadlineMs - hours * 3600000).toISOString(),
                  title: `Deadline in ≤${hours}h — ${job.jobId}`,
                  description: `"${job.title}" is due ${dlLabel}.`,
                  activityEvent: 'Deadline Reminder Generated'
                });
                seenKeys.add(key);
              }
            }
          }

          // At deadline window (within 15 min)
          if (settings.remindAtDeadline && diffHours <= 0.25 && diffHours >= 0) {
            const key = `dl:${job.id}:${deadlineMs}:at`;
            if (!seenKeys.has(key)) {
              toCreate.push({
                job,
                notificationType: 'deadline',
                reminderType: 'deadline-at',
                reminderKey: key,
                scheduledTriggerAt: new Date(deadlineMs).toISOString(),
                title: `Deadline Reached — ${job.jobId}`,
                description: `"${job.title}" has reached its deadline (${dlLabel}).`,
                activityEvent: 'Deadline Reminder Generated'
              });
              seenKeys.add(key);
            }
          }

          // High-priority incomplete near deadline
          if (['High', 'Urgent', 'Critical'].includes(job.priority) && diffHours <= (settings.highPriorityLeadHours || 24) && diffHours > 0) {
            const key = `hp:${job.id}:${deadlineMs}:${settings.highPriorityLeadHours || 24}h`;
            if (!seenKeys.has(key)) {
              toCreate.push({
                job,
                notificationType: 'deadline',
                reminderType: 'high-priority-near-deadline',
                reminderKey: key,
                scheduledTriggerAt: new Date(deadlineMs).toISOString(),
                title: `${job.priority} Priority Due Soon — ${job.jobId}`,
                description: `High-priority job "${job.title}" remains ${job.status} ahead of ${dlLabel}.`,
                activityEvent: 'Deadline Reminder Generated'
              });
              seenKeys.add(key);
            }
          }
        }
      }

      // Schedule reminders
      if (settings.enableScheduleReminders) {
        const win = getJobScheduleWindow(job);
        if (win) {
          const diffHours = (win.startMs - nowMs) / 3600000;
          const schLabel = `${formatDate(job.scheduledStartDate, dateFmt)}${job.scheduledStartTime ? ` at ${job.scheduledStartTime}` : ''}`;

          if (diffHours <= 2 && diffHours > 0) {
            const key = `sch:${job.id}:${win.startMs}:approaching`;
            if (!seenKeys.has(key)) {
              toCreate.push({
                job,
                notificationType: 'scheduling',
                reminderType: 'schedule-approaching',
                reminderKey: key,
                scheduledTriggerAt: new Date(win.startMs - 2 * 3600000).toISOString(),
                title: `Scheduled Task Soon — ${job.jobId}`,
                description: `"${job.title}" is scheduled to start ${schLabel}.`,
                activityEvent: 'Notification Created'
              });
              seenKeys.add(key);
            }
          } else if (diffHours < 0 && job.status === 'Assigned') {
            const key = `sch:${job.id}:${win.startMs}:missed`;
            if (!seenKeys.has(key)) {
              toCreate.push({
                job,
                notificationType: 'scheduling',
                reminderType: 'schedule-missed',
                reminderKey: key,
                scheduledTriggerAt: new Date(win.startMs).toISOString(),
                title: `Scheduled Start Missed — ${job.jobId}`,
                description: `"${job.title}" was scheduled for ${schLabel} and is still Assigned.`,
                activityEvent: 'Notification Created'
              });
              seenKeys.add(key);
            }
          }
        }
      }
    }

    if (toCreate.length === 0) return { created: 0 };

    const nowIso = new Date(nowMs).toISOString();
    const createdNotifs = [];

    await db.runTransaction(
      [STORES.NOTIFICATIONS, STORES.REMINDER_LOGS, STORES.ACTIVITY_LOGS],
      'readwrite',
      async (tx) => {
        const nStore = tx.objectStore(STORES.NOTIFICATIONS);
        const rStore = tx.objectStore(STORES.REMINDER_LOGS);
        const aStore = tx.objectStore(STORES.ACTIVITY_LOGS);

        for (const item of toCreate) {
          const notifRecord = {
            id: generateId('ntf'),
            jobId: item.job.id,
            jobCode: item.job.jobId,
            jobTitle: item.job.title,
            notificationType: item.notificationType,
            title: item.title,
            description: item.description,
            reminderKey: item.reminderKey,
            createdAt: nowIso,
            readAt: null,
            isRead: false,
            metadata: { reminderType: item.reminderType, priority: item.job.priority }
          };

          const remRecord = {
            id: generateId('rem'),
            jobId: item.job.id,
            reminderType: item.reminderType,
            scheduledTriggerAt: item.scheduledTriggerAt,
            triggeredAt: nowIso,
            reminderKey: item.reminderKey,
            status: 'triggered'
          };

          nStore.add(notifRecord);
          rStore.add(remRecord);
          aStore.add(buildActivityRecord({
            jobId: item.job.id,
            jobCode: item.job.jobId,
            jobTitle: item.job.title,
            eventType: item.activityEvent,
            description: `${item.title}: ${item.description}`,
            metadata: { reminderKey: item.reminderKey }
          }));
          createdNotifs.push(notifRecord);
        }
      }
    );

    for (const n of createdNotifs) {
      maybeShowDesktopNotification(settings, n);
    }

    events.emit(APP_EVENTS.NOTIFICATIONS_CHANGED, { created: createdNotifs.length });
    events.emit(APP_EVENTS.ACTIVITY_LOGGED, { source: 'reminders' });
    return { created: createdNotifs.length };
  } catch (err) {
    // Graceful unique-key collision guard if triggered concurrently
    console.warn('[Notifications] Evaluation warning:', err?.message || err);
    return { created: 0 };
  } finally {
    evaluationRunning = false;
  }
}

export async function markNotificationRead(id, isRead = true) {
  const rec = await db.get(STORES.NOTIFICATIONS, id);
  if (!rec) return null;
  if (Boolean(rec.isRead) === Boolean(isRead)) return rec;

  const updated = {
    ...rec,
    isRead: Boolean(isRead),
    readAt: isRead ? new Date().toISOString() : null
  };

  await db.runTransaction([STORES.NOTIFICATIONS, STORES.ACTIVITY_LOGS], 'readwrite', async (tx) => {
    tx.objectStore(STORES.NOTIFICATIONS).put(updated);
    if (isRead) {
      tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
        jobId: rec.jobId,
        jobCode: rec.jobCode,
        jobTitle: rec.jobTitle,
        eventType: 'Notification Read',
        description: `Marked notification read: "${rec.title}".`,
        metadata: { notificationId: rec.id }
      }));
    }
  });

  events.emit(APP_EVENTS.NOTIFICATIONS_CHANGED, { action: 'read', id });
  if (isRead) {
    events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: rec.jobId, source: 'notification-read' });
  }
  return updated;
}

export async function markAllNotificationsRead() {
  const all = await db.getAll(STORES.NOTIFICATIONS);
  const unread = all.filter((n) => !n.isRead);
  if (unread.length === 0) return 0;

  const nowIso = new Date().toISOString();
  await db.runTransaction([STORES.NOTIFICATIONS], 'readwrite', async (tx) => {
    const store = tx.objectStore(STORES.NOTIFICATIONS);
    for (const rec of unread) {
      store.put({ ...rec, isRead: true, readAt: nowIso });
    }
  });

  events.emit(APP_EVENTS.NOTIFICATIONS_CHANGED, { action: 'read-all', count: unread.length });
  return unread.length;
}

/**
 * Delete a notification ONLY (never modifies or deletes job activity history!).
 */
export async function deleteNotification(id) {
  await db.delete(STORES.NOTIFICATIONS, id);
  events.emit(APP_EVENTS.NOTIFICATIONS_CHANGED, { action: 'delete', id });
}
