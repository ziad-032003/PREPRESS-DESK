/**
 * PREPRESS DESK — workflow-service.js
 * Phase 3 Dynamic Workflow Engine Service:
 * - Workflow Templates CRUD & automatic versioning (never alters existing job snapshots)
 * - Automatic & manual Workflow Instance initialization per job
 * - Step lifecycle actions (Start, Pause, Resume, Complete, Skip w/ override, Block, Reopen, Remarks)
 * - Single active running step detection
 * - Artwork Development conditional Approval Gate (Awaiting Approval / Rejected / Approved)
 * - Linked CTP Setup stage creation preserving parent-child relationship
 * - Real-time mandatory-step progress calculation & Job completion eligibility guard
 */

import { db, STORES, DEFAULT_DESIGNER_ID } from '../core/database.js';
import { generateId } from '../core/utilities.js';
import { events, APP_EVENTS } from '../core/events.js';
import { state } from '../core/state.js';
import { buildActivityRecord } from './activity-service.js';

export const STEP_STATUSES = Object.freeze([
  'Pending',
  'In Progress',
  'Paused',
  'Completed',
  'Skipped',
  'Blocked'
]);

const VALID_TRANSITIONS = Object.freeze({
  Pending: ['In Progress', 'Completed', 'Skipped', 'Blocked'],
  'In Progress': ['Paused', 'Completed', 'Skipped', 'Blocked', 'Pending'],
  Paused: ['In Progress', 'Completed', 'Skipped', 'Blocked'],
  Completed: ['Pending', 'In Progress'], // Reopen preserves previous history
  Skipped: ['Pending', 'In Progress'],   // Reopen preserves previous history
  Blocked: ['Pending', 'In Progress', 'Skipped']
});

function currentDesignerId() {
  return state.get('activeDesigner')?.id || DEFAULT_DESIGNER_ID;
}

/* ==========================================================================
   Progress & Status Calculation
   ========================================================================== */

/**
 * Calculate live workflow progress strictly from actual step records.
 * Mandatory progress = (Completed Mandatory Steps / Total Mandatory Steps) * 100.
 * Skipped mandatory overrides are reported separately and NOT counted as completed.
 * @param {object[]} steps
 * @param {string|null} [approvalState=null]
 */
export function computeWorkflowProgress(steps = [], approvalState = null) {
  let mandatoryTotal = 0;
  let mandatoryCompleted = 0;
  let mandatorySkippedOverride = 0;
  let optionalTotal = 0;
  let optionalCompleted = 0;
  let pending = 0;
  let inProgress = 0;
  let paused = 0;
  let completed = 0;
  let skipped = 0;
  let blocked = 0;

  const sorted = [...steps].sort((a, b) => Number(a.stepNumber || a.order || 0) - Number(b.stepNumber || b.order || 0));

  for (const s of sorted) {
    if (s.isMandatory) {
      mandatoryTotal += 1;
      if (s.status === 'Completed') mandatoryCompleted += 1;
      else if (s.status === 'Skipped' && s.isOverrideSkip) mandatorySkippedOverride += 1;
    } else {
      optionalTotal += 1;
      if (s.status === 'Completed') optionalCompleted += 1;
    }

    switch (s.status) {
      case 'Pending': pending += 1; break;
      case 'In Progress': inProgress += 1; break;
      case 'Paused': paused += 1; break;
      case 'Completed': completed += 1; break;
      case 'Skipped': skipped += 1; break;
      case 'Blocked': blocked += 1; break;
      default: pending += 1;
    }
  }

  const percent = mandatoryTotal > 0
    ? Math.round((mandatoryCompleted / mandatoryTotal) * 100)
    : 0;

  const activeStep = sorted.find((s) => s.status === 'In Progress')
    || sorted.find((s) => s.status === 'Paused')
    || sorted.find((s) => s.status === 'Blocked')
    || sorted.find((s) => s.status === 'Pending')
    || null;

  let workflowStatus = 'Pending';
  if (blocked > 0) {
    workflowStatus = 'Blocked';
  } else if (approvalState === 'Awaiting Approval') {
    workflowStatus = 'Awaiting Approval';
  } else if (inProgress > 0) {
    workflowStatus = 'In Progress';
  } else if (paused > 0) {
    workflowStatus = 'Paused';
  } else if (
    mandatoryTotal > 0
    && mandatoryCompleted === mandatoryTotal
    && approvalState !== 'Awaiting Approval'
    && approvalState !== 'Rejected'
  ) {
    workflowStatus = 'Completed';
  } else if (completed > 0 || skipped > 0) {
    workflowStatus = 'In Progress';
  }

  return {
    totalSteps: sorted.length,
    mandatoryTotal,
    mandatoryCompleted,
    mandatorySkippedOverride,
    optionalTotal,
    optionalCompleted,
    pending,
    inProgress,
    paused,
    completed,
    skipped,
    blocked,
    percent,
    workflowStatus,
    currentStepTitle: activeStep ? `${activeStep.stepNumber || activeStep.order}. ${activeStep.title || activeStep.name}` : (workflowStatus === 'Completed' ? 'All mandatory steps complete' : '—')
  };
}

/**
 * Summarize primary + linked workflows into a compact job.workflowSummary object.
 */
function buildJobWorkflowSummary(instance, progress) {
  return {
    initialized: true,
    workflowId: instance.id,
    workflowName: instance.name,
    status: progress.workflowStatus,
    totalSteps: progress.totalSteps,
    completedSteps: progress.mandatoryCompleted,
    mandatoryTotal: progress.mandatoryTotal,
    progressPercent: progress.percent,
    unconfiguredReason: null
  };
}

/* ==========================================================================
   Template Queries & CRUD (with Automatic Versioning)
   ========================================================================== */

export async function getWorkflowTemplates({ includeDisabled = true } = {}) {
  const templates = await db.getAll(STORES.WORKFLOW_TEMPLATES);
  const filtered = includeDisabled ? templates : templates.filter((t) => t.isActive !== false);
  return filtered.sort((a, b) => {
    const aLen = a.steps?.length || 0;
    const bLen = b.steps?.length || 0;
    if (aLen !== bLen) return bLen - aLen;
    return String(a.name).localeCompare(String(b.name));
  });
}

export async function getWorkflowTemplateById(templateId) {
  return db.get(STORES.WORKFLOW_TEMPLATES, templateId);
}

/**
 * Resolve the matching active workflow template for a job type.
 * Never fabricates steps for empty or unconfigured templates.
 */
export function matchTemplateForJob(templates, { templateId = null, jobTypeId = null, jobType = '' }) {
  const active = templates.filter((t) => t.isActive !== false);
  const cleanType = String(jobType || '').trim().toLowerCase();

  let matched = null;
  if (templateId) matched = active.find((t) => t.id === templateId) || null;
  if (!matched && jobTypeId) matched = active.find((t) => t.jobTypeId === jobTypeId) || null;
  if (!matched && cleanType) {
    matched = active.find((t) => (
      String(t.jobTypeName || '').trim().toLowerCase() === cleanType
      || String(t.name || '').trim().toLowerCase() === cleanType
      || String(t.name || '').trim().toLowerCase() === `${cleanType} workflow`
    )) || null;
  }

  if (!matched) {
    return { template: null, reason: 'Workflow template not configured.' };
  }
  if (!Array.isArray(matched.steps) || matched.steps.length === 0) {
    return { template: matched, reason: 'Workflow steps not configured.' };
  }
  return { template: matched, reason: null };
}

function normalizeTemplateSteps(steps = []) {
  return steps.map((s, idx) => {
    const title = String(s.name || s.title || '').trim();
    if (!title) {
      throw new Error(`Step #${idx + 1} requires a title.`);
    }
    return {
      stepId: s.stepId || generateId('tstp'),
      order: idx + 1,
      name: title,
      description: String(s.description || '').trim(),
      isMandatory: s.isMandatory !== false,
      isConditional: Boolean(s.isConditional || s.supportsApproval || s.supportsLinkedCtp),
      supportsApproval: Boolean(s.supportsApproval),
      supportsLinkedCtp: Boolean(s.supportsLinkedCtp),
      subOptions: Array.isArray(s.subOptions) ? s.subOptions.map((x) => String(x || '').trim()).filter(Boolean) : [],
      qcChecklist: Array.isArray(s.qcChecklist) ? s.qcChecklist.map((x) => String(x || '').trim()).filter(Boolean) : []
    };
  });
}

function stepsDiffer(a = [], b = []) {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i += 1) {
    const s1 = a[i];
    const s2 = b[i];
    if (
      String(s1.name || '') !== String(s2.name || '')
      || String(s1.description || '') !== String(s2.description || '')
      || Boolean(s1.isMandatory) !== Boolean(s2.isMandatory)
      || Boolean(s1.isConditional) !== Boolean(s2.isConditional)
      || Boolean(s1.supportsApproval) !== Boolean(s2.supportsApproval)
      || Boolean(s1.supportsLinkedCtp) !== Boolean(s2.supportsLinkedCtp)
      || Number(s1.order) !== Number(s2.order)
      || JSON.stringify(s1.subOptions || []) !== JSON.stringify(s2.subOptions || [])
      || JSON.stringify(s1.qcChecklist || []) !== JSON.stringify(s2.qcChecklist || [])
    ) {
      return true;
    }
  }
  return false;
}

export async function createTemplate({ name, jobTypeId = null, jobTypeName = '', description = '', steps = [] }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Template name is required.');

  const existingAll = await db.getAll(STORES.WORKFLOW_TEMPLATES);
  const dup = existingAll.some((t) => String(t.name).toLowerCase() === cleanName.toLowerCase());
  if (dup) throw new Error(`A template named "${cleanName}" already exists.`);

  const cleanSteps = normalizeTemplateSteps(steps);
  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();
  const slug = cleanName.toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 18) || 'CUSTOM';

  const record = {
    id: generateId('tpl'),
    code: `TPL-${slug}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    name: cleanName,
    jobTypeId: jobTypeId || null,
    jobTypeName: String(jobTypeName || '').trim(),
    description: String(description || '').trim(),
    isActive: true,
    isSystemDefault: false,
    version: 1,
    steps: cleanSteps,
    designerId,
    createdBy: designerId,
    updatedBy: designerId,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  await db.add(STORES.WORKFLOW_TEMPLATES, record);
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'template-created', template: record });
  return record;
}

export async function updateTemplate(templateId, { name, jobTypeId, jobTypeName, description, steps }) {
  const existing = await db.get(STORES.WORKFLOW_TEMPLATES, templateId);
  if (!existing) throw new Error('Workflow template not found.');

  const cleanName = String(name ?? existing.name).trim();
  if (!cleanName) throw new Error('Template name is required.');

  const existingAll = await db.getAll(STORES.WORKFLOW_TEMPLATES);
  const dup = existingAll.some((t) => t.id !== templateId && String(t.name).toLowerCase() === cleanName.toLowerCase());
  if (dup) throw new Error(`Another template named "${cleanName}" already exists.`);

  const nextSteps = Array.isArray(steps) ? normalizeTemplateSteps(steps) : (existing.steps || []);
  const structuralChange = stepsDiffer(existing.steps || [], nextSteps);
  const nextVersion = Number(existing.version || 1) + (structuralChange ? 1 : 0);

  const updated = {
    ...existing,
    name: cleanName,
    jobTypeId: jobTypeId !== undefined ? (jobTypeId || null) : existing.jobTypeId,
    jobTypeName: jobTypeName !== undefined ? String(jobTypeName || '').trim() : existing.jobTypeName,
    description: description !== undefined ? String(description || '').trim() : existing.description,
    version: nextVersion,
    steps: nextSteps,
    updatedBy: currentDesignerId(),
    updatedAt: new Date().toISOString()
  };

  await db.put(STORES.WORKFLOW_TEMPLATES, updated);
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'template-updated', template: updated, versionIncremented: structuralChange });
  return updated;
}

export async function duplicateTemplate(templateId) {
  const source = await db.get(STORES.WORKFLOW_TEMPLATES, templateId);
  if (!source) throw new Error('Source template not found.');

  const copiedSteps = (source.steps || []).map((s, idx) => ({
    ...s,
    stepId: generateId('tstp'),
    order: idx + 1
  }));

  return createTemplate({
    name: `${source.name} (Copy)`,
    jobTypeId: null,
    jobTypeName: source.jobTypeName || '',
    description: source.description || '',
    steps: copiedSteps
  });
}

export async function toggleTemplateActive(templateId, isActive) {
  const existing = await db.get(STORES.WORKFLOW_TEMPLATES, templateId);
  if (!existing) throw new Error('Workflow template not found.');

  const updated = {
    ...existing,
    isActive: Boolean(isActive),
    updatedBy: currentDesignerId(),
    updatedAt: new Date().toISOString()
  };
  await db.put(STORES.WORKFLOW_TEMPLATES, updated);
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'template-toggle', template: updated });
  return updated;
}

export async function getTemplateUsageCount(templateId) {
  const instances = await db.getAllByIndex(STORES.WORKFLOW_INSTANCES, 'templateId', templateId);
  return instances.length;
}

export async function deleteTemplate(templateId) {
  const existing = await db.get(STORES.WORKFLOW_TEMPLATES, templateId);
  if (!existing) throw new Error('Workflow template not found.');
  if (existing.isSystemDefault) {
    throw new Error('Built-in system templates cannot be deleted; disable them instead.');
  }
  await db.delete(STORES.WORKFLOW_TEMPLATES, templateId);
  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'template-deleted', templateId });
}

/* ==========================================================================
   Workflow Instance Snapshot Builder & Initialization
   ========================================================================== */

/**
 * Build an independent workflowInstance + copied workflowSteps array from a template.
 * Pure builder so createJob() can execute it inside the same atomic IndexedDB transaction.
 */
export function buildWorkflowSnapshot(job, template, {
  isPrimary = true,
  parentWorkflowId = null,
  customName = null,
  nowIso = new Date().toISOString(),
  designerId = currentDesignerId()
} = {}) {
  const workflowId = generateId('wfi');
  const templateSteps = [...(template.steps || [])].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));

  const stepRecords = templateSteps.map((tplStep, idx) => {
    const title = String(tplStep.name || tplStep.title || '').trim();
    const stepNumber = idx + 1;
    return {
      id: generateId('wst'),
      workflowId,
      jobId: job.id,
      jobCode: job.jobId,
      templateId: template.id,
      templateStepId: tplStep.stepId || null,
      stepNumber,
      order: stepNumber,
      title,
      name: title,
      description: String(tplStep.description || '').trim(),
      status: 'Pending',
      isMandatory: tplStep.isMandatory !== false,
      isConditional: Boolean(tplStep.isConditional || tplStep.supportsApproval || tplStep.supportsLinkedCtp),
      supportsApproval: Boolean(tplStep.supportsApproval),
      supportsLinkedCtp: Boolean(tplStep.supportsLinkedCtp),
      subOptions: Array.isArray(tplStep.subOptions) ? [...tplStep.subOptions] : [],
      qcChecklist: Array.isArray(tplStep.qcChecklist) ? [...tplStep.qcChecklist] : [],
      startedAt: null,
      pausedAt: null,
      resumedAt: null,
      completedAt: null,
      blockedReason: '',
      skipReason: '',
      isOverrideSkip: false,
      remarks: '',
      history: [],
      designerId,
      createdAt: nowIso,
      updatedAt: nowIso
    };
  });

  const progress = computeWorkflowProgress(stepRecords, null);

  const instanceRecord = {
    id: workflowId,
    jobId: job.id,
    jobCode: job.jobId,
    jobTitle: job.title,
    jobType: job.jobType,
    templateId: template.id,
    templateCode: template.code,
    templateVersion: Number(template.version || 1),
    name: customName || template.name,
    stageType: isPrimary ? 'primary' : 'linked',
    isPrimary: Boolean(isPrimary),
    parentWorkflowId: parentWorkflowId || null,
    childWorkflowIds: [],
    status: progress.workflowStatus,
    approvalState: null,
    approvalHistory: [],
    progress,
    currentStepTitle: progress.currentStepTitle,
    designerId,
    createdBy: designerId,
    updatedBy: designerId,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null
  };

  return { instanceRecord, stepRecords, summary: buildJobWorkflowSummary(instanceRecord, progress) };
}

/**
 * Initialize a primary workflow for an existing job (e.g., pre-Phase-3 jobs or newly configured templates).
 * Blocks duplicate primary initialization.
 */
export async function initializeWorkflowForJob(jobId, templateId) {
  const [job, template, existingInstances] = await Promise.all([
    db.get(STORES.JOBS, jobId),
    db.get(STORES.WORKFLOW_TEMPLATES, templateId),
    db.getAllByIndex(STORES.WORKFLOW_INSTANCES, 'jobId', jobId)
  ]);

  if (!job) throw new Error('Job record not found.');
  if (!template) throw new Error('Selected workflow template was not found.');
  if (!Array.isArray(template.steps) || template.steps.length === 0) {
    throw new Error('Workflow steps not configured for this template. Add steps in the Template Editor first.');
  }

  const alreadyPrimary = existingInstances.some((w) => w.isPrimary !== false && !w.parentWorkflowId);
  if (alreadyPrimary) {
    throw new Error('This job already has an initialized primary workflow.');
  }

  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();
  const snapshot = buildWorkflowSnapshot(job, template, { isPrimary: true, nowIso, designerId });

  await db.runTransaction(
    [STORES.WORKFLOW_INSTANCES, STORES.WORKFLOW_STEPS, STORES.JOBS, STORES.ACTIVITY_LOGS],
    'readwrite',
    async (tx) => {
      tx.objectStore(STORES.WORKFLOW_INSTANCES).add(snapshot.instanceRecord);
      const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
      for (const s of snapshot.stepRecords) stepStore.add(s);

      tx.objectStore(STORES.JOBS).put({
        ...job,
        templateId: template.id,
        workflowSummary: snapshot.summary,
        updatedBy: designerId,
        updatedAt: nowIso
      });

      tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
        jobId: job.id,
        jobCode: job.jobId,
        jobTitle: job.title,
        eventType: 'Workflow Initialized',
        description: `Initialized "${template.name}" (v${template.version || 1}, ${snapshot.stepRecords.length} steps).`,
        designerId,
        metadata: { workflowId: snapshot.instanceRecord.id, templateId: template.id, templateVersion: template.version || 1 }
      }));
    }
  );

  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'initialized', jobId: job.id, workflowId: snapshot.instanceRecord.id });
  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'workflow-init', jobId: job.id });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: job.id });
  return snapshot.instanceRecord;
}

/**
 * Create an independent linked CTP Setup workflow stage after Artwork Development approval.
 */
export async function createLinkedCtpWorkflow(parentWorkflowId) {
  const [parentWf, templates] = await Promise.all([
    db.get(STORES.WORKFLOW_INSTANCES, parentWorkflowId),
    db.getAll(STORES.WORKFLOW_TEMPLATES)
  ]);

  if (!parentWf) throw new Error('Parent workflow instance not found.');
  if (parentWf.approvalState !== 'Approved') {
    throw new Error('Artwork approval must be marked "Approved" before creating a linked CTP Setup workflow.');
  }

  const job = await db.get(STORES.JOBS, parentWf.jobId);
  if (!job) throw new Error('Associated job record not found.');

  // Pick latest active CTP Setup template
  const ctpTemplate = templates.find((t) => t.id === 'tpl-ctp-setup' && t.isActive !== false)
    || templates.find((t) => String(t.jobTypeName || '').toLowerCase() === 'ctp setup' && t.isActive !== false);

  if (!ctpTemplate || !Array.isArray(ctpTemplate.steps) || ctpTemplate.steps.length === 0) {
    throw new Error('Active CTP Setup workflow template with steps was not found.');
  }

  // Prevent accidentally clicking twice for the same parent unless deliberately named
  if ((parentWf.childWorkflowIds || []).length > 0) {
    const existingChildren = await db.getAllByIndex(STORES.WORKFLOW_INSTANCES, 'parentWorkflowId', parentWf.id);
    if (existingChildren.some((c) => c.templateId === ctpTemplate.id)) {
      throw new Error('A linked CTP Setup workflow stage already exists for this approval.');
    }
  }

  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();
  const snapshot = buildWorkflowSnapshot(job, ctpTemplate, {
    isPrimary: false,
    parentWorkflowId: parentWf.id,
    customName: `CTP Setup Stage (Linked from ${parentWf.name})`,
    nowIso,
    designerId
  });

  const updatedParent = {
    ...parentWf,
    childWorkflowIds: [...(parentWf.childWorkflowIds || []), snapshot.instanceRecord.id],
    updatedBy: designerId,
    updatedAt: nowIso
  };

  await db.runTransaction(
    [STORES.WORKFLOW_INSTANCES, STORES.WORKFLOW_STEPS, STORES.ACTIVITY_LOGS],
    'readwrite',
    async (tx) => {
      const wfStore = tx.objectStore(STORES.WORKFLOW_INSTANCES);
      wfStore.add(snapshot.instanceRecord);
      wfStore.put(updatedParent);

      const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
      for (const s of snapshot.stepRecords) stepStore.add(s);

      tx.objectStore(STORES.ACTIVITY_LOGS).add(buildActivityRecord({
        jobId: job.id,
        jobCode: job.jobId,
        jobTitle: job.title,
        workflowInstanceId: snapshot.instanceRecord.id,
        eventType: 'CTP Stage Created',
        description: `Created linked "${snapshot.instanceRecord.name}" (v${ctpTemplate.version || 1}, ${snapshot.stepRecords.length} steps) after approval.`,
        designerId,
        metadata: {
          parentWorkflowId: parentWf.id,
          linkedWorkflowId: snapshot.instanceRecord.id,
          templateId: ctpTemplate.id
        }
      }));
    }
  );

  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'linked-created', jobId: job.id, workflowId: snapshot.instanceRecord.id });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: job.id });
  return snapshot.instanceRecord;
}

/* ==========================================================================
   Workflow & Step Queries
   ========================================================================== */

export async function getWorkflowInstances() {
  const rows = await db.getAll(STORES.WORKFLOW_INSTANCES);
  return rows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

export async function getWorkflowsForJob(jobId) {
  const instances = await db.getAllByIndex(STORES.WORKFLOW_INSTANCES, 'jobId', jobId);
  const sorted = instances.sort((a, b) => {
    if (Boolean(a.isPrimary) !== Boolean(b.isPrimary)) return a.isPrimary ? -1 : 1;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });

  const results = [];
  for (const wf of sorted) {
    const steps = await db.getAllByIndex(STORES.WORKFLOW_STEPS, 'workflowId', wf.id);
    steps.sort((a, b) => Number(a.stepNumber || a.order || 0) - Number(b.stepNumber || b.order || 0));
    results.push({ instance: wf, steps });
  }
  return results;
}

/**
 * Find any currently running ("In Progress") workflow step across the single-user workspace.
 * @param {string} [excludeStepId]
 */
export async function findActiveRunningStep(excludeStepId = null) {
  const running = await db.getAllByIndex(STORES.WORKFLOW_STEPS, 'status', 'In Progress');
  const other = running.find((s) => s.id !== excludeStepId);
  if (!other) return null;
  const wf = await db.get(STORES.WORKFLOW_INSTANCES, other.workflowId);
  return { step: other, workflow: wf };
}

/**
 * Validate whether a job is eligible for final Completed status per Section 14.
 */
export async function checkJobCompletionEligibility(jobId) {
  const workflows = await getWorkflowsForJob(jobId);
  if (workflows.length === 0) {
    return { canComplete: true, blockers: [] };
  }

  const blockers = [];
  for (const { instance, steps } of workflows) {
    const incompleteMandatory = steps.filter(
      (s) => s.isMandatory && s.status !== 'Completed' && !(s.status === 'Skipped' && s.isOverrideSkip)
    );
    if (incompleteMandatory.length > 0) {
      blockers.push(`${instance.name}: ${incompleteMandatory.length} mandatory step(s) incomplete (${incompleteMandatory.slice(0, 3).map((s) => s.title).join(', ')}${incompleteMandatory.length > 3 ? '…' : ''}).`);
    }
    if (instance.approvalState === 'Awaiting Approval') {
      blockers.push(`${instance.name}: Approval is still Awaiting Approval.`);
    } else if (instance.approvalState === 'Rejected') {
      blockers.push(`${instance.name}: Approval decision is Rejected — correction & resubmission pending.`);
    }
  }

  return { canComplete: blockers.length === 0, blockers };
}

/* ==========================================================================
   Step Lifecycle Transitions & Approval Gate
   ========================================================================== */

async function persistStepAndRecalc({
  step,
  instance,
  nextStepPatch,
  eventType,
  description,
  extraJobPatch = null,
  pauseOtherStep = null,
  nextApprovalState = undefined,
  approvalEntry = null
}) {
  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();

  const updatedStep = {
    ...step,
    ...nextStepPatch,
    updatedAt: nowIso
  };

  const allSteps = await db.getAllByIndex(STORES.WORKFLOW_STEPS, 'workflowId', instance.id);
  const updatedList = allSteps.map((s) => (s.id === step.id ? updatedStep : s));
  const resolvedApprovalState = nextApprovalState !== undefined ? nextApprovalState : instance.approvalState;
  const progress = computeWorkflowProgress(updatedList, resolvedApprovalState);

  const updatedInstance = {
    ...instance,
    status: progress.workflowStatus,
    approvalState: resolvedApprovalState,
    approvalHistory: approvalEntry
      ? [...(instance.approvalHistory || []), approvalEntry]
      : (instance.approvalHistory || []),
    progress,
    currentStepTitle: progress.currentStepTitle,
    completedAt: progress.workflowStatus === 'Completed' ? (instance.completedAt || nowIso) : null,
    updatedBy: designerId,
    updatedAt: nowIso
  };

  const job = await db.get(STORES.JOBS, instance.jobId);
  const stores = [STORES.WORKFLOW_STEPS, STORES.WORKFLOW_INSTANCES, STORES.ACTIVITY_LOGS];
  if (job) stores.push(STORES.JOBS);

  await db.runTransaction(stores, 'readwrite', async (tx) => {
    const stepStore = tx.objectStore(STORES.WORKFLOW_STEPS);
    const wfStore = tx.objectStore(STORES.WORKFLOW_INSTANCES);
    const actStore = tx.objectStore(STORES.ACTIVITY_LOGS);

    // Optional pause of previously active step on another workflow
    if (pauseOtherStep) {
      const otherStep = {
        ...pauseOtherStep.step,
        status: 'Paused',
        pausedAt: nowIso,
        updatedAt: nowIso
      };
      stepStore.put(otherStep);
      actStore.add(buildActivityRecord({
        jobId: otherStep.jobId,
        jobCode: otherStep.jobCode,
        jobTitle: pauseOtherStep.workflow?.jobTitle || '',
        eventType: 'Workflow Step Paused',
        description: `Auto-paused step ${otherStep.stepNumber} "${otherStep.title}" to start "${updatedStep.title}".`,
        workflowStepId: otherStep.id,
        designerId
      }));

      // Recalc other workflow if it's a different workflow instance
      if (pauseOtherStep.workflow && pauseOtherStep.workflow.id !== instance.id) {
        const otherWfSteps = await db._promisify(stepStore.index('workflowId').getAll(pauseOtherStep.workflow.id));
        const patchedOtherSteps = otherWfSteps.map((s) => (s.id === otherStep.id ? otherStep : s));
        const otherProg = computeWorkflowProgress(patchedOtherSteps, pauseOtherStep.workflow.approvalState);
        wfStore.put({
          ...pauseOtherStep.workflow,
          status: otherProg.workflowStatus,
          progress: otherProg,
          currentStepTitle: otherProg.currentStepTitle,
          updatedBy: designerId,
          updatedAt: nowIso
        });
      }
    }

    stepStore.put(updatedStep);
    wfStore.put(updatedInstance);

    if (job) {
      const summary = instance.isPrimary
        ? buildJobWorkflowSummary(updatedInstance, progress)
        : job.workflowSummary;
      const nextJob = {
        ...job,
        workflowSummary: summary,
        updatedBy: designerId,
        updatedAt: nowIso
      };
      if (extraJobPatch) Object.assign(nextJob, extraJobPatch);
      tx.objectStore(STORES.JOBS).put(nextJob);
    }

    actStore.add(buildActivityRecord({
      jobId: instance.jobId,
      jobCode: instance.jobCode,
      jobTitle: job?.title || instance.jobTitle || '',
      workflowInstanceId: instance.id,
      eventType,
      description,
      workflowStepId: step.id,
      designerId,
      metadata: { workflowId: instance.id, stepNumber: step.stepNumber, status: updatedStep.status }
    }));

    if (progress.workflowStatus === 'Completed' && instance.status !== 'Completed') {
      actStore.add(buildActivityRecord({
        jobId: instance.jobId,
        jobCode: instance.jobCode,
        jobTitle: job?.title || instance.jobTitle || '',
        workflowInstanceId: instance.id,
        eventType: 'Workflow Completed',
        description: `All mandatory steps completed in "${instance.name}".`,
        designerId
      }));
    }
  });

  events.emit(APP_EVENTS.WORKFLOW_CHANGED, { action: 'step-updated', workflowId: instance.id, jobId: instance.jobId });
  events.emit(APP_EVENTS.JOBS_CHANGED, { action: 'workflow-step', jobId: instance.jobId });
  events.emit(APP_EVENTS.ACTIVITY_LOGGED, { jobId: instance.jobId });
  return { step: updatedStep, instance: updatedInstance };
}

function assertValidTransition(currentStatus, nextStatus) {
  const allowed = VALID_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(nextStatus)) {
    throw new Error(`Cannot transition step from "${currentStatus}" to "${nextStatus}".`);
  }
}

export async function startOrResumeStep(stepId, { pauseOtherStep = null } = {}) {
  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  assertValidTransition(step.status, 'In Progress');

  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);
  const job = await db.get(STORES.JOBS, instance.jobId);
  const nowIso = new Date().toISOString();
  const isResume = step.status === 'Paused';

  const extraJobPatch = job && job.status === 'Assigned'
    ? {
      status: 'In Progress',
      statusHistory: [
        ...(job.statusHistory || []),
        {
          fromStatus: job.status,
          toStatus: 'In Progress',
          changedAt: nowIso,
          changedBy: currentDesignerId(),
          note: `Started workflow step ${step.stepNumber}: ${step.title}`
        }
      ]
    }
    : null;

  return persistStepAndRecalc({
    step,
    instance,
    pauseOtherStep,
    extraJobPatch,
    nextStepPatch: {
      status: 'In Progress',
      startedAt: step.startedAt || nowIso,
      resumedAt: isResume ? nowIso : step.resumedAt,
      blockedReason: ''
    },
    eventType: isResume ? 'Workflow Step Resumed' : 'Workflow Step Started',
    description: `${isResume ? 'Resumed' : 'Started'} step ${step.stepNumber} "${step.title}" in ${instance.name}.`
  });
}

export async function pauseStep(stepId) {
  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  assertValidTransition(step.status, 'Paused');
  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);

  return persistStepAndRecalc({
    step,
    instance,
    nextStepPatch: { status: 'Paused', pausedAt: new Date().toISOString() },
    eventType: 'Workflow Step Paused',
    description: `Paused step ${step.stepNumber} "${step.title}" in ${instance.name}.`
  });
}

export async function completeStep(stepId, remarks = undefined) {
  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  assertValidTransition(step.status, 'Completed');
  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);
  const nowIso = new Date().toISOString();

  return persistStepAndRecalc({
    step,
    instance,
    nextStepPatch: {
      status: 'Completed',
      startedAt: step.startedAt || nowIso,
      completedAt: nowIso,
      blockedReason: '',
      remarks: remarks !== undefined ? String(remarks).trim() : step.remarks
    },
    eventType: 'Workflow Step Completed',
    description: `Completed step ${step.stepNumber} "${step.title}" in ${instance.name}.`
  });
}

export async function skipStep(stepId, { reason = '', overrideAuthorized = false } = {}) {
  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  assertValidTransition(step.status, 'Skipped');

  const cleanReason = String(reason || '').trim();
  if (step.isMandatory) {
    if (!overrideAuthorized) {
      throw new Error('Mandatory steps require an explicit override authorization to skip.');
    }
    if (!cleanReason) {
      throw new Error('A reason is required when skipping a mandatory step with override.');
    }
  }

  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);
  return persistStepAndRecalc({
    step,
    instance,
    nextStepPatch: {
      status: 'Skipped',
      isOverrideSkip: Boolean(step.isMandatory && overrideAuthorized),
      skipReason: cleanReason,
      completedAt: null
    },
    eventType: step.isMandatory ? 'Mandatory Step Skipped (Override)' : 'Workflow Step Skipped',
    description: `Skipped ${step.isMandatory ? 'mandatory ' : 'optional '}step ${step.stepNumber} "${step.title}"${cleanReason ? ` — Reason: ${cleanReason}` : ''}.`
  });
}

export async function blockStep(stepId, reason) {
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('Enter a reason explaining why this step is blocked.');

  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  assertValidTransition(step.status, 'Blocked');
  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);

  return persistStepAndRecalc({
    step,
    instance,
    nextStepPatch: { status: 'Blocked', blockedReason: cleanReason },
    eventType: 'Workflow Step Blocked',
    description: `Blocked step ${step.stepNumber} "${step.title}" — Reason: ${cleanReason}.`
  });
}

export async function reopenStep(stepId, targetStatus = 'Pending', reason = '') {
  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  assertValidTransition(step.status, targetStatus);

  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);
  const nowIso = new Date().toISOString();

  const historyEntry = {
    action: 'reopened',
    previousStatus: step.status,
    previousStartedAt: step.startedAt,
    previousCompletedAt: step.completedAt,
    previousSkipReason: step.skipReason,
    remarks: String(reason || '').trim(),
    timestamp: nowIso,
    designerId: currentDesignerId()
  };

  return persistStepAndRecalc({
    step,
    instance,
    nextStepPatch: {
      status: targetStatus,
      startedAt: targetStatus === 'In Progress' ? nowIso : null,
      completedAt: null,
      isOverrideSkip: false,
      skipReason: '',
      blockedReason: '',
      history: [...(step.history || []), historyEntry]
    },
    eventType: 'Workflow Step Reopened',
    description: `Reopened step ${step.stepNumber} "${step.title}" (was ${step.status})${reason ? ` — ${reason}` : ''}. Previous timestamps preserved.`
  });
}

export async function updateStepRemarks(stepId, remarks) {
  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);

  return persistStepAndRecalc({
    step,
    instance,
    nextStepPatch: { remarks: String(remarks || '').trim() },
    eventType: 'Workflow Remarks Added',
    description: `Updated remarks on step ${step.stepNumber} "${step.title}".`
  });
}

/**
 * Record Artwork Development (or any approval gate) conditional decision:
 * 'Awaiting Approval' | 'Approved' | 'Rejected'
 */
export async function recordApprovalDecision(stepId, decision, remarks = '') {
  if (!['Awaiting Approval', 'Approved', 'Rejected'].includes(decision)) {
    throw new Error('Invalid approval decision.');
  }
  const cleanRemarks = String(remarks || '').trim();
  if (decision === 'Rejected' && !cleanRemarks) {
    throw new Error('Provide correction remarks when marking an approval as Rejected.');
  }

  const step = await db.get(STORES.WORKFLOW_STEPS, stepId);
  if (!step) throw new Error('Workflow step not found.');
  const instance = await db.get(STORES.WORKFLOW_INSTANCES, step.workflowId);
  const job = await db.get(STORES.JOBS, instance.jobId);
  const nowIso = new Date().toISOString();
  const designerId = currentDesignerId();

  const approvalEntry = {
    decision,
    decidedAt: nowIso,
    decidedBy: designerId,
    remarks: cleanRemarks,
    stepId: step.id
  };

  let nextStepStatus = step.status;
  let completedAt = step.completedAt;
  let extraJobPatch = null;

  if (decision === 'Awaiting Approval') {
    nextStepStatus = 'In Progress';
    completedAt = null;
    if (job && job.status !== 'Awaiting Approval') {
      extraJobPatch = {
        status: 'Awaiting Approval',
        statusHistory: [
          ...(job.statusHistory || []),
          {
            fromStatus: job.status,
            toStatus: 'Awaiting Approval',
            changedAt: nowIso,
            changedBy: designerId,
            note: cleanRemarks || `Approval pending at step ${step.stepNumber}`
          }
        ]
      };
    }
  } else if (decision === 'Approved') {
    nextStepStatus = 'Completed';
    completedAt = nowIso;
    if (job && job.status === 'Awaiting Approval') {
      extraJobPatch = {
        status: 'In Progress',
        statusHistory: [
          ...(job.statusHistory || []),
          {
            fromStatus: job.status,
            toStatus: 'In Progress',
            changedAt: nowIso,
            changedBy: designerId,
            note: cleanRemarks || 'Artwork approved — ready for final stage / linked CTP setup'
          }
        ]
      };
    }
  } else if (decision === 'Rejected') {
    nextStepStatus = 'Blocked';
    if (job && job.status !== 'In Progress') {
      extraJobPatch = {
        status: 'In Progress',
        statusHistory: [
          ...(job.statusHistory || []),
          {
            fromStatus: job.status,
            toStatus: 'In Progress',
            changedAt: nowIso,
            changedBy: designerId,
            note: `Approval rejected: ${cleanRemarks}`
          }
        ]
      };
    }
  }

  const eventType = decision === 'Approved'
    ? 'Approval Approved'
    : decision === 'Rejected'
      ? 'Approval Rejected'
      : 'Approval Requested';

  return persistStepAndRecalc({
    step,
    instance,
    extraJobPatch,
    nextApprovalState: decision,
    approvalEntry,
    nextStepPatch: {
      status: nextStepStatus,
      startedAt: step.startedAt || nowIso,
      completedAt,
      blockedReason: decision === 'Rejected' ? `Rejected: ${cleanRemarks}` : '',
      remarks: cleanRemarks || step.remarks,
      history: [...(step.history || []), { action: `approval-${decision.toLowerCase()}`, remarks: cleanRemarks, timestamp: nowIso, designerId }]
    },
    eventType,
    description: `Approval decision "${decision}" recorded at step ${step.stepNumber} "${step.title}"${cleanRemarks ? ` — ${cleanRemarks}` : ''}.`
  });
}
