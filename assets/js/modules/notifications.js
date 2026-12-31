/**
 * PREPRESS DESK — notifications.js
 * Dedicated Phase 5 Notification Center page (#/notifications).
 * Separate persistent entity from activityLogs — deleting a notification never erases job history.
 */

import { icon } from '../components/icons.js';
import { showToast } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { state } from '../core/state.js';
import { escapeHtml, formatDate, formatTime } from '../core/utilities.js';
import {
  getAllNotifications,
  evaluateReminders,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification
} from '../services/notification-service.js';

let activeFilter = 'all';

const TYPE_BADGES = {
  deadline: { cls: 'badge-warning', label: 'Deadline' },
  overdue: { cls: 'badge-danger', label: 'Overdue' },
  scheduling: { cls: 'badge-info', label: 'Scheduling' },
  system: { cls: 'badge-neutral', label: 'System' }
};

export async function renderNotificationsPage(container) {
  const notifications = await getAllNotifications();
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const visible = notifications.filter((n) => {
    if (activeFilter === 'unread') return !n.isRead;
    if (activeFilter === 'deadlines') return n.notificationType === 'deadline';
    if (activeFilter === 'scheduling') return n.notificationType === 'scheduling';
    if (activeFilter === 'overdue') return n.notificationType === 'overdue';
    if (activeFilter === 'system') return n.notificationType === 'system';
    return true;
  });

  const filters = [
    { key: 'all', label: `All (${notifications.length})` },
    { key: 'unread', label: `Unread (${unreadCount})` },
    { key: 'deadlines', label: 'Deadlines' },
    { key: 'scheduling', label: 'Scheduling' },
    { key: 'overdue', label: 'Overdue' },
    { key: 'system', label: 'System' }
  ];

  const listHtml = visible.length === 0
    ? `
      <div class="empty-state">
        <div class="empty-state-icon">${icon('check-circle-2', { size: 22 })}</div>
        <div class="empty-state-title">No notifications in this view.</div>
        <div class="empty-state-text">Deadline reminders, approaching/missed schedules, and overdue alerts appear automatically here without duplicating.</div>
      </div>
    `
    : visible.map((n) => {
      const tb = TYPE_BADGES[n.notificationType] || TYPE_BADGES.system;
      const cardCls = n.notificationType === 'overdue'
        ? (n.isRead ? '' : 'notif-card--overdue')
        : (n.isRead ? '' : 'notif-card--unread');
      return `
        <article class="notif-card ${cardCls}">
          <div style="min-width:0;flex:1;">
            <div class="flex items-center gap-2 mb-1" style="flex-wrap:wrap;">
              <span class="badge ${tb.cls}">${escapeHtml(tb.label)}</span>
              ${!n.isRead ? '<span class="badge badge-primary" style="font-size:0.64rem;">Unread</span>' : '<span class="badge badge-neutral" style="font-size:0.64rem;">Read</span>'}
              ${n.jobCode ? `<a href="#/job/${encodeURIComponent(n.jobId)}" class="job-code-link">${escapeHtml(n.jobCode)}</a>` : ''}
              <span class="text-muted" style="font-size:0.74rem;">${escapeHtml(formatDate(n.createdAt, dateFmt))} · ${escapeHtml(formatTime(n.createdAt, timeFmt, true))}</span>
            </div>
            <div style="font-weight:700;color:var(--text-primary);font-size:0.9rem;">${escapeHtml(n.title)}</div>
            <p class="text-secondary mt-1" style="font-size:0.82rem;">${escapeHtml(n.description)}</p>
            ${n.jobTitle ? `<div class="text-muted mt-1" style="font-size:0.74rem;">Job: <strong>${escapeHtml(n.jobTitle)}</strong></div>` : ''}
          </div>
          <div class="flex items-center gap-2" style="flex-wrap:wrap;">
            ${n.jobId ? `<a href="#/job/${encodeURIComponent(n.jobId)}" class="btn btn-secondary btn-sm" data-notif-open="${escapeHtml(n.id)}">Open Job</a>` : ''}
            <button type="button" class="btn btn-ghost btn-sm" data-notif-toggle="${escapeHtml(n.id)}" data-read="${n.isRead ? '0' : '1'}">
              ${n.isRead ? 'Mark Unread' : 'Mark Read'}
            </button>
            <button type="button" class="action-icon-btn action-icon-btn--danger" data-notif-del="${escapeHtml(n.id)}" title="Delete notification" aria-label="Delete notification">
              ${icon('trash-2', { size: 15 })}
            </button>
          </div>
        </article>
      `;
    }).join('');

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Notification Center</h1>
        <p class="page-subtitle">In-app deadline alerts, schedule reminders &amp; overdue notifications (${unreadCount} unread).</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="nc-eval-btn">${icon('bell-ring', { size: 14 })} Check Reminders Now</button>
        <button type="button" class="btn btn-primary btn-sm" id="nc-read-all-btn" ${unreadCount === 0 ? 'disabled' : ''}>${icon('check-check', { size: 14 })} Mark All as Read</button>
      </div>
    </div>

    <div class="flex items-center gap-2 mb-4" style="flex-wrap:wrap;">
      ${filters.map((f) => `<button type="button" class="btn ${activeFilter === f.key ? 'btn-primary' : 'btn-secondary'} btn-sm" data-nc-filter="${f.key}">${escapeHtml(f.label)}</button>`).join('')}
    </div>

    <div>${listHtml}</div>
  `;

  container.querySelectorAll('[data-nc-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.ncFilter;
      renderNotificationsPage(container);
    });
  });

  container.querySelector('#nc-eval-btn')?.addEventListener('click', async () => {
    const res = await evaluateReminders();
    showToast({
      message: res.created > 0 ? `Generated ${res.created} new reminder notification(s).` : 'No new reminders — duplicates prevented.',
      type: 'info'
    });
    await renderNotificationsPage(container);
  });

  container.querySelector('#nc-read-all-btn')?.addEventListener('click', async () => {
    const count = await markAllNotificationsRead();
    showToast({ message: `Marked ${count} notification(s) as read.`, type: 'success' });
    await renderNotificationsPage(container);
  });

  container.querySelectorAll('[data-notif-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await markNotificationRead(btn.dataset.notifToggle, btn.dataset.read === '1');
      await renderNotificationsPage(container);
    });
  });

  container.querySelectorAll('[data-notif-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Delete Notification?',
        message: 'Deleting a notification removes only the alert; job activity history stays permanently intact.',
        confirmLabel: 'Delete',
        variant: 'danger'
      });
      if (!ok) return;
      await deleteNotification(btn.dataset.notifDel);
      showToast({ message: 'Notification deleted (job history preserved).', type: 'info' });
      await renderNotificationsPage(container);
    });
  });
}
