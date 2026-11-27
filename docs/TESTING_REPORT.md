# Testing Report

Date: 2026-11-23.

## Verified in this pass

- `npx vitest run tests/unit`: **20 test files passed; 135 tests passed**.
- A full `npm test` run against a separate local PostgreSQL database passed **457 tests across 55 files; 2 skipped; 0 failed** before the CSV parser case was added.
- The final full rerun after CSV support passed 457 tests and skipped 2; one lesson-assistant test exceeded the 20-second timeout under load. That test passed when rerun alone in 3.65 seconds. Excel/CSV unit tests and marks-import integration tests also passed after the parser change.
- The two skips are full curriculum population checks; the disposable demo database does not contain imported KICD curriculum source data.
- Marks imports accept `.xlsx` and `.csv`; legacy binary `.xls` was removed with the vulnerable parser.
- `npx playwright test tests/e2e/login_redesign.spec.js`: **2 passed** (Mobile Chrome at 375px and Desktop Chrome at 1280px). The test checked school branding, labels, split layout, and zero horizontal overflow on mobile.
- A headteacher print-page browser smoke test passed through the real 2FA verification flow.
- Node syntax checks and `git diff --check` passed for the changes in this pass.

## Full suite

The configured `postgres` database was left untouched. Migrations and the demo seed ran on a separately named local test database. Test login helpers now complete genuine TOTP setup or verification; browser checks use the same protected flow.

The full Playwright suite has not been run. Browser coverage in this pass was limited to the redesigned login layouts and one headteacher authentication/print smoke test.

## Dependency scan

`npm audit --omit=dev` reports **zero production dependency vulnerabilities** after replacing `xlsx` with ExcelJS and pinning its transitive `uuid` dependency to a patched release. `npm audit` still reports six moderate/high/critical advisories in development-only Vitest/Vite tooling; the available suggested fix is a breaking Vitest major upgrade and was not applied in this pass.
