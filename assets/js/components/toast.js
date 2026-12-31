/**
 * PREPRESS DESK — toast.js
 * Non-blocking toast notification stack.
 */

import { escapeHtml } from '../core/utilities.js';
import { icon } from './icons.js';

const TYPE_ICONS = {
  info: 'info',
  success: 'check-circle-2',
  warning: 'alert-triangle',
  error: 'alert-triangle'
};

/**
 * Display a toast notification.
 * @param {{
 *   title?: string,
 *   message: string,
 *   type?: 'info' | 'success' | 'warning' | 'error',
 *   durationMs?: number
 * }} options
 */
export function showToast({ title = '', message, type = 'info', durationMs = 3600 }) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const toast = document.createElement('div');
  toast.className = `toast toast--${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  toast.innerHTML = `
    <span class="toast-icon">${icon(TYPE_ICONS[type] || 'info', { size: 18 })}</span>
    <div class="toast-content">
      ${title ? `<div class="toast-title">${escapeHtml(title)}</div>` : ''}
      <div class="toast-message">${escapeHtml(message)}</div>
    </div>
    <button type="button" class="toast-close" aria-label="Dismiss notification">
      ${icon('x', { size: 15 })}
    </button>
  `;

  const dismiss = () => {
    toast.classList.add('is-leaving');
    setTimeout(() => toast.remove(), 190);
  };

  toast.querySelector('.toast-close')?.addEventListener('click', dismiss);
  root.appendChild(toast);

  if (durationMs > 0) {
    setTimeout(dismiss, durationMs);
  }
}
