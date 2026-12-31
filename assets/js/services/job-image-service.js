/**
 * PREPRESS DESK — job-image-service.js
 * Dedicated IndexedDB Blob storage for Job Artwork & Setup Images.
 * - Each individual job may have at most ONE active ARTWORK image and ONE active SETUP image.
 * - Enforced at the DB level via unique compound index `byJobAndType` (['jobId', 'imageType']).
 * - Never stores Base64 image strings inside ordinary `jobs` records.
 * - Thumbnail priority: ARTWORK -> SETUP -> default placeholder.
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import { generateId } from '../core/utilities.js';
import { logActivity } from './activity-service.js';
import { recordDeletedAudit } from './excel-sync-service.js';

export const IMAGE_TYPES = Object.freeze({
  ARTWORK: 'ARTWORK',
  SETUP: 'SETUP'
});

export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp'
]);

const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);

export const MAX_IMAGE_FILE_BYTES = 15 * 1024 * 1024; // 15 MB safety limit per image

export function getImageTypeLabel(imageType) {
  return imageType === IMAGE_TYPES.SETUP ? 'Setup Image' : 'Artwork Image';
}

export function validateImageFile(file) {
  if (!file) return { valid: false, error: 'No image file selected.' };
  const name = String(file.name || '').trim();
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  const mime = String(file.type || '').toLowerCase();

  const mimeOk = ALLOWED_IMAGE_MIME_TYPES.includes(mime);
  const extOk = ALLOWED_EXTENSIONS.has(ext);
  if (!mimeOk && !extOk) {
    return { valid: false, error: 'Unsupported format. Please select a JPG, JPEG, PNG, or WEBP image.' };
  }
  if (file.size <= 0) {
    return { valid: false, error: 'Selected image file is empty.' };
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    return { valid: false, error: 'Image exceeds the 15 MB size limit. Please optimize or resize it first.' };
  }

  let resolvedMime = mime;
  if (!mimeOk) {
    resolvedMime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  }
  return { valid: true, mimeType: resolvedMime };
}

/**
 * Determine if a workflow step requires a dedicated job image on completion.
 * - CTP Setup Main Step 1 (Artwork Optimization) -> ARTWORK
 * - CTP Setup Main Step 3 (Setup) -> SETUP
 */
export function getRequiredImageTypeForStep(step, workflowInstance) {
  if (!step || !workflowInstance) return null;
  const tplId = String(workflowInstance.templateId || '');
  const wfName = String(workflowInstance.name || '').toLowerCase();
  const isCtp = tplId === 'tpl-ctp-setup' || wfName.includes('ctp setup');
  if (!isCtp) return null;

  const title = String(step.title || '').trim().toLowerCase();
  const tplStepId = String(step.templateStepId || '');
  if (tplStepId === 'ctp-v2-step-01' || title === 'artwork optimization') {
    return IMAGE_TYPES.ARTWORK;
  }
  if (tplStepId === 'ctp-v2-step-03' || title === 'setup') {
    return IMAGE_TYPES.SETUP;
  }
  return null;
}

/**
 * Get all active images for a single job.
 * @returns {Promise<{ ARTWORK: object|null, SETUP: object|null, preferred: object|null }>}
 */
export async function getJobImages(jobId) {
  if (!jobId) return { ARTWORK: null, SETUP: null, preferred: null };
  const rows = await db.getAllByIndex(STORES.JOB_IMAGES, 'jobId', jobId);
  let artwork = null;
  let setup = null;
  for (const row of rows) {
    if (row.imageType === IMAGE_TYPES.ARTWORK) artwork = row;
    else if (row.imageType === IMAGE_TYPES.SETUP) setup = row;
  }
  return {
    ARTWORK: artwork,
    SETUP: setup,
    preferred: artwork || setup || null
  };
}

/**
 * Load a Map of jobId -> { ARTWORK, SETUP, preferred } for list/group views.
 */
export async function getJobImagesMap() {
  const rows = await db.getAll(STORES.JOB_IMAGES).catch(() => []);
  const map = new Map();
  for (const row of rows) {
    if (!row?.jobId) continue;
    let entry = map.get(row.jobId);
    if (!entry) {
      entry = { ARTWORK: null, SETUP: null, preferred: null };
      map.set(row.jobId, entry);
    }
    if (row.imageType === IMAGE_TYPES.ARTWORK) entry.ARTWORK = row;
    else if (row.imageType === IMAGE_TYPES.SETUP) entry.SETUP = row;
  }
  for (const entry of map.values()) {
    entry.preferred = entry.ARTWORK || entry.SETUP || null;
  }
  return map;
}

/**
 * Save or replace an Artwork or Setup image for an individual job.
 * Uses IndexedDB Blob storage (never Base64 in `jobs` store).
 */
export async function saveJobImage({ jobId, imageType, file, workflowStepId = null }) {
  if (!jobId) throw new Error('Job ID is required to save an image.');
  if (!Object.values(IMAGE_TYPES).includes(imageType)) {
    throw new Error('Invalid image type. Must be ARTWORK or SETUP.');
  }
  const check = validateImageFile(file);
  if (!check.valid) throw new Error(check.error);

  const job = await db.get(STORES.JOBS, jobId);
  if (!job) throw new Error('Linked job record not found.');

  const existingList = await db.getAllByIndex(STORES.JOB_IMAGES, 'jobId', jobId);
  const existing = existingList.find((r) => r.imageType === imageType) || null;
  const nowIso = new Date().toISOString();
  const isReplace = Boolean(existing);

  const record = {
    imageId: existing ? existing.imageId : generateId('img'),
    jobId,
    jobCode: job.jobId || '',
    jobBagNo: job.jobBagNo || '',
    imageType,
    blob: file,
    fileName: String(file.name || `${imageType.toLowerCase()}.png`).trim(),
    mimeType: check.mimeType,
    fileSize: Number(file.size || 0),
    uploadedAt: existing ? existing.uploadedAt : nowIso,
    updatedAt: nowIso,
    createdBy: state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID,
    recordState: 'active'
  };

  await db.put(STORES.JOB_IMAGES, record);

  const label = getImageTypeLabel(imageType);
  await logActivity({
    jobId,
    workflowStepId,
    eventType: isReplace ? 'Job Image Replaced' : 'Job Image Uploaded',
    title: isReplace ? `${label} Replaced` : `${label} Uploaded`,
    description: `${isReplace ? 'Replaced' : 'Uploaded'} ${label} "${record.fileName}" (${formatImageSize(record.fileSize)}) for ${job.jobId}.`,
    metadata: {
      imageId: record.imageId,
      imageType,
      fileName: record.fileName,
      mimeType: record.mimeType,
      fileSize: record.fileSize,
      previousFileName: existing?.fileName || null
    }
  });

  events.emit(APP_EVENTS.JOB_IMAGES_CHANGED, {
    action: isReplace ? 'UPDATE' : 'CREATE',
    imageId: record.imageId,
    jobId,
    imageType
  });

  return record;
}

/**
 * Remove an Artwork or Setup image for a job, keeping audit trail & Excel sync.
 */
export async function removeJobImage(jobId, imageType, { reason = '' } = {}) {
  const existingList = await db.getAllByIndex(STORES.JOB_IMAGES, 'jobId', jobId);
  const existing = existingList.find((r) => r.imageType === imageType);
  if (!existing) return false;

  const job = await db.get(STORES.JOBS, jobId);
  await db.delete(STORES.JOB_IMAGES, existing.imageId);

  const label = getImageTypeLabel(imageType);
  await recordDeletedAudit({
    entityType: 'jobImages',
    recordId: existing.imageId,
    jobId: job?.jobId || existing.jobCode || jobId,
    jobBagNo: job?.jobBagNo || existing.jobBagNo || '',
    operation: 'DELETE',
    snapshot: {
      imageId: existing.imageId,
      jobId: existing.jobId,
      imageType: existing.imageType,
      fileName: existing.fileName,
      mimeType: existing.mimeType,
      fileSize: existing.fileSize,
      uploadedAt: existing.uploadedAt
    },
    reason: reason || `Removed ${label}`
  });

  await logActivity({
    jobId,
    eventType: 'Job Image Removed',
    title: `${label} Removed`,
    description: `Removed ${label} "${existing.fileName}" from ${job?.jobId || existing.jobCode || jobId}.${reason ? ` Reason: ${reason}` : ''}`,
    metadata: {
      imageId: existing.imageId,
      imageType,
      fileName: existing.fileName
    }
  });

  events.emit(APP_EVENTS.JOB_IMAGES_CHANGED, {
    action: 'DELETE',
    imageId: existing.imageId,
    jobId,
    imageType
  });

  return true;
}

export function formatImageSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Convert a Blob to a Base64 string (for JSON backup export).
 */
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    if (!blob) return resolve('');
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read image Blob.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Reconstruct a Blob from a Base64 string (for JSON backup restore).
 */
export function base64ToBlob(base64, mimeType = 'image/png') {
  const clean = String(base64 || '');
  const binary = atob(clean);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'image/png' });
}
