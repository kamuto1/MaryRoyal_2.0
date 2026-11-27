# Mary Royal School System Audit

Audit date: 2026-11-23. Scope: source, migrations, app configuration, available test results, and a focused review of authentication, session handling, uploads, curriculum AI, and the existing module routes. This is a repository review; no production database or deployment was accessed.

## System found

- Server rendered Node.js application using Express 4, Nunjucks, PostgreSQL, and Supabase-compatible SQL migrations.
- Session authentication uses `express-session` with a PostgreSQL store. SQL application queries run under `mrs_app` with transaction-local user context for PostgreSQL RLS.
- The project has 21 route modules, 47 ordered migrations, templates and static assets, unit and integration suites, and Playwright browser tests.
- Implemented areas include learner and staff records, classes, attendance, curriculum imports and approvals, schemes, lesson plans, exams, fees and receipts, payroll, leave, welfare, parent communication, complaints, and audits.

## Changes made in this pass

- Closed the privileged-route TOTP bypass by enforcing verification in shared authentication middleware; removed both demo skip endpoints and changed logout to POST.
- Rotated the session identifier after successful password verification and rejected unsafe redirect targets.
- Required a strong configured `SESSION_SECRET` in production and replaced the development fallback with a per-process random value.
- Added same-origin checks for state-changing browser requests and restricted upload serving to authenticated, onboarded sessions.
- Replaced the fixed learner password with a random one-time credential, forced change on first sign-in, and exposed it once to authorised admission staff.
- Redesigned sign-in as a mobile-responsive, school-branded split layout using the requested motto.
- The curriculum workflow uses deterministic document extraction, approved database search, and template-based planning; it makes no model or hosted AI calls.

## Material gaps

- Role, RLS, authentication and integration coverage passed on a newly created isolated local database; a final full rerun had one load-related timeout, which passed when isolated. The configured `postgres` database was not changed.
- The isolated demo database has no imported KICD corpus, so two full population/archive checks are skipped until the school's curriculum import is available. No curriculum was fabricated or auto-approved.
- The demo seed requires `ALLOW_DEMO_SEED=true` and refuses to run when `NODE_ENV=production`; staging guidance does not load demo credentials.
- `npm audit --omit=dev` reports zero production dependency vulnerabilities after replacing `xlsx` with ExcelJS. The full audit still reports advisories in development-only Vitest/Vite tooling.
- Browser verification covered the redesigned login and one privileged head-teacher 2FA/print flow. The full Playwright crawl and production performance checks remain outstanding.
- Production deployment, a real backup/restore, live M-Pesa, SMS, and the full curriculum end-to-end workflow remain unverified or externally dependent.

See the detailed architecture, database, security, performance, UX, implementation, and testing reports in this directory.
