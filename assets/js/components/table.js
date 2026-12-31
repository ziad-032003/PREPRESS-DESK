/**
 * PREPRESS DESK — table.js
 * Reusable sortable and paginated data table renderer (ready for Phase 2+ job & report lists).
 */

import { escapeHtml } from '../core/utilities.js';
import { icon } from './icons.js';

/**
 * Render a reusable data table inside a container.
 * @param {{
 *   columns: Array<{ key: string, label: string, sortable?: boolean, render?: (row: any) => string, className?: string }>,
 *   rows: any[],
 *   sortKey?: string,
 *   sortDir?: 'asc' | 'desc',
 *   page?: number,
 *   pageSize?: number,
 *   emptyTitle?: string,
 *   emptyText?: string,
 *   onSort?: (key: string) => void,
 *   onPageChange?: (page: number) => void
 * }} config
 * @returns {HTMLElement}
 */
export function createDataTable({
  columns = [],
  rows = [],
  sortKey = '',
  sortDir = 'asc',
  page = 1,
  pageSize = 10,
  emptyTitle = 'No records found',
  emptyText = 'Records will appear here once added to the database.',
  onSort = null,
  onPageChange = null
}) {
  const wrapper = document.createElement('div');
  wrapper.className = 'table-component';

  if (rows.length === 0) {
    wrapper.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icon('inbox', { size: 22 })}</div>
        <div class="empty-state-title">${escapeHtml(emptyTitle)}</div>
        <div class="empty-state-text">${escapeHtml(emptyText)}</div>
      </div>
    `;
    return wrapper;
  }

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const visibleRows = rows.slice(startIdx, startIdx + pageSize);

  const theadCells = columns.map((col) => {
    const sortable = Boolean(col.sortable && onSort);
    const arrow = col.key === sortKey ? (sortDir === 'asc' ? '▲' : '▼') : '';
    const headerContent = col.headerHtml !== undefined ? col.headerHtml : escapeHtml(col.label);
    return `<th class="${sortable ? 'is-sortable' : ''} ${col.className || ''}" ${sortable ? `data-sort-key="${escapeHtml(col.key)}"` : ''}>
      ${headerContent}${arrow ? `<span class="sort-indicator">${arrow}</span>` : ''}
    </th>`;
  }).join('');

  const tbodyRows = visibleRows.map((row) => {
    const cells = columns.map((col) => {
      const content = typeof col.render === 'function' ? col.render(row) : escapeHtml(row[col.key] ?? '—');
      return `<td class="${col.className || ''}">${content}</td>`;
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('');

  wrapper.innerHTML = `
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr>${theadCells}</tr></thead>
        <tbody>${tbodyRows}</tbody>
      </table>
    </div>
    ${totalPages > 1 ? `
      <div class="table-pagination">
        <span>Showing ${startIdx + 1}–${Math.min(startIdx + pageSize, rows.length)} of ${rows.length}</span>
        <div class="flex items-center gap-2">
          <button type="button" class="btn btn-secondary btn-sm" data-page="${safePage - 1}" ${safePage <= 1 ? 'disabled' : ''}>
            ${icon('chevron-left', { size: 15 })} Prev
          </button>
          <span>Page ${safePage} / ${totalPages}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-page="${safePage + 1}" ${safePage >= totalPages ? 'disabled' : ''}>
            Next ${icon('chevron-right', { size: 15 })}
          </button>
        </div>
      </div>
    ` : ''}
  `;

  if (onSort) {
    wrapper.querySelectorAll('[data-sort-key]').forEach((th) => {
      th.addEventListener('click', () => onSort(th.dataset.sortKey));
    });
  }

  if (onPageChange) {
    wrapper.querySelectorAll('[data-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = Number(btn.dataset.page);
        if (!Number.isNaN(next) && next >= 1 && next <= totalPages) {
          onPageChange(next);
        }
      });
    });
  }

  return wrapper;
}
