/**
 * PREPRESS DESK — image-preview.js
 * Shared thumbnail renderer, zoomable Image Preview modal, and upload/replace/remove widget
 * for Job Artwork & Setup Images.
 */

import { icon } from './icons.js';
import { openModal, closeModal, confirmDialog } from './modal.js';
import { showToast } from './toast.js';
import { state } from '../core/state.js';
import { escapeHtml, formatDate, formatTime } from '../core/utilities.js';
import {
  IMAGE_TYPES,
  getImageTypeLabel,
  formatImageSize,
  validateImageFile,
  saveJobImage,
  removeJobImage
} from '../services/job-image-service.js';

const activeObjectUrls = new Set();

export function createManagedObjectUrl(blob) {
  if (!blob || typeof URL === 'undefined' || !URL.createObjectURL) return '';
  const url = URL.createObjectURL(blob);
  activeObjectUrls.add(url);
  return url;
}

export function revokeManagedObjectUrls() {
  for (const url of activeObjectUrls) {
    try { URL.revokeObjectURL(url); } catch { /* noop */ }
  }
  activeObjectUrls.clear();
}

/**
 * Build compact square thumbnail HTML for All Jobs & Job Bag Groups tables.
 * Priority: ARTWORK -> SETUP -> default placeholder.
 */
export function renderJobThumbnailHtml({ imageEntry, jobId, jobCode = '', jobTitle = '', size = 50 }) {
  const preferred = imageEntry?.preferred || null;
  if (!preferred || !preferred.blob) {
    return `
      <span class="job-thumb job-thumb--empty" style="width:${size}px;height:${size}px;" title="No Artwork or Setup image uploaded" aria-label="No image">
        ${icon('file-text', { size: 18 })}
      </span>
    `;
  }
  const url = createManagedObjectUrl(preferred.blob);
  const label = getImageTypeLabel(preferred.imageType);
  const shortTag = preferred.imageType === IMAGE_TYPES.SETUP ? 'S' : 'A';
  const tagClass = preferred.imageType === IMAGE_TYPES.SETUP ? 'job-thumb-tag--setup' : 'job-thumb-tag--artwork';
  return `
    <button
      type="button"
      class="job-thumb job-thumb--clickable"
      style="width:${size}px;height:${size}px;"
      data-preview-job-id="${escapeHtml(jobId)}"
      data-preview-image-type="${escapeHtml(preferred.imageType)}"
      title="${escapeHtml(label)} — ${escapeHtml(preferred.fileName)} (click to preview)"
      aria-label="Preview ${escapeHtml(label)} for ${escapeHtml(jobCode || jobTitle)}"
    >
      <img src="${url}" alt="${escapeHtml(label)}" loading="lazy">
      <span class="job-thumb-tag ${tagClass}">${shortTag}</span>
    </button>
  `;
}

/**
 * Open a large zoomable preview modal for a saved Artwork or Setup image record.
 */
export function openImagePreviewModal({ record, jobCode = '', jobTitle = '' }) {
  if (!record || !record.blob) {
    showToast({ message: 'Image preview is unavailable.', type: 'warning' });
    return;
  }
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const label = getImageTypeLabel(record.imageType);
  const objUrl = URL.createObjectURL(record.blob);
  let zoom = 1;

  openModal({
    title: `${label}${jobCode ? ` — ${jobCode}` : ''}`,
    subtitle: `${jobTitle ? `${jobTitle} · ` : ''}${record.fileName} (${formatImageSize(record.fileSize)})`,
    size: 'lg',
    content: `
      <div class="img-preview-toolbar">
        <div class="flex items-center gap-2" style="flex-wrap:wrap;">
          <span class="badge ${record.imageType === IMAGE_TYPES.SETUP ? 'badge-info' : 'badge-primary'}">${escapeHtml(label)}</span>
          <span class="text-muted" style="font-size:0.76rem;">Uploaded: <strong>${escapeHtml(formatDate(record.uploadedAt, dateFmt))} ${escapeHtml(formatTime(record.uploadedAt, timeFmt))}</strong></span>
        </div>
        <div class="flex items-center gap-1">
          <button type="button" class="btn btn-secondary btn-sm" id="img-zoom-out" title="Zoom out">−</button>
          <span id="img-zoom-val" class="mono" style="min-width:46px;text-align:center;font-size:0.76rem;">100%</span>
          <button type="button" class="btn btn-secondary btn-sm" id="img-zoom-in" title="Zoom in">+</button>
          <button type="button" class="btn btn-ghost btn-sm" id="img-zoom-reset">Reset</button>
        </div>
      </div>
      <div class="img-preview-stage">
        <img id="img-preview-el" src="${objUrl}" alt="${escapeHtml(label)}">
      </div>
    `,
    footerHtml: `<button type="button" class="btn btn-primary btn-sm" id="img-preview-close">Close</button>`,
    onMount: (dialog) => {
      const imgEl = dialog.querySelector('#img-preview-el');
      const zoomVal = dialog.querySelector('#img-zoom-val');
      const applyZoom = () => {
        if (imgEl) imgEl.style.transform = `scale(${zoom})`;
        if (zoomVal) zoomVal.textContent = `${Math.round(zoom * 100)}%`;
      };
      dialog.querySelector('#img-zoom-in')?.addEventListener('click', () => { zoom = Math.min(4, zoom + 0.25); applyZoom(); });
      dialog.querySelector('#img-zoom-out')?.addEventListener('click', () => { zoom = Math.max(0.5, zoom - 0.25); applyZoom(); });
      dialog.querySelector('#img-zoom-reset')?.addEventListener('click', () => { zoom = 1; applyZoom(); });
      dialog.querySelector('#img-preview-close')?.addEventListener('click', () => {
        try { URL.revokeObjectURL(objUrl); } catch { /* noop */ }
        closeModal();
      });
    }
  });
}

/**
 * Mount an interactive Upload / Preview-before-save / Replace / Remove card
 * inside Job Details -> Images tab OR inside CTP Step 01 / Step 03.
 */
export function renderImageCardHtml({ jobId, imageType, record, compact = false }) {
  const label = getImageTypeLabel(imageType);
  const inputId = `img-input-${imageType.toLowerCase()}-${jobId}${compact ? '-wf' : ''}`;
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const url = record?.blob ? createManagedObjectUrl(record.blob) : '';

  return `
    <div class="job-img-card ${compact ? 'job-img-card--compact' : ''}" data-img-card="${escapeHtml(imageType)}">
      <div class="job-img-card-head">
        <div>
          <strong>${escapeHtml(label)}</strong>
          ${compact ? '<span class="badge badge-warning" style="margin-left:6px;font-size:0.64rem;">Required on complete</span>' : ''}
        </div>
        <span class="badge ${record ? 'badge-success' : 'badge-neutral'}">${record ? 'Uploaded' : 'Not Uploaded'}</span>
      </div>

      <div class="job-img-card-body">
        <div class="job-img-frame ${record ? 'job-img-frame--clickable' : ''}" ${record ? `data-img-open="${escapeHtml(imageType)}" title="Click to enlarge preview"` : ''}>
          ${record && url
            ? `<img src="${url}" alt="${escapeHtml(label)}">`
            : `<div class="job-img-empty">${icon('file-text', { size: compact ? 20 : 28 })}<span>No ${escapeHtml(label)} yet</span></div>`}
        </div>

        <div class="job-img-meta">
          ${record ? `
            <div class="job-img-meta-row"><span>File Name</span><strong class="mono">${escapeHtml(record.fileName)}</strong></div>
            <div class="job-img-meta-row"><span>Format / Size</span><strong>${escapeHtml((record.mimeType || '').replace('image/', '').toUpperCase())} · ${escapeHtml(formatImageSize(record.fileSize))}</strong></div>
            <div class="job-img-meta-row"><span>Uploaded</span><strong>${escapeHtml(formatDate(record.uploadedAt, dateFmt))} ${escapeHtml(formatTime(record.uploadedAt, timeFmt))}</strong></div>
            ${record.updatedAt && record.updatedAt !== record.uploadedAt ? `<div class="job-img-meta-row"><span>Updated</span><strong>${escapeHtml(formatDate(record.updatedAt, dateFmt))} ${escapeHtml(formatTime(record.updatedAt, timeFmt))}</strong></div>` : ''}
          ` : `<p class="text-muted" style="font-size:0.76rem;margin:0;">Supported formats: <strong>JPG, JPEG, PNG, WEBP</strong> (max 15 MB). Stored safely in IndexedDB Blob storage.</p>`}

          <div class="flex items-center gap-2 mt-2" style="flex-wrap:wrap;">
            <label class="btn ${record ? 'btn-secondary' : 'btn-primary'} btn-sm" style="cursor:pointer;">
              ${icon('upload', { size: 13 })} ${record ? `Replace ${escapeHtml(label)}` : `Upload ${escapeHtml(label)}`}
              <input id="${escapeHtml(inputId)}" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" class="hidden" data-img-file="${escapeHtml(imageType)}">
            </label>
            ${record ? `<button type="button" class="btn btn-secondary btn-sm" data-img-open="${escapeHtml(imageType)}">${icon('eye', { size: 13 })} Preview</button>` : ''}
            ${record ? `<button type="button" class="btn btn-danger btn-sm" data-img-remove="${escapeHtml(imageType)}">${icon('trash-2', { size: 13 })} Remove</button>` : ''}
          </div>
        </div>
      </div>

      <div class="job-img-pending hidden" data-img-pending="${escapeHtml(imageType)}">
        <div class="job-img-pending-preview">
          <img alt="Pending preview" data-img-pending-el>
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:0.8rem;" data-img-pending-name></div>
            <div class="text-muted" style="font-size:0.72rem;" data-img-pending-info></div>
          </div>
        </div>
        <div class="flex items-center gap-2 mt-2">
          <button type="button" class="btn btn-primary btn-sm" data-img-save="${escapeHtml(imageType)}">${icon('save', { size: 13 })} Save ${escapeHtml(label)}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-img-cancel="${escapeHtml(imageType)}">Cancel</button>
        </div>
      </div>
    </div>
  `;
}

/**
 * Bind Upload -> Preview Before Save -> Replace -> Remove events on a container
 * containing one or more cards rendered by `renderImageCardHtml`.
 */
export function bindImageCardEvents(rootEl, { job, imagesMapObj, workflowStepId = null, onChanged = null }) {
  rootEl.querySelectorAll('[data-img-file]').forEach((input) => {
    const imageType = input.dataset.imgFile;
    const card = input.closest(`[data-img-card="${imageType}"]`);
    if (!card) return;
    const pendingBox = card.querySelector(`[data-img-pending="${imageType}"]`);
    const pendingImg = pendingBox?.querySelector('[data-img-pending-el]');
    const pendingName = pendingBox?.querySelector('[data-img-pending-name]');
    const pendingInfo = pendingBox?.querySelector('[data-img-pending-info]');
    let pendingFile = null;
    let pendingUrl = '';

    const clearPending = () => {
      pendingFile = null;
      if (pendingUrl) {
        try { URL.revokeObjectURL(pendingUrl); } catch { /* noop */ }
        pendingUrl = '';
      }
      input.value = '';
      pendingBox?.classList.add('hidden');
    };

    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;
      const check = validateImageFile(file);
      if (!check.valid) {
        input.value = '';
        showToast({ title: 'Invalid Image', message: check.error, type: 'error' });
        return;
      }
      if (pendingUrl) {
        try { URL.revokeObjectURL(pendingUrl); } catch { /* noop */ }
      }
      pendingFile = file;
      pendingUrl = URL.createObjectURL(file);
      if (pendingImg) pendingImg.src = pendingUrl;
      if (pendingName) pendingName.textContent = file.name;
      if (pendingInfo) pendingInfo.textContent = `${check.mimeType.replace('image/', '').toUpperCase()} · ${formatImageSize(file.size)} · Ready to save`;
      pendingBox?.classList.remove('hidden');
    });

    card.querySelector(`[data-img-cancel="${imageType}"]`)?.addEventListener('click', clearPending);

    card.querySelector(`[data-img-save="${imageType}"]`)?.addEventListener('click', async (e) => {
      if (!pendingFile) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        await saveJobImage({
          jobId: job.id,
          imageType,
          file: pendingFile,
          workflowStepId
        });
        clearPending();
        showToast({ message: `${getImageTypeLabel(imageType)} saved for ${job.jobId}.`, type: 'success' });
        await onChanged?.();
      } catch (err) {
        showToast({ message: err?.message || 'Unable to save image.', type: 'error' });
        btn.disabled = false;
      }
    });
  });

  rootEl.querySelectorAll('[data-img-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const imageType = btn.dataset.imgOpen;
      const rec = imagesMapObj?.[imageType];
      if (rec) openImagePreviewModal({ record: rec, jobCode: job.jobId, jobTitle: job.title });
    });
  });

  rootEl.querySelectorAll('[data-img-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const imageType = btn.dataset.imgRemove;
      const label = getImageTypeLabel(imageType);
      const ok = await confirmDialog({
        title: `Remove ${label}?`,
        message: `Remove the ${label} from ${job.jobId}? The removal will be recorded in Activity Log and audit history.`,
        confirmLabel: 'Remove Image',
        variant: 'danger'
      });
      if (!ok) return;
      try {
        await removeJobImage(job.id, imageType);
        showToast({ message: `${label} removed from ${job.jobId}.`, type: 'info' });
        await onChanged?.();
      } catch (err) {
        showToast({ message: err?.message || 'Failed to remove image.', type: 'error' });
      }
    });
  });
}
