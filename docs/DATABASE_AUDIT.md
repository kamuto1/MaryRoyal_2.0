# Database Audit

## Current design

The database is PostgreSQL. Ordered SQL migrations provide the authoritative schema and permissions. The application normally enters through `mrs_app`, sets a transaction-local principal, and depends on RLS policies for record access. Authentication bookkeeping uses the privileged pool before a session principal exists.

Migration files are present through `047_upload_insert_roles_only.sql`. Existing schema areas cover profiles, learners and guardians, classes and subjects, attendance, curriculum sources/items, schemes and lesson plans, exams/marks, fees/payments/receipts, payroll, leave, welfare, messages, notifications, complaints, admissions, and audit records.

## Findings and handling

- Existing application queries predominantly use `$n` parameters; values are not interpolated into SQL. Dynamic SQL in reviewed learner search uses numeric placeholders and fixed sort-column allowlists.
- `transaction()` supplies atomic workflows where used, including learner admission and finance workflows. Review every route before assuming every multi-write workflow uses it.
- RLS is present across core and later-added tables. This pass did not prove every policy with a live matrix because local test accounts are absent.
- No database migration was added in this pass. Existing school records and production data were not changed.
- The current integration environment lacks test profiles and the curriculum dataset expected by population tests; a safe isolated fixture database is required for full verification.

## Migration and backup safety

`src/db/migrate.js` applies unapplied SQL files in lexical order and records each successful migration. It does not provide down migrations. Review SQL and take a verified backup before applying to a non-disposable database. Follow `RESTORE.md`; use a separate restore target and verify record counts before switching application traffic.
