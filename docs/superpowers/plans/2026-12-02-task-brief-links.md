# Task Brief Links and Subtasks Implementation Plan

**Goal:** Open and share the exact task or subtask brief across portal surfaces.

**Architecture:** Route by stored task identity, with route labels for readability. Keep independent subtasks in a protected table linked to an existing task.

**Tech stack:** Vanilla JavaScript, Supabase Postgres and Edge Functions, and Capacitor.

## Global constraints

- Preserve existing task links from notifications and the current task permissions.
- Ship the backend and staged authorization checks before enabling link sharing in production.
- Keep the Projects board focused on main tasks by default and include subtasks in Tasks.
- Retain existing checklist data until the older-client transition is verified.

## Task 1. Open a shared brief

- [x] Test parent and subtask routes, malformed input, and permanent identity.
- [x] Add a portal hash route and copy action. Reuse the member sign-in redirect and use a server-verified lookup.
- [x] Verify navigation to an exact task, return to its parent, and a missing target in the browser suite.

## Task 2. Open and edit a subtask

- [x] Test migration, protected CRUD, and rejection for users outside the parent’s editing scope.
- [x] Import the legacy title and completion state into the dedicated child table.
- [x] Add child creation, brief fields, parent breadcrumb, task-list results and a board filter.
- [x] Exercise status, assignee, date, estimate and deletion against the hosted staging API.

## Task 3. Check delivery and rollout

- [x] Include independently due children in task reminders and the WhatsApp digest.
- [x] Verify the migration and measure 60 concurrent staging requests per route, twice, with disposable accounts.
- [ ] Verify authentication with current and older apps before retiring anonymous task access. Verify device handoff with associated domains and signed builds.

## Production rollout dependency

The legacy portal reads and writes tasks and member metadata through the Data API. The production grants still allow anonymous task reads and deletes and changes to authorization-relevant fields. Move those flows and the Blocked Emails admin workflow to authenticated server operations. Verify regular member, officer, admin, registration and older app behavior, plus the denial of direct access to authorization fields and the block list, before retiring the legacy grants and RPC access.

Apply migrations 050 through 052 only after that cutover. Migration 052 saves a main task and its confirmed open subtasks in one transaction. Installing 050 adds a foreign key that cascades a parent deletion even while the new Edge actions are disabled. Reconcile the legacy checklist data at cutover so changes from older clients are accounted for. Deploy both Edge Functions and enable `PORTAL_TASK_BRIEFS_ENABLED` only after the access checks pass. Existing Android App Links and iOS Universal Links work remains a separate signed release with domain association.
