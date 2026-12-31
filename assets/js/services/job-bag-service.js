/**
 * PREPRESS DESK — job-bag-service.js
 * Automatic Job Bag Grouping System backed strictly by IndexedDB.
 * Preserves leading zeros, case, and punctuation while trimming accidental outer spaces for matching.
 * Never merges individual jobs or overrides individual job statuses/workflows.
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import { generateId, isJobOverdue } from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';

/**
 * Clean outer whitespace while keeping exact display characters, leading zeros, case, and punctuation.
 */
export function normalizeJobBagDisplay(raw) {
  return String(raw ?? '').trim();
}

/**
 * Case-preserving trimmed key used for exact Job Bag No. grouping matches.
 */
export function normalizeJobBagMatch(raw) {
  return String(raw ?? '').trim();
}

/**
 * Find an existing Job Bag Group by Job Bag No. inside an active IndexedDB transaction,
 * or create a new one atomically and link the given individual job record ID.
 */
export async function findOrCreateGroupInTx(tx, rawJobBagNo, jobRecordId, nowIso, designerId) {
  const cleanBagNo = normalizeJobBagDisplay(rawJobBagNo);
  if (!cleanBagNo) {
    return { groupId: null, jobBagNo: '', created: false, group: null };
  }

  const grpStore = tx.objectStore(STORES.JOB_BAG_GROUPS);
  const existing = await db._promisify(grpStore.index('jobBagNo').get(cleanBagNo));

  if (existing) {
    const jobIds = Array.isArray(existing.jobIds) ? [...existing.jobIds] : [];
    if (jobRecordId && !jobIds.includes(jobRecordId)) {
      jobIds.push(jobRecordId);
    }
    const updatedGroup = {
      ...existing,
      jobIds,
      totalJobs: jobIds.length,
      recordState: existing.recordState === 'deleted' ? 'active' : (existing.recordState || 'active'),
      updatedBy: designerId || DEFAULT_DESIGNER_ID,
      updatedAt: nowIso
    };
    grpStore.put(updatedGroup);
    return { groupId: updatedGroup.id, jobBagNo: cleanBagNo, created: false, group: updatedGroup };
  }

  const newGroup = {
    id: generateId('jbg'),
    jobBagNo: cleanBagNo,
    jobIds: jobRecordId ? [jobRecordId] : [],
    totalJobs: jobRecordId ? 1 : 0,
    remarks: '',
    recordState: 'active',
    designerId: designerId || DEFAULT_DESIGNER_ID,
    createdBy: designerId || DEFAULT_DESIGNER_ID,
    updatedBy: designerId || DEFAULT_DESIGNER_ID,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  grpStore.add(newGroup);
  return { groupId: newGroup.id, jobBagNo: cleanBagNo, created: true, group: newGroup };
}

/**
 * Reconcile group membership when an existing job's Job Bag No. is edited or cleared.
 * Keeps the old group record intact (with updated jobIds/totalJobs) so group remarks/history are never lost.
 */
export async function reconcileGroupMembershipInTx(tx, jobRecordId, oldBagNo, newBagNo, nowIso, designerId) {
  const cleanOld = normalizeJobBagDisplay(oldBagNo);
  const cleanNew = normalizeJobBagDisplay(newBagNo);

  if (cleanOld === cleanNew) {
    if (!cleanNew) return { groupId: null, jobBagNo: '' };
    const existing = await db._promisify(tx.objectStore(STORES.JOB_BAG_GROUPS).index('jobBagNo').get(cleanNew));
    if (existing) return { groupId: existing.id, jobBagNo: cleanNew };
    return findOrCreateGroupInTx(tx, cleanNew, jobRecordId, nowIso, designerId);
  }

  const grpStore = tx.objectStore(STORES.JOB_BAG_GROUPS);
  if (cleanOld) {
    const oldGroup = await db._promisify(grpStore.index('jobBagNo').get(cleanOld));
    if (oldGroup) {
      const nextIds = (oldGroup.jobIds || []).filter((id) => id !== jobRecordId);
      grpStore.put({
        ...oldGroup,
        jobIds: nextIds,
        totalJobs: nextIds.length,
        updatedBy: designerId || DEFAULT_DESIGNER_ID,
        updatedAt: nowIso
      });
    }
  }

  if (!cleanNew) {
    return { groupId: null, jobBagNo: '' };
  }
  return findOrCreateGroupInTx(tx, cleanNew, jobRecordId, nowIso, designerId);
}

/**
 * Compute live statistics for all Job Bag Groups directly from actual associated jobs & reworks.
 */
export async function getAllJobBagGroups({ nowMs = Date.now() } = {}) {
  const [groups, jobs, reworks, activities] = await Promise.all([
    db.getAll(STORES.JOB_BAG_GROUPS),
    db.getAll(STORES.JOBS),
    db.getAll(STORES.REWORK_RECORDS).catch(() => []),
    db.getAll(STORES.ACTIVITY_LOGS).catch(() => [])
  ]);

  const jobsByBag = new Map();
  const jobsById = new Map();
  for (const j of jobs) {
    jobsById.set(j.id, j);
    const key = normalizeJobBagMatch(j.jobBagNo);
    if (!key) continue;
    if (!jobsByBag.has(key)) jobsByBag.set(key, []);
    jobsByBag.get(key).push(j);
  }

  const reworksByBag = new Map();
  for (const rw of reworks) {
    if (rw.recordState === 'deleted') continue;
    const key = normalizeJobBagMatch(rw.jobBagNo);
    if (!key) continue;
    if (!reworksByBag.has(key)) reworksByBag.set(key, []);
    reworksByBag.get(key).push(rw);
  }

  const latestActByJob = new Map();
  for (const a of activities) {
    if (!a.jobId) continue;
    const prev = latestActByJob.get(a.jobId);
    if (!prev || String(a.timestamp) > String(prev)) {
      latestActByJob.set(a.jobId, a.timestamp);
    }
  }

  return groups
    .map((g) => {
      const assocJobs = (jobsByBag.get(normalizeJobBagMatch(g.jobBagNo)) || [])
        .filter((j) => !j.isArchived || true); // Keep visible; separate archived count
      const activeJobs = assocJobs.filter((j) => !j.isArchived);
      const assocReworks = reworksByBag.get(normalizeJobBagMatch(g.jobBagNo)) || [];

      let completedJobs = 0;
      let inProgressJobs = 0;
      let pendingJobs = 0;
      let overdueJobs = 0;
      let latestActivityAt = g.updatedAt || g.createdAt;

      for (const j of activeJobs) {
        if (j.status === 'Completed') completedJobs += 1;
        else if (j.status === 'In Progress' || j.status === 'Awaiting Approval') inProgressJobs += 1;
        else if (j.status === 'Assigned' || j.status === 'On Hold') pendingJobs += 1;
        if (isJobOverdue(j, nowMs)) overdueJobs += 1;
        const jobAct = latestActByJob.get(j.id) || j.updatedAt;
        if (jobAct && String(jobAct) > String(latestActivityAt || '')) latestActivityAt = jobAct;
      }

      const activeReworks = assocReworks.filter((r) => ['Requested', 'In Progress', 'On Hold'].includes(r.status)).length;
      const completedReworks = assocReworks.filter((r) => r.status === 'Completed').length;

      return {
        ...g,
        totalJobs: assocJobs.length,
        activeJobsCount: activeJobs.length,
        archivedJobsCount: assocJobs.length - activeJobs.length,
        completedJobs,
        inProgressJobs,
        pendingJobs,
        overdueJobs,
        totalReworks: assocReworks.length,
        activeReworks,
        completedReworks,
        latestActivityAt,
        jobs: assocJobs.sort((a, b) => String(a.jobId).localeCompare(String(b.jobId))),
        reworks: assocReworks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      };
    })
    .sort((a, b) => String(b.latestActivityAt || b.updatedAt || '').localeCompare(String(a.latestActivityAt || a.updatedAt || '')));
}

/**
 * Retrieve a single Job Bag Group detail by Group ID or Job Bag No.
 */
export async function getJobBagGroupDetail(idOrBagNo) {
  const all = await getAllJobBagGroups();
  const clean = normalizeJobBagMatch(idOrBagNo);
  return all.find((g) => g.id === clean || normalizeJobBagMatch(g.jobBagNo) === clean) || null;
}

/**
 * Update optional remarks on a Job Bag Group.
 */
export async function updateGroupRemarks(groupId, remarks) {
  const existing = await db.get(STORES.JOB_BAG_GROUPS, groupId);
  if (!existing) throw new Error('Job Bag Group not found.');
  const updated = {
    ...existing,
    remarks: String(remarks || '').trim(),
    updatedBy: state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID,
    updatedAt: new Date().toISOString()
  };
  await db.put(STORES.JOB_BAG_GROUPS, updated);
  events.emit(APP_EVENTS.JOB_BAGS_CHANGED, { action: 'remarks', group: updated });
  return updated;
}
