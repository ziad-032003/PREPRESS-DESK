# PREPRESS DESK

**Personal Prepress Production & Workflow Management System (v1.0)**

Specialized offline-first local web application built with **HTML5, CSS3, Vanilla JavaScript (ES6+ Modules), and IndexedDB** for managing prepress packaging artwork, CTP setup, artwork development, care labels, negative/positive setup, colour separation, and production workflows.

> **Current Build Status:** **Phases 1–8 Complete — Production Ready (v1.0.0)** on `PrepressDeskDB` v6 (`13` object stores). Zero external CDN requests, zero `localStorage` primary database usage.

---

## Launch Locally

Because PREPRESS DESK uses native ES6 modules and IndexedDB, serve it via a local HTTP server (do not open `index.html` directly over `file://`):

- **Windows shortcut:** Double-click `start-prepress-desk.bat`.
- **Command line:**
  ```powershell
  cd "f:\Job Management Apps\PREPRESS-DESK"
  python -m http.server 4173 --bind 127.0.0.1
  ```

Then open **http://127.0.0.1:4173/** in Google Chrome or Microsoft Edge.

---

## Project Structure

```text
PREPRESS-DESK/
  index.html
  start-prepress-desk.bat
  README.md
  assets/
    css/
      main.css, layout.css, components.css, dashboard.css,
      jobs.css, workflows.css, timer.css, calendar.css,
      reports.css, backup.css, responsive.css
    js/
      app.js                     # Bootstrapper, shell, error handlers, startup checks, router
      core/
        database.js              # IndexedDB PrepressDeskDB v6 (13 stores, safe migrations)
        router.js, state.js, events.js, utilities.js, validation.js
      components/
        icons.js                 # Bundled offline Lucide SVG icons
        charts.js                # Offline vector SVG charts (Bar, Line, Doughnut, H-Bars)
        sidebar.js, modal.js, toast.js, table.js, form.js
      services/
        job-service.js           # Atomic PP-YYYY-0001 IDs, CRUD, filters, KPIs, schedules
        workflow-service.js      # Templates, versioning, snapshots, approval & linked CTP
        timer-service.js         # Persistent timestamp sessions, midnight split, adjustments
        activity-service.js      # Append-only categorized activityLogs engine
        attachment-service.js    # Link-based attachment references (no stored binaries)
        schedule-service.js      # Conflict detection & workload counts
        notification-service.js  # Deduplicated deadline & schedule reminder engine
        report-service.js        # Daily activity & date-range aggregations
        analytics-service.js     # Centralized Phase 6 analytics engine + cache
        settings-service.js      # Persistent job, timer, notification, report & backup prefs
        backup-service.js        # v2.0/v1.0 JSON backup, validator, 3-mode atomic restore
        xlsx-writer.js           # Zero-dependency OOXML .xlsx generator (formula-safe, UTF-8)
        pdf-writer.js            # Zero-dependency A4 PDF 1.4 generator (Bangla/Unicode Canvas)
        export-service.js        # Unified Excel & PDF export coordinator
      modules/
        dashboard.js, jobs.js, job-form.js, job-details.js,
        workflow-engine.js, workflow-templates.js, time-tracker.js,
        activity-log.js, calendar.js, schedule-modal.js,
        notifications.js, reports.js, backup.js, attachments.js, settings.js
```

---

## IndexedDB Architecture (`PrepressDeskDB` v6 — `13` Object Stores)

Upgrades non-destructively `v1 → v2 → v3 → v4 → v5 → v6` preserving all existing records.

| Store | Primary Key | Key Indexes / Role |
| --- | --- | --- |
| `jobs` | `id` | `jobId` (unique), `status`, `jobType`, `priority`, `receivedDate`, `deadlineDate`, `scheduledStartAt`, `isArchived` |
| `workflowTemplates` | `id` | `code` (unique), `jobTypeId`, `isActive`, `version` (7 seeded defaults) |
| `workflowInstances` | `id` | `jobId`, `templateId`, `status`, `parentWorkflowId`, `isPrimary` |
| `workflowSteps` | `id` | `jobId`, `workflowId`, `status`, `order`, `byJobAndOrder`, `isMandatory` |
| `activityLogs` | `id` | `activityId` (unique), `jobId`, `timestamp`, `date`, `eventType`, `category` |
| `timeSessions` | `id` | `jobId`, `workflowInstanceId`, `workflowStepId`, `status`, `startedAt`, `date` |
| `attachments` | `id` | `jobId`, `category`, `dateAdded` (link/path metadata only) |
| `notifications` | `id` | `reminderKey` (unique), `jobId`, `notificationType`, `isRead`, `createdAt` |
| `reminderLogs` | `id` | `reminderKey` (unique), `jobId`, `reminderType`, `triggeredAt` |
| `deadlineHistory` | `id` | `jobId`, `changedAt` |
| `settings` | `key` | Config sections (`general`, `jobs`, `jobIdSequences`, `workflows`, `timer`, `notifications`, `reporting`, `database`, `appMeta`) |
| `designers` | `id` | `code` (unique), `isActive`, `isDefault` (`DSG-01` local profile) |
| `backupHistory` | `id` | `createdAt`, `backupType`, `status`, `fileName` |

Future multi-user readiness fields (`designerId`, `createdBy`, `updatedBy`, `assignedDesignerId`) are wired consistently throughout records without fake authentication.

---

## Completed Phases

- **Phase 1:** Responsive dark-navy shell, routing, IndexedDB v1, defaults & dashboard.
- **Phase 2:** Job Management (`PP-YYYY-0001` atomic sequence, CRUD, duplicate, archive/restore, reopen, search/filters, link-based attachments).
- **Phase 3:** Workflow Engine (CTP 17 steps, Artwork 10 steps w/ approval gate & linked CTP stage, 5 editable templates, Template Editor w/ versioning).
- **Phase 4:** Persistent Time Tracking (single active session, pause/resume, midnight split, manual adjustment audit), Global Timer Bar, Daily Activity & Activity Log.
- **Phase 5:** Production Calendar (Month/Week/Day), Job Scheduling w/ conflict warnings, 7-state Deadline Management, deduplicated Notification Center.
- **Phase 6:** Advanced Reports & Analytics (10 report tabs, 12 date presets, offline SVG charts, Individual Job Report, Print layout).
- **Phase 7:** Complete Backup, Restore & Export Engine (v2.0/v1.0 JSON backups, atomic Full Replace/Merge/Selective restore, auto backup reminders, offline `.xlsx` & A4 `.pdf` exports w/ Bangla/Unicode & formula-injection safety).
- **Phase 8:** Final system audit, targeted bug fixes, performance/responsive refinements, cleanup, and end-to-end production-readiness verification.
