/**
 * PREPRESS DESK — workflow-templates.js
 * Phase 3 No-Code Workflow Template Editor & Management UI.
 * Supports creating, editing, duplicating, disabling, restoring, deleting custom templates,
 * reordering/configuring steps (mandatory, conditional, approval gate, linked CTP),
 * and automatic template versioning without affecting existing job workflows.
 */

import { icon } from '../components/icons.js';
import { openModal, closeModal, confirmDialog } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { escapeHtml, generateId } from '../core/utilities.js';
import { getJobSettings } from '../services/settings-service.js';
import {
  getWorkflowTemplates,
  createTemplate,
  updateTemplate,
  duplicateTemplate,
  toggleTemplateActive,
  deleteTemplate,
  getTemplateUsageCount
} from '../services/workflow-service.js';

function renderStepEditorRows(steps) {
  if (steps.length === 0) {
    return `
      <div class="empty-state empty-state--compact" style="border:1px dashed var(--border-strong);border-radius:10px;">
        <div class="empty-state-icon">${icon('list-checks', { size: 20 })}</div>
        <div class="empty-state-title">No steps added yet</div>
        <div class="empty-state-text">Click "Add Step" below to define actual production steps for this template.</div>
      </div>
    `;
  }

  return steps.map((step, idx) => `
    <div class="tpl-editor-step" data-tpl-step-idx="${idx}">
      <div class="wf-step-num">${idx + 1}</div>
      <div>
        <div class="form-grid" style="gap:8px;">
          <div class="form-field form-field--full">
            <input type="text" class="form-control" data-step-field="name" value="${escapeHtml(step.name)}" placeholder="Step title (required)…" style="min-height:34px;font-weight:600;">
          </div>
          <div class="form-field form-field--full">
            <input type="text" class="form-control" data-step-field="description" value="${escapeHtml(step.description || '')}" placeholder="Optional step description or QA note…" style="min-height:32px;font-size:0.8rem;">
          </div>
          <div class="form-field form-field--full">
            <label class="form-label" style="font-size:0.7rem;margin-bottom:2px;">Informational Sub-options (one per line — descriptive only)</label>
            <textarea class="form-control" data-step-field="subOptions" rows="2" placeholder="One informational sub-option per line…" style="font-size:0.76rem;">${escapeHtml((step.subOptions || []).join('\n'))}</textarea>
          </div>
          <div class="form-field form-field--full">
            <label class="form-label" style="font-size:0.7rem;margin-bottom:2px;">Final QC Verification Checklist (one per line — optional, Step 04 reference)</label>
            <textarea class="form-control" data-step-field="qcChecklist" rows="2" placeholder="One QC checklist reference item per line…" style="font-size:0.76rem;">${escapeHtml((step.qcChecklist || []).join('\n'))}</textarea>
          </div>
        </div>
        <div class="tpl-editor-flags">
          <label><input type="checkbox" data-step-flag="isMandatory" ${step.isMandatory !== false ? 'checked' : ''}> Mandatory</label>
          <label><input type="checkbox" data-step-flag="isConditional" ${step.isConditional ? 'checked' : ''}> Conditional</label>
          <label><input type="checkbox" data-step-flag="supportsApproval" ${step.supportsApproval ? 'checked' : ''}> Approval Gate</label>
          <label><input type="checkbox" data-step-flag="supportsLinkedCtp" ${step.supportsLinkedCtp ? 'checked' : ''}> Linked CTP Trigger</label>
        </div>
      </div>
      <div class="tpl-step-controls">
        <button type="button" class="action-icon-btn" data-step-move="up" data-idx="${idx}" title="Move Up" ${idx === 0 ? 'disabled' : ''}>${icon('arrow-up', { size: 14 })}</button>
        <button type="button" class="action-icon-btn" data-step-move="down" data-idx="${idx}" title="Move Down" ${idx === steps.length - 1 ? 'disabled' : ''}>${icon('arrow-down', { size: 14 })}</button>
        <button type="button" class="action-icon-btn action-icon-btn--danger" data-step-delete="${idx}" title="Delete Step">${icon('trash-2', { size: 14 })}</button>
      </div>
    </div>
  `).join('');
}

function readStepEditorRows(listEl, prevSteps) {
  const result = [];
  listEl.querySelectorAll('[data-tpl-step-idx]').forEach((rowEl, i) => {
    const prev = prevSteps[i] || {};
    const supportsApproval = rowEl.querySelector('[data-step-flag="supportsApproval"]').checked;
    const supportsLinkedCtp = rowEl.querySelector('[data-step-flag="supportsLinkedCtp"]').checked;
    result.push({
      stepId: prev.stepId || generateId('tstp'),
      order: i + 1,
      name: rowEl.querySelector('[data-step-field="name"]').value.trim(),
      description: rowEl.querySelector('[data-step-field="description"]').value.trim(),
      isMandatory: rowEl.querySelector('[data-step-flag="isMandatory"]').checked,
      isConditional: rowEl.querySelector('[data-step-flag="isConditional"]').checked || supportsApproval || supportsLinkedCtp,
      supportsApproval,
      supportsLinkedCtp,
      subOptions: (rowEl.querySelector('[data-step-field="subOptions"]')?.value || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
      qcChecklist: (rowEl.querySelector('[data-step-field="qcChecklist"]')?.value || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    });
  });
  return result;
}

/**
 * Open the Create / Edit Workflow Template modal.
 * @param {{ template?: object|null, onSaved?: () => Promise<void>|void }} [options]
 */
export async function openTemplateEditorModal({ template = null, onSaved = null } = {}) {
  const isEdit = Boolean(template);
  const { value: jobSettings } = await getJobSettings();
  const jobTypes = jobSettings.jobTypes || [];

  let draftSteps = isEdit
    ? (template.steps || []).map((s) => ({ ...s }))
    : [];

  const jobTypeOptionsHtml = `
    <option value="">— No auto-link (Manual assignment) —</option>
    ${jobTypes.map((jt) => {
      const selected = isEdit && (jt.id === template.jobTypeId || jt.name === template.jobTypeName);
      return `<option value="${escapeHtml(jt.id)}" data-type-name="${escapeHtml(jt.name)}" ${selected ? 'selected' : ''}>${escapeHtml(jt.name)}${jt.isActive ? '' : ' (Disabled)'}</option>`;
    }).join('')}
  `;

  const content = `
    ${isEdit ? `
      <div class="callout callout--primary mb-4">
        <span class="callout-icon">${icon('info', { size: 16 })}</span>
        <div>
          Current version: <strong>v${Number(template.version || 1)}</strong>. Structural edits automatically increment the version. <strong>Existing job workflow instances keep their original snapshot</strong> and are never modified.
        </div>
      </div>
    ` : ''}
    <div id="tpl-editor-error" class="callout callout--warning mb-4 hidden">
      <span class="callout-icon">${icon('alert-triangle', { size: 16 })}</span>
      <span id="tpl-editor-error-text"></span>
    </div>

    <div class="form-grid mb-4">
      <div class="form-field">
        <label class="form-label" for="te-name">Template Name <span class="required-mark">*</span></label>
        <input id="te-name" type="text" class="form-control" value="${escapeHtml(isEdit ? template.name : '')}" placeholder="e.g., Foil Stamping Workflow">
      </div>
      <div class="form-field">
        <label class="form-label" for="te-jobType">Linked Job Type</label>
        <select id="te-jobType" class="form-control">${jobTypeOptionsHtml}</select>
      </div>
      <div class="form-field form-field--full">
        <label class="form-label" for="te-desc">Description</label>
        <textarea id="te-desc" class="form-control" rows="2" placeholder="Describe when this workflow template should be used…">${escapeHtml(isEdit ? (template.description || '') : '')}</textarea>
      </div>
    </div>

    <div class="form-section-title">
      <span>Workflow Steps (<span id="te-step-count">${draftSteps.length}</span>)</span>
      <button type="button" class="btn btn-secondary btn-sm" id="te-add-step-btn" style="height:28px;font-size:0.74rem;">
        ${icon('plus', { size: 13 })} Add Step
      </button>
    </div>
    <div id="te-steps-list">${renderStepEditorRows(draftSteps)}</div>
  `;

  openModal({
    title: isEdit ? `Edit Template — ${template.name}` : 'Create Workflow Template',
    subtitle: isEdit ? `Template Code: ${template.code} · Version ${Number(template.version || 1)}` : 'Define a reusable production checklist template.',
    size: 'xl',
    content,
    closeOnBackdrop: false,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-te-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-te-save>${isEdit ? 'Save Template' : 'Create Template'}</button>
    `,
    onMount: (dialog) => {
      const stepsListEl = dialog.querySelector('#te-steps-list');
      const countEl = dialog.querySelector('#te-step-count');
      const errBox = dialog.querySelector('#tpl-editor-error');
      const errText = dialog.querySelector('#tpl-editor-error-text');

      const syncAndRedraw = (mutator) => {
        draftSteps = readStepEditorRows(stepsListEl, draftSteps);
        mutator();
        stepsListEl.innerHTML = renderStepEditorRows(draftSteps);
        if (countEl) countEl.textContent = String(draftSteps.length);
        bindStepButtons();
      };

      const bindStepButtons = () => {
        stepsListEl.querySelectorAll('[data-step-move]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.idx);
            const dir = btn.dataset.stepMove;
            syncAndRedraw(() => {
              const targetIdx = dir === 'up' ? idx - 1 : idx + 1;
              if (targetIdx < 0 || targetIdx >= draftSteps.length) return;
              const tmp = draftSteps[idx];
              draftSteps[idx] = draftSteps[targetIdx];
              draftSteps[targetIdx] = tmp;
            });
          });
        });

        stepsListEl.querySelectorAll('[data-step-delete]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.stepDelete);
            syncAndRedraw(() => {
              draftSteps.splice(idx, 1);
            });
          });
        });
      };

      bindStepButtons();

      dialog.querySelector('#te-add-step-btn')?.addEventListener('click', () => {
        syncAndRedraw(() => {
          draftSteps.push({
            stepId: generateId('tstp'),
            order: draftSteps.length + 1,
            name: '',
            description: '',
            isMandatory: true,
            isConditional: false,
            supportsApproval: false,
            supportsLinkedCtp: false
          });
        });
        const inputs = stepsListEl.querySelectorAll('[data-step-field="name"]');
        inputs[inputs.length - 1]?.focus();
      });

      dialog.querySelector('[data-te-cancel]')?.addEventListener('click', closeModal);

      const saveBtn = dialog.querySelector('[data-te-save]');
      saveBtn?.addEventListener('click', async () => {
        errBox?.classList.add('hidden');
        draftSteps = readStepEditorRows(stepsListEl, draftSteps);

        const name = dialog.querySelector('#te-name').value.trim();
        const typeSelect = dialog.querySelector('#te-jobType');
        const jobTypeId = typeSelect.value || null;
        const jobTypeName = typeSelect.selectedOptions[0]?.dataset.typeName || '';
        const description = dialog.querySelector('#te-desc').value.trim();

        saveBtn.disabled = true;
        try {
          if (isEdit) {
            const saved = await updateTemplate(template.id, { name, jobTypeId, jobTypeName, description, steps: draftSteps });
            const bumped = Number(saved.version) > Number(template.version || 1);
            showToast({
              message: bumped
                ? `Saved "${saved.name}" (updated to v${saved.version}). Existing job workflows preserved.`
                : `Saved "${saved.name}".`,
              type: 'success'
            });
          } else {
            const saved = await createTemplate({ name, jobTypeId, jobTypeName, description, steps: draftSteps });
            showToast({ message: `Created workflow template "${saved.name}" (v1).`, type: 'success' });
          }
          closeModal();
          await onSaved?.();
        } catch (err) {
          if (errBox && errText) {
            errText.textContent = err.message || 'Unable to save template.';
            errBox.classList.remove('hidden');
          }
          showToast({ message: err.message || 'Validation error.', type: 'error' });
          saveBtn.disabled = false;
        }
      });
    }
  });
}

/**
 * Render the Workflow Templates Management panel inside a container.
 * @param {HTMLElement} container
 * @param {{ onChanged?: () => Promise<void>|void }} [options]
 */
export async function renderTemplatesManager(container, { onChanged = null } = {}) {
  const templates = await getWorkflowTemplates({ includeDisabled: true });

  const usageCounts = await Promise.all(templates.map((t) => getTemplateUsageCount(t.id)));

  const cardsHtml = templates.map((tpl, idx) => {
    const stepCount = tpl.steps?.length || 0;
    const mandatoryCount = (tpl.steps || []).filter((s) => s.isMandatory !== false).length;
    const usage = usageCounts[idx] || 0;

    const stepsPreview = stepCount > 0
      ? `<ol class="step-preview-list mt-3">${tpl.steps.map((s, sIdx) => `
          <li class="step-preview-item">
            <span class="step-num">${s.order || sIdx + 1}</span>
            <span>${escapeHtml(s.name)}
              ${s.isMandatory === false ? ' <span class="badge badge-neutral" style="font-size:0.62rem;">Optional</span>' : ''}
              ${s.supportsApproval ? ' <span class="badge badge-purple" style="font-size:0.62rem;">Approval</span>' : ''}
              ${s.supportsLinkedCtp ? ' <span class="badge badge-info" style="font-size:0.62rem;">Linked CTP</span>' : ''}
            </span>
          </li>
        `).join('')}</ol>`
      : `<div class="callout mt-3"><span class="callout-icon">${icon('info', { size: 16 })}</span><span>Workflow steps not configured. Click <strong>Edit Template</strong> to add your production steps.</span></div>`;

    return `
      <article class="card ${tpl.isActive === false ? 'is-disabled' : ''}" style="${tpl.isActive === false ? 'opacity:0.72;' : ''}">
        <div class="card-header">
          <div class="card-title-group">
            <h3 class="card-title">
              ${icon('git-branch', { size: 16 })}
              ${escapeHtml(tpl.name)}
              <span class="badge badge-primary" style="font-size:0.66rem;">v${Number(tpl.version || 1)}</span>
              ${tpl.isSystemDefault ? '<span class="badge badge-neutral" style="font-size:0.66rem;">Default</span>' : '<span class="badge badge-info" style="font-size:0.66rem;">Custom</span>'}
              ${tpl.isActive === false ? '<span class="badge badge-warning" style="font-size:0.66rem;">Disabled</span>' : ''}
            </h3>
            <p class="card-subtitle">${escapeHtml(tpl.description || 'No description.')}</p>
          </div>
          <div class="flex items-center gap-2" style="flex-wrap:wrap;">
            <span class="badge ${stepCount > 0 ? 'badge-success' : 'badge-neutral'}">${stepCount} steps (${mandatoryCount} mandatory)</span>
            <button type="button" class="btn btn-secondary btn-sm" data-tpl-edit="${escapeHtml(tpl.id)}">${icon('edit', { size: 13 })} Edit Template</button>
            <button type="button" class="btn btn-secondary btn-sm" data-tpl-dup="${escapeHtml(tpl.id)}">${icon('copy', { size: 13 })} Duplicate</button>
            <button type="button" class="btn btn-ghost btn-sm" data-tpl-toggle="${escapeHtml(tpl.id)}" data-next-active="${tpl.isActive === false ? '1' : '0'}">${tpl.isActive === false ? 'Restore' : 'Disable'}</button>
            ${!tpl.isSystemDefault ? `<button type="button" class="action-icon-btn action-icon-btn--danger" data-tpl-del="${escapeHtml(tpl.id)}" data-usage="${usage}" title="Delete custom template">${icon('trash-2', { size: 14 })}</button>` : ''}
          </div>
        </div>
        <div class="card-body">
          <div class="flex items-center gap-4 text-muted" style="font-size:0.76rem;flex-wrap:wrap;">
            <span>Code: <code class="mono">${escapeHtml(tpl.code)}</code></span>
            <span>Job Type: <strong>${escapeHtml(tpl.jobTypeName || 'Unassigned (manual)')}</strong></span>
            <span>Active/Historical Instances: <strong>${usage}</strong></span>
          </div>
          ${stepsPreview}
        </div>
      </article>
    `;
  }).join('');

  container.innerHTML = `
    <div class="flex items-center justify-between gap-3 mb-4" style="flex-wrap:wrap;">
      <p class="text-secondary" style="font-size:0.84rem;">
        Editing a template increments its version and only applies to <strong>future</strong> workflow initializations. Existing jobs retain their snapshot.
      </p>
      <button type="button" class="btn btn-primary btn-sm" id="tpl-create-btn">
        ${icon('plus', { size: 15 })} Create Template
      </button>
    </div>
    <div class="flex-col gap-4">${cardsHtml}</div>
  `;

  const reload = async () => {
    await renderTemplatesManager(container, { onChanged });
    await onChanged?.();
  };

  container.querySelector('#tpl-create-btn')?.addEventListener('click', () => {
    openTemplateEditorModal({ onSaved: reload });
  });

  container.querySelectorAll('[data-tpl-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tpl = templates.find((t) => t.id === btn.dataset.tplEdit);
      if (tpl) openTemplateEditorModal({ template: tpl, onSaved: reload });
    });
  });

  container.querySelectorAll('[data-tpl-dup]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const copy = await duplicateTemplate(btn.dataset.tplDup);
        showToast({ message: `Duplicated as "${copy.name}".`, type: 'success' });
        await reload();
      } catch (err) {
        showToast({ message: err.message || 'Duplicate failed.', type: 'error' });
      }
    });
  });

  container.querySelectorAll('[data-tpl-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tpl = templates.find((t) => t.id === btn.dataset.tplToggle);
      if (!tpl) return;
      const enable = btn.dataset.nextActive === '1';
      if (!enable) {
        const ok = await confirmDialog({
          title: `Disable "${tpl.name}"?`,
          message: 'Disabled templates will not auto-attach to new jobs. Existing job workflow instances remain intact.',
          confirmLabel: 'Disable Template'
        });
        if (!ok) return;
      }
      try {
        await toggleTemplateActive(tpl.id, enable);
        showToast({ message: `"${tpl.name}" ${enable ? 'restored' : 'disabled'}.`, type: 'success' });
        await reload();
      } catch (err) {
        showToast({ message: err.message, type: 'error' });
      }
    });
  });

  container.querySelectorAll('[data-tpl-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tpl = templates.find((t) => t.id === btn.dataset.tplDel);
      if (!tpl) return;
      const usage = Number(btn.dataset.usage || 0);
      const ok = await confirmDialog({
        title: `Delete "${tpl.name}"?`,
        message: usage > 0
          ? `This template is referenced by ${usage} existing workflow instance(s). Deleting only removes the master template; existing job snapshots stay safe.`
          : `Permanently delete the unused template "${tpl.name}"?`,
        confirmLabel: 'Delete Template',
        variant: 'danger'
      });
      if (!ok) return;
      try {
        await deleteTemplate(tpl.id);
        showToast({ message: `Deleted template "${tpl.name}".`, type: 'success' });
        await reload();
      } catch (err) {
        showToast({ message: err.message, type: 'error' });
      }
    });
  });
}
