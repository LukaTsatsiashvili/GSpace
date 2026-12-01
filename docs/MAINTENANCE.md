# Maintenance & Incidents — proposed backend contract

Status: design draft for owner review; no runtime changes in this commit. Base: GSpace-production 95fce5ba6d6e4ae6a91f97e28eedb24093482023. Do not merge without explicit owner approval.

## Scope and permissions
- Preserve the approved four-tab UI: All incidents, My work, Preventive schedules, Repair expenses. Remove illustrative data from connected screens; use real empty states, shared controls and toast.
- All reads and writes require authentication and maintenance.manage. SYSTEM_ADMIN and COMPANY_ADMIN retain global scope; other authorized roles are branch-scoped, and DEPARTMENT_LEAD is restricted to actively appointed departments. EMPLOYEE is directory-only. Resolve actual resource and assignee IDs server-side. My work means incidents assigned to the signed-in user, never a hardcoded team.
- Service assignee: active authenticated user with maintenance.manage and access to the resource location; external vendors are descriptive records, with an internal accountable assignee. Do not create vendor login accounts.
- Export additionally requires reports.export. Financial amounts require finance.view; recording estimated/actual expenses requires finance.edit unless an explicitly approved narrower maintenance-cost permission is introduced. Do not expose restricted costs in incident list, exports, evidence or audit payloads.

## Incident lifecycle (proposed)
- Report: choose actual physical resource; issue type Malfunction, Damage, Missing component, Lost or Other; priority Low/Medium/High/Critical; required description; optional private evidence (damage requires photo, lost does not). Permanent INC-00001-style ID. One active incident per resource, enforced in the database and transaction.
- Open: register an incident without automatically claiming physical handover. Prevent new conflicting custody/transfer changes as soon as an active incident exists; cancellation of an unstarted report must be reasoned and audited. Start service only after an authorized user verifies availability or custody and records service assignment. Open -> In progress -> Resolved -> Closed. Resolved is pending verification, not permission to reallocate the resource. Reopen a resolution with a reason; no destructive history edits.
- For MVP start, allow AVAILABLE or stable ASSIGNED resources (one current accepted/issue-reported custody record; reject pending issuance, employee transfer or return). IN_TRANSFER, RETIRED and already IN_MAINTENANCE resources are ineligible. Lost is a distinct case: block allocation, do not claim physical service or automatically make it available. Found/verified recovery may restore the prior valid custody state; retirement of an assigned lost asset requires a separately approved disposal and custody-closure flow. Do not simulate a physical return.
- Start service: require explicit confirmation and atomically reserve resource as IN_MAINTENANCE, preserve prior status and current assignment identity, and record an event. For assigned assets, preserve accountability while recording service handoff; do not delete or close assignment merely because maintenance starts. While reserved or an open incident exists, block new issues, employee transfers, return requests/verification and resource edits that would alter lifecycle/custody; guard the actual API transaction paths, not only buttons. Keep historical custody visible in Resources and enforce department scope even under IN_MAINTENANCE. Ensure branch/department/user administrative changes cannot invalidate active incident/custody scope.
- Resolve: accountable assignee or authorized scoped manager records outcome, verified condition, required resolution notes, optional private evidence and permitted cost data. Close: authorized scoped manager verifies outcome and restoration; require distinct resolver/verifier where staffing permits (proposed policy, to confirm). Restore AVAILABLE if previously available; ASSIGNED only if the preserved custody still exists and is valid. If inconsistent, block closure and require explicit reconciliation. Do not auto-retire assets or fabricate a new assignment.
- Pending approval and Under review remain deferred until the approval/cost policy is agreed; do not offer nonfunctional actions or invent automatic approval.
- Every state change records actor, time, reason, prior/new state, and resource lifecycle audit in the same transaction. Use serializable transactions or conditional writes and reject stale state with 409. Never silently overwrite concurrent changes.

## Preventive schedules (proposed)
- Link a real resource or explicitly scoped resource selection, task, frequency, next service date, responsible user and active flag. Monthly/quarterly/half-year/yearly or custom interval; validate dates and intervals.
- Scheduled, Due soon (within 30 days), Overdue derived from next due date. Manual Start service creates an incident through the same eligibility rules; manual verified completion advances next due date. No automated work generation or reminder claims before shared notification service is connected. Avoid duplicate scheduled incidents and preserve service history.

## Repair expenses (proposed)
- Distinguish estimated from actual service cost; optional vendor, invoice reference, currency GEL/USD/EUR and expense date. Zero is a valid actual cost; unknown is null. Store Decimal values, preserve currency; show separate currency subtotals, never add USD/EUR to GEL or fabricate FX.
- Finance will consume recorded actual costs without double-entry duplication; no payment, exchange rate, depreciation or purchase approval execution in this increment.

## Implementation plan
1. Add additive Prisma migration: MaintenanceIncident, MaintenanceEvent, private evidence, preventive schedule and repair expense data; stable IDs, foreign keys/indexes and partial unique index for active incidents. No seeded samples.
2. Implement authenticated maintenance API, scope helpers, state transitions and private validated attachments, including maximum sizes and authenticated attachment download; record events atomically. Add guards to existing assignment, transfer, resource and relevant administration mutations. Keep custody display and department access correct throughout service.
3. Connect existing four-tab frontend, real lookups, forms, detail drawers, filters, KPI counts, permission-aware CSV export; respect AGENTS.md and shared components. No changes to unrelated UI.
4. Test migration, build, typecheck and automated lifecycle tests before staging; use backed-up staging database, not production. Open a draft PR for review; merge only after owner approval.

## Acceptance checklist
- Create incident against available asset; confirm it is not newly assignable or transferable while active; complete service and restore AVAILABLE; refresh persistence and audit.
- Create incident on accepted assigned asset; retain custodian and department visibility while under maintenance; reject return/transfer during service; close and restore ASSIGNED without duplicate assignment.
- Reject pending receipt/return/employee transfer, branch transfer, retired resource, duplicate active report, stale concurrent transition and cross-branch/department access.
- Verify required photo, attachment MIME/size validation and authorization, scoped assignee selection, My work and evidence downloads.
- Verify lost asset is never restored automatically; test found case; no silent retirement.
- Verify schedule due/overdue status, manual incident linkage, no duplicate start and next due date after verified closure.
- Verify zero and nonzero costs, currency totals, finance permission redaction, CSV access and audit.
- Verify non-login Employee, central administrator, branch manager, department lead and unauthorized roles; no regression to Resources, Assignments, Transfers, Approvals, Inventory, Licenses.
- Verify build and tests with npm ci, npm run db:generate, npm run db:deploy -w @gspace/api (staging only), npm run typecheck, npm run build, npm run test -w @gspace/api.

## Decisions requiring owner review
- Whether to reserve at report or start; recommended report blocks competing mutations, start changes Resource.status.
- Separate verification actor, handling of lost/irreparable assigned assets, who may record maintenance costs, and schedule recurrence policy.
- Preserve current authorization model unless a specific permission change is approved. Automatic notifications, approval integration and finance posting are deferred.

## Implementation increment (2026-12-01)

- Authenticated incidents, start/resolve/reopen/close/cancel, evidence, CSV, scoped people, preventive plans and actual/estimated expense fields are now implemented on the feature branch. An open report blocks competing writes; service start transitions to IN_MAINTENANCE. Resource and custody database guards complement API checks. Historical incidents record the original location; non-central visibility additionally requires the current resource scope, so history is central-only after a cross-scope move.
- Lost incident uses the same reservation status but labels service start as investigation; physical recovery must be confirmed explicitly. Damaged/Poor condition cannot be released; disposal remains deferred. Same actor may verify closure (separate explicit audited confirmation) for small teams. No separate approval, automatic reminders, retirement or cost posting. Evidence is photo-only. Costs are limited to finance.view/edit; no vendor accounts. Schedule creation and manual initiation are live; recurrence is measured from verified completion. Schedule editing/deactivation, historical scope access after transfer, detailed cost corrections, pagination and dedicated maintenance automated integration tests remain follow-up work. Existing prototype source files are no longer rendered by MaintenancePage.
- Do not treat this as accepted until migrations, CI and staging tests pass. The branch must remain unmerged until owner approval.
