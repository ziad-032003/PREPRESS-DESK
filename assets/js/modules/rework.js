/**
 * PREPRESS DESK — rework.js
 * Rework & Corrections Center (#/rework) + Job Details "Rework & Corrections" tab renderer.
 * Supports multiple corrections/reworks per job, specific affected colour/plate tracking
 * (e.g., Cyan, Magenta, Yellow, Black, PMS 185 C, White, Varnish), separate rework timers,
 * and full timestamped audit history without ever reopening the original completed job!
 */

import { icon } from '../components/icons.js';
import { openModal, closeModal } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { state } from '../core/state.js';
import {
  escapeHtml,
  formatDate,
  formatTime,
  formatDurationHoursMinutes,
  toLocalDateKey,
  toLocalTimeKey,
  getPriorityBadgeClass,
  debounce
} from '../core/utilities.js';
import {
  CORRECTION_TYPES,
  REWORK_STATUSES,
  COMMON_COLOURS,
  previewNextReworkRef,
  createReworkRecord,
  updateReworkRecord,
  startReworkTimer,
  pauseReworkTimer,
  completeReworkTimer,
  getAllReworkRecords,
  getReworkRecordsForJob,
  getReworkHistory
} from '../services/rework-service.js';

function getReworkStatusBadge(status) {
  switch (status) {
    case 'Completed': return 'badge-success';
    case 'In Progress': return 'badge-primary';
    case 'On Hold': return 'badge-warning';
    case 'Cancelled': return 'badge-neutral';
    default: return 'badge-purple';
  }
}

export async function openReworkFormModal(job, { rework = null, onSaved = null } = {}) {
  const isEdit = Boolean(rework);
  const refPreview = isEdit ? rework.reworkRefNo : await previewNextReworkRef();
  const initialColours = new Set((rework?.affectedColours || []).map((c) => c));

  const content = `
    <div class="callout callout--primary mb-3">
      <span class="callout-icon">${icon('info', { size: 15 })}</span>
      <span>Tracks post-completion rework <strong>independently</strong>. Original job status (<strong>${escapeHtml(job.status)}</strong>), completion timestamp, and workflow stay untouched.</span>
    </div>
    <div id="rw-err" class="callout callout--warning mb-3 hidden"><span id="rw-err-text"></span></div>
    <form id="rw-form" novalidate>
      <div class="form-grid">
        <div class="form-field">
          <label class="form-label">Rework Reference No.</label>
          <input type="text" class="form-control readonly-id-input" value="${escapeHtml(refPreview)}" readonly>
        </div>
        <div class="form-field">
          <label class="form-label">Original Job ID</label>
          <input type="text" class="form-control readonly-id-input" value="${escapeHtml(job.jobId)}" readonly>
        </div>
        <div class="form-field">
          <label class="form-label">Job Title</label>
          <input type="text" class="form-control" value="${escapeHtml(job.title)}" readonly style="background:var(--bg-surface-subtle);">
        </div>
        <div class="form-field">
          <label class="form-label">Job Bag No.</label>
          <input type="text" class="form-control mono" value="${escapeHtml(job.jobBagNo || '—')}" readonly style="background:var(--bg-surface-subtle);">
        </div>

        <div class="form-field">
          <label class="form-label" for="rw-type">Correction / Rework Type <span class="required-mark">*</span></label>
          <select id="rw-type" class="form-control">
            ${CORRECTION_TYPES.map((t) => `<option value="${escapeHtml(t)}" ${(rework?.correctionType || 'Artwork Correction') === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="rw-requestedBy">Requested By <span class="required-mark">*</span></label>
          <input id="rw-requestedBy" type="text" class="form-control" value="${escapeHtml(rework?.requestedBy || job.assignedBy || '')}" placeholder="e.g., Production Manager">
        </div>

        <div class="form-field form-field--full">
          <label class="form-label" for="rw-desc">Correction Description <span class="required-mark">*</span></label>
          <textarea id="rw-desc" class="form-control" rows="2" placeholder="Describe what needs correction or re-output…">${escapeHtml(rework?.description || '')}</textarea>
        </div>

        <div class="form-field form-field--full">
          <label class="form-label" for="rw-reason">Reason / Issue</label>
          <input id="rw-reason" type="text" class="form-control" value="${escapeHtml(rework?.reason || '')}" placeholder="e.g., Previous plate contains artwork error">
        </div>

        <div class="form-field form-field--full">
          <label class="form-label">Affected Colour / Plate (multiple allowed — for CTP Plate Re-output, select exact plates)</label>
          <div class="flex items-center gap-2 mb-2" style="flex-wrap:wrap;">
            ${COMMON_COLOURS.map((col) => `
              <label class="flex items-center gap-1" style="font-size:0.76rem;padding:4px 8px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-surface-subtle);cursor:pointer;">
                <input type="checkbox" data-rw-col="${escapeHtml(col)}" ${initialColours.has(col) ? 'checked' : ''} style="accent-color:var(--primary);">
                ${escapeHtml(col)}
              </label>
            `).join('')}
          </div>
          <input id="rw-custom-colours" type="text" class="form-control" value="${escapeHtml((rework?.affectedColours || []).filter((c) => !COMMON_COLOURS.includes(c)).join(', '))}" placeholder="Additional colours/plates (comma-separated, e.g., PMS 485 C, Metallic Gold)">
        </div>

        <div class="form-field">
          <label class="form-label" for="rw-date">Request Date</label>
          <input id="rw-date" type="date" class="form-control" value="${escapeHtml(rework?.receivedDate || toLocalDateKey())}">
        </div>
        <div class="form-field">
          <label class="form-label" for="rw-time">Request Time</label>
          <input id="rw-time" type="time" class="form-control" value="${escapeHtml(rework?.receivedTime || toLocalTimeKey())}">
        </div>

        <div class="form-field">
          <label class="form-label" for="rw-priority">Priority</label>
          <select id="rw-priority" class="form-control">
            ${['Normal', 'High', 'Urgent', 'Critical'].map((p) => `<option value="${p}" ${(rework?.priority || 'Normal') === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="rw-status">Status</label>
          <select id="rw-status" class="form-control">
            ${REWORK_STATUSES.map((st) => `<option value="${st}" ${(rework?.status || 'Requested') === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
        </div>

        <div class="form-field form-field--full">
          <label class="form-label" for="rw-remarks">Remarks</label>
          <textarea id="rw-remarks" class="form-control" rows="2" placeholder="Optional production remarks…">${escapeHtml(rework?.remarks || '')}</textarea>
        </div>
      </div>
    </form>
  `;

  openModal({
    title: isEdit ? `Edit Rework — ${rework.reworkRefNo}` : 'Add Correction / Rework',
    subtitle: `${job.jobId}${job.jobBagNo ? ` · Bag: ${job.jobBagNo}` : ''}`,
    size: 'lg',
    content,
    closeOnBackdrop: false,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-rw-cancel>Cancel</button>
      <button type="button" class="btn btn-primary btn-sm" data-rw-save>${isEdit ? 'Save Changes' : 'Save Rework'}</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-rw-cancel]')?.addEventListener('click', closeModal);
      const saveBtn = dialog.querySelector('[data-rw-save]');
      saveBtn?.addEventListener('click', async () => {
        const errBox = dialog.querySelector('#rw-err');
        const errText = dialog.querySelector('#rw-err-text');
        errBox.classList.add('hidden');
        const checkedColours = [...dialog.querySelectorAll('[data-rw-col]:checked')].map((el) => el.dataset.rwCol);
        const customCols = dialog.querySelector('#rw-custom-colours').value.split(',').map((s) => s.trim()).filter(Boolean);
        const payload = {
          correctionType: dialog.querySelector('#rw-type').value,
          requestedBy: dialog.querySelector('#rw-requestedBy').value.trim(),
          description: dialog.querySelector('#rw-desc').value.trim(),
          reason: dialog.querySelector('#rw-reason').value.trim(),
          affectedColours: [...checkedColours, ...customCols],
          receivedDate: dialog.querySelector('#rw-date').value,
          receivedTime: dialog.querySelector('#rw-time').value,
          priority: dialog.querySelector('#rw-priority').value,
          status: dialog.querySelector('#rw-status').value,
          remarks: dialog.querySelector('#rw-remarks').value.trim()
        };

        saveBtn.disabled = true;
        try {
          if (isEdit) {
            await updateReworkRecord(rework.id, payload);
            showToast({ message: `Updated ${rework.reworkRefNo}.`, type: 'success' });
          } else {
            const created = await createReworkRecord(job, payload);
            showToast({ title: 'Rework Logged', message: `${created.reworkRefNo} created. Original job preserved as ${job.status}.`, type: 'success' });
          }
          closeModal();
          await onSaved?.();
        } catch (err) {
          errText.textContent = err?.message || 'Unable to save rework.';
          errBox.classList.remove('hidden');
          saveBtn.disabled = false;
        }
      });
    }
  });
}

async function openReworkHistoryModal(rework, dateFmt, timeFmt) {
  const hist = await getReworkHistory(rework.id);
  openModal({
    title: `Correction History — ${rework.reworkRefNo}`,
    subtitle: `${rework.jobCode} · ${rework.correctionType}`,
    size: 'md',
    content: hist.length === 0
      ? '<p class="text-muted">No history events recorded.</p>'
      : `<div class="list-stack">${hist.map((h) => `
        <div class="activity-row">
          <span class="activity-dot"></span>
          <div class="list-item-main" style="flex:1;">
            <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;">
              <strong>${escapeHtml(h.eventType)}</strong>
              <span class="text-muted mono" style="font-size:0.72rem;">${escapeHtml(formatDate(h.date, dateFmt))} · ${escapeHtml(formatTime(h.timestamp, timeFmt, true))}</span>
            </div>
            <div class="list-item-meta">${escapeHtml(h.description)}</div>
            ${h.previousValue || h.newValue ? `<div class="text-muted" style="font-size:0.71rem;">${h.previousValue ? `From: <strong>${escapeHtml(h.previousValue)}</strong>` : ''} ${h.newValue ? `→ <strong>${escapeHtml(h.newValue)}</strong>` : ''}</div>` : ''}
          </div>
        </div>
      `).join('')}</div>`,
    footerHtml: `<button type="button" class="btn btn-primary btn-sm" data-rwh-ok>Close</button>`,
    onMount: (d) => d.querySelector('[data-rwh-ok]')?.addEventListener('click', closeModal)
  });
}

/**
 * Render the "Rework & Corrections" tab inside Job Details.
 */
export async function renderJobReworkTab(container, job, { onChanged = null } = {}) {
  const reworks = await getReworkRecordsForJob(job.id);
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';
  const totalRwSec = reworks.reduce((s, r) => s + Number(r.trackedSeconds || 0), 0);

  const redraw = async () => {
    await renderJobReworkTab(container, job, { onChanged });
    if (onChanged) await onChanged();
  };

  container.innerHTML = `
    <section class="card">
      <div class="card-header">
        <div class="card-title-group">
          <h2 class="card-title">${icon('wrench', { size: 16 })} Rework &amp; Corrections (${reworks.length})</h2>
          <p class="card-subtitle">Separate rework duration: <strong class="mono">${formatDurationHoursMinutes(totalRwSec)}</strong> (kept separate from original production time).</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="jd-add-rework-btn">${icon('plus', { size: 14 })} Add Correction / Rework</button>
      </div>
      <div class="card-body">
        ${reworks.length === 0
          ? `<div class="empty-state empty-state--compact">
              <div class="empty-state-icon">${icon('wrench', { size: 20 })}</div>
              <div class="empty-state-title">No corrections or rework logged.</div>
              <div class="empty-state-text">Use "+ Add Correction / Rework" even after job completion to track artwork edits or CTP plate re-output by colour.</div>
            </div>`
          : `<div class="list-stack">${reworks.map((rw) => {
            const isRunning = rw.activeSession?.status === 'Running';
            const isPaused = rw.activeSession?.status === 'Paused';
            return `
              <article class="wf-step-card" style="border-left:4px solid ${rw.status === 'Completed' ? 'var(--success)' : rw.status === 'In Progress' ? 'var(--primary)' : 'var(--warning)'};">
                <div class="wf-step-top">
                  <div style="min-width:0;flex:1;">
                    <div class="flex items-center gap-2 mb-1" style="flex-wrap:wrap;">
                      <span class="mono" style="font-weight:800;color:var(--primary);">${escapeHtml(rw.reworkRefNo)}</span>
                      <span class="badge badge-neutral">${escapeHtml(rw.correctionType)}</span>
                      <span class="badge ${getPriorityBadgeClass(rw.priority)}">${escapeHtml(rw.priority)}</span>
                      <span class="badge ${getReworkStatusBadge(rw.status)}">${escapeHtml(rw.status)}</span>
                    </div>
                    <div style="font-weight:600;font-size:0.88rem;color:var(--text-primary);">${escapeHtml(rw.description)}</div>
                    ${rw.reason ? `<div class="text-muted mt-1" style="font-size:0.78rem;"><strong>Reason:</strong> ${escapeHtml(rw.reason)}</div>` : ''}
                    ${(rw.affectedColours || []).length > 0 ? `<div class="mt-2 flex items-center gap-1" style="flex-wrap:wrap;"><strong style="font-size:0.72rem;color:var(--text-secondary);">Affected Colours / Plates:</strong> ${rw.affectedColours.map((c) => `<span class="badge badge-info" style="font-size:0.66rem;">${escapeHtml(c)}</span>`).join('')}</div>` : ''}
                  </div>
                  <div class="flex items-center gap-1" style="flex-wrap:wrap;">
                    ${rw.status !== 'Completed' && rw.status !== 'Cancelled' ? `
                      ${!isRunning ? `<button type="button" class="btn btn-primary btn-sm" data-rw-timer="start" data-rw-id="${escapeHtml(rw.id)}" style="height:28px;font-size:0.72rem;">${icon('play', { size: 12 })} ${isPaused ? 'Resume' : 'Start Rework'}</button>` : ''}
                      ${isRunning ? `<button type="button" class="btn btn-secondary btn-sm" data-rw-timer="pause" data-rw-id="${escapeHtml(rw.id)}" style="height:28px;font-size:0.72rem;">${icon('pause', { size: 12 })} Pause</button>` : ''}
                      <button type="button" class="btn btn-secondary btn-sm" data-rw-timer="complete" data-rw-id="${escapeHtml(rw.id)}" style="height:28px;font-size:0.72rem;color:var(--success);">${icon('check', { size: 12 })} Complete</button>
                    ` : ''}
                    <button type="button" class="btn btn-ghost btn-sm" data-rw-edit="${escapeHtml(rw.id)}" style="height:28px;font-size:0.72rem;">Edit</button>
                    <button type="button" class="btn btn-ghost btn-sm" data-rw-hist="${escapeHtml(rw.id)}" style="height:28px;font-size:0.72rem;">History</button>
                  </div>
                </div>
                <div class="wf-step-meta mt-2">
                  <span class="step-time-chip">${icon('clock', { size: 12 })} ${formatDurationHoursMinutes(rw.trackedSeconds || 0)}</span>
                  <span>Requested By: <strong>${escapeHtml(rw.requestedBy)}</strong></span>
                  <span>Received: <strong>${escapeHtml(formatDate(rw.receivedDate, dateFmt))} ${escapeHtml(rw.receivedTime || '')}</strong></span>
                  ${rw.completedAt ? `<span>Completed: <strong>${escapeHtml(formatDate(rw.completedAt, dateFmt))} ${escapeHtml(formatTime(rw.completedAt, timeFmt))}</strong></span>` : ''}
                </div>
              </article>
            `;
          }).join('')}</div>`}
      </div>
    </section>
  `;

  container.querySelector('#jd-add-rework-btn')?.addEventListener('click', () => {
    openReworkFormModal(job, { onSaved: redraw });
  });

  container.querySelectorAll('[data-rw-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rw = reworks.find((r) => r.id === btn.dataset.rwEdit);
      if (rw) openReworkFormModal(job, { rework: rw, onSaved: redraw });
    });
  });

  container.querySelectorAll('[data-rw-hist]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rw = reworks.find((r) => r.id === btn.dataset.rwHist);
      if (rw) openReworkHistoryModal(rw, dateFmt, timeFmt);
    });
  });

  container.querySelectorAll('[data-rw-timer]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.rwId;
      const act = btn.dataset.rwTimer;
      try {
        if (act === 'start') {
          await startReworkTimer(id);
          showToast({ message: 'Rework timer running.', type: 'success' });
        } else if (act === 'pause') {
          await pauseReworkTimer(id);
          showToast({ message: 'Rework timer paused.', type: 'warning' });
        } else if (act === 'complete') {
          await completeReworkTimer(id, { markCompleted: true });
          showToast({ message: 'Rework marked Completed.', type: 'success' });
        }
        await redraw();
      } catch (err) {
        showToast({ message: err?.message || 'Timer action failed.', type: 'error' });
      }
    });
  });
}

const centerState = {
  query: '',
  correctionType: '',
  status: '',
  priority: '',
  colour: '',
  dateFrom: '',
  dateTo: ''
};

/**
 * Render the standalone Rework & Corrections Center page (#/rework).
 */
export async function renderReworkCenterPage(container) {
  const all = await getAllReworkRecords();
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';

  const q = centerState.query.trim().toLowerCase();
  const cFilter = centerState.colour.trim().toLowerCase();
  const filtered = all.filter((r) => {
    if (q) {
      const hay = [r.reworkRefNo, r.jobCode, r.jobBagNo, r.jobTitle, r.description, ...(r.affectedColours || [])].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (centerState.correctionType && r.correctionType !== centerState.correctionType) return false;
    if (centerState.status && r.status !== centerState.status) return false;
    if (centerState.priority && r.priority !== centerState.priority) return false;
    if (cFilter && !(r.affectedColours || []).some((c) => c.toLowerCase().includes(cFilter))) return false;
    if (centerState.dateFrom && (!r.receivedDate || r.receivedDate < centerState.dateFrom)) return false;
    if (centerState.dateTo && (!r.receivedDate || r.receivedDate > centerState.dateTo)) return false;
    return true;
  });

  const activeCnt = all.filter((r) => ['Requested', 'In Progress', 'On Hold'].includes(r.status)).length;
  const doneCnt = all.filter((r) => r.status === 'Completed').length;
  const plateCnt = all.filter((r) => r.correctionType === 'CTP Plate Re-output').length;

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Rework &amp; Corrections Center</h1>
        <p class="page-subtitle">Post-completion artwork corrections, colour updates &amp; CTP plate re-output tracking (separate from original jobs).</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="rwc-refresh">${icon('refresh-cw', { size: 14 })} Refresh</button>
      </div>
    </div>

    <div class="production-metrics production-metrics--4 mb-4">
      <div class="prod-stat"><span class="prod-stat-label">Total Correction Requests</span><span class="prod-stat-value">${all.length}</span></div>
      <div class="prod-stat"><span class="prod-stat-label">Active Reworks</span><span class="prod-stat-value" style="color:var(--warning);">${activeCnt}</span></div>
      <div class="prod-stat"><span class="prod-stat-label">Completed Reworks</span><span class="prod-stat-value" style="color:var(--success);">${doneCnt}</span></div>
      <div class="prod-stat"><span class="prod-stat-label">CTP Plate Re-outputs</span><span class="prod-stat-value text-primary">${plateCnt}</span></div>
    </div>

    <section class="card mb-4">
      <div class="card-body filter-toolbar">
        <div class="filter-top-row">
          <div class="filter-search-wrap">
            <span class="filter-search-icon">${icon('search', { size: 16 })}</span>
            <input id="rwc-search" type="search" class="filter-search-input" value="${escapeHtml(centerState.query)}" placeholder="Search Rework Ref, Job ID, Job Bag No., Title, or Colour…">
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="rwc-clear">${icon('filter', { size: 13 })} Clear Filters</button>
        </div>
        <div class="filter-grid">
          <div class="filter-control-group"><label class="filter-label">Correction Type</label><select id="rwc-type" class="filter-select"><option value="">All Types</option>${CORRECTION_TYPES.map((t) => `<option value="${escapeHtml(t)}" ${centerState.correctionType === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}</select></div>
          <div class="filter-control-group"><label class="filter-label">Status</label><select id="rwc-status" class="filter-select"><option value="">All Statuses</option>${REWORK_STATUSES.map((s) => `<option value="${s}" ${centerState.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
          <div class="filter-control-group"><label class="filter-label">Priority</label><select id="rwc-priority" class="filter-select"><option value="">All Priorities</option>${['Normal', 'High', 'Urgent', 'Critical'].map((p) => `<option value="${p}" ${centerState.priority === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
          <div class="filter-control-group"><label class="filter-label">Colour / Plate</label><input id="rwc-colour" type="text" class="form-control" style="height:34px;" value="${escapeHtml(centerState.colour)}" placeholder="e.g., PMS 185 C"></div>
          <div class="filter-control-group"><label class="filter-label">From Date</label><input id="rwc-from" type="date" class="filter-date-input" value="${escapeHtml(centerState.dateFrom)}"></div>
          <div class="filter-control-group"><label class="filter-label">To Date</label><input id="rwc-to" type="date" class="filter-date-input" value="${escapeHtml(centerState.dateTo)}"></div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Rework Ref</th>
              <th>Job ID</th>
              <th>Job Bag No.</th>
              <th>Job Title</th>
              <th>Type</th>
              <th>Affected Colour / Plate</th>
              <th>Requested By</th>
              <th>Request Date</th>
              <th>Priority</th>
              <th>Status</th>
              <th>Completed</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.length === 0
              ? '<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--text-muted);">No matching correction / rework records. Open any job → Rework &amp; Corrections tab to log one.</td></tr>'
              : filtered.map((r) => `
                <tr>
                  <td><a href="#/job/${encodeURIComponent(r.originalJobId)}?tab=rework" class="mono" style="font-weight:700;color:var(--primary);">${escapeHtml(r.reworkRefNo)}</a></td>
                  <td><a href="#/job/${encodeURIComponent(r.originalJobId)}" class="job-code-link">${escapeHtml(r.jobCode)}</a></td>
                  <td class="mono">${r.jobBagNo ? `<a href="#/job-bags?bag=${encodeURIComponent(r.jobBagNo)}" style="color:var(--text-primary);">${escapeHtml(r.jobBagNo)}</a>` : '—'}</td>
                  <td style="max-width:190px;">${escapeHtml(r.jobTitle)}</td>
                  <td>${escapeHtml(r.correctionType)}</td>
                  <td>${(r.affectedColours || []).length > 0 ? r.affectedColours.map((c) => `<span class="badge badge-info" style="margin:1px 3px 1px 0;font-size:0.65rem;">${escapeHtml(c)}</span>`).join('') : '—'}</td>
                  <td>${escapeHtml(r.requestedBy)}</td>
                  <td style="white-space:nowrap;">${escapeHtml(formatDate(r.receivedDate, dateFmt))}<div class="text-muted" style="font-size:0.68rem;">${escapeHtml(r.receivedTime || '')}</div></td>
                  <td><span class="badge ${getPriorityBadgeClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
                  <td><span class="badge ${getReworkStatusBadge(r.status)}">${escapeHtml(r.status)}</span></td>
                  <td style="white-space:nowrap;">${r.completedAt ? `${escapeHtml(formatDate(r.completedAt, dateFmt))}<div class="text-muted" style="font-size:0.68rem;">${escapeHtml(formatTime(r.completedAt, timeFmt))}</div>` : '—'}</td>
                </tr>
              `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  const applySearch = debounce((v) => { centerState.query = v; renderReworkCenterPage(container); }, 180);
  container.querySelector('#rwc-search')?.addEventListener('input', (e) => applySearch(e.target.value));
  container.querySelector('#rwc-refresh')?.addEventListener('click', () => renderReworkCenterPage(container));
  for (const [sel, k] of [['#rwc-type', 'correctionType'], ['#rwc-status', 'status'], ['#rwc-priority', 'priority'], ['#rwc-colour', 'colour'], ['#rwc-from', 'dateFrom'], ['#rwc-to', 'dateTo']]) {
    container.querySelector(sel)?.addEventListener('change', (e) => { centerState[k] = e.target.value; renderReworkCenterPage(container); });
  }
  container.querySelector('#rwc-clear')?.addEventListener('click', () => {
    Object.assign(centerState, { query: '', correctionType: '', status: '', priority: '', colour: '', dateFrom: '', dateTo: '' });
    renderReworkCenterPage(container);
  });
}
