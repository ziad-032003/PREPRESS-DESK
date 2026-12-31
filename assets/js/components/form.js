/**
 * PREPRESS DESK — form.js
 * Reusable form field builder and inline validation helpers (used in Phase 2+ forms & settings).
 */

import { escapeHtml } from '../core/utilities.js';

/**
 * Render a single form field HTML block.
 * @param {{
 *   id: string,
 *   name: string,
 *   label: string,
 *   type?: string,
 *   value?: string,
 *   placeholder?: string,
 *   required?: boolean,
 *   fullWidth?: boolean,
 *   hint?: string,
 *   options?: Array<{ value: string, label: string }>,
 *   rows?: number
 * }} field
 * @returns {string}
 */
export function renderFormField({
  id,
  name,
  label,
  type = 'text',
  value = '',
  placeholder = '',
  required = false,
  fullWidth = false,
  hint = '',
  options = [],
  rows = 3
}) {
  const reqMark = required ? '<span class="required-mark" aria-hidden="true">*</span>' : '';
  const reqAttr = required ? 'required' : '';
  let control = '';

  if (type === 'select') {
    const optsHtml = options.map((opt) => {
      const selected = String(opt.value) === String(value) ? 'selected' : '';
      return `<option value="${escapeHtml(opt.value)}" ${selected}>${escapeHtml(opt.label)}</option>`;
    }).join('');
    control = `<select id="${escapeHtml(id)}" name="${escapeHtml(name)}" class="form-control" ${reqAttr}>${optsHtml}</select>`;
  } else if (type === 'textarea') {
    control = `<textarea id="${escapeHtml(id)}" name="${escapeHtml(name)}" class="form-control" rows="${rows}" placeholder="${escapeHtml(placeholder)}" ${reqAttr}>${escapeHtml(value)}</textarea>`;
  } else {
    control = `<input id="${escapeHtml(id)}" name="${escapeHtml(name)}" type="${escapeHtml(type)}" class="form-control" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" ${reqAttr}>`;
  }

  return `
    <div class="form-field ${fullWidth ? 'form-field--full' : ''}" data-field-wrap="${escapeHtml(name)}">
      <label class="form-label" for="${escapeHtml(id)}">${escapeHtml(label)}${reqMark}</label>
      ${control}
      ${hint ? `<span class="form-hint">${escapeHtml(hint)}</span>` : ''}
      <span class="form-error hidden" data-error-for="${escapeHtml(name)}"></span>
    </div>
  `;
}

/**
 * Display inline validation errors on a form element.
 * @param {HTMLFormElement} formEl
 * @param {Record<string, string>} errors
 */
export function applyFormErrors(formEl, errors = {}) {
  formEl.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
  formEl.querySelectorAll('[data-error-for]').forEach((el) => {
    el.textContent = '';
    el.classList.add('hidden');
  });

  for (const [field, message] of Object.entries(errors)) {
    const input = formEl.querySelector(`[name="${field}"]`);
    const errEl = formEl.querySelector(`[data-error-for="${field}"]`);
    input?.classList.add('is-invalid');
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.remove('hidden');
    }
  }
}

/**
 * Serialize a form into a trimmed plain object.
 * @param {HTMLFormElement} formEl
 * @returns {Record<string, string>}
 */
export function readFormValues(formEl) {
  const data = new FormData(formEl);
  const result = {};
  for (const [key, value] of data.entries()) {
    result[key] = typeof value === 'string' ? value.trim() : value;
  }
  return result;
}
