/**
 * PREPRESS DESK — state.js
 * Central reactive application state synchronized with IndexedDB.
 */

import { events, APP_EVENTS } from './events.js';

const initialState = {
  dbReady: false,
  dbInfo: null,
  currentRoute: 'dashboard',
  routeParams: {},
  searchQuery: '',
  activeDesigner: null,
  settings: {},
  dashboardRange: '7d',
  activeTimer: null,
  badges: {
    totalJobs: 0,
    pendingJobs: 0,
    overdueJobs: 0,
    awaitingApproval: 0
  },
  notifications: []
};

class AppState {
  constructor() {
    this._state = { ...initialState };
  }

  /**
   * Read the entire state snapshot (shallow copy).
   */
  getAll() {
    return { ...this._state };
  }

  /**
   * Read a top-level state property.
   * @template {keyof typeof initialState} K
   * @param {K} key
   * @returns {(typeof initialState)[K]}
   */
  get(key) {
    return this._state[key];
  }

  /**
   * Update state properties and emit change notification.
   * @param {Partial<typeof initialState>} patch
   */
  set(patch) {
    const changedKeys = [];
    for (const [key, value] of Object.entries(patch)) {
      if (this._state[key] !== value) {
        this._state[key] = value;
        changedKeys.push(key);
      }
    }
    if (changedKeys.length > 0) {
      events.emit(APP_EVENTS.STATE_CHANGED, { keys: changedKeys, state: this.getAll() });
    }
  }

  /**
   * Return a specific settings section safely.
   * @param {string} sectionKey
   * @param {object} [fallback={}]
   * @returns {object}
   */
  getSetting(sectionKey, fallback = {}) {
    return this._state.settings?.[sectionKey]?.value ?? fallback;
  }
}

export const state = new AppState();
