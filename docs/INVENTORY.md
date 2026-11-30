# Inventory — connected consumables MVP

Feature branch only. Do not merge without owner approval.

## Rules
- Individually tracked assets remain in Resources, Assignments and Transfers. Inventory stock records are independent quantities per storage location and item/unit, with a permanent STK code. Register at zero; receive initial quantities as a separate audited movement. No sample data is seeded.
- Locations belong to an active classified physical branch and optionally an active OFFICE department. Department Leads may only create and operate within their led departments; Branch Managers and other non-central permission holders are limited to their branch. System/Company Administrators with inventory.manage operate across branches. No employee login.
- Receipt increases stock; issue decreases stock and requires an active recipient in the same branch and (if allocated) department. Corrections specify the actual counted quantity, not the difference. All movements require a reason, whole-number quantities and nonnegative balances. Transactions atomically save balance, append-only movement and security audit; concurrent conflicts return 409. Minimum is editable independently and audited. Zero balance is shown as out of stock even if minimum is zero.
- CSV export additionally requires reports.export and validates every selected ID against server scope; spreadsheet formulas are escaped. Shared filters apply to loaded results. History loads the latest 200 scoped events; total is shown. No scheduled notifications, inventory-to-inventory transfers, asset count sessions, normalized cross-location SKU catalog, or finance posting yet. These require additional reviewed workflow decisions. No delete or relocation API in this increment.
- UTC calendar month is used for issue-operation count. KPI counts reflect the authenticated scope, not UI filters.
- Existing asset data is not migrated or changed. The additive migration creates only inventory tables and indexes.

## Staging acceptance
Back up staging DB, then npm ci; npm run db:generate; npm run db:deploy -w @gspace/api; npm run typecheck; npm run build; npm run test -w @gspace/api; npm run dev.
Test a classified store and office departments with separate accounts. Add a location, register stock at zero, receive 100, issue 30 to an eligible employee, count 65, set minimum to 70. Check history deltas +100/-30/-5, before/after balances and low stock. Reject issue of 66, zero receipt, cross-branch recipient and cross-department IDs, duplicate location/item, and concurrent oversell. Check branch/department filters, export permissions, refresh persistence, and unchanged Resources/Assignments/Transfers. Verify security audit entries and no write on rejected requests. Do not run CI fixtures on populated staging data.
