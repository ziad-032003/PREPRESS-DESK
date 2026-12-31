/**
 * PREPRESS DESK — database.js
 * IndexedDB primary storage engine (no localStorage fallback).
 * Schema v1 defines all 8 required object stores, indexes, and non-destructive defaults.
 */

export const DB_NAME = 'PrepressDeskDB';
export const DB_VERSION = 8;
export const APP_VERSION = '1.0.0';
export const BACKUP_VERSION = '4.0';

export const STORES = Object.freeze({
  JOBS: 'jobs',
  JOB_BAG_GROUPS: 'jobBagGroups',
  WORKFLOW_TEMPLATES: 'workflowTemplates',
  WORKFLOW_INSTANCES: 'workflowInstances',
  WORKFLOW_STEPS: 'workflowSteps',
  REWORK_RECORDS: 'reworkRecords',
  REWORK_HISTORY: 'reworkHistory',
  ACTIVITY_LOGS: 'activityLogs',
  TIME_SESSIONS: 'timeSessions',
  ATTACHMENTS: 'attachments',
  JOB_IMAGES: 'jobImages',
  NOTIFICATIONS: 'notifications',
  REMINDER_LOGS: 'reminderLogs',
  DEADLINE_HISTORY: 'deadlineHistory',
  SETTINGS: 'settings',
  DESIGNERS: 'designers',
  BACKUP_HISTORY: 'backupHistory',
  EXCEL_SYNC_QUEUE: 'excelSyncQueue',
  DELETED_RECORDS_AUDIT: 'deletedRecordsAudit'
});

export const DEFAULT_DESIGNER_ID = 'designer-local-default';

/**
 * Exact 4-Main-Step CTP Setup workflow (Template v2) with informational sub-options
 * and Final QC Verification Checklist strictly inside Step 04.
 * Informational items NEVER have individual statuses, timers, or progress weight.
 */
export const CTP_SETUP_FOUR_STEPS = [
  {
    stepId: 'ctp-v2-step-01',
    order: 1,
    name: 'Artwork Optimization',
    description: 'Optimize artwork files, colours, overprint, bleed, dieline, resolution, fonts, trapping & barcode legibility.',
    isMandatory: true,
    isConditional: false,
    supportsApproval: false,
    supportsLinkedCtp: false,
    subOptions: [
      'Special Effects Handling',
      'Color Correction',
      'Black Colour Handling and Overprint',
      'Bleed',
      'Dieline Optimization',
      'Image Resolution & Quality Check',
      'Font and Linked Image Verification',
      'Spot Colour and Separation Check',
      'Trapping Verification',
      'Barcode and Small Text Legibility Check'
    ],
    qcChecklist: []
  },
  {
    stepId: 'ctp-v2-step-02',
    order: 2,
    name: 'Matching with Original Artwork',
    description: 'Compare production file carefully against the original approved artwork across dimensions, text, logos, colour & dieline.',
    isMandatory: true,
    isConditional: false,
    supportsApproval: false,
    supportsLinkedCtp: false,
    subOptions: [
      'Visual Comparison with Original Approved Artwork',
      'Artwork Dimension Verification',
      'Text and Spelling Verification',
      'Logo and Graphic Element Verification',
      'Colour and Spot Colour Matching',
      'Dieline and Cutting Shape Matching',
      'Bleed and Safe Area Verification',
      'Artwork Orientation and Scale Verification',
      'Missing or Extra Elements Check',
      'Regulatory Information and Barcode Verification'
    ],
    qcChecklist: []
  },
  {
    stepId: 'ctp-v2-step-03',
    order: 3,
    name: 'Setup',
    description: 'Prepare ups imposition, printing marks, direction info, dieline export, plate layout & save to work folder.',
    isMandatory: true,
    isConditional: false,
    supportsApproval: false,
    supportsLinkedCtp: false,
    subOptions: [
      'Ups Setup',
      'Printing Marks Add',
      'Printing Direction Information Add',
      'Dieline Export',
      'Save to Work Folder',
      'Gripper and Printing Direction Verification',
      'Plate Layout and Output Size Verification'
    ],
    qcChecklist: []
  },
  {
    stepId: 'ctp-v2-step-04',
    order: 4,
    name: 'Output',
    description: 'Create outlines, save final output, perform Final QC Verification Checklist & send output file via email.',
    isMandatory: true,
    isConditional: false,
    supportsApproval: false,
    supportsLinkedCtp: false,
    subOptions: [
      'Create Outline',
      'Save to Output Folder',
      'Output File Send via Email'
    ],
    qcChecklist: [
      'Final Font and Object Verification',
      'Overprint and Separation Preview',
      'Final PDF Preflight',
      'Output Dimensions and Page Size Verification',
      'Reopen and Verify Exported Output File',
      'Verify Final Page Count and Artwork Placement',
      'Verify CMYK and Spot Colour Separations',
      'Check Unexpected Extra or Missing Colour Plates',
      'Verify Dieline, Cutting and Creasing Information',
      'Verify Bleed and Safe Area',
      'Check Printing Marks and Gripper Position',
      'Confirm Output PDF Integrity and Compatibility',
      'Confirm Final File Name and Correct Job Reference',
      'Confirm Correct Output Folder and File Version',
      'Verify Final Output Against Approved Artwork'
    ]
  }
];

/**
 * Simplified 3-Main-Step Artwork Development workflow (Template v2) with informational sub-options.
 * Preserves Step 2 Approval Gate and Step 3 Linked CTP Setup trigger.
 */
export const ARTWORK_DEVELOPMENT_STEPS = [
  {
    stepId: 'art-v2-step-01',
    order: 1,
    name: 'Artwork Development & Preparation',
    description: 'Receive, scan, develop artwork in Illustrator/Photoshop, match with reference, apply corrections, verify details, and save final artwork.',
    isMandatory: true,
    isConditional: false,
    supportsApproval: false,
    supportsLinkedCtp: false,
    subOptions: [
      'Receive and Inspect Reference Artwork',
      'Scan Original Artwork',
      'Develop Artwork Using Adobe Illustrator / Photoshop',
      'Match with Reference Artwork',
      'Apply Colour and Design Corrections',
      'Check Text, Logos, Dimensions and Other Details',
      'Save Final Artwork'
    ]
  },
  {
    stepId: 'art-v2-step-02',
    order: 2,
    name: 'Confirmation & Approval',
    description: 'Send artwork for confirmation and record approval decision (Awaiting Approval, Approved, or Rejected).',
    isMandatory: true,
    isConditional: true,
    supportsApproval: true,
    supportsLinkedCtp: false,
    subOptions: [
      'Send for Confirmation',
      'Wait for Approval'
    ]
  },
  {
    stepId: 'art-v2-step-03',
    order: 3,
    name: 'Prepare CTP Setup After Approval',
    description: 'Allows initiating a linked CTP Setup workflow referencing this artwork job after approval.',
    isMandatory: true,
    isConditional: true,
    supportsApproval: false,
    supportsLinkedCtp: true,
    subOptions: [
      'Create linked CTP Setup stage after approval'
    ]
  }
];

function buildDefaultJobTypes() {
  return [
    { id: 'jt-ctp-setup', name: 'CTP Setup', templateId: 'tpl-ctp-setup', isDefault: true, isActive: true },
    { id: 'jt-artwork-dev', name: 'Artwork Development', templateId: 'tpl-artwork-development', isDefault: true, isActive: true },
    { id: 'jt-care-label', name: 'Care Label', templateId: 'tpl-care-label', isDefault: true, isActive: true },
    { id: 'jt-negative-setup', name: 'Negative Setup', templateId: 'tpl-negative-setup', isDefault: true, isActive: true },
    { id: 'jt-positive-setup', name: 'Positive Setup', templateId: 'tpl-positive-setup', isDefault: true, isActive: true },
    { id: 'jt-artwork-corr', name: 'Artwork Correction', templateId: 'tpl-artwork-correction', isDefault: true, isActive: true },
    { id: 'jt-colour-sep', name: 'Colour Separation', templateId: 'tpl-colour-separation', isDefault: true, isActive: true },
    { id: 'jt-other', name: 'Other', templateId: null, isDefault: true, isActive: true }
  ];
}

function buildDefaultTemplates(nowIso) {
  return [
    {
      id: 'tpl-ctp-setup',
      code: 'TPL-CTP-SETUP',
      name: 'CTP Setup Workflow',
      jobTypeId: 'jt-ctp-setup',
      jobTypeName: 'CTP Setup',
      description: 'Standard 4-Main-Step prepress CTP setup workflow with informational sub-options and Final QC Checklist inside Step 04.',
      isActive: true,
      isSystemDefault: true,
      version: 2,
      steps: CTP_SETUP_FOUR_STEPS,
      designerId: DEFAULT_DESIGNER_ID,
      createdBy: DEFAULT_DESIGNER_ID,
      updatedBy: DEFAULT_DESIGNER_ID,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: 'tpl-artwork-development',
      code: 'TPL-ARTWORK-DEV',
      name: 'Artwork Development Workflow',
      jobTypeId: 'jt-artwork-dev',
      jobTypeName: 'Artwork Development',
      description: 'Simplified 3-step artwork development workflow with informational sub-options, approval gate (Step 2), and linked CTP setup trigger (Step 3).',
      isActive: true,
      isSystemDefault: true,
      version: 2,
      steps: ARTWORK_DEVELOPMENT_STEPS,
      designerId: DEFAULT_DESIGNER_ID,
      createdBy: DEFAULT_DESIGNER_ID,
      updatedBy: DEFAULT_DESIGNER_ID,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: 'tpl-care-label',
      code: 'TPL-CARE-LABEL',
      name: 'Care Label Workflow',
      jobTypeId: 'jt-care-label',
      jobTypeName: 'Care Label',
      description: 'Editable template. Configure custom production steps in Settings / Workflow Builder.',
      isActive: true,
      isSystemDefault: true,
      version: 1,
      steps: [],
      designerId: DEFAULT_DESIGNER_ID,
      createdBy: DEFAULT_DESIGNER_ID,
      updatedBy: DEFAULT_DESIGNER_ID,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: 'tpl-negative-setup',
      code: 'TPL-NEGATIVE-SETUP',
      name: 'Negative Setup Workflow',
      jobTypeId: 'jt-negative-setup',
      jobTypeName: 'Negative Setup',
      description: 'Editable template. Configure custom production steps in Settings / Workflow Builder.',
      isActive: true,
      isSystemDefault: true,
      version: 1,
      steps: [],
      designerId: DEFAULT_DESIGNER_ID,
      createdBy: DEFAULT_DESIGNER_ID,
      updatedBy: DEFAULT_DESIGNER_ID,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: 'tpl-positive-setup',
      code: 'TPL-POSITIVE-SETUP',
      name: 'Positive Setup Workflow',
      jobTypeId: 'jt-positive-setup',
      jobTypeName: 'Positive Setup',
      description: 'Editable template. Configure custom production steps in Settings / Workflow Builder.',
      isActive: true,
      isSystemDefault: true,
      version: 1,
      steps: [],
      designerId: DEFAULT_DESIGNER_ID,
      createdBy: DEFAULT_DESIGNER_ID,
      updatedBy: DEFAULT_DESIGNER_ID,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: 'tpl-artwork-correction',
      code: 'TPL-ARTWORK-CORR',
      name: 'Artwork Correction Workflow',
      jobTypeId: 'jt-artwork-corr',
      jobTypeName: 'Artwork Correction',
      description: 'Editable template. Configure custom production steps in Settings / Workflow Builder.',
      isActive: true,
      isSystemDefault: true,
      version: 1,
      steps: [],
      designerId: DEFAULT_DESIGNER_ID,
      createdBy: DEFAULT_DESIGNER_ID,
      updatedBy: DEFAULT_DESIGNER_ID,
      createdAt: nowIso,
      updatedAt: nowIso
    },
    {
      id: 'tpl-colour-separation',
      code: 'TPL-COLOUR-SEP',
      name: 'Colour Separation Workflow',
      jobTypeId: 'jt-colour-sep',
      jobTypeName: 'Colour Separation',
      description: 'Editable template. Configure custom production steps in Settings / Workflow Builder.',
      isActive: true,
      isSystemDefault: true,
      version: 1,
      steps: [],
      designerId: DEFAULT_DESIGNER_ID,
      createdBy: DEFAULT_DESIGNER_ID,
      updatedBy: DEFAULT_DESIGNER_ID,
      createdAt: nowIso,
      updatedAt: nowIso
    }
  ];
}

function buildDefaultSettings(nowIso) {
  return [
    {
      key: 'general',
      label: 'General',
      value: {
        appName: 'PREPRESS DESK',
        dateFormat: 'DD MMM YYYY',
        timeFormat: '12h',
        theme: 'light',
        defaultDashboardRange: '7d'
      },
      updatedAt: nowIso
    },
    {
      key: 'jobs',
      label: 'Job Settings',
      value: {
        jobIdPrefix: 'PP',
        defaultPriority: 'Normal',
        defaultJobSource: 'Email',
        jobSources: [
          { id: 'src-email', name: 'Email', isDefault: true, isActive: true },
          { id: 'src-whatsapp', name: 'WhatsApp', isDefault: true, isActive: true },
          { id: 'src-direct', name: 'Direct Instruction', isDefault: true, isActive: true },
          { id: 'src-production', name: 'Production Department', isDefault: true, isActive: true },
          { id: 'src-marketing', name: 'Marketing Department', isDefault: true, isActive: true },
          { id: 'src-other', name: 'Other', isDefault: true, isActive: true }
        ],
        jobTypes: buildDefaultJobTypes(),
        statusPreferences: {
          showArchivedInList: false,
          defaultDeadlineTime: '',
          requireJobBagNo: false
        }
      },
      updatedAt: nowIso
    },
    {
      key: 'jobIdSequences',
      label: 'Job ID Sequences',
      value: {},
      updatedAt: nowIso
    },
    {
      key: 'reworkIdSequences',
      label: 'Rework Reference Sequences',
      value: {},
      updatedAt: nowIso
    },
    {
      key: 'excelSync',
      label: 'Excel Database Mirror Status',
      value: {
        enabled: true,
        fileName: 'PREPRESS_DESK_DATABASE.xlsx',
        folderName: '',
        lastSyncedAt: null,
        lastFileModifiedMs: null,
        lastFileSize: null,
        lastSyncOperation: '',
        syncStatus: 'Disconnected',
        lastError: ''
      },
      updatedAt: nowIso
    },
    {
      key: 'workflows',
      label: 'Workflow Settings',
      value: {
        autoAttachTemplateOnCreate: true,
        enforceMandatoryBeforeComplete: true,
        preventPendingApprovalCompletion: true,
        allowManualStepCompletion: true
      },
      updatedAt: nowIso
    },
    {
      key: 'timer',
      label: 'Timer Settings',
      value: {
        enableAutomaticTimers: true,
        singleActiveTimer: true,
        confirmBeforeSwitch: true,
        displayFormat: 'HH:MM:SS',
        allowManualTimeAdjustment: true,
        requireReasonForAdjustment: true
      },
      updatedAt: nowIso
    },
    {
      key: 'notifications',
      label: 'Notification Settings',
      value: {
        enableInApp: true,
        enableDeadlineReminders: true,
        enableScheduleReminders: true,
        showOverdueNotifications: true,
        autoMarkReadOnOpen: false,
        enableDesktopNotifications: false,
        reminderLeadHours: [24, 12, 2],
        remindAtDeadline: true,
        remindWhenOverdue: true,
        highPriorityLeadHours: 24
      },
      updatedAt: nowIso
    },
    {
      key: 'database',
      label: 'Database & Export Preferences',
      value: {
        autoSafetyBackupBeforeRestore: true,
        autoBackupEnabled: true,
        backupFrequency: 'weekly',
        backupReminderEnabled: true,
        backupReminderDays: 7,
        lastBackupAt: null,
        lastBackupReminderKey: null,
        defaultExportFormat: 'xlsx',
        defaultReportOrientation: 'portrait',
        includeArchivedInExports: true,
        includeCancelledInExports: true,
        includeActivityLogsInFullExport: true,
        backupFolderName: ''
      },
      updatedAt: nowIso
    },
    {
      key: 'appMeta',
      label: 'Application Metadata',
      value: {
        appVersion: APP_VERSION,
        schemaVersion: DB_VERSION,
        initializedAt: nowIso,
        multiUserReady: true
      },
      updatedAt: nowIso
    }
  ];
}

function buildDefaultDesigner(nowIso) {
  return {
    id: DEFAULT_DESIGNER_ID,
    code: 'DSG-01',
    name: 'Prepress Designer',
    role: 'Lead Prepress Designer',
    email: '',
    isDefault: true,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

class PrepressDatabase {
  constructor() {
    /** @type {IDBDatabase|null} */
    this.db = null;
    this.initPromise = null;
  }

  /**
   * Check browser support for IndexedDB.
   * @returns {boolean}
   */
  isSupported() {
    return typeof window !== 'undefined' && 'indexedDB' in window;
  }

  /**
   * Open and initialize PrepressDeskDB (safe for repeated calls).
   * @returns {Promise<IDBDatabase>}
   */
  async init() {
    if (this.db) return this.db;
    if (this.initPromise) return this.initPromise;

    if (!this.isSupported()) {
      throw new Error('IndexedDB is not supported in this browser. PREPRESS DESK requires IndexedDB.');
    }

    this.initPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        const upgradeTx = event.target.transaction;
        this._applySchemaMigrations(db, upgradeTx, event.oldVersion);
      };

      request.onsuccess = async (event) => {
        this.db = event.target.result;
        this.db.onversionchange = () => {
          this.db.close();
          this.db = null;
          this.initPromise = null;
          console.warn('[Database] Connection closed due to schema version upgrade in another tab.');
        };

        try {
          await this._seedDefaultsIfMissing();
          resolve(this.db);
        } catch (seedErr) {
          reject(seedErr);
        }
      };

      request.onerror = () => {
        this.initPromise = null;
        reject(request.error || new Error('Failed to open IndexedDB database.'));
      };

      request.onblocked = () => {
        reject(new Error('Database upgrade is blocked. Please close other open tabs of PREPRESS DESK.'));
      };
    });

    return this.initPromise;
  }

  /**
   * Create/upgrade object stores and indexes non-destructively.
   * @param {IDBDatabase} db
   * @param {IDBTransaction} upgradeTx
   * @param {number} oldVersion
   */
  _applySchemaMigrations(db, upgradeTx, oldVersion) {
    if (oldVersion < 1) {
      // 1. jobs
      if (!db.objectStoreNames.contains(STORES.JOBS)) {
        const jobs = db.createObjectStore(STORES.JOBS, { keyPath: 'id' });
        jobs.createIndex('jobId', 'jobId', { unique: true });
        jobs.createIndex('status', 'status', { unique: false });
        jobs.createIndex('jobType', 'jobType', { unique: false });
        jobs.createIndex('jobTypeId', 'jobTypeId', { unique: false });
        jobs.createIndex('priority', 'priority', { unique: false });
        jobs.createIndex('receivedDate', 'receivedDate', { unique: false });
        jobs.createIndex('deadlineDate', 'deadlineDate', { unique: false });
        jobs.createIndex('deadlineAt', 'deadlineAt', { unique: false });
        jobs.createIndex('createdAt', 'createdAt', { unique: false });
        jobs.createIndex('linkedParentJobId', 'linkedParentJobId', { unique: false });
        jobs.createIndex('assignedDesignerId', 'assignedDesignerId', { unique: false });
        jobs.createIndex('isArchived', 'isArchived', { unique: false });
      }

      // 2. workflowTemplates
      if (!db.objectStoreNames.contains(STORES.WORKFLOW_TEMPLATES)) {
        const templates = db.createObjectStore(STORES.WORKFLOW_TEMPLATES, { keyPath: 'id' });
        templates.createIndex('code', 'code', { unique: true });
        templates.createIndex('jobTypeId', 'jobTypeId', { unique: false });
        templates.createIndex('isActive', 'isActive', { unique: false });
        templates.createIndex('name', 'name', { unique: false });
      }

      // 3. workflowSteps
      if (!db.objectStoreNames.contains(STORES.WORKFLOW_STEPS)) {
        const steps = db.createObjectStore(STORES.WORKFLOW_STEPS, { keyPath: 'id' });
        steps.createIndex('jobId', 'jobId', { unique: false });
        steps.createIndex('templateId', 'templateId', { unique: false });
        steps.createIndex('status', 'status', { unique: false });
        steps.createIndex('order', 'order', { unique: false });
        steps.createIndex('byJobAndOrder', ['jobId', 'order'], { unique: false });
      }

      // 4. activityLogs
      if (!db.objectStoreNames.contains(STORES.ACTIVITY_LOGS)) {
        const logs = db.createObjectStore(STORES.ACTIVITY_LOGS, { keyPath: 'id' });
        logs.createIndex('activityId', 'activityId', { unique: true });
        logs.createIndex('jobId', 'jobId', { unique: false });
        logs.createIndex('timestamp', 'timestamp', { unique: false });
        logs.createIndex('date', 'date', { unique: false });
        logs.createIndex('eventType', 'eventType', { unique: false });
        logs.createIndex('workflowStepId', 'workflowStepId', { unique: false });
        logs.createIndex('designerId', 'designerId', { unique: false });
      }

      // 5. timeSessions
      if (!db.objectStoreNames.contains(STORES.TIME_SESSIONS)) {
        const sessions = db.createObjectStore(STORES.TIME_SESSIONS, { keyPath: 'id' });
        sessions.createIndex('jobId', 'jobId', { unique: false });
        sessions.createIndex('workflowStepId', 'workflowStepId', { unique: false });
        sessions.createIndex('status', 'status', { unique: false });
        sessions.createIndex('startedAt', 'startedAt', { unique: false });
        sessions.createIndex('date', 'date', { unique: false });
        sessions.createIndex('designerId', 'designerId', { unique: false });
      }

      // 6. attachments (link/metadata references only — no artwork binaries)
      if (!db.objectStoreNames.contains(STORES.ATTACHMENTS)) {
        const attachments = db.createObjectStore(STORES.ATTACHMENTS, { keyPath: 'id' });
        attachments.createIndex('jobId', 'jobId', { unique: false });
        attachments.createIndex('category', 'category', { unique: false });
        attachments.createIndex('dateAdded', 'dateAdded', { unique: false });
        attachments.createIndex('designerId', 'designerId', { unique: false });
      }

      // 7. settings
      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
      }

      // 8. designers
      if (!db.objectStoreNames.contains(STORES.DESIGNERS)) {
        const designers = db.createObjectStore(STORES.DESIGNERS, { keyPath: 'id' });
        designers.createIndex('code', 'code', { unique: true });
        designers.createIndex('isActive', 'isActive', { unique: false });
        designers.createIndex('isDefault', 'isDefault', { unique: false });
      }
    }

    // Schema v2 (Phase 2): Add additional job query indexes without touching Phase 1 records.
    if (oldVersion < 2 && db.objectStoreNames.contains(STORES.JOBS)) {
      const jobsStore = upgradeTx.objectStore(STORES.JOBS);
      if (!jobsStore.indexNames.contains('source')) {
        jobsStore.createIndex('source', 'source', { unique: false });
      }
      if (!jobsStore.indexNames.contains('receivedAt')) {
        jobsStore.createIndex('receivedAt', 'receivedAt', { unique: false });
      }
      if (!jobsStore.indexNames.contains('updatedAt')) {
        jobsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!jobsStore.indexNames.contains('archivedAt')) {
        jobsStore.createIndex('archivedAt', 'archivedAt', { unique: false });
      }
    }

    // Schema v3 (Phase 3): Add workflowInstances store & extend workflow indexes non-destructively.
    if (oldVersion < 3) {
      if (!db.objectStoreNames.contains(STORES.WORKFLOW_INSTANCES)) {
        const instances = db.createObjectStore(STORES.WORKFLOW_INSTANCES, { keyPath: 'id' });
        instances.createIndex('jobId', 'jobId', { unique: false });
        instances.createIndex('templateId', 'templateId', { unique: false });
        instances.createIndex('templateVersion', 'templateVersion', { unique: false });
        instances.createIndex('status', 'status', { unique: false });
        instances.createIndex('parentWorkflowId', 'parentWorkflowId', { unique: false });
        instances.createIndex('isPrimary', 'isPrimary', { unique: false });
        instances.createIndex('createdAt', 'createdAt', { unique: false });
        instances.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (db.objectStoreNames.contains(STORES.WORKFLOW_STEPS)) {
        const stepsStore = upgradeTx.objectStore(STORES.WORKFLOW_STEPS);
        if (!stepsStore.indexNames.contains('workflowId')) {
          stepsStore.createIndex('workflowId', 'workflowId', { unique: false });
        }
        if (!stepsStore.indexNames.contains('isMandatory')) {
          stepsStore.createIndex('isMandatory', 'isMandatory', { unique: false });
        }
      }

      if (db.objectStoreNames.contains(STORES.WORKFLOW_TEMPLATES)) {
        const tplStore = upgradeTx.objectStore(STORES.WORKFLOW_TEMPLATES);
        if (!tplStore.indexNames.contains('version')) {
          tplStore.createIndex('version', 'version', { unique: false });
        }
      }
    }

    // Schema v4 (Phase 4): Extend timeSessions & activityLogs indexes non-destructively.
    if (oldVersion < 4) {
      if (db.objectStoreNames.contains(STORES.TIME_SESSIONS)) {
        const tsStore = upgradeTx.objectStore(STORES.TIME_SESSIONS);
        if (!tsStore.indexNames.contains('workflowInstanceId')) {
          tsStore.createIndex('workflowInstanceId', 'workflowInstanceId', { unique: false });
        }
        if (!tsStore.indexNames.contains('completedAt')) {
          tsStore.createIndex('completedAt', 'completedAt', { unique: false });
        }
        if (!tsStore.indexNames.contains('isManuallyAdjusted')) {
          tsStore.createIndex('isManuallyAdjusted', 'isManuallyAdjusted', { unique: false });
        }
      }

      if (db.objectStoreNames.contains(STORES.ACTIVITY_LOGS)) {
        const actStore = upgradeTx.objectStore(STORES.ACTIVITY_LOGS);
        if (!actStore.indexNames.contains('workflowInstanceId')) {
          actStore.createIndex('workflowInstanceId', 'workflowInstanceId', { unique: false });
        }
        if (!actStore.indexNames.contains('timeSessionId')) {
          actStore.createIndex('timeSessionId', 'timeSessionId', { unique: false });
        }
        if (!actStore.indexNames.contains('category')) {
          actStore.createIndex('category', 'category', { unique: false });
        }
      }
    }

    // Schema v5 (Phase 5): Notifications, Reminder Logs, Deadline History & Scheduling Indexes.
    if (oldVersion < 5) {
      if (db.objectStoreNames.contains(STORES.JOBS)) {
        const jobsStore = upgradeTx.objectStore(STORES.JOBS);
        if (!jobsStore.indexNames.contains('scheduledStartAt')) {
          jobsStore.createIndex('scheduledStartAt', 'scheduledStartAt', { unique: false });
        }
        if (!jobsStore.indexNames.contains('scheduledEndAt')) {
          jobsStore.createIndex('scheduledEndAt', 'scheduledEndAt', { unique: false });
        }
      }

      if (!db.objectStoreNames.contains(STORES.NOTIFICATIONS)) {
        const notifs = db.createObjectStore(STORES.NOTIFICATIONS, { keyPath: 'id' });
        notifs.createIndex('jobId', 'jobId', { unique: false });
        notifs.createIndex('notificationType', 'notificationType', { unique: false });
        notifs.createIndex('isRead', 'isRead', { unique: false });
        notifs.createIndex('reminderKey', 'reminderKey', { unique: true });
        notifs.createIndex('createdAt', 'createdAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.REMINDER_LOGS)) {
        const rem = db.createObjectStore(STORES.REMINDER_LOGS, { keyPath: 'id' });
        rem.createIndex('jobId', 'jobId', { unique: false });
        rem.createIndex('reminderType', 'reminderType', { unique: false });
        rem.createIndex('reminderKey', 'reminderKey', { unique: true });
        rem.createIndex('triggeredAt', 'triggeredAt', { unique: false });
        rem.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.DEADLINE_HISTORY)) {
        const dh = db.createObjectStore(STORES.DEADLINE_HISTORY, { keyPath: 'id' });
        dh.createIndex('jobId', 'jobId', { unique: false });
        dh.createIndex('changedAt', 'changedAt', { unique: false });
      }
    }

    // Schema v6 (Phase 7): Add persistent backupHistory store without touching existing records.
    if (oldVersion < 6) {
      if (!db.objectStoreNames.contains(STORES.BACKUP_HISTORY)) {
        const bh = db.createObjectStore(STORES.BACKUP_HISTORY, { keyPath: 'id' });
        bh.createIndex('createdAt', 'createdAt', { unique: false });
        bh.createIndex('backupType', 'backupType', { unique: false });
        bh.createIndex('status', 'status', { unique: false });
        bh.createIndex('fileName', 'fileName', { unique: false });
      }
    }

    // Schema v7: Job Bag Groups, Rework & Corrections, Rework History, Excel Sync Queue & Deleted Records Audit.
    if (oldVersion < 7) {
      if (db.objectStoreNames.contains(STORES.JOBS)) {
        const jobsStore = upgradeTx.objectStore(STORES.JOBS);
        if (!jobsStore.indexNames.contains('jobBagNo')) {
          jobsStore.createIndex('jobBagNo', 'jobBagNo', { unique: false });
        }
        if (!jobsStore.indexNames.contains('groupId')) {
          jobsStore.createIndex('groupId', 'groupId', { unique: false });
        }
      }

      if (db.objectStoreNames.contains(STORES.TIME_SESSIONS)) {
        const tsStore = upgradeTx.objectStore(STORES.TIME_SESSIONS);
        if (!tsStore.indexNames.contains('reworkId')) {
          tsStore.createIndex('reworkId', 'reworkId', { unique: false });
        }
      }

      if (!db.objectStoreNames.contains(STORES.JOB_BAG_GROUPS)) {
        const grp = db.createObjectStore(STORES.JOB_BAG_GROUPS, { keyPath: 'id' });
        grp.createIndex('jobBagNo', 'jobBagNo', { unique: true });
        grp.createIndex('createdAt', 'createdAt', { unique: false });
        grp.createIndex('updatedAt', 'updatedAt', { unique: false });
        grp.createIndex('recordState', 'recordState', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.REWORK_RECORDS)) {
        const rw = db.createObjectStore(STORES.REWORK_RECORDS, { keyPath: 'id' });
        rw.createIndex('reworkRefNo', 'reworkRefNo', { unique: true });
        rw.createIndex('originalJobId', 'originalJobId', { unique: false });
        rw.createIndex('jobBagNo', 'jobBagNo', { unique: false });
        rw.createIndex('groupId', 'groupId', { unique: false });
        rw.createIndex('correctionType', 'correctionType', { unique: false });
        rw.createIndex('status', 'status', { unique: false });
        rw.createIndex('priority', 'priority', { unique: false });
        rw.createIndex('receivedDate', 'receivedDate', { unique: false });
        rw.createIndex('createdAt', 'createdAt', { unique: false });
        rw.createIndex('recordState', 'recordState', { unique: false });
        rw.createIndex('affectedColours', 'affectedColours', { unique: false, multiEntry: true });
      }

      if (!db.objectStoreNames.contains(STORES.REWORK_HISTORY)) {
        const rwh = db.createObjectStore(STORES.REWORK_HISTORY, { keyPath: 'id' });
        rwh.createIndex('reworkId', 'reworkId', { unique: false });
        rwh.createIndex('reworkRefNo', 'reworkRefNo', { unique: false });
        rwh.createIndex('originalJobId', 'originalJobId', { unique: false });
        rwh.createIndex('jobBagNo', 'jobBagNo', { unique: false });
        rwh.createIndex('eventType', 'eventType', { unique: false });
        rwh.createIndex('timestamp', 'timestamp', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.EXCEL_SYNC_QUEUE)) {
        const q = db.createObjectStore(STORES.EXCEL_SYNC_QUEUE, { keyPath: 'id' });
        q.createIndex('entityType', 'entityType', { unique: false });
        q.createIndex('recordId', 'recordId', { unique: false });
        q.createIndex('syncStatus', 'syncStatus', { unique: false });
        q.createIndex('createdAt', 'createdAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.DELETED_RECORDS_AUDIT)) {
        const del = db.createObjectStore(STORES.DELETED_RECORDS_AUDIT, { keyPath: 'id' });
        del.createIndex('entityType', 'entityType', { unique: false });
        del.createIndex('recordId', 'recordId', { unique: false });
        del.createIndex('jobId', 'jobId', { unique: false });
        del.createIndex('jobBagNo', 'jobBagNo', { unique: false });
        del.createIndex('deletedAt', 'deletedAt', { unique: false });
      }
    }

    // Schema v8: Dedicated Blob storage for Job Artwork & Setup Images (one active record per jobId + imageType).
    if (oldVersion < 8) {
      if (!db.objectStoreNames.contains(STORES.JOB_IMAGES)) {
        const imgs = db.createObjectStore(STORES.JOB_IMAGES, { keyPath: 'imageId' });
        imgs.createIndex('jobId', 'jobId', { unique: false });
        imgs.createIndex('imageType', 'imageType', { unique: false });
        imgs.createIndex('byJobAndType', ['jobId', 'imageType'], { unique: true });
        imgs.createIndex('uploadedAt', 'uploadedAt', { unique: false });
      }
    }
  }

  /**
   * Seed ONLY configuration defaults (settings, local designer profile, workflow templates).
   * Never seeds fake jobs, fake activity logs, or hardcoded production statistics.
   */
  async _seedDefaultsIfMissing() {
    const nowIso = new Date().toISOString();

    const [existingDesigners, existingSettings, existingTemplates] = await Promise.all([
      this.getAll(STORES.DESIGNERS),
      this.getAll(STORES.SETTINGS),
      this.getAll(STORES.WORKFLOW_TEMPLATES)
    ]);

    const tx = this.db.transaction(
      [STORES.DESIGNERS, STORES.SETTINGS, STORES.WORKFLOW_TEMPLATES],
      'readwrite'
    );

    const designerStore = tx.objectStore(STORES.DESIGNERS);
    if (existingDesigners.length === 0) {
      designerStore.put(buildDefaultDesigner(nowIso));
    }

    const settingsStore = tx.objectStore(STORES.SETTINGS);
    const existingKeys = new Set(existingSettings.map((s) => s.key));
    for (const item of buildDefaultSettings(nowIso)) {
      if (!existingKeys.has(item.key)) {
        settingsStore.put(item);
      }
    }

    // Non-destructive Phase 2 migration: convert string jobSources from v1 to structured objects.
    const jobsSetting = existingSettings.find((s) => s.key === 'jobs');
    if (jobsSetting?.value?.jobSources && Array.isArray(jobsSetting.value.jobSources)) {
      const needsMigration = jobsSetting.value.jobSources.some((s) => typeof s === 'string');
      if (needsMigration) {
        const normalizedSources = jobsSetting.value.jobSources.map((s, idx) => {
          if (typeof s !== 'string') return s;
          const slug = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `src-${idx}`;
          return {
            id: `src-${slug}`,
            name: s,
            isDefault: true,
            isActive: true
          };
        });
        settingsStore.put({
          ...jobsSetting,
          value: {
            ...jobsSetting.value,
            jobSources: normalizedSources,
            statusPreferences: {
              ...(jobsSetting.value.statusPreferences || {}),
              defaultDeadlineTime: ''
            }
          },
          updatedAt: nowIso
        });
      }
    }

    // Keep appMeta schemaVersion aligned non-destructively.
    const appMeta = existingSettings.find((s) => s.key === 'appMeta');
    if (appMeta && appMeta.value?.schemaVersion !== DB_VERSION) {
      settingsStore.put({
        ...appMeta,
        value: {
          ...appMeta.value,
          schemaVersion: DB_VERSION,
          upgradedAt: nowIso
        },
        updatedAt: nowIso
      });
    }

    // Non-destructive v4 timer setting normalization
    const timerSetting = existingSettings.find((s) => s.key === 'timer');
    if (timerSetting) {
      const tv = timerSetting.value || {};
      if (tv.enableAutomaticTimers === undefined || !tv.displayFormat) {
        settingsStore.put({
          ...timerSetting,
          value: {
            enableAutomaticTimers: tv.enableAutomaticTimers !== false,
            singleActiveTimer: true,
            confirmBeforeSwitch: tv.confirmBeforeSwitch !== false,
            displayFormat: tv.displayFormat || 'HH:MM:SS',
            allowManualTimeAdjustment: tv.allowManualTimeAdjustment !== false,
            requireReasonForAdjustment: tv.requireReasonForAdjustment !== false
          },
          updatedAt: nowIso
        });
      }
    }

    // Non-destructive v6 database/export preferences normalization
    const dbSetting = existingSettings.find((s) => s.key === 'database');
    if (dbSetting) {
      const dv = dbSetting.value || {};
      if (dv.backupFrequency === undefined || dv.defaultExportFormat === undefined || dv.includeActivityLogsInFullExport === undefined) {
        settingsStore.put({
          ...dbSetting,
          label: 'Database & Export Preferences',
          value: {
            autoSafetyBackupBeforeRestore: dv.autoSafetyBackupBeforeRestore !== false,
            autoBackupEnabled: dv.autoBackupEnabled !== false,
            backupFrequency: dv.backupFrequency || 'weekly',
            backupReminderEnabled: dv.backupReminderEnabled !== false,
            backupReminderDays: Number(dv.backupReminderDays || 7),
            lastBackupAt: dv.lastBackupAt || null,
            lastBackupReminderKey: dv.lastBackupReminderKey || null,
            defaultExportFormat: dv.defaultExportFormat || 'xlsx',
            defaultReportOrientation: dv.defaultReportOrientation || 'portrait',
            includeArchivedInExports: dv.includeArchivedInExports !== false,
            includeCancelledInExports: dv.includeCancelledInExports !== false,
            includeActivityLogsInFullExport: dv.includeActivityLogsInFullExport !== false,
            backupFolderName: dv.backupFolderName || ''
          },
          updatedAt: nowIso
        });
      }
    }

    const templateStore = tx.objectStore(STORES.WORKFLOW_TEMPLATES);
    if (existingTemplates.length === 0) {
      for (const tpl of buildDefaultTemplates(nowIso)) {
        templateStore.put(tpl);
      }
    } else {
      // Non-destructive v3 & v7 normalization:
      // 1. Ensure version & isConditional flags exist.
      // 2. Upgrade default CTP Setup template to 4-Main-Step v2+ WITHOUT touching existing workflow instances!
      for (const tpl of existingTemplates) {
        if (tpl.id === 'tpl-ctp-setup') {
          const isFourStepV2 = Array.isArray(tpl.steps)
            && tpl.steps.length === 4
            && tpl.steps.some((s) => Array.isArray(s.subOptions) && s.subOptions.length > 0);
          if (!isFourStepV2) {
            templateStore.put({
              ...tpl,
              description: 'Standard 4-Main-Step prepress CTP setup workflow with informational sub-options and Final QC Checklist inside Step 04.',
              version: Math.max(Number(tpl.version || 1) + 1, 2),
              steps: CTP_SETUP_FOUR_STEPS,
              updatedAt: nowIso,
              updatedBy: DEFAULT_DESIGNER_ID
            });
            continue;
          }
        }
        if (tpl.id === 'tpl-artwork-development') {
          const isThreeStepV2 = Array.isArray(tpl.steps)
            && tpl.steps.length === 3
            && tpl.steps.some((s) => Array.isArray(s.subOptions) && s.subOptions.length > 0);
          if (!isThreeStepV2) {
            templateStore.put({
              ...tpl,
              description: 'Simplified 3-step artwork development workflow with informational sub-options, approval gate (Step 2), and linked CTP setup trigger (Step 3).',
              version: Math.max(Number(tpl.version || 1) + 1, 2),
              steps: ARTWORK_DEVELOPMENT_STEPS,
              updatedAt: nowIso,
              updatedBy: DEFAULT_DESIGNER_ID
            });
            continue;
          }
        }
        const missingVersion = typeof tpl.version !== 'number';
        const needsStepFlag = Array.isArray(tpl.steps) && tpl.steps.some((s) => typeof s.isConditional !== 'boolean');
        if (missingVersion || needsStepFlag) {
          templateStore.put({
            ...tpl,
            version: missingVersion ? 1 : tpl.version,
            steps: (tpl.steps || []).map((s) => ({
              ...s,
              isConditional: typeof s.isConditional === 'boolean'
                ? s.isConditional
                : Boolean(s.supportsApproval || s.supportsLinkedCtp)
            }))
          });
        }
      }
    }

    await this._awaitTransaction(tx);
  }

  /**
   * Ensure the database is open before operating.
   * @returns {Promise<IDBDatabase>}
   */
  async _ensureOpen() {
    if (!this.db) {
      await this.init();
    }
    return this.db;
  }

  /**
   * Promisify an IDBRequest.
   * @template T
   * @param {IDBRequest<T>} req
   * @returns {Promise<T>}
   */
  _promisify(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
    });
  }

  /**
   * Promisify transaction completion.
   * @param {IDBTransaction} tx
   * @returns {Promise<void>}
   */
  _awaitTransaction(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed.'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
    });
  }

  /**
   * Retrieve all records from a store.
   * @param {string} storeName
   * @returns {Promise<any[]>}
   */
  async getAll(storeName) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeName, 'readonly');
    const result = await this._promisify(tx.objectStore(storeName).getAll());
    return result || [];
  }

  /**
   * Retrieve a single record by primary key.
   * @param {string} storeName
   * @param {IDBValidKey} key
   * @returns {Promise<any>}
   */
  async get(storeName, key) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeName, 'readonly');
    return this._promisify(tx.objectStore(storeName).get(key));
  }

  /**
   * Retrieve records matching an index value.
   * @param {string} storeName
   * @param {string} indexName
   * @param {IDBValidKey|IDBKeyRange} query
   * @returns {Promise<any[]>}
   */
  async getAllByIndex(storeName, indexName, query) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeName, 'readonly');
    const idx = tx.objectStore(storeName).index(indexName);
    const result = await this._promisify(idx.getAll(query));
    return result || [];
  }

  /**
   * Count total records in a store.
   * @param {string} storeName
   * @returns {Promise<number>}
   */
  async count(storeName) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeName, 'readonly');
    return this._promisify(tx.objectStore(storeName).count());
  }

  /**
   * Put (insert or update) a record in a store.
   * @param {string} storeName
   * @param {object} value
   * @returns {Promise<IDBValidKey>}
   */
  async put(storeName, value) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeName, 'readwrite');
    const key = await this._promisify(tx.objectStore(storeName).put(value));
    await this._awaitTransaction(tx);
    return key;
  }

  /**
   * Delete a record by primary key from a store.
   * @param {string} storeName
   * @param {IDBValidKey} key
   * @returns {Promise<void>}
   */
  async delete(storeName, key) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeName, 'readwrite');
    await this._promisify(tx.objectStore(storeName).delete(key));
    await this._awaitTransaction(tx);
  }

  /**
   * Add a new record (rejects on duplicate primary key or unique index).
   * @param {string} storeName
   * @param {object} value
   * @returns {Promise<IDBValidKey>}
   */
  async add(storeName, value) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeName, 'readwrite');
    const key = await this._promisify(tx.objectStore(storeName).add(value));
    await this._awaitTransaction(tx);
    return key;
  }

  /**
   * Run atomic multi-store operations inside one IndexedDB transaction.
   * @param {string[]} storeNames
   * @param {'readonly'|'readwrite'} mode
   * @param {(tx: IDBTransaction) => Promise<any>|any} callback
   * @returns {Promise<any>}
   */
  async runTransaction(storeNames, mode, callback) {
    const db = await this._ensureOpen();
    const tx = db.transaction(storeNames, mode);
    const result = await callback(tx);
    await this._awaitTransaction(tx);
    return result;
  }

  /**
   * Return database diagnostics: name, version, store names, and live row counts.
   * @returns {Promise<{ name: string, version: number, appVersion: string, stores: Array<{ name: string, count: number, indexes: string[] }> }>}
   */
  async getDiagnostics() {
    const db = await this._ensureOpen();
    const storeNames = Object.values(STORES);
    const counts = await Promise.all(storeNames.map((name) => this.count(name)));
    const stores = storeNames.map((name, idx) => {
      const tx = db.transaction(name, 'readonly');
      const indexes = Array.from(tx.objectStore(name).indexNames);
      return { name, count: counts[idx], indexes };
    });

    return {
      name: db.name,
      version: db.version,
      appVersion: APP_VERSION,
      stores
    };
  }
}

export const db = new PrepressDatabase();
