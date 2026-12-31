/**
 * PREPRESS DESK — events.js
 * Lightweight publish/subscribe event bus for decoupled module communication.
 */

class EventBus {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this.listeners = new Map();
  }

  /**
   * Subscribe to an event.
   * @param {string} eventName
   * @param {Function} handler
   * @returns {() => void} Unsubscribe function
   */
  on(eventName, handler) {
    if (!this.listeners.has(eventName)) {
      this.listeners.set(eventName, new Set());
    }
    this.listeners.get(eventName).add(handler);
    return () => this.off(eventName, handler);
  }

  /**
   * Subscribe to an event once.
   * @param {string} eventName
   * @param {Function} handler
   */
  once(eventName, handler) {
    const wrapper = (payload) => {
      this.off(eventName, wrapper);
      handler(payload);
    };
    this.on(eventName, wrapper);
  }

  /**
   * Unsubscribe from an event.
   * @param {string} eventName
   * @param {Function} handler
   */
  off(eventName, handler) {
    const handlers = this.listeners.get(eventName);
    if (!handlers) return;
    handlers.delete(handler);
    if (handlers.size === 0) {
      this.listeners.delete(eventName);
    }
  }

  /**
   * Emit an event with an optional payload.
   * @param {string} eventName
   * @param {any} [payload]
   */
  emit(eventName, payload) {
    const handlers = this.listeners.get(eventName);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      try {
        handler(payload);
      } catch (err) {
        console.error(`[EventBus] Error in listener for "${eventName}":`, err);
      }
    }
  }
}

export const events = new EventBus();

export const APP_EVENTS = Object.freeze({
  DB_READY: 'db:ready',
  DB_ERROR: 'db:error',
  ROUTE_CHANGED: 'route:changed',
  STATE_CHANGED: 'state:changed',
  JOBS_CHANGED: 'jobs:changed',
  JOB_BAGS_CHANGED: 'jobBags:changed',
  WORKFLOW_CHANGED: 'workflow:changed',
  REWORK_CHANGED: 'rework:changed',
  ACTIVITY_LOGGED: 'activity:logged',
  TIMER_CHANGED: 'timer:changed',
  NOTIFICATIONS_CHANGED: 'notifications:changed',
  SETTINGS_UPDATED: 'settings:updated',
  JOB_IMAGES_CHANGED: 'jobImages:changed',
  EXCEL_SYNC_CHANGED: 'excelSync:changed',
  AUDIT_LOGGED: 'audit:logged',
  SEARCH_REQUESTED: 'search:requested',
  NOTIFICATION_REFRESH: 'notifications:refresh'
});
