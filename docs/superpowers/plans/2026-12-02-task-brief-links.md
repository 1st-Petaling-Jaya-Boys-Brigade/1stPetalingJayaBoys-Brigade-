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
- [x] Add links and attachments to the dedicated brief and verify the parent-to-child navigation and mobile rows in a browser.
- [x] Verify that the completion prompt offers both keeping the parent open and completing the parent and its open subtasks.

## Task 3. Check delivery and rollout

- [x] Include independently due children in task reminders and the WhatsApp digest.
- [x] Verify the migration and measure 60 concurrent staging requests per route, twice, with disposable accounts.
- [ ] Verify authentication with current and older apps before retiring anonymous task access. Verify device handoff with associated domains and signed builds.

## Staged access update

Migration 053 adds link and attachment metadata to full child briefs. Migration 054 introduces verified parent task and project writes, including the completion guard. It uses the project routines from 043. Migration 055 introduces verified profile, password, and block-list writes. It depends on the admin session and permission helpers from 023 and 024, the portal session and rate limiter from 032, and the audit ledger from 043. Migration 056 binds protected task sessions to the exact member selected at sign-in. The updated `portal-web-push` and `portal-google-auth` functions issue those sessions. Existing email-only sessions need to sign in again before using protected operations.

Migration 057 and the corresponding `portal-web-push` deployment add protected child comments. Child lists still load only the summary fields. While the production portal uses checklists, the full brief is stored under each existing checklist item's `brief` field, and links resolve using the original parent and item IDs. Reconcile this metadata, its comments, and its storage references alongside checklist titles and status before enabling the dedicated child table. Keep resolution of existing checklist links in the cutover test plan.

## Production rollout dependency

Keep the production task flags off and hold publishing the updated client until its server operations are available. Production still allows old clients to write directly to tables used for tasks and membership. Installing 050 introduces cascading subtask deletion through the parent even with the feature flag off. Run the following checks before applying the task migrations or switching over production.

1. Move legacy registration, family registration and password-reset issuance and verification behind server-controlled operations. Replace credential-bearing member reads with verified responses and expose only the fields needed for the public roster. Verify the role, department and block-list sources used by task authorization.
2. Finish staging verification for registration and recovery, password and Google sign-in with shared-email accounts, and admin member and block-list operations. Verify the supported web, PWA and native clients can use and recover from verified sessions.
3. Prepare and verify the required app upgrade using the existing update path for supported older builds. Deploy the verified replacements before revoking the legacy task and account writes. Verify database-side denial separately, since a client update screen cannot enforce database authorization.
4. Reconcile checklist changes from older clients before enabling `PORTAL_TASK_PARENT_WRITES_ENABLED` and `PORTAL_TASK_BRIEFS_ENABLED` in production. Check the status prompt, brief links, project deletion and task reminders after the switch. Direct handoff from WhatsApp into the installed app requires verified Android App Links or iOS Universal Links. The browser hash route is independently supported.
