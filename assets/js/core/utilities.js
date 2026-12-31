/**
 * PREPRESS DESK — utilities.js
 * Common formatting, local-date calculation, duration math, and XSS-safe helpers.
 */

/**
 * Generate a unique identifier using crypto.randomUUID when available.
 * @param {string} [prefix]
 * @returns {string}
 */
export function generateId(prefix = 'id') {
  const randomPart = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}-${randomPart}` : randomPart;
}

/**
 * Escape HTML special characters to prevent XSS in template strings.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Pad a number to 2 digits.
 * @param {number} n
 * @returns {string}
 */
export function pad2(n) {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

/**
 * Return local calendar date key YYYY-MM-DD (avoids UTC shift around midnight).
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function toLocalDateKey(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Return local month key YYYY-MM.
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function toLocalMonthKey(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/**
 * Combine local YYYY-MM-DD and HH:mm into a local epoch timestamp (ms).
 * @param {string} dateStr
 * @param {string} [timeStr='23:59']
 * @returns {number|null}
 */
export function parseLocalDateTimeMs(dateStr, timeStr = '23:59') {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const cleanTime = timeStr && /^\d{2}:\d{2}/.test(timeStr) ? timeStr : '23:59';
  const [hh, mm] = cleanTime.split(':').map(Number);
  const dt = new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt.getTime();
}

/**
 * Format a date according to configured date format.
 * Supported formats: 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD MMM YYYY'
 * @param {Date|string|number} input
 * @param {string} [format='DD MMM YYYY']
 * @returns {string}
 */
export function formatDate(input, format = 'DD MMM YYYY') {
  if (!input) return '—';
  let d;
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const [y, m, day] = input.split('-').map(Number);
    d = new Date(y, m - 1, day);
  } else {
    d = input instanceof Date ? input : new Date(input);
  }
  if (Number.isNaN(d.getTime())) return '—';

  const dd = pad2(d.getDate());
  const mm = pad2(d.getMonth() + 1);
  const yyyy = String(d.getFullYear());
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  switch (format) {
    case 'DD/MM/YYYY':
      return `${dd}/${mm}/${yyyy}`;
    case 'MM/DD/YYYY':
      return `${mm}/${dd}/${yyyy}`;
    case 'YYYY-MM-DD':
      return `${yyyy}-${mm}-${dd}`;
    case 'DD MMM YYYY':
    default:
      return `${dd} ${months[d.getMonth()]} ${yyyy}`;
  }
}

/**
 * Format a date/time header display string (weekday + formatted date).
 * @param {Date} date
 * @param {string} [format='DD MMM YYYY']
 * @returns {string}
 */
export function formatDateWithWeekday(date, format = 'DD MMM YYYY') {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return `${days[date.getDay()]}, ${formatDate(date, format)}`;
}

/**
 * Format time according to 12h or 24h preference.
 * @param {Date|string|number} input
 * @param {string} [timeFormat='12h']
 * @param {boolean} [includeSeconds=false]
 * @returns {string}
 */
export function formatTime(input, timeFormat = '12h', includeSeconds = false) {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';

  const hours = d.getHours();
  const minutes = pad2(d.getMinutes());
  const seconds = pad2(d.getSeconds());

  if (timeFormat === '24h') {
    return includeSeconds ? `${pad2(hours)}:${minutes}:${seconds}` : `${pad2(hours)}:${minutes}`;
  }

  const period = hours >= 12 ? 'PM' : 'AM';
  const h12 = hours % 12 || 12;
  return includeSeconds
    ? `${pad2(h12)}:${minutes}:${seconds} ${period}`
    : `${pad2(h12)}:${minutes} ${period}`;
}

/**
 * Format duration in milliseconds as HH:MM:SS or HH:MM according to user preference.
 * @param {number} ms
 * @param {'HH:MM:SS'|'HH:MM'} [displayFormat='HH:MM:SS']
 * @returns {string}
 */
export function formatDurationByPreference(ms, displayFormat = 'HH:MM:SS') {
  const safeMs = Math.max(0, Number(ms) || 0);
  const totalSec = Math.floor(safeMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (displayFormat === 'HH:MM') {
    return `${pad2(h)}:${pad2(m)}`;
  }
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

/**
 * Format duration in seconds into "XXh XXm" (e.g., "06h 45m").
 * @param {number} seconds
 * @returns {string}
 */
export function formatDurationHoursMinutes(seconds) {
  const safeSec = Math.max(0, Math.round(Number(seconds) || 0));
  const totalMinutes = Math.floor(safeSec / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0 && m === 0 && safeSec > 0) return '< 1m';
  return `${pad2(h)}h ${pad2(m)}m`;
}

/**
 * Shift a YYYY-MM-DD local date key by deltaDays without UTC bugs.
 * @param {string} dateKey
 * @param {number} deltaDays
 * @returns {string}
 */
export function shiftLocalDateKey(dateKey, deltaDays) {
  const [y, m, d] = String(dateKey || toLocalDateKey()).split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return toLocalDateKey(dt);
}

/**
 * Trigger a browser file download from string content (used for JSON backups & CSV exports).
 * @param {string} filename
 * @param {string} content
 * @param {string} [mimeType='application/json']
 */
export function downloadTextFile(filename, content, mimeType = 'application/json') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Format duration in milliseconds as HH:MM:SS (never negative).
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationClock(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  const totalSec = Math.floor(safeMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
}

/**
 * Format duration in milliseconds into concise human-readable text (e.g., "1h 25m").
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationShort(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  const totalMinutes = Math.round(safeMs / 60000);
  if (totalMinutes < 1) {
    return safeMs === 0 ? '0m' : '< 1m';
  }
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/**
 * Compute initials from a display name.
 * @param {string} name
 * @returns {string}
 */
export function getInitials(name) {
  if (!name) return 'PD';
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/**
 * Return local time key HH:mm for HTML time inputs.
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function toLocalTimeKey(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Compute effective deadline epoch ms in local time.
 * If deadlineDate exists without deadlineTime, treats end-of-day (23:59:59.999) local time.
 * @param {object} job
 * @returns {number|null}
 */
export function getEffectiveDeadlineMs(job) {
  if (!job) return null;
  if (job.deadlineDate && /^\d{4}-\d{2}-\d{2}$/.test(job.deadlineDate)) {
    const [y, m, d] = job.deadlineDate.split('-').map(Number);
    if (job.deadlineTime && /^\d{2}:\d{2}/.test(job.deadlineTime)) {
      const [hh, mm] = job.deadlineTime.split(':').map(Number);
      return new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0).getTime();
    }
    return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  }
  if (typeof job.deadlineAt === 'number' && !Number.isNaN(job.deadlineAt)) {
    return job.deadlineAt;
  }
  if (typeof job.deadlineAt === 'string') {
    const parsed = new Date(job.deadlineAt).getTime();
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * Convert local YYYY-MM-DD and HH:mm to an ISO timestamp string.
 * @param {string} dateStr
 * @param {string} [timeStr='00:00']
 * @returns {string|null}
 */
export function localDateTimeToIso(dateStr, timeStr = '00:00') {
  const ms = parseLocalDateTimeMs(dateStr, timeStr);
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * Calculate whether a job is currently overdue (derived dynamically; never alters job.status).
 * Completed, cancelled, and archived jobs are never overdue.
 * @param {object} job
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean}
 */
export function isJobOverdue(job, nowMs = Date.now()) {
  if (!job || job.isArchived) return false;
  if (job.status === 'Completed' || job.status === 'Cancelled') return false;
  const deadlineMs = getEffectiveDeadlineMs(job);
  if (deadlineMs === null) return false;
  return deadlineMs < nowMs;
}

/**
 * Compute rich deadline indicator state per Phase 5 Section 4:
 * No Deadline | Upcoming | Due Today | Due Soon | Overdue | Completed On Time | Completed Late | Cancelled
 * @param {object} job
 * @param {number} [nowMs=Date.now()]
 * @returns {{ state: 'overdue'|'due-today'|'due-soon'|'upcoming'|'no-deadline'|'completed-on-time'|'completed-late'|'closed', label: string, badgeClass: string, isOverdue: boolean }}
 */
export function getDeadlineState(job, nowMs = Date.now()) {
  const deadlineMs = getEffectiveDeadlineMs(job);
  if (deadlineMs === null) {
    return { state: 'no-deadline', label: 'No Deadline', badgeClass: 'badge-neutral', isOverdue: false };
  }
  if (job.status === 'Completed') {
    const doneRef = job.actualCompletedAt || job.completedAt || job.lastCompletedAt;
    const doneMs = doneRef ? new Date(doneRef).getTime() : NaN;
    if (!Number.isNaN(doneMs) && doneMs > deadlineMs) {
      return { state: 'completed-late', label: 'Completed Late', badgeClass: 'badge-warning', isOverdue: false };
    }
    return { state: 'completed-on-time', label: 'Completed On Time', badgeClass: 'badge-success', isOverdue: false };
  }
  if (job.status === 'Cancelled') {
    return { state: 'closed', label: 'Cancelled', badgeClass: 'badge-neutral', isOverdue: false };
  }
  if (deadlineMs < nowMs) {
    return { state: 'overdue', label: 'Overdue', badgeClass: 'badge-danger', isOverdue: true };
  }

  const deadlineDateKey = job.deadlineDate || toLocalDateKey(deadlineMs);
  const todayKey = toLocalDateKey(nowMs);
  const diffHours = (deadlineMs - nowMs) / 3600000;

  if (deadlineDateKey === todayKey) {
    return { state: 'due-today', label: 'Due Today', badgeClass: 'badge-warning', isOverdue: false };
  }
  if (diffHours <= 48) {
    return { state: 'due-soon', label: 'Due Soon', badgeClass: 'badge-info', isOverdue: false };
  }
  return { state: 'upcoming', label: 'Upcoming', badgeClass: 'badge-primary', isOverdue: false };
}

/**
 * Compute remaining or overdue days relative to local midnight.
 * @param {object} job
 * @param {number} [nowMs=Date.now()]
 * @returns {{ days: number|null, label: string, overdueDays: number }}
 */
export function getDaysRemainingInfo(job, nowMs = Date.now()) {
  const deadlineMs = getEffectiveDeadlineMs(job);
  if (deadlineMs === null) return { days: null, label: '—', overdueDays: 0 };
  if (job.status === 'Completed' || job.status === 'Cancelled') {
    return { days: null, label: job.status === 'Completed' ? 'Done' : 'Closed', overdueDays: 0 };
  }

  const todayStart = new Date(nowMs);
  todayStart.setHours(0, 0, 0, 0);
  const dlDateKey = job.deadlineDate || toLocalDateKey(deadlineMs);
  const [y, m, d] = dlDateKey.split('-').map(Number);
  const dlStart = new Date(y, m - 1, d, 0, 0, 0, 0);
  const diffDays = Math.round((dlStart.getTime() - todayStart.getTime()) / 86400000);

  if (deadlineMs < nowMs) {
    const overdueDays = Math.max(1, Math.ceil((nowMs - deadlineMs) / 86400000));
    return { days: -overdueDays, label: `${overdueDays}d overdue`, overdueDays };
  }
  if (diffDays === 0) return { days: 0, label: 'Today', overdueDays: 0 };
  if (diffDays === 1) return { days: 1, label: '1d left', overdueDays: 0 };
  return { days: diffDays, label: `${diffDays}d left`, overdueDays: 0 };
}

/**
 * Check if a job's deadline falls on tomorrow (local).
 */
export function isJobDueTomorrow(job, nowMs = Date.now()) {
  if (!job?.deadlineDate || job.status === 'Completed' || job.status === 'Cancelled') return false;
  return job.deadlineDate === shiftLocalDateKey(toLocalDateKey(nowMs), 1);
}

/**
 * Check if a job's deadline falls within the next 7 days (inclusive of today, local).
 */
export function isJobDueThisWeek(job, nowMs = Date.now()) {
  if (!job?.deadlineDate || job.status === 'Completed' || job.status === 'Cancelled') return false;
  const today = toLocalDateKey(nowMs);
  const endWeek = shiftLocalDateKey(today, 6);
  return job.deadlineDate >= today && job.deadlineDate <= endWeek;
}

/**
 * Compute epoch ms for scheduled start/end dates in local timezone.
 */
export function getScheduledMs(dateStr, timeStr = '', isEnd = false) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (timeStr && /^\d{2}:\d{2}/.test(timeStr)) {
    const [hh, mm] = timeStr.split(':').map(Number);
    return new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0).getTime();
  }
  return isEnd
    ? new Date(y, m - 1, d, 23, 59, 0, 0).getTime()
    : new Date(y, m - 1, d, 9, 0, 0, 0).getTime();
}

/**
 * Return consistent CSS badge class for a job status.
 * @param {string} status
 * @returns {string}
 */
export function getStatusBadgeClass(status) {
  switch (status) {
    case 'Assigned': return 'badge-primary';
    case 'In Progress': return 'badge-warning';
    case 'On Hold': return 'badge-neutral';
    case 'Awaiting Approval': return 'badge-purple';
    case 'Completed': return 'badge-success';
    case 'Cancelled': return 'badge-neutral';
    default: return 'badge-neutral';
  }
}

/**
 * Return consistent CSS badge class for a job priority.
 * @param {string} priority
 * @returns {string}
 */
export function getPriorityBadgeClass(priority) {
  switch (priority) {
    case 'Critical': return 'badge-danger';
    case 'Urgent': return 'badge-warning';
    case 'High': return 'badge-info';
    case 'Normal':
    default: return 'badge-neutral';
  }
}

/**
 * Format a numeric Job ID sequence as PREFIX-YYYY-0001.
 * @param {string} prefix
 * @param {number} year
 * @param {number} sequence
 * @returns {string}
 */
export function formatJobCode(prefix, year, sequence) {
  const cleanPrefix = String(prefix || 'PP').trim().toUpperCase();
  return `${cleanPrefix}-${year}-${String(sequence).padStart(4, '0')}`;
}

/**
 * Debounce a callback function.
 * @param {Function} fn
 * @param {number} delayMs
 * @returns {Function}
 */
export function debounce(fn, delayMs = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

/**
 * Deep clone plain serializable objects.
 * @template T
 * @param {T} obj
 * @returns {T}
 */
export function deepClone(obj) {
  if (typeof structuredClone === 'function') {
    return structuredClone(obj);
  }
  return JSON.parse(JSON.stringify(obj));
}
