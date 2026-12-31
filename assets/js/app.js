/**
 * PREPRESS DESK — app.js
 * Application bootstrapper: initializes IndexedDB, loads default settings & designer profile,
 * mounts persistent shell (sidebar, header, clock, search, notifications), and starts router.
 */

import { db, STORES, DEFAULT_DESIGNER_ID, DB_NAME, DB_VERSION } from './core/database.js';
import { state } from './core/state.js';
import { router } from './core/router.js';
import { events, APP_EVENTS } from './core/events.js';
import { formatDateWithWeekday, formatTime, getInitials, escapeHtml, formatDate } from './core/utilities.js';
import { icon } from './components/icons.js';
import { initSidebar, updateDbStatusIndicator } from './components/sidebar.js';
import { getDashboardMetrics } from './services/job-service.js';

import { renderDashboard } from './modules/dashboard.js';
import { renderJobs } from './modules/jobs.js';
import { renderJobDetails } from './modules/job-details.js';
import { openJobFormModal } from './modules/job-form.js';
import { renderWorkflowCenter } from './modules/workflow-engine.js';
import { renderActivityPage } from './modules/activity-log.js';
import { renderCalendarPage } from './modules/calendar.js';
import { renderReportsPage } from './modules/reports.js';
import { renderBackupPage } from './modules/backup.js';
import { renderSettingsPage } from './modules/settings.js';
import { renderNotificationsPage } from './modules/notifications.js';
import { renderJobBagsPage } from './modules/job-bags.js';
import { renderReworkCenterPage } from './modules/rework.js';
import { initGlobalTimerBar } from './modules/time-tracker.js';
import { getReworkDashboardCounts } from './services/rework-service.js';
import { initExcelSyncListeners } from './services/excel-sync-service.js';
import {
  evaluateReminders,
  getAllNotifications,
  markNotificationRead,
  markAllNotificationsRead
} from './services/notification-service.js';
import { getNotificationSettings } from './services/settings-service.js';
import { checkAndNotifyBackupReminder } from './services/backup-service.js';

let clockIntervalId = null;

/**
 * Open the real Phase 2 New Job Registration modal.
 */
function openNewJobModal() {
  openJobFormModal({
    mode: 'create',
    onSaved: async (_savedJob, openedDetails) => {
      if (!openedDetails && state.get('currentRoute') === 'jobs') {
        await router.refresh();
      }
    }
  });
}

/**
 * Refresh live sidebar badge counts & header deadline notifications from IndexedDB.
 */
async function syncLiveBadgesAndNotifications() {
  const [metrics, persistentNotifs, rwCounts] = await Promise.all([
    getDashboardMetrics(),
    getAllNotifications(),
    getReworkDashboardCounts().catch(() => ({ activeReworks: 0 }))
  ]);

  state.set({
    notifications: persistentNotifs,
    badges: {
      totalJobs: metrics.totalJobs,
      pendingJobs: metrics.pendingJobs,
      overdueJobs: metrics.overdueJobs,
      awaitingApproval: metrics.awaitingApproval,
      activeReworks: rwCounts.activeReworks || 0
    }
  });
}

/**
 * Hydrate central state from IndexedDB configuration stores.
 */
async function hydrateAppState() {
  const [settingsArr, designersArr, metrics, notifications] = await Promise.all([
    db.getAll(STORES.SETTINGS),
    db.getAll(STORES.DESIGNERS),
    getDashboardMetrics(),
    getAllNotifications()
  ]);

  const settingsMap = {};
  for (const item of settingsArr) {
    settingsMap[item.key] = item;
  }

  const activeDesigner = designersArr.find((d) => d.isDefault)
    || designersArr.find((d) => d.id === DEFAULT_DESIGNER_ID)
    || designersArr[0]
    || { id: DEFAULT_DESIGNER_ID, name: 'Prepress Designer', role: 'Lead Prepress Designer' };

  const savedTheme = settingsMap.general?.value?.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);

  state.set({
    dbReady: true,
    settings: settingsMap,
    activeDesigner,
    dashboardRange: settingsMap.general?.value?.defaultDashboardRange || '7d',
    notifications,
    badges: {
      totalJobs: metrics.totalJobs,
      pendingJobs: metrics.pendingJobs,
      overdueJobs: metrics.overdueJobs,
      awaitingApproval: metrics.awaitingApproval
    }
  });
}

/**
 * Populate header icons, profile chip, live clock, search bar, notifications & New Job button.
 */
function initHeader() {
  const searchIconEl = document.getElementById('header-search-icon');
  const bellIconEl = document.getElementById('notification-icon');
  const newJobIconEl = document.getElementById('quick-new-job-icon');

  if (searchIconEl) searchIconEl.innerHTML = icon('search', { size: 16 });
  if (bellIconEl) bellIconEl.innerHTML = icon('bell', { size: 18 });
  if (newJobIconEl) newJobIconEl.innerHTML = icon('plus', { size: 16 });

  renderProfileChip();
  renderNotificationPopover();
  startLiveClock();

  // Quick search form & Ctrl+K shortcut
  const searchForm = document.getElementById('quick-search-form');
  const searchInput = document.getElementById('quick-search-input');
  searchForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const query = searchInput?.value.trim() || '';
    state.set({ searchQuery: query });
    if (query) {
      router.navigate('jobs', { q: query });
    } else {
      router.navigate('jobs');
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      searchInput?.focus();
    }
  });

  // Notifications popover toggle
  const notifBtn = document.getElementById('notification-btn');
  const notifPopover = document.getElementById('notification-popover');
  const closePopover = () => {
    notifPopover?.classList.add('hidden');
    notifBtn?.setAttribute('aria-expanded', 'false');
  };

  notifBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = notifPopover?.classList.contains('hidden');
    if (isHidden) {
      renderNotificationPopover();
      notifPopover?.classList.remove('hidden');
      notifBtn.setAttribute('aria-expanded', 'true');
    } else {
      closePopover();
    }
  });

  document.addEventListener('click', (e) => {
    if (notifPopover && !notifPopover.contains(e.target) && !notifBtn?.contains(e.target)) {
      closePopover();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopover();
  });

  // Profile chip -> Settings
  document.getElementById('profile-btn')?.addEventListener('click', () => {
    router.navigate('settings');
  });

  // Quick New Job button
  document.getElementById('quick-new-job-btn')?.addEventListener('click', openNewJobModal);

  events.on(APP_EVENTS.STATE_CHANGED, ({ keys }) => {
    if (keys.includes('activeDesigner')) renderProfileChip();
    if (keys.includes('notifications')) renderNotificationPopover();
  });

  // Live reactive sync whenever any job changes anywhere in the app
  events.on(APP_EVENTS.JOBS_CHANGED, async () => {
    await evaluateReminders();
    await syncLiveBadgesAndNotifications();
    if (state.get('currentRoute') === 'dashboard') {
      await router.refresh();
    }
  });

  events.on(APP_EVENTS.NOTIFICATIONS_CHANGED, async () => {
    await syncLiveBadgesAndNotifications();
    renderNotificationPopover();
  });

  events.on(APP_EVENTS.REWORK_CHANGED, async () => {
    await syncLiveBadgesAndNotifications();
    if (state.get('currentRoute') === 'dashboard') {
      await router.refresh();
    }
  });

  // Live reactive sync when global timer bar pauses/resumes/completes/adjusts
  let timerRefreshQueued = false;
  events.on(APP_EVENTS.TIMER_CHANGED, () => {
    if (timerRefreshQueued) return;
    timerRefreshQueued = true;
    setTimeout(async () => {
      timerRefreshQueued = false;
      const r = state.get('currentRoute');
      if (r === 'dashboard' || r === 'activity' || r === 'job') {
        const y = window.scrollY;
        await router.refresh();
        if (r === 'job') window.scrollTo({ top: y, behavior: 'instant' });
      }
    }, 30);
  });
}

function renderProfileChip() {
  const designer = state.get('activeDesigner');
  if (!designer) return;
  const avatarEl = document.getElementById('profile-avatar');
  const nameEl = document.getElementById('profile-name');
  const roleEl = document.getElementById('profile-role');
  if (avatarEl) {
    if (designer.avatarDataUrl && String(designer.avatarDataUrl).startsWith('data:image/')) {
      avatarEl.innerHTML = `<img src="${escapeHtml(designer.avatarDataUrl)}" alt="${escapeHtml(designer.name || 'Designer')}" class="profile-avatar-img">`;
      avatarEl.classList.add('has-photo');
    } else {
      avatarEl.textContent = getInitials(designer.name);
      avatarEl.classList.remove('has-photo');
    }
  }
  if (nameEl) nameEl.textContent = designer.name || 'Prepress Designer';
  if (roleEl) roleEl.textContent = designer.role || 'Local Workspace';
}

function renderNotificationPopover() {
  const items = state.get('notifications') || [];
  const unreadItems = items.filter((n) => !n.isRead);
  const badgeEl = document.getElementById('notification-badge');
  const countLabelEl = document.getElementById('notification-count-label');
  const listEl = document.getElementById('notification-list');

  if (badgeEl) {
    badgeEl.textContent = String(unreadItems.length);
    badgeEl.classList.toggle('hidden', unreadItems.length === 0);
  }
  if (countLabelEl) {
    countLabelEl.textContent = `${unreadItems.length} unread`;
  }
  if (!listEl) return;

  const footerBar = `
    <div class="flex items-center justify-between gap-2 mt-3 pt-2" style="border-top:1px solid var(--border-color);padding-top:10px;">
      <button type="button" class="btn btn-ghost btn-sm" id="pop-mark-all-btn" ${unreadItems.length === 0 ? 'disabled' : ''} style="height:28px;font-size:0.74rem;">Mark All Read</button>
      <a href="#/notifications" data-notif-link class="btn btn-primary btn-sm" style="height:28px;font-size:0.74rem;">Open Center</a>
    </div>
  `;

  if (items.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state empty-state--compact">
        <div class="empty-state-icon">${icon('check-circle-2', { size: 20 })}</div>
        <div class="empty-state-title">All caught up</div>
        <div class="empty-state-text">Deadline reminders, overdue alerts, and schedule notifications will appear here automatically.</div>
      </div>
      ${footerBar}
    `;
  } else {
    const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
    const dateFmt = general.dateFormat || 'DD MMM YYYY';
    const timeFmt = general.timeFormat || '12h';
    const preview = items.slice(0, 6);
    listEl.innerHTML = preview.map((item) => `
      <div class="list-item" style="${item.isRead ? 'opacity:0.72;' : ''}">
        <div class="list-item-main">
          <div class="list-item-title">
            ${item.jobId
              ? `<a href="#/job/${encodeURIComponent(item.jobId)}" data-notif-link data-notif-open="${escapeHtml(item.id)}" style="color:inherit;text-decoration:none;">${escapeHtml(item.title)}</a>`
              : escapeHtml(item.title)}
          </div>
          <div class="list-item-meta">${escapeHtml(item.description)}</div>
          <div class="list-item-meta">${escapeHtml(formatDate(item.createdAt, dateFmt))} · ${escapeHtml(formatTime(item.createdAt, timeFmt))}</div>
        </div>
        <div class="flex-col items-center gap-1">
          <span class="badge ${item.notificationType === 'overdue' ? 'badge-danger' : item.notificationType === 'scheduling' ? 'badge-info' : 'badge-warning'}">
            ${item.notificationType === 'overdue' ? 'Overdue' : item.notificationType === 'scheduling' ? 'Schedule' : 'Deadline'}
          </span>
          ${!item.isRead ? `<button type="button" class="btn btn-ghost btn-sm" data-pop-read="${escapeHtml(item.id)}" style="height:22px;padding:0 5px;font-size:0.68rem;">Read</button>` : ''}
        </div>
      </div>
    `).join('') + footerBar;
  }

  listEl.querySelector('#pop-mark-all-btn')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    await markAllNotificationsRead();
  });

  listEl.querySelectorAll('[data-pop-read]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await markNotificationRead(btn.dataset.popRead, true);
    });
  });

  listEl.querySelectorAll('[data-notif-link]').forEach((link) => {
    link.addEventListener('click', async () => {
      const nid = link.dataset.notifOpen;
      if (nid) {
        const ns = await getNotificationSettings();
        if (ns.autoMarkReadOnOpen) await markNotificationRead(nid, true);
      }
      document.getElementById('notification-popover')?.classList.add('hidden');
      document.getElementById('notification-btn')?.setAttribute('aria-expanded', 'false');
    });
  });
}

function startLiveClock() {
  const dateEl = document.getElementById('header-date');
  const timeEl = document.getElementById('header-time');

  const tick = () => {
    const now = new Date();
    const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
    if (dateEl) dateEl.textContent = formatDateWithWeekday(now, general.dateFormat || 'DD MMM YYYY');
    if (timeEl) timeEl.textContent = formatTime(now, general.timeFormat || '12h', true);
  };

  tick();
  if (clockIntervalId) clearInterval(clockIntervalId);
  clockIntervalId = setInterval(tick, 1000);
}

/**
 * Register all 8 main routes plus Job Details route.
 */
function registerRoutes() {
  router.register('dashboard', {
    title: 'Dashboard',
    render: (el) => renderDashboard(el, { openNewJobNotice: openNewJobModal })
  });
  router.register('jobs', {
    title: 'All Jobs',
    render: (el, params) => renderJobs(el, params)
  });
  router.register('job-bags', {
    title: 'Job Bag Groups',
    render: (el, params) => renderJobBagsPage(el, params)
  });
  router.register('rework', {
    title: 'Rework & Corrections',
    render: (el) => renderReworkCenterPage(el)
  });
  router.register('job', {
    title: 'Job Details',
    render: (el, params) => renderJobDetails(el, params)
  });
  router.register('workflows', {
    title: 'Workflow Center',
    render: (el, params) => renderWorkflowCenter(el, params)
  });
  router.register('activity', {
    title: 'Daily Activity',
    render: (el) => renderActivityPage(el)
  });
  router.register('calendar', {
    title: 'Calendar',
    render: (el) => renderCalendarPage(el)
  });
  router.register('notifications', {
    title: 'Notifications',
    render: (el) => renderNotificationsPage(el)
  });
  router.register('reports', {
    title: 'Reports & Analytics',
    render: (el) => renderReportsPage(el)
  });
  router.register('backup', {
    title: 'Database & Backup',
    render: (el) => renderBackupPage(el)
  });
  router.register('settings', {
    title: 'Settings',
    render: (el) => renderSettingsPage(el)
  });
}

/**
 * Bootstrap application on DOM ready.
 */
async function bootstrap() {
  const mainEl = document.getElementById('main-content');
  initSidebar();
  initHeader();
  registerRoutes();

  try {
    await db.init();
    const diagnostics = await db.getDiagnostics();
    await hydrateAppState();

    state.set({ dbInfo: diagnostics });
    updateDbStatusIndicator(
      'ok',
      'Database Ready',
      `${DB_NAME} v${DB_VERSION} · ${diagnostics.stores.length} stores`
    );
    events.emit(APP_EVENTS.DB_READY, diagnostics);

    // Evaluate persistent deadline & schedule reminders + backup reminder on startup
    await evaluateReminders();
    await checkAndNotifyBackupReminder();
    await syncLiveBadgesAndNotifications();
    setInterval(() => { evaluateReminders(); }, 60000);

    // Re-sync header & sidebar profile once DB designer record is loaded
    renderProfileChip();
    renderNotificationPopover();

    // Restore persistent active timer indicator from IndexedDB
    await initGlobalTimerBar();

    // Activate automatic Excel database sync listeners (writes to persistent queue)
    initExcelSyncListeners();

    router.start(mainEl);
  } catch (err) {
    console.error('[PREPRESS DESK] Initialization failed:', err);
    updateDbStatusIndicator('error', 'Database Error', 'IndexedDB unavailable');
    events.emit(APP_EVENTS.DB_ERROR, err);

    if (mainEl) {
      mainEl.innerHTML = `
        <div class="card" style="max-width:640px;margin:48px auto;">
          <div class="card-header">
            <h1 class="card-title text-danger">${icon('alert-triangle', { size: 18 })} Database Initialization Failed</h1>
          </div>
          <div class="card-body">
            <p class="text-secondary mb-4">${escapeHtml(err?.message || 'Unable to initialize IndexedDB.')}</p>
            <p class="text-muted" style="font-size:0.82rem;">Ensure you are opening PREPRESS DESK via a local HTTP server (e.g., <code>python -m http.server 4173</code>) and not inside a restricted browser mode that blocks IndexedDB.</p>
          </div>
        </div>
      `;
    }
  }
}

document.addEventListener('DOMContentLoaded', bootstrap);

// Centralized runtime error visibility (never silently swallow unexpected exceptions)
window.addEventListener('unhandledrejection', (event) => {
  console.error('[PREPRESS DESK] Unhandled Promise Rejection:', event.reason);
});
window.addEventListener('error', (event) => {
  console.error('[PREPRESS DESK] Runtime Error:', event.error || event.message);
});
