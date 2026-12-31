/**
 * PREPRESS DESK — job-bags.js
 * Dedicated Job Bag Groups management page (#/job-bags).
 * Groups individual jobs sharing the same manual Job Bag No. without merging them.
 * Group statistics are computed dynamically from actual associated jobs & reworks.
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
  getStatusBadgeClass,
  getPriorityBadgeClass,
  debounce
} from '../core/utilities.js';
import {
  getAllJobBagGroups,
  updateGroupRemarks,
  normalizeJobBagMatch
} from '../services/job-bag-service.js';
import { getJobImagesMap } from '../services/job-image-service.js';
import { renderJobThumbnailHtml, openImagePreviewModal } from '../components/image-preview.js';
import { openJobFormModal } from './job-form.js';

const bagState = {
  query: '',
  selectedGroupId: ''
};

export async function renderJobBagsPage(container, params = {}) {
  if (params.bag) bagState.query = params.bag;
  if (params.group) bagState.selectedGroupId = params.group;

  const [groups, imagesMap] = await Promise.all([
    getAllJobBagGroups(),
    getJobImagesMap()
  ]);
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';

  const q = normalizeJobBagMatch(bagState.query).toLowerCase();
  const visible = groups.filter((g) => {
    if (!q) return true;
    const bagMatch = String(g.jobBagNo || '').toLowerCase().includes(q);
    const jobMatch = (g.jobs || []).some((j) => [j.jobId, j.title, j.jobType].filter(Boolean).join(' ').toLowerCase().includes(q));
    return bagMatch || jobMatch;
  });

  if (!bagState.selectedGroupId && visible[0]) {
    bagState.selectedGroupId = visible[0].id;
  } else if (bagState.selectedGroupId && !visible.some((g) => g.id === bagState.selectedGroupId)) {
    bagState.selectedGroupId = visible[0]?.id || '';
  }

  const selected = visible.find((g) => g.id === bagState.selectedGroupId) || null;

  const listHtml = visible.length === 0
    ? `<div class="empty-state">
        <div class="empty-state-icon">${icon('folder-kanban', { size: 22 })}</div>
        <div class="empty-state-title">${groups.length === 0 ? 'No Job Bag Groups yet.' : 'No matching Job Bag Groups.'}</div>
        <div class="empty-state-text">Enter a Job Bag No. (e.g., <code>JB-4582</code>) when registering a job to automatically group related individual jobs.</div>
        <button type="button" class="btn btn-primary btn-sm mt-2" id="jbg-new-job-btn">${icon('plus', { size: 14 })} Register Job</button>
      </div>`
    : `<div class="list-stack">${visible.map((g) => `
      <div class="card" style="cursor:pointer;border-color:${g.id === selected?.id ? 'var(--primary)' : 'var(--border-color)'};box-shadow:${g.id === selected?.id ? '0 0 0 2px rgba(37,99,235,0.14)' : 'var(--shadow-xs)'};" data-jbg-pick="${escapeHtml(g.id)}">
        <div class="card-body" style="padding:12px 14px;">
          <div class="flex items-center justify-between gap-2 mb-2" style="flex-wrap:wrap;">
            <span class="mono" style="font-size:0.96rem;font-weight:800;color:var(--primary);">${escapeHtml(g.jobBagNo)}</span>
            <span class="badge badge-neutral">${g.totalJobs} job(s)${g.totalReworks > 0 ? ` · ${g.totalReworks} rework` : ''}</span>
          </div>
          <div class="flex items-center gap-2" style="flex-wrap:wrap;font-size:0.74rem;">
            <span class="badge badge-success">${g.completedJobs} Done</span>
            <span class="badge badge-warning">${g.inProgressJobs} Active</span>
            <span class="badge badge-primary">${g.pendingJobs} Pending</span>
            ${g.overdueJobs > 0 ? `<span class="badge badge-danger">${g.overdueJobs} Overdue</span>` : ''}
          </div>
          <div class="text-muted mt-2" style="font-size:0.71rem;">
            Latest Activity: ${escapeHtml(formatDate(g.latestActivityAt, dateFmt))} · ${escapeHtml(formatTime(g.latestActivityAt, timeFmt))}
          </div>
        </div>
      </div>
    `).join('')}</div>`;

  const detailHtml = !selected ? '' : `
    <section class="card">
      <div class="card-header">
        <div>
          <div class="flex items-center gap-2 mb-1" style="flex-wrap:wrap;">
            <span class="mono" style="font-size:1.15rem;font-weight:800;color:var(--primary);">${escapeHtml(selected.jobBagNo)}</span>
            <span class="badge badge-neutral">Group ID: ${escapeHtml(selected.id)}</span>
          </div>
          <p class="card-subtitle">Created ${escapeHtml(formatDate(selected.createdAt, dateFmt))} · Last Updated ${escapeHtml(formatDate(selected.updatedAt, dateFmt))} ${escapeHtml(formatTime(selected.updatedAt, timeFmt))}</p>
        </div>
        <div class="flex items-center gap-2" style="flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" id="jbg-edit-remarks-btn">${icon('edit', { size: 13 })} Group Remarks</button>
          <button type="button" class="btn btn-primary btn-sm" id="jbg-add-job-btn">${icon('plus', { size: 13 })} Add Job to Bag</button>
        </div>
      </div>
      <div class="card-body">
        <div class="production-metrics production-metrics--4 mb-3">
          <div class="prod-stat"><span class="prod-stat-label">Total Jobs</span><span class="prod-stat-value">${selected.totalJobs}</span></div>
          <div class="prod-stat"><span class="prod-stat-label">Completed</span><span class="prod-stat-value" style="color:var(--success);">${selected.completedJobs}</span></div>
          <div class="prod-stat"><span class="prod-stat-label">In Progress / Pending</span><span class="prod-stat-value">${selected.inProgressJobs} / ${selected.pendingJobs}</span></div>
          <div class="prod-stat"><span class="prod-stat-label">Overdue / Reworks</span><span class="prod-stat-value" style="color:${selected.overdueJobs > 0 ? 'var(--danger)' : 'var(--text-primary)'};">${selected.overdueJobs} / ${selected.totalReworks}</span></div>
        </div>
        ${selected.remarks ? `<div class="callout callout--primary mb-3"><span><strong>Group Remarks:</strong> ${escapeHtml(selected.remarks)}</span></div>` : ''}

        <h3 style="font-size:0.88rem;font-weight:700;margin-bottom:8px;">Associated Individual Jobs (${selected.jobs.length})</h3>
        <div class="table-wrap mb-4">
          <table class="data-table">
            <thead>
              <tr>
                <th>Job ID</th>
                <th>Job Title</th>
                <th>Job Type</th>
                <th>Received Date</th>
                <th>Deadline</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${selected.jobs.map((j) => {
                const pct = Number(j.workflowSummary?.progressPercent ?? j.workflowSummary?.percent ?? 0);
                return `
                  <tr>
                    <td><a href="#/job/${encodeURIComponent(j.id)}" class="job-code-link">${escapeHtml(j.jobId)}</a>${j.isArchived ? ' <span class="badge badge-neutral" style="font-size:0.62rem;">Arch</span>' : ''}</td>
                    <td style="font-weight:600;max-width:250px;">
                      <div class="job-title-with-thumb">
                        ${renderJobThumbnailHtml({
                          imageEntry: imagesMap.get(j.id) || null,
                          jobId: j.id,
                          jobCode: j.jobId,
                          jobTitle: j.title,
                          size: 46
                        })}
                        <div style="min-width:0;flex:1;">
                          <a href="#/job/${encodeURIComponent(j.id)}" style="color:inherit;text-decoration:none;display:block;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(j.title)}</a>
                          ${j.linkedParentJobId ? `<a href="#/job/${encodeURIComponent(j.linkedParentJobId)}" class="badge badge-info" style="font-size:0.62rem;text-decoration:none;margin-top:2px;">← Artwork: ${escapeHtml(j.linkedParentJobCode || '')}</a>` : ''}
                          ${j.linkedChildJobId ? `<a href="#/job/${encodeURIComponent(j.linkedChildJobId)}" class="badge badge-primary" style="font-size:0.62rem;text-decoration:none;margin-top:2px;">→ CTP: ${escapeHtml(j.linkedChildJobCode || '')}</a>` : ''}
                        </div>
                      </div>
                    </td>
                    <td>${escapeHtml(j.jobType)}</td>
                    <td style="white-space:nowrap;">${escapeHtml(formatDate(j.receivedDate, dateFmt))}</td>
                    <td style="white-space:nowrap;">${j.deadlineDate ? escapeHtml(formatDate(j.deadlineDate, dateFmt)) : 'None'}</td>
                    <td><span class="badge ${getPriorityBadgeClass(j.priority)}">${escapeHtml(j.priority)}</span></td>
                    <td><span class="badge ${getStatusBadgeClass(j.status)}">${escapeHtml(j.status)}</span></td>
                    <td class="tabular-nums"><strong>${pct}%</strong></td>
                    <td>
                      <div class="flex items-center gap-1" style="flex-wrap:wrap;">
                        <a href="#/job/${encodeURIComponent(j.id)}" class="btn btn-ghost btn-sm" style="height:26px;padding:0 6px;font-size:0.72rem;" title="View Job">Job</a>
                        <a href="#/job/${encodeURIComponent(j.id)}?tab=workflow" class="btn btn-ghost btn-sm" style="height:26px;padding:0 6px;font-size:0.72rem;" title="View Workflow">WF</a>
                        <a href="#/job/${encodeURIComponent(j.id)}?tab=history" class="btn btn-ghost btn-sm" style="height:26px;padding:0 6px;font-size:0.72rem;" title="View Activity">Log</a>
                        <a href="#/job/${encodeURIComponent(j.id)}?tab=rework" class="btn btn-ghost btn-sm" style="height:26px;padding:0 6px;font-size:0.72rem;" title="View Rework & Corrections">Rework</a>
                      </div>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <h3 style="font-size:0.88rem;font-weight:700;margin-bottom:8px;">Associated Rework &amp; Corrections (${selected.reworks.length})</h3>
        ${selected.reworks.length === 0
          ? '<p class="text-muted" style="font-size:0.8rem;">No correction or rework records logged under this Job Bag No.</p>'
          : `<div class="table-wrap"><table class="data-table">
              <thead><tr><th>Rework Ref</th><th>Original Job</th><th>Type</th><th>Affected Colours / Plates</th><th>Priority</th><th>Status</th><th>Tracked</th></tr></thead>
              <tbody>${selected.reworks.map((r) => `
                <tr>
                  <td><a href="#/job/${encodeURIComponent(r.originalJobId)}?tab=rework" class="mono" style="font-weight:700;color:var(--primary);">${escapeHtml(r.reworkRefNo)}</a></td>
                  <td><a href="#/job/${encodeURIComponent(r.originalJobId)}" class="job-code-link">${escapeHtml(r.jobCode)}</a></td>
                  <td>${escapeHtml(r.correctionType)}</td>
                  <td>${(r.affectedColours || []).length > 0 ? r.affectedColours.map((c) => `<span class="badge badge-info" style="margin:1px 3px 1px 0;font-size:0.65rem;">${escapeHtml(c)}</span>`).join('') : '—'}</td>
                  <td><span class="badge ${getPriorityBadgeClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
                  <td><span class="badge ${r.status === 'Completed' ? 'badge-success' : r.status === 'Cancelled' ? 'badge-neutral' : 'badge-warning'}">${escapeHtml(r.status)}</span></td>
                  <td class="mono">${formatDurationHoursMinutes(r.trackedSeconds || 0)}</td>
                </tr>
              `).join('')}</tbody>
            </table></div>`}
      </div>
    </section>
  `;

  container.innerHTML = `
    <div class="page-header">
      <div class="page-title-group">
        <h1 class="page-title">Job Bag Groups</h1>
        <p class="page-subtitle">Automatic grouping of related individual jobs sharing the same manual Job Bag No. (${groups.length} group(s)).</p>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="jbg-refresh-btn">${icon('refresh-cw', { size: 14 })} Refresh</button>
        <button type="button" class="btn btn-primary btn-sm" id="jbg-header-new-btn">${icon('plus', { size: 14 })} New Job</button>
      </div>
    </div>

    <div class="card mb-4">
      <div class="card-body" style="padding:12px 16px;">
        <div class="filter-search-wrap" style="max-width:460px;">
          <span class="filter-search-icon">${icon('search', { size: 16 })}</span>
          <input id="jbg-search-input" type="search" class="filter-search-input" value="${escapeHtml(bagState.query)}" placeholder="Search by Job Bag No., Job ID, Job Title, or Job Type…">
        </div>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:minmax(260px,320px) minmax(0,1fr);gap:16px;align-items:start;">
      <div>${listHtml}</div>
      <div>${detailHtml || '<div class="card"><div class="card-body text-muted">Select a Job Bag Group on the left to view associated jobs and reworks.</div></div>'}</div>
    </div>
  `;

  const applySearch = debounce((val) => {
    bagState.query = val;
    renderJobBagsPage(container);
  }, 180);
  container.querySelector('#jbg-search-input')?.addEventListener('input', (e) => applySearch(e.target.value));
  container.querySelector('#jbg-refresh-btn')?.addEventListener('click', () => renderJobBagsPage(container));
  container.querySelector('#jbg-header-new-btn')?.addEventListener('click', () => openJobFormModal({ mode: 'create', onSaved: () => renderJobBagsPage(container) }));
  container.querySelector('#jbg-new-job-btn')?.addEventListener('click', () => openJobFormModal({ mode: 'create', onSaved: () => renderJobBagsPage(container) }));

  container.querySelectorAll('[data-jbg-pick]').forEach((card) => {
    card.addEventListener('click', () => {
      bagState.selectedGroupId = card.dataset.jbgPick;
      renderJobBagsPage(container);
    });
  });

  container.querySelectorAll('[data-preview-job-id]').forEach((thumbBtn) => {
    thumbBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const jid = thumbBtn.dataset.previewJobId;
      const imgType = thumbBtn.dataset.previewImageType;
      const entry = imagesMap.get(jid);
      const rec = entry?.[imgType] || entry?.preferred;
      const job = (selected?.jobs || []).find((j) => j.id === jid);
      if (rec) openImagePreviewModal({ record: rec, jobCode: job?.jobId || '', jobTitle: job?.title || '' });
    });
  });

  if (selected) {
    container.querySelector('#jbg-add-job-btn')?.addEventListener('click', () => {
      openJobFormModal({
        mode: 'create',
        onSaved: () => renderJobBagsPage(container, { group: selected.id })
      });
      setTimeout(() => {
        const input = document.querySelector('#jf-jobBagNo');
        if (input) input.value = selected.jobBagNo;
      }, 60);
    });

    container.querySelector('#jbg-edit-remarks-btn')?.addEventListener('click', () => {
      openModal({
        title: `Group Remarks — ${selected.jobBagNo}`,
        size: 'sm',
        content: `<div class="form-field"><label class="form-label" for="jbg-rem-ta">Remarks</label><textarea id="jbg-rem-ta" class="form-control" rows="3">${escapeHtml(selected.remarks || '')}</textarea></div>`,
        footerHtml: `<button type="button" class="btn btn-secondary btn-sm" data-rm-c>Cancel</button><button type="button" class="btn btn-primary btn-sm" data-rm-s>Save</button>`,
        onMount: (d) => {
          d.querySelector('[data-rm-c]')?.addEventListener('click', closeModal);
          d.querySelector('[data-rm-s]')?.addEventListener('click', async () => {
            await updateGroupRemarks(selected.id, d.querySelector('#jbg-rem-ta').value);
            closeModal();
            showToast({ message: `Saved remarks for ${selected.jobBagNo}.`, type: 'success' });
            await renderJobBagsPage(container);
          });
        }
      });
    });
  }
}
