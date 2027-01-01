# Test report — WIP

**Passed:** production asset build; 212/212 unit tests; focused MRR receipt PDF and monthly finance PDF checks; 15 changed Nunjucks templates compiled; changed route syntax checks and `git diff --check`.

**Failed / blocked:** database integration and role-based browser checks are unavailable because the local PostgreSQL test endpoint is not reachable. The configured integration runner resets its dedicated test database, so it was not redirected to any school database. Browser screenshots, PDF/ZIP route downloads, Safaricom sandbox callbacks, and live access-control flows remain unverified.

**Push/deploy:** WIP branch `wip/2026-12-31` was pushed to `origin`. At the user's later explicit request, implementation commit `40f57d4` was deployed to the `demoschool` production project; Vercel reports deployment `dpl_FJWrYWm9U5DeM9eVsdGbT8sKUSpt` as `READY` and assigned the `demoschool-lime.vercel.app` alias. This is live despite the integration/E2E gaps listed below.

**Defaults for Kennedy to review:** receipt motto rendered as “Hard Work Pays” while the supplied crest image appears to say “HARD WORKS PAYS”; separate fee invoice creation is not implemented because the current database has fee schedules and receipts but no invoice entity; staff temporary password remains generated and shown once; the current leave schema has no attachment field; the M-Pesa credentials are configured in Vercel but no sandbox payment was run.

## Commands

| Command / check | Result | Notes |
| --- | --- | --- |
| `npm run build` | Pass | `scripts/build-assets.js` completed. |
| `npx vitest run tests/unit --reporter=dot` | Pass | 37 files, 212 tests. |
| `npx vitest run tests/unit/monthly_finance_report_pdf.test.js tests/unit/receipt.test.js tests/unit/receipt_pdf.test.js --reporter=dot` | Pass | 3 files, 5 tests. |
| Changed route `node --check` commands | Pass | Finance, exams, leave, staff, welfare and lesson-plan route sources parsed. |
| Nunjucks template compile check | Pass | 15 changed templates/layouts compiled, including the receipt view. |
| `git diff --check` | Pass | No whitespace errors. |
| `npm test -- --reporter=dot` | Blocked | Local PostgreSQL test endpoint was unavailable. No remote/school DB was used. |
| Playwright role E2E / phone-width / screen-reader wizard checks | Not run | Requires seeded app/browser sessions and local DB. |
| Live M-Pesa sandbox callback | Not run | Credentials are present in Vercel, but no authorized test phone transaction was initiated. |

## Wizard coverage status

Converted: exam setup, lesson-plan creation, welfare loan/advance, leave request, fee payment/receipt, diary message, and anonymous feedback. Admissions and staff account creation remain full forms per the user's direction. The exact scope and rationale are in `docs/decisions.md`.

Not converted: curriculum upload, schemes / records of work, other unreviewed multi-field forms. A distinct fee-invoice wizard is blocked by the current absence of a fee-invoice data model and create route. These are incomplete requirements, not passing tests.

Required wizard behavior still lacking dedicated automated browser assertions: Back value retention; closing before Confirm; dynamic option matching for at least two class/subject choices; direct request step skipping; keyboard/screen-reader operation; modal behavior at phone width. The markup keeps all steps and a normal submit button available without JavaScript, and the controller validates the current step and advances focus when JavaScript is enabled.

## Follow-up verification — 2026-12-31

The focused database integration run against the isolated local test database passed all six tests: learner print-slip/full-form and admission ZIP; monthly finance PDF and daily receipt ZIP; multi-section fee payment plus wizard step-skipping rejection; parent child overview; Welfare Chair totals; and Head Teacher leave approval. The user also confirmed a live production M-Pesa prompt, successful payment, and printed receipt. The full integration suite was attempted earlier and remains non-clean because several assertions still target superseded UI wording/layout. No production database was reset or written by these tests.

The parent dashboard report-card query was corrected by removing an invalid `DISTINCT`/`GROUP BY` combination. Wizard step completion is now tracked server-side for the converted flows. M-Pesa still needs an authorized live sandbox payment/callback; fixed-shell background navigation and full browser accessibility/mobile wizard checks remain open.

## Feature-branch verification — 2027-01-01

The checks below supersede the earlier blocked integration and browser checks for the focused attendance, admission, payment wizard, and login changes in `fix/register-admission-wizard`.

| Check | Result |
| --- | --- |
| `tests/integration/attendance_rules.test.js` | 9 passed |
| `tests/integration/remaining_workflows.test.js` | 11 passed |
| `tests/integration/admission_uploads.test.js` | 3 passed |
| Combined focused integration run | 23 passed; no unhandled errors |
| `tests/e2e/payment_modal.spec.js` | 2 passed: Mobile Chrome 375px and Desktop Chrome 1280px |
| `npm run build` | Passed |

The admission form remains a full form as requested; the payment flow uses a three-step server-validated wizard. Browser checks cover modal closing without writes, Back preserving the entered amount, accessible focus restoration, and password-to-TOTP card replacement without a full-page navigation. Admission upload checks mock only private storage in-process and cover valid files, invalid MIME, and corrupt image data. The integration runner reset and seeded only the local dedicated test database.

The school previously confirmed the real M-Pesa success path. This branch verification did not send another Safaricom prompt or simulate a real decline/no-response callback. The interface handles paid, failed, and timeout states, and surfaces the receipt link when callback status confirms payment. These results do not claim a whole-system role-by-role sweep or screen-reader audit.
