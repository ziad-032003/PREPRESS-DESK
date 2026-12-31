/**
 * PREPRESS DESK — time-tracker.js
 * Persistent Global Timer Indicator, Single-Timer Conflict Modal,
 * Recovery Dialog for inconsistent states, Step Session History Modal & Manual Time Adjustment.
 */

import { icon } from '../components/icons.js';
import { openModal, closeModal } from '../components/modal.js';
import { showToast } from '../components/toast.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import {
  escapeHtml,
  formatDate,
  formatTime,
  formatDurationByPreference,
  formatDurationHoursMinutes,
  toLocalDateKey,
  toLocalTimeKey
} from '../core/utilities.js';
import {
  getActiveOrPausedSessions,
  computeSessionDurationsMs,
  getSessionSegments,
  getSessionsForStep,
  startTimerForStep,
  pauseActiveTimer,
  resumeActiveTimer,
  completeActiveTimer,
  cancelActiveTimer,
  adjustTimeSession
} from '../services/timer-service.js';
import { getTimerSettings } from '../services/settings-service.js';

let globalIntervalId = null;
let cachedActiveSession = null;
let cachedDisplayFormat = 'HH:MM:SS';

/**
 * Initialize the persistent global timer bar below the top header.
 * Restores exact running/paused session state from IndexedDB after refresh or browser restart.
 */
export async function initGlobalTimerBar() {
  const barEl = document.getElementById('global-timer-bar');
  if (!barEl) return;

  const refresh = async () => {
    const timerSettings = await getTimerSettings();
    cachedDisplayFormat = timerSettings.displayFormat || 'HH:MM:SS';
    const activeSessions = await getActiveOrPausedSessions();

    if (globalIntervalId) {
      clearInterval(globalIntervalId);
      globalIntervalId = null;
    }

    if (activeSessions.length === 0) {
      cachedActiveSession = null;
      state.set({ activeTimer: null });
      barEl.classList.add('hidden');
      barEl.innerHTML = '';
      return;
    }

    // Recovery mode if database somehow holds >1 Running/Paused session
    if (activeSessions.length > 1) {
      cachedActiveSession = null;
      barEl.className = 'global-timer-bar global-timer-bar--error';
      barEl.innerHTML = `
        <div class="global-timer-left">
          ${icon('alert-triangle', { size: 17 })}
          <span><strong>Timer Recovery Needed:</strong> ${activeSessions.length} active/paused sessions detected. Resolve to enforce single-timer rule.</span>
        </div>
        <div class="global-timer-right">
          <button type="button" class="btn btn-ghost-light" id="gtb-recover-btn">Resolve Sessions</button>
        </div>
      `;
      barEl.querySelector('#gtb-recover-btn')?.addEventListener('click', () => {
        openTimerRecoveryModal(activeSessions, refresh);
      });
      return;
    }

    const session = activeSessions[0];
    cachedActiveSession = session;
    state.set({ activeTimer: session });
    const isPaused = session.status === 'Paused';

    barEl.className = `global-timer-bar ${isPaused ? 'global-timer-bar--paused' : ''}`;
    barEl.innerHTML = `
      <div class="global-timer-left">
        <span class="timer-pulse-dot" aria-hidden="true"></span>
        <span class="badge ${isPaused ? 'badge-warning' : 'badge-success'}" style="font-size:0.66rem;">${escapeHtml(session.status)}</span>
        <a href="#/job/${encodeURIComponent(session.jobId)}?tab=workflow&wf=${encodeURIComponent(session.workflowInstanceId)}" class="global-timer-link">
          <strong class="mono">${escapeHtml(session.jobCode)}</strong>
          <span>— ${escapeHtml(session.jobTitle)}</span>
          <span style="opacity:0.8;">· Step ${session.stepNumber}: ${escapeHtml(session.stepTitle)}</span>
        </a>
      </div>
      <div class="global-timer-right">
        <span id="gtb-clock" class="global-timer-clock">00:00:00</span>
        ${isPaused
          ? `<button type="button" class="btn btn-ghost-light" id="gtb-resume-btn">${icon('play', { size: 13 })} Resume</button>`
          : `<button type="button" class="btn btn-ghost-light" id="gtb-pause-btn">${icon('pause', { size: 13 })} Pause</button>`}
        <button type="button" class="btn btn-ghost-light" id="gtb-complete-btn">${icon('check', { size: 13 })} Complete</button>
      </div>
    `;

    const updateClockText = () => {
      const clockEl = document.getElementById('gtb-clock');
      if (clockEl && cachedActiveSession) {
        const { activeMs } = computeSessionDurationsMs(cachedActiveSession, Date.now());
        clockEl.textContent = formatDurationByPreference(activeMs, cachedDisplayFormat);
      }
      // Also update any live inline step chips stamped with data-live-session-id
      document.querySelectorAll(`[data-live-session-id="${session.id}"]`).forEach((el) => {
        const { activeMs } = computeSessionDurationsMs(session, Date.now());
        const baseMs = Number(el.dataset.baseMs || 0);
        el.textContent = formatDurationByPreference(baseMs + activeMs, cachedDisplayFormat);
      });
    };

    updateClockText();
    if (!isPaused) {
      globalIntervalId = setInterval(updateClockText, 1000);
    }

    barEl.querySelector('#gtb-pause-btn')?.addEventListener('click', async () => {
      try {
        await pauseActiveTimer(session.id);
        showToast({ message: `Paused timer for ${session.jobCode} · ${session.stepTitle}.`, type: 'warning' });
      } catch (err) {
        showToast({ message: err.message || 'Pause failed.', type: 'error' });
      }
    });

    barEl.querySelector('#gtb-resume-btn')?.addEventListener('click', async () => {
      try {
        await resumeActiveTimer(session.id);
        showToast({ message: `Resumed timer for ${session.jobCode} · ${session.stepTitle}.`, type: 'success' });
      } catch (err) {
        showToast({ message: err.message || 'Resume failed.', type: 'error' });
      }
    });

    barEl.querySelector('#gtb-complete-btn')?.addEventListener('click', async () => {
      try {
        await completeActiveTimer(session.id, { completeStepFlag: true });
        showToast({ message: `Completed step "${session.stepTitle}" and finalized timer.`, type: 'success' });
      } catch (err) {
        showToast({ message: err.message || 'Complete failed.', type: 'error' });
      }
    });
  };

  await refresh();

  events.on(APP_EVENTS.TIMER_CHANGED, refresh);
  events.on(APP_EVENTS.SETTINGS_UPDATED, ({ key }) => {
    if (key === 'timer') refresh();
  });
}

/**
 * Show the mandatory single-active-timer conflict resolution dialog (Section 4).
 */
export function openTimerConflictModal(existingSession, onResolved) {
  const { activeMs } = computeSessionDurationsMs(existingSession, Date.now());
  const clockText = formatDurationByPreference(activeMs, cachedDisplayFormat);

  openModal({
    title: 'Active Timer Conflict',
    subtitle: 'Only one Running or Paused timer session may exist at a time.',
    size: 'md',
    content: `
      <div class="callout callout--warning mb-4">
        <span class="callout-icon">${icon('alert-triangle', { size: 17 })}</span>
        <div>
          <strong>Another timer session already exists. What would you like to do?</strong>
        </div>
      </div>
      <div class="session-card mb-4">
        <div class="flex items-center justify-between gap-2">
          <strong>${escapeHtml(existingSession.jobCode)} — ${escapeHtml(existingSession.stepTitle)}</strong>
          <span class="badge ${existingSession.status === 'Running' ? 'badge-primary' : 'badge-warning'}">${escapeHtml(existingSession.status)}</span>
        </div>
        <div class="text-muted" style="font-size:0.78rem;">
          ${escapeHtml(existingSession.jobTitle)} · Recorded active time: <strong class="mono">${clockText}</strong>
        </div>
      </div>
      <p class="text-muted" style="font-size:0.76rem;">
        <strong>Pause Current &amp; Start New</strong> saves the current session's accumulated segment cleanly, leaves its workflow step as <strong>Paused</strong> (resuming later creates a new segment preserving full history), and starts the new timer immediately.
      </p>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-tc-action="cancel">Cancel</button>
      <button type="button" class="btn btn-secondary" data-tc-action="pause-current">Pause Current &amp; Start New</button>
      <button type="button" class="btn btn-primary" data-tc-action="complete-current">Complete Current &amp; Start New</button>
    `,
    closeOnBackdrop: false,
    onMount: (dialog) => {
      dialog.querySelector('[data-tc-action="cancel"]')?.addEventListener('click', closeModal);
      dialog.querySelector('[data-tc-action="pause-current"]')?.addEventListener('click', async () => {
        closeModal();
        await onResolved('pause-current');
      });
      dialog.querySelector('[data-tc-action="complete-current"]')?.addEventListener('click', async () => {
        closeModal();
        await onResolved('complete-current');
      });
    }
  });
}

/**
 * Safe helper invoked by workflow step "Start" button to handle conflicts & recovery uniformly.
 */
export async function handleStartStepTimer(stepId, { onDone = null } = {}) {
  try {
    const started = await startTimerForStep(stepId);
    showToast({ message: `Timer started for "${started.stepTitle}".`, type: 'success' });
    await onDone?.();
  } catch (err) {
    if (err.code === 'TIMER_CONFLICT' && err.existingSession) {
      openTimerConflictModal(err.existingSession, async (action) => {
        try {
          const started = await startTimerForStep(stepId, { conflictAction: action });
          showToast({ message: `Timer started for "${started.stepTitle}".`, type: 'success' });
          await onDone?.();
        } catch (innerErr) {
          showToast({ message: innerErr.message || 'Could not switch timer.', type: 'error' });
        }
      });
      return;
    }
    if (err.code === 'TIMER_INCONSISTENT' && err.sessions) {
      openTimerRecoveryModal(err.sessions, onDone);
      return;
    }
    showToast({ message: err.message || 'Unable to start timer.', type: 'error' });
  }
}

/**
 * Recovery interface when >1 Running/Paused sessions are found in IndexedDB.
 */
export function openTimerRecoveryModal(sessions, onResolved) {
  const rowsHtml = sessions.map((s) => {
    const { activeMs } = computeSessionDurationsMs(s, Date.now());
    return `
      <div class="session-card">
        <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;">
          <div>
            <strong>${escapeHtml(s.jobCode)} — Step ${s.stepNumber}: ${escapeHtml(s.stepTitle)}</strong>
            <div class="text-muted" style="font-size:0.75rem;">Status: ${escapeHtml(s.status)} · Active: <span class="mono">${formatDurationByPreference(activeMs, 'HH:MM:SS')}</span></div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" class="btn btn-secondary btn-sm" data-rec-complete="${escapeHtml(s.id)}">Complete Session</button>
            <button type="button" class="btn btn-danger btn-sm" data-rec-cancel="${escapeHtml(s.id)}">Cancel Session</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  openModal({
    title: 'Timer Session Recovery',
    subtitle: 'Finalize or cancel extra sessions so at most one Running or Paused session remains.',
    size: 'md',
    content: rowsHtml,
    footerHtml: `<button type="button" class="btn btn-secondary" data-rec-close>Close</button>`,
    onMount: (dialog) => {
      dialog.querySelector('[data-rec-close]')?.addEventListener('click', closeModal);
      dialog.querySelectorAll('[data-rec-complete]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await completeActiveTimer(btn.dataset.recComplete, { completeStepFlag: false });
          closeModal();
          showToast({ message: 'Session finalized.', type: 'success' });
          await onResolved?.();
        });
      });
      dialog.querySelectorAll('[data-rec-cancel]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await cancelActiveTimer(btn.dataset.recCancel, 'Recovered duplicate active session');
          closeModal();
          showToast({ message: 'Session cancelled safely.', type: 'info' });
          await onResolved?.();
        });
      });
    }
  });
}

/**
 * Open modal displaying ALL recorded time sessions for a workflow step,
 * with segments, audit history, and Manual Time Adjustment control.
 */
export async function openStepTimeHistoryModal(step, { onChanged = null } = {}) {
  const sessions = await getSessionsForStep(step.id);
  const general = state.getSetting('general', { dateFormat: 'DD MMM YYYY', timeFormat: '12h' });
  const dateFmt = general.dateFormat || 'DD MMM YYYY';
  const timeFmt = general.timeFormat || '12h';

  const bodyHtml = sessions.length === 0
    ? `
      <div class="empty-state empty-state--compact">
        <div class="empty-state-icon">${icon('clock', { size: 20 })}</div>
        <div class="empty-state-title">${step.status === 'Completed' ? 'Completed Manually — No Timer Recorded' : 'No timer sessions recorded'}</div>
        <div class="empty-state-text">No automatic timer session has been recorded for this step.</div>
      </div>
    `
    : sessions.map((s) => {
      const { activeMs, pausedMs } = computeSessionDurationsMs(s, Date.now());
      const segs = getSessionSegments(s);
      const segsText = segs.map((seg) => `${formatTime(seg.start, timeFmt)}–${seg.end ? formatTime(seg.end, timeFmt) : 'now'}`).join(', ');
      const adjHtml = s.isManuallyAdjusted
        ? `
          <div class="session-audit-box">
            <strong>Manually Adjusted:</strong> ${escapeHtml(s.adjustmentReason || 'No reason')}
            ${s.originalSnapshot ? `<div class="mt-1">Original recorded active time: <strong>${Math.round((s.originalSnapshot.activeDurationSeconds || 0) / 60)}m</strong> · Original paused: <strong>${Math.round((s.originalSnapshot.pausedDurationSeconds || 0) / 60)}m</strong></div>` : ''}
            ${(s.adjustmentHistory || []).map((h) => `
              <div style="margin-top:3px;">• ${escapeHtml(formatDate(h.adjustedAt, dateFmt))} ${escapeHtml(formatTime(h.adjustedAt, timeFmt))}: ${Math.round((h.before?.activeDurationSeconds || 0) / 60)}m → <strong>${Math.round((h.after?.activeDurationSeconds || 0) / 60)}m</strong> (${escapeHtml(h.reason)})</div>
            `).join('')}
          </div>
        `
        : '';

      return `
        <div class="session-card">
          <div class="flex items-center justify-between gap-2" style="flex-wrap:wrap;">
            <div class="flex items-center gap-2">
              <span class="badge ${s.status === 'Completed' ? 'badge-success' : s.status === 'Running' ? 'badge-primary' : s.status === 'Paused' ? 'badge-warning' : 'badge-neutral'}">${escapeHtml(s.status)}</span>
              ${s.isManuallyAdjusted ? '<span class="badge badge-warning">Manually Adjusted</span>' : ''}
              ${s.endedReason === 'suspended_for_switch' ? '<span class="badge badge-info">Suspended Segment</span>' : ''}
            </div>
            <div class="flex items-center gap-2">
              <strong class="mono">${formatDurationByPreference(activeMs, 'HH:MM:SS')}</strong>
              ${s.status === 'Completed' ? `<button type="button" class="btn btn-secondary btn-sm" data-adjust-session="${escapeHtml(s.id)}" style="height:26px;font-size:0.72rem;">${icon('sliders', { size: 12 })} Adjust Time</button>` : ''}
            </div>
          </div>
          <div class="text-muted" style="font-size:0.75rem;">
            Date: <strong>${escapeHtml(formatDate(s.date, dateFmt))}</strong> · Active: <strong>${formatDurationHoursMinutes(activeMs / 1000)}</strong> · Paused: <strong>${formatDurationHoursMinutes(pausedMs / 1000)}</strong>
          </div>
          ${segsText ? `<div class="text-muted" style="font-size:0.73rem;">Segments: <span class="mono">${escapeHtml(segsText)}</span></div>` : ''}
          ${adjHtml}
        </div>
      `;
    }).join('');

  openModal({
    title: `Time Session History — Step ${step.stepNumber}`,
    subtitle: step.title,
    size: 'lg',
    content: bodyHtml,
    footerHtml: `<button type="button" class="btn btn-primary" data-th-close>Close</button>`,
    onMount: (dialog) => {
      dialog.querySelector('[data-th-close]')?.addEventListener('click', closeModal);
      dialog.querySelectorAll('[data-adjust-session]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = sessions.find((s) => s.id === btn.dataset.adjustSession);
          if (target) {
            openAdjustTimeModal(target, {
              onSaved: async () => {
                await onChanged?.();
                await openStepTimeHistoryModal(step, { onChanged });
              }
            });
          }
        });
      });
    }
  });
}

/**
 * Open Manual Time Adjustment dialog preserving original session snapshot & audit trail.
 */
export function openAdjustTimeModal(session, { onSaved = null } = {}) {
  const startDt = session.startedAt ? new Date(session.startedAt) : new Date();
  const endDt = session.completedAt ? new Date(session.completedAt) : new Date();
  const defaultMinutes = Math.max(1, Math.round((session.activeDurationSeconds || 60) / 60));

  openModal({
    title: 'Adjust Recorded Time',
    subtitle: `${session.jobCode} — Step ${session.stepNumber}: ${session.stepTitle}`,
    size: 'md',
    content: `
      <div class="callout callout--primary mb-4">
        <span class="callout-icon">${icon('history', { size: 16 })}</span>
        <div>Original recorded timestamps and durations are preserved permanently in the audit history and marked <strong>Manually Adjusted</strong>.</div>
      </div>
      <div id="adj-err" class="callout callout--warning mb-3 hidden"><span id="adj-err-text"></span></div>
      <div class="form-grid">
        <div class="form-field">
          <label class="form-label" for="adj-date">Working Date</label>
          <input id="adj-date" type="date" class="form-control" value="${escapeHtml(session.date || toLocalDateKey(startDt))}">
        </div>
        <div class="form-field">
          <label class="form-label" for="adj-duration">Total Working Duration (minutes)</label>
          <input id="adj-duration" type="number" min="1" step="1" class="form-control" value="${defaultMinutes}">
        </div>
        <div class="form-field">
          <label class="form-label" for="adj-start">Start Time</label>
          <input id="adj-start" type="time" class="form-control" value="${escapeHtml(toLocalTimeKey(startDt))}">
        </div>
        <div class="form-field">
          <label class="form-label" for="adj-end">End Time</label>
          <input id="adj-end" type="time" class="form-control" value="${escapeHtml(toLocalTimeKey(endDt))}">
        </div>
        <div class="form-field form-field--full">
          <label class="form-label" for="adj-reason">Adjustment Reason <span class="required-mark">*</span></label>
          <select id="adj-reason-preset" class="form-control mb-2">
            <option value="">Select common reason…</option>
            <option value="Forgot to start timer">Forgot to start timer</option>
            <option value="Forgot to stop timer">Forgot to stop timer</option>
            <option value="Incorrect time recorded">Incorrect time recorded</option>
            <option value="Work completed offline">Work completed offline</option>
            <option value="Other">Other</option>
          </select>
          <textarea id="adj-reason" class="form-control" rows="2" placeholder="Describe the reason for this time adjustment…"></textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary" data-adj-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-adj-save>Save Adjustment</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('[data-adj-cancel]')?.addEventListener('click', closeModal);
      const presetSel = dialog.querySelector('#adj-reason-preset');
      const reasonEl = dialog.querySelector('#adj-reason');
      presetSel?.addEventListener('change', () => {
        if (presetSel.value && presetSel.value !== 'Other') {
          reasonEl.value = presetSel.value;
        }
      });

      const saveBtn = dialog.querySelector('[data-adj-save]');
      saveBtn?.addEventListener('click', async () => {
        const errBox = dialog.querySelector('#adj-err');
        const errText = dialog.querySelector('#adj-err-text');
        errBox.classList.add('hidden');
        saveBtn.disabled = true;

        try {
          await adjustTimeSession(session.id, {
            workingDate: dialog.querySelector('#adj-date').value,
            startTime: dialog.querySelector('#adj-start').value,
            endTime: dialog.querySelector('#adj-end').value,
            durationMinutes: Number(dialog.querySelector('#adj-duration').value),
            reason: reasonEl.value.trim()
          });
          showToast({ message: 'Time session adjusted and audit log recorded.', type: 'success' });
          closeModal();
          await onSaved?.();
        } catch (err) {
          errText.textContent = err.message || 'Invalid adjustment.';
          errBox.classList.remove('hidden');
          saveBtn.disabled = false;
        }
      });
    }
  });
}
