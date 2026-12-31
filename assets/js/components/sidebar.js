/**
 * PREPRESS DESK — sidebar.js
 * Persistent dark-navy navigation sidebar with dynamic badge counts & mobile drawer.
 */

import { icon } from './icons.js';
import { state } from '../core/state.js';
import { events, APP_EVENTS } from '../core/events.js';

export const NAV_GROUPS = [
  {
    label: 'Production',
    items: [
      { key: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard' },
      { key: 'jobs', label: 'All Jobs', icon: 'briefcase', badgeKey: 'totalJobs' },
      { key: 'job-bags', label: 'Job Bag Groups', icon: 'folder-kanban' },
      { key: 'workflows', label: 'Workflow Center', icon: 'git-branch' },
      { key: 'rework', label: 'Rework & Corrections', icon: 'wrench', badgeKey: 'activeReworks' },
      { key: 'activity', label: 'Daily Activity', icon: 'activity' },
      { key: 'calendar', label: 'Calendar', icon: 'calendar', badgeKey: 'overdueJobs', badgeDanger: true }
    ]
  },
  {
    label: 'System',
    items: [
      { key: 'reports', label: 'Reports & Analytics', icon: 'bar-chart-3' },
      { key: 'backup', label: 'Database & Backup', icon: 'database' },
      { key: 'settings', label: 'Settings', icon: 'settings' }
    ]
  }
];

let navEl = null;

/**
 * Mount the sidebar navigation and wire responsive drawer controls.
 */
export function initSidebar() {
  navEl = document.getElementById('sidebar-nav');
  const toggleBtn = document.getElementById('sidebar-toggle-btn');
  const closeBtn = document.getElementById('sidebar-close-btn');
  const backdrop = document.getElementById('sidebar-backdrop');

  if (toggleBtn) toggleBtn.innerHTML = icon('menu', { size: 20 });
  if (closeBtn) closeBtn.innerHTML = icon('x', { size: 20 });

  const openDrawer = () => {
    document.body.classList.add('sidebar-open');
    toggleBtn?.setAttribute('aria-expanded', 'true');
  };

  const closeDrawer = () => {
    document.body.classList.remove('sidebar-open');
    toggleBtn?.setAttribute('aria-expanded', 'false');
  };

  toggleBtn?.addEventListener('click', openDrawer);
  closeBtn?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('sidebar-open')) {
      closeDrawer();
    }
  });

  renderSidebarNav();

  events.on(APP_EVENTS.ROUTE_CHANGED, () => {
    syncActiveNav(state.get('currentRoute'));
    closeDrawer();
  });

  events.on(APP_EVENTS.STATE_CHANGED, ({ keys }) => {
    if (keys.includes('badges')) {
      renderSidebarNav();
    }
  });
}

/**
 * Render navigation sections and live badge values.
 */
export function renderSidebarNav() {
  if (!navEl) return;
  const currentRoute = state.get('currentRoute');
  const badges = state.get('badges') || {};

  navEl.innerHTML = NAV_GROUPS.map((group) => {
    const linksHtml = group.items.map((item) => {
      const activeClass = item.key === currentRoute ? 'active' : '';
      const count = item.badgeKey ? Number(badges[item.badgeKey] || 0) : 0;
      const showBadge = count > 0 || item.badgeKey === 'totalJobs';
      const badgeClass = item.badgeDanger && count > 0 ? 'nav-badge nav-badge--danger' : 'nav-badge';
      const badgeHtml = showBadge && (count > 0 || item.badgeKey === 'totalJobs')
        ? `<span class="${badgeClass}" data-nav-badge="${item.key}">${count}</span>`
        : '';

      return `
        <a href="#/${item.key}" class="nav-link ${activeClass}" data-nav-route="${item.key}">
          <span class="nav-icon">${icon(item.icon, { size: 18 })}</span>
          <span class="nav-link-label">${item.label}</span>
          ${badgeHtml}
        </a>
      `;
    }).join('');

    return `
      <div class="nav-section-label">${group.label}</div>
      ${linksHtml}
    `;
  }).join('');
}

/**
 * Highlight the active link matching the current route.
 * @param {string} routeKey
 */
export function syncActiveNav(routeKey) {
  if (!navEl) return;
  navEl.querySelectorAll('.nav-link').forEach((link) => {
    link.classList.toggle('active', link.dataset.navRoute === routeKey);
  });
}

/**
 * Update the sidebar database readiness indicator.
 * @param {'loading'|'ok'|'error'} status
 * @param {string} label
 * @param {string} sublabel
 */
export function updateDbStatusIndicator(status, label, sublabel) {
  const dot = document.getElementById('db-status-dot');
  const labelEl = document.getElementById('db-status-label');
  const subEl = document.getElementById('db-status-sub');
  if (dot) {
    dot.className = `status-dot status-dot--${status}`;
  }
  if (labelEl) labelEl.textContent = label;
  if (subEl) subEl.textContent = sublabel;
}
