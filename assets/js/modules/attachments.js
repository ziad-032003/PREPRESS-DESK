/**
 * PREPRESS DESK — attachments.js
 * Link-based Attachment Management UI helpers (Add / Edit / Remove modal + panel renderer).
 * Does NOT upload or store artwork files inside IndexedDB.
 */

import { openModal, closeModal, confirmDialog } from '../components/modal.js';
import { applyFormErrors, readFormValues } from '../components/form.js';
import { showToast } from '../components/toast.js';
import { icon } from '../components/icons.js';
import { ATTACHMENT_CATEGORIES, isValidHttpUrl } from '../core/validation.js';
import { escapeHtml, formatDate, formatTime } from '../core/utilities.js';
import { state } from '../core/state.js';
import {
  addAttachment,
  updateAttachment,
  deleteAttachment
} from '../services/attachment-service.js';

/**
 * Open modal to add or edit a link-based attachment reference on a job.
 * @param {object} job
 * @param {{ attachment?: object, onSaved?: () => Promise<void>|void }} [options]
 */
export function openAttachmentModal(job, { attachment = null, onSaved = null } = {}) {
  const isEdit = Boolean(attachment);
  const categoryOptions = ATTACHMENT_CATEGORIES.map((cat) => (
    `<option value="${escapeHtml(cat)}" ${(attachment?.category || 'Reference Artwork') === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`
  )).join('');

  const content = `
    <div class="callout callout--primary mb-4">
      <span class="callout-icon">${icon('info', { size: 16 })}</span>
      <div>
        <strong>Link-based storage only:</strong> Actual artwork files are not uploaded to IndexedDB. Record external URLs or descriptive local folder paths for reference.
      </div>
    </div>
    <form id="attachment-form" novalidate>
      <div class="form-grid">
        <div class="form-field form-field--full">
          <label class="form-label" for="att-fileName">Reference / File Name <span class="required-mark">*</span></label>
          <input id="att-fileName" name="fileName" type="text" class="form-control" value="${escapeHtml(attachment?.fileName || '')}" placeholder="e.g., Carton_Front_v3.ai">
          <span class="form-error hidden" data-error-for="fileName"></span>
        </div>
        <div class="form-field">
          <label class="form-label" for="att-category">Attachment Category</label>
          <select id="att-category" name="category" class="form-control">${categoryOptions}</select>
          <span class="form-error hidden" data-error-for="category"></span>
        </div>
        <div class="form-field">
          <label class="form-label" for="att-fileType">File Type (optional)</label>
          <input id="att-fileType" name="fileType" type="text" class="form-control" value="${escapeHtml(attachment?.fileType || '')}" placeholder="e.g., AI, PDF, PSD, CDR">
        </div>
        <div class="form-field form-field--full">
          <label class="form-label" for="att-externalUrl">External File URL (Google Drive, Dropbox, SharePoint, etc.)</label>
          <input id="att-externalUrl" name="externalUrl" type="url" class="form-control" value="${escapeHtml(attachment?.externalUrl || '')}" placeholder="https://...">
          <span class="form-error hidden" data-error-for="externalUrl"></span>
        </div>
        <div class="form-field form-field--full">
          <label class="form-label" for="att-localPath">Local File Location / Path (reference only)</label>
          <input id="att-localPath" name="localPath" type="text" class="form-control mono" value="${escapeHtml(attachment?.localPath || '')}" placeholder="e.g., D:\\Artwork\\2026\\PP-2026-0001\\final.ai">
          <span class="form-hint">Browsers cannot automatically open local file paths for security reasons.</span>
        </div>
        <div class="form-field form-field--full">
          <label class="form-label" for="att-description">Description</label>
          <textarea id="att-description" name="description" class="form-control" rows="2" placeholder="Optional notes about this reference file…">${escapeHtml(attachment?.description || '')}</textarea>
        </div>
      </div>
    </form>
  `;

  openModal({
    title: isEdit ? 'Edit Attachment Reference' : 'Add Attachment Reference',
    subtitle: `${job.jobId} — ${job.title}`,
    size: 'md',
    content,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-att-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-att-save>${isEdit ? 'Save Changes' : 'Add Reference'}</button>
    `,
    onMount: (dialog) => {
      const form = dialog.querySelector('#attachment-form');
      const saveBtn = dialog.querySelector('[data-att-save]');
      dialog.querySelector('[data-att-cancel]')?.addEventListener('click', closeModal);

      saveBtn?.addEventListener('click', async () => {
        const values = readFormValues(form);
        saveBtn.disabled = true;
        try {
          if (isEdit) {
            await updateAttachment(job, attachment.id, values);
            showToast({ message: `Updated "${values.fileName}".`, type: 'success' });
          } else {
            await addAttachment(job, values);
            showToast({ message: `Added reference "${values.fileName}".`, type: 'success' });
          }
          closeModal();
          await onSaved?.();
        } catch (err) {
          if (err.fieldErrors) applyFormErrors(form, err.fieldErrors);
          showToast({ message: err.message || 'Unable to save attachment.', type: 'error' });
          saveBtn.disabled = false;
        }
      });
    }
  });
}

/**
 * Render the Attachments card body and bind Add/Edit/Remove/Copy/Open actions.
 * @param {HTMLElement} container
 * @param {object} job
 * @param {object[]} attachments
 * @param {{ onChanged: () => Promise<void>|void }} callbacks
 */
export function renderAttachmentsList(container, job, attachments, { onChanged }) {
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });

  if (!attachments || attachments.length === 0) {
    container.innerHTML = `
      <div class="empty-state empty-state--compact">
        <div class="empty-state-icon">${icon('paperclip', { size: 20 })}</div>
        <div class="empty-state-title">No attachments added.</div>
        <div class="empty-state-text">Record external storage links or local folder locations for reference artwork, dielines, and output files.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = attachments.map((att) => {
    const validUrl = isValidHttpUrl(att.externalUrl);
    return `
      <div class="attachment-card">
        <div class="attachment-main">
          <div class="attachment-title">
            ${icon('paperclip', { size: 14 })}
            <span>${escapeHtml(att.fileName)}</span>
            <span class="badge badge-neutral">${escapeHtml(att.category || 'Reference Artwork')}</span>
            ${att.fileType ? `<span class="badge badge-info">${escapeHtml(att.fileType)}</span>` : ''}
          </div>
          ${att.description ? `<div class="text-secondary" style="font-size:0.8rem;">${escapeHtml(att.description)}</div>` : ''}
          ${att.externalUrl ? `
            <div class="flex items-center gap-2" style="flex-wrap:wrap;">
              ${validUrl
                ? `<a href="${escapeHtml(att.externalUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="height:28px;font-size:0.74rem;">${icon('external-link', { size: 13 })} Open External URL</a>`
                : `<span class="badge badge-danger">Invalid URL</span>`}
              <span class="text-muted mono" style="font-size:0.72rem;word-break:break-all;">${escapeHtml(att.externalUrl)}</span>
            </div>
          ` : ''}
          ${att.localPath ? `
            <div class="flex items-center gap-2" style="flex-wrap:wrap;">
              <span class="attachment-path">${escapeHtml(att.localPath)}</span>
              <button type="button" class="btn btn-ghost btn-sm" data-copy-path="${escapeHtml(att.localPath)}" style="height:26px;padding:0 8px;font-size:0.72rem;">
                ${icon('copy', { size: 12 })} Copy Path
              </button>
              <span class="text-muted" style="font-size:0.7rem;">(Reference path only — browsers cannot open local files directly)</span>
            </div>
          ` : ''}
          <div class="text-muted" style="font-size:0.72rem;">Added ${escapeHtml(formatDate(att.dateAdded, general.dateFormat))} at ${escapeHtml(formatTime(att.dateAdded, general.timeFormat))}</div>
        </div>
        <div class="flex items-center gap-1">
          <button type="button" class="action-icon-btn action-icon-btn--primary" data-att-edit="${escapeHtml(att.id)}" title="Edit reference" aria-label="Edit attachment">
            ${icon('edit', { size: 15 })}
          </button>
          <button type="button" class="action-icon-btn action-icon-btn--danger" data-att-remove="${escapeHtml(att.id)}" title="Remove reference" aria-label="Remove attachment">
            ${icon('trash-2', { size: 15 })}
          </button>
        </div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('[data-copy-path]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyPath);
        showToast({ message: 'Local reference path copied to clipboard.', type: 'success', durationMs: 2200 });
      } catch {
        showToast({ message: 'Copy failed — select and copy the path text manually.', type: 'warning' });
      }
    });
  });

  container.querySelectorAll('[data-att-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const att = attachments.find((a) => a.id === btn.dataset.attEdit);
      if (att) openAttachmentModal(job, { attachment: att, onSaved: onChanged });
    });
  });

  container.querySelectorAll('[data-att-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const att = attachments.find((a) => a.id === btn.dataset.attRemove);
      if (!att) return;
      const confirmed = await confirmDialog({
        title: 'Remove Attachment Reference',
        message: `Remove the reference "${att.fileName}" from ${job.jobId}? No actual local or cloud file will be deleted.`,
        confirmLabel: 'Remove',
        variant: 'danger'
      });
      if (!confirmed) return;
      try {
        await deleteAttachment(job, att.id);
        showToast({ message: `Removed reference "${att.fileName}".`, type: 'success' });
        await onChanged();
      } catch (err) {
        showToast({ message: err.message || 'Unable to remove attachment.', type: 'error' });
      }
    });
  });
}
