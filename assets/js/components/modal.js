/**
 * PREPRESS DESK — modal.js
 * Accessible modal dialog and confirmation prompt manager.
 */

import { escapeHtml } from '../core/utilities.js';
import { icon } from './icons.js';

let activeModalCleanup = null;

/**
 * Close any currently open modal.
 */
export function closeModal() {
  if (activeModalCleanup) {
    activeModalCleanup();
    activeModalCleanup = null;
  }
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
}

/**
 * Open a modal dialog.
 * @param {{
 *   title: string,
 *   subtitle?: string,
 *   content: string,
 *   size?: 'sm' | 'md' | 'lg' | 'xl',
 *   footerHtml?: string,
 *   closeOnBackdrop?: boolean,
 *   onMount?: (dialogEl: HTMLElement) => void
 * }} options
 */
export function openModal({
  title,
  subtitle = '',
  content,
  size = 'md',
  footerHtml = '',
  closeOnBackdrop = true,
  onMount = null
}) {
  closeModal();

  const root = document.getElementById('modal-root');
  if (!root) return;

  const sizeClass = size === 'md' ? '' : `modal-dialog--${size}`;
  root.innerHTML = `
    <div class="modal-overlay" data-modal-overlay>
      <div class="modal-dialog ${sizeClass}" role="dialog" aria-modal="true" aria-labelledby="modal-title-heading">
        <div class="modal-header">
          <div>
            <h2 id="modal-title-heading" class="modal-title">${escapeHtml(title)}</h2>
            ${subtitle ? `<p class="modal-subtitle">${escapeHtml(subtitle)}</p>` : ''}
          </div>
          <button type="button" class="icon-btn" data-modal-close aria-label="Close dialog">
            ${icon('x', { size: 18 })}
          </button>
        </div>
        <div class="modal-body">${content}</div>
        ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
      </div>
    </div>
  `;

  const overlay = root.querySelector('[data-modal-overlay]');
  const dialog = root.querySelector('.modal-dialog');
  const closeBtn = root.querySelector('[data-modal-close]');

  const onKeyDown = (e) => {
    if (e.key === 'Escape') closeModal();
  };

  const onOverlayClick = (e) => {
    if (closeOnBackdrop && e.target === overlay) closeModal();
  };

  closeBtn?.addEventListener('click', closeModal);
  overlay?.addEventListener('click', onOverlayClick);
  document.addEventListener('keydown', onKeyDown);

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';

  activeModalCleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    document.body.style.overflow = prevOverflow;
  };

  if (typeof onMount === 'function' && dialog) {
    onMount(dialog);
  }
}

/**
 * Show a confirmation modal returning a Promise<boolean>.
 * @param {{
 *   title: string,
 *   message: string,
 *   confirmLabel?: string,
 *   cancelLabel?: string,
 *   variant?: 'primary' | 'danger'
 * }} options
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'primary'
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(value);
    };

    const btnClass = variant === 'danger' ? 'btn-danger' : 'btn-primary';
    openModal({
      title,
      size: 'sm',
      content: `<p class="text-secondary">${escapeHtml(message)}</p>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary" data-confirm-cancel>${escapeHtml(cancelLabel)}</button>
        <button type="button" class="btn ${btnClass}" data-confirm-ok>${escapeHtml(confirmLabel)}</button>
      `,
      closeOnBackdrop: false,
      onMount: (dialog) => {
        dialog.querySelector('[data-confirm-cancel]')?.addEventListener('click', () => finish(false));
        dialog.querySelector('[data-confirm-ok]')?.addEventListener('click', () => finish(true));
        const closeBtn = dialog.querySelector('[data-modal-close]');
        closeBtn?.addEventListener('click', () => finish(false));
      }
    });
  });
}
