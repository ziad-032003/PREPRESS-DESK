/**
 * PREPRESS DESK — validation.js
 * Centralized input validation helpers for forms and database records.
 */

export const JOB_STATUSES = Object.freeze([
  'Assigned',
  'In Progress',
  'On Hold',
  'Awaiting Approval',
  'Completed',
  'Cancelled'
]);

export const JOB_PRIORITIES = Object.freeze([
  'Normal',
  'High',
  'Urgent',
  'Critical'
]);

export const DEFAULT_JOB_SOURCES = Object.freeze([
  'Email',
  'WhatsApp',
  'Direct Instruction',
  'Production Department',
  'Marketing Department',
  'Other'
]);

export const ATTACHMENT_CATEGORIES = Object.freeze([
  'Reference Artwork',
  'Original Artwork',
  'Working File',
  'Dieline',
  'CTP Output',
  'Final Artwork',
  'Other'
]);

/**
 * Check if a string is non-empty after trimming.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRequired(value) {
  return value !== null && value !== undefined && String(value).trim().length > 0;
}

/**
 * Check if a string is a valid YYYY-MM-DD date.
 * @param {string} value
 * @returns {boolean}
 */
export function isValidDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/**
 * Check if a string is a valid HH:mm 24-hour time value.
 * @param {string} value
 * @returns {boolean}
 */
export function isValidTimeString(value) {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [h, m] = value.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

/**
 * Validate an external http/https URL safely.
 * @param {string} value
 * @returns {boolean}
 */
export function isValidHttpUrl(value) {
  if (!isRequired(value)) return false;
  try {
    const parsed = new URL(String(value).trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validate a job payload (Phase 2 registration, edit & duplicate forms).
 * Deadlines are optional — jobs without deadlines are explicitly allowed.
 * @param {object} data
 * @returns {{ valid: boolean, errors: Record<string, string> }}
 */
export function validateJobInput(data = {}, { requireJobBagNo = false } = {}) {
  const errors = {};

  if (requireJobBagNo && !isRequired(data.jobBagNo)) {
    errors.jobBagNo = 'Job Bag No. is required by Settings.';
  }
  if (!isRequired(data.title)) errors.title = 'Job Title is required.';
  if (!isRequired(data.assignedBy)) errors.assignedBy = 'Job Assigned By is required.';
  if (!isRequired(data.jobType)) errors.jobType = 'Job Type is required.';
  if (data.jobType === 'Other' && !isRequired(data.customJobType)) {
    errors.customJobType = 'Please specify a custom job type name.';
  }
  if (data.source === 'Other' && isRequired(data.customSource) === false) {
    errors.customSource = 'Please specify the custom job source.';
  }
  if (!isValidDateKey(data.receivedDate)) errors.receivedDate = 'Enter a valid received date.';
  if (data.receivedTime && !isValidTimeString(data.receivedTime)) {
    errors.receivedTime = 'Enter a valid received time (HH:mm).';
  }

  const hasDeadlineDate = isRequired(data.deadlineDate);
  const hasDeadlineTime = isRequired(data.deadlineTime);
  if (hasDeadlineTime && !hasDeadlineDate) {
    errors.deadlineDate = 'Select a deadline date when setting a deadline time.';
  }
  if (hasDeadlineDate && !isValidDateKey(data.deadlineDate)) {
    errors.deadlineDate = 'Enter a valid deadline date.';
  }
  if (hasDeadlineTime && !isValidTimeString(data.deadlineTime)) {
    errors.deadlineTime = 'Enter a valid deadline time (HH:mm).';
  }

  if (!JOB_PRIORITIES.includes(data.priority)) {
    errors.priority = 'Select a valid priority.';
  }
  if (data.status && !JOB_STATUSES.includes(data.status)) {
    errors.status = 'Select a valid job status.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors
  };
}

/**
 * Validate a link-based attachment reference.
 * @param {object} data
 * @returns {{ valid: boolean, errors: Record<string, string> }}
 */
export function validateAttachmentInput(data = {}) {
  const errors = {};
  const hasName = isRequired(data.fileName);
  const hasUrl = isRequired(data.externalUrl);
  const hasPath = isRequired(data.localPath);

  if (!hasName) errors.fileName = 'File / Reference Name is required.';
  if (!hasUrl && !hasPath) {
    errors.externalUrl = 'Provide an external URL or a local file location / path.';
  }
  if (hasUrl && !isValidHttpUrl(data.externalUrl)) {
    errors.externalUrl = 'Enter a valid http:// or https:// URL.';
  }
  if (data.category && !ATTACHMENT_CATEGORIES.includes(data.category)) {
    errors.category = 'Select a valid attachment category.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors
  };
}

/**
 * Validate a generic field schema map.
 * @param {Record<string, any>} values
 * @param {Record<string, Array<(val: any, all: object) => string|null>>} rules
 * @returns {{ valid: boolean, errors: Record<string, string> }}
 */
export function validateFields(values, rules) {
  const errors = {};
  for (const [field, validators] of Object.entries(rules)) {
    for (const check of validators) {
      const msg = check(values[field], values);
      if (msg) {
        errors[field] = msg;
        break;
      }
    }
  }
  return {
    valid: Object.keys(errors).length === 0,
    errors
  };
}
