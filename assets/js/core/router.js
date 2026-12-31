/**
 * PREPRESS DESK — router.js
 * Hash-based client-side SPA router compatible with static local servers.
 */

import { state } from './state.js';
import { events, APP_EVENTS } from './events.js';

class Router {
  constructor() {
    /** @type {Map<string, { title: string, render: Function }>} */
    this.routes = new Map();
    this.defaultRoute = 'dashboard';
    this.mountEl = null;
    this._onHashChange = this._handleHashChange.bind(this);
  }

  /**
   * Register a route.
   * @param {string} path Route key without leading #/ (e.g., 'dashboard', 'jobs')
   * @param {{ title: string, render: (container: HTMLElement, params: object) => Promise<void>|void }} config
   */
  register(path, config) {
    this.routes.set(path, config);
  }

  /**
   * Navigate programmatically to a route hash.
   * @param {string} path
   * @param {Record<string, string>} [query={}]
   */
  navigate(path, query = {}) {
    const cleanPath = String(path || this.defaultRoute).replace(/^#?\/*/, '');
    const params = new URLSearchParams(query);
    const qs = params.toString();
    const targetHash = `#/${cleanPath}${qs ? `?${qs}` : ''}`;
    if (window.location.hash === targetHash) {
      this._handleHashChange();
    } else {
      window.location.hash = targetHash;
    }
  }

  /**
   * Start listening to hash changes and render the initial route.
   * @param {HTMLElement} mountEl
   */
  start(mountEl) {
    this.mountEl = mountEl;
    window.addEventListener('hashchange', this._onHashChange);
    if (!window.location.hash || window.location.hash === '#') {
      window.location.hash = `#/${this.defaultRoute}`;
    } else {
      this._handleHashChange();
    }
  }

  /**
   * Force re-render of the currently active route.
   */
  async refresh() {
    await this._handleHashChange();
  }

  /**
   * Parse location hash into route key and params map.
   * @returns {{ routeKey: string, params: Record<string, string> }}
   */
  parseHash() {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [pathPart, queryPart] = raw.split('?');
    const segments = (pathPart || '').split('/').filter(Boolean);
    const routeKey = segments[0] || this.defaultRoute;
    const params = {};

    if (segments.length > 1) {
      params.subId = decodeURIComponent(segments[1]);
    }
    if (queryPart) {
      const sp = new URLSearchParams(queryPart);
      for (const [k, v] of sp.entries()) {
        params[k] = v;
      }
    }
    return { routeKey, params };
  }

  async _handleHashChange() {
    if (!this.mountEl) return;
    const { routeKey, params } = this.parseHash();
    const targetKey = this.routes.has(routeKey) ? routeKey : this.defaultRoute;
    const route = this.routes.get(targetKey);
    if (!route) return;

    state.set({ currentRoute: targetKey, routeParams: params });
    document.title = `${route.title} — PREPRESS DESK`;

    try {
      await route.render(this.mountEl, params);
      this.mountEl.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: 'instant' });
      events.emit(APP_EVENTS.ROUTE_CHANGED, { route: targetKey, params, title: route.title });
    } catch (err) {
      console.error(`[Router] Failed to render route "${targetKey}":`, err);
      this.mountEl.innerHTML = `
        <div class="callout callout--warning">
          <div>
            <strong>Unable to load view.</strong>
            <p class="mt-2">An unexpected error occurred while rendering this module. Check the browser console for details.</p>
          </div>
        </div>
      `;
    }
  }
}

export const router = new Router();
