/**
 * PREPRESS DESK — attachment-service.js
 * Link-based Attachment Management service (no artwork binaries stored in IndexedDB).
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import { generateId } from '../core/utilities.js';
import { validateAttachmentInput } from '../core/validation.js';
import { logActivity } from './activity-service.js';
import { state } from '../core/state.js';

/**
 * Build a normalized attachment record (usable inside multi-store transactions).
 * @param {string} jobRecordId
 * @param {object} data
 * @returns {object}
 */
export function buildAttachmentRecord(jobRecordId, data) {
  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const nowIso = new Date().toISOString();
  return {
    id: generateId('att'),
    jobId: jobRecordId,
    fileName: String(data.fileName || '').trim(),
    fileType: String(data.fileType || '').trim(),
    category: data.category || 'Reference Artwork',
    description: String(data.description || '').trim(),
    externalUrl: String(data.externalUrl || '').trim(),
    localPath: String(data.localPath || '').trim(),
    dateAdded: nowIso,
    updatedAt: nowIso,
    designerId,
    createdBy: designerId,
    updatedBy: designerId
  };
}

/**
 * Retrieve all attachments linked to a job record ID, newest first.
 * @param {string} jobRecordId
 * @returns {Promise<object[]>}
 */
export async function getAttachmentsByJobId(jobRecordId) {
  const rows = await db.getAllByIndex(STORES.ATTACHMENTS, 'jobId', jobRecordId);
  return rows.sort((a, b) => String(b.dateAdded).localeCompare(String(a.dateAdded)));
}

/**
 * Add a new link-based attachment reference to a job.
 * @param {object} job
 * @param {object} data
 * @returns {Promise<object>}
 */
export async function addAttachment(job, data) {
  const check = validateAttachmentInput(data);
  if (!check.valid) {
    const err = new Error('Please correct the attachment details.');
    err.fieldErrors = check.errors;
    throw err;
  }

  const record = buildAttachmentRecord(job.id, data);
  await db.add(STORES.ATTACHMENTS, record);

  await logActivity({
    jobId: job.id,
    jobCode: job.jobId,
    jobTitle: job.title,
    eventType: 'Attachment Added',
    description: `Added attachment reference "${record.fileName}" (${record.category}).`,
    metadata: { attachmentId: record.id, category: record.category }
  });

  return record;
}

/**
 * Update an existing attachment reference.
 * @param {object} job
 * @param {string} attachmentId
 * @param {object} data
 * @returns {Promise<object>}
 */
export async function updateAttachment(job, attachmentId, data) {
  const existing = await db.get(STORES.ATTACHMENTS, attachmentId);
  if (!existing) throw new Error('Attachment reference not found.');

  const check = validateAttachmentInput(data);
  if (!check.valid) {
    const err = new Error('Please correct the attachment details.');
    err.fieldErrors = check.errors;
    throw err;
  }

  const designerId = state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
  const updated = {
    ...existing,
    fileName: String(data.fileName || '').trim(),
    fileType: String(data.fileType || '').trim(),
    category: data.category || existing.category || 'Reference Artwork',
    description: String(data.description || '').trim(),
    externalUrl: String(data.externalUrl || '').trim(),
    localPath: String(data.localPath || '').trim(),
    updatedAt: new Date().toISOString(),
    updatedBy: designerId
  };

  await db.put(STORES.ATTACHMENTS, updated);

  await logActivity({
    jobId: job.id,
    jobCode: job.jobId,
    jobTitle: job.title,
    eventType: 'Attachment Updated',
    description: `Updated attachment reference "${updated.fileName}".`,
    metadata: { attachmentId: updated.id }
  });

  return updated;
}

/**
 * Delete an attachment reference (link metadata only).
 * @param {object} job
 * @param {string} attachmentId
 * @returns {Promise<void>}
 */
export async function deleteAttachment(job, attachmentId) {
  const existing = await db.get(STORES.ATTACHMENTS, attachmentId);
  if (!existing) return;

  await db.delete(STORES.ATTACHMENTS, attachmentId);

  await logActivity({
    jobId: job.id,
    jobCode: job.jobId,
    jobTitle: job.title,
    eventType: 'Attachment Removed',
    description: `Removed attachment reference "${existing.fileName}".`,
    metadata: { attachmentId: existing.id }
  });
}
