# Route and workflow audit

Audit scope for this change set: prior user-reported issues, receipt routes, monthly finance report PDF, M-Pesa prompt/status flow, learner admission print routes, and selected compact sequential data-entry forms. This is not a completed every-role crawl; routes requiring authenticated seeded users were not exercised in a browser during this pass.

| Page / route | Role | Action | Expected | Observed / evidence | Severity | Fixed in commit |
| --- | --- | --- | --- | --- | --- | --- |
| `/finance/receipts/:receiptNo` and `/pdf` | Finance staff, parent, learner | View/download receipt | Same MRR sample layout; access limited to staff or linked learner | Shared Nunjucks/PDF receipt renderer and parent/learner ownership checks are in source. Receipt PDF unit test passes; route-level access and rendered page still need seeded DB/browser verification. | High | WIP commit `553fd59` |
| `/finance/reports/monthly/:year/:month/pdf` | Director, Accountant, authorized finance roles | Download monthly report | Valid one-page report for empty/single payment month; paginated for larger months | Unit test parses empty and one-payment output as a one-page PDF. Live report download remains unverified. | High | WIP commit `553fd59` |
| `/finance/payments/receipts.zip` | Director, Accountant, Developer | Download a day's receipt PDFs | One PDF per receipt in a dated ZIP | Route uses the shared MRR renderer and learner name + receipt number filename. ZIP download still needs route-level verification. | Medium | WIP commit `553fd59` |
| `/finance/mpesa/prompt` and parent statement | Finance staff, parent | Send prompt, wait, receive result | Visible pending, success/receipt or failure/no-response state | UI polls and exposes result states; Vercel production variable names exist and credential variables remain encrypted. No Safaricom sandbox callback was executed. | High | WIP commit `553fd59` |
| `/learners/:id/print-form` | Admission roles | Open / print full form | Render professional form without 500 | Route and template were inspected; no recent runtime errors were found in the 30-minute production error window. The old quote reference is outside retained logs and was not reproduced against seeded data. | High | WIP commit `553fd59` |
| `/learners/admission-forms.zip` | Admission roles | Download all admission forms | ZIP with an individual form for each learner | Existing route uses the admission PDF generator and learner-specific filename. Download and permission matrix remain unverified. | Medium | WIP commit `553fd59` |
| Admission form | Secretary / admission roles | Enter details, save draft, upload, submit | Complete learner and family form | Kept as the existing full form per user direction. Admission submit and file-upload workflows remain unverified against seeded data. | High | WIP commit `553fd59` |
| Staff account form | Director, Head Teacher, Developer | Create staff | Server-validated account creation | Kept as the existing full form per user direction. No account was created in a seeded test DB. | High | WIP commit `553fd59` |
| Exam setup wizard | Deputy, Head Teacher, Senior Teacher, Director | Create exam | Server-validated setup and review | Three wizard steps and validation endpoint are present. Class/subject selection occurs in mark-entry sessions in the current data model. DB flow not run. | High | WIP commit `553fd59` |
| Lesson plan wizard | Teaching / academic roles | Choose class, subject, approved lesson | Server loads dependent options for each choice | Server-backed subject and approved lesson options were added; final database flow was not run. | High | WIP commit `553fd59` |
| Welfare application wizard | Welfare member | Apply for loan / advance | Apply configured caps and review | Three steps and server cap checks are present; DB workflow not run. | High | WIP commit `553fd59` |
| Leave request wizard | Staff | Submit leave | Validate dates, reasons and annual days | Three steps and server validation are present; Head Teacher approval flow was not exercised. | High | WIP commit `553fd59` |
| Diary compose wizard | Diary sender | Select recipients and send | Validate target permission and review before recipient preview | Three steps and server authorization/content validation are present; parent-thread and final send flows not exercised. | High | WIP commit `553fd59` |
| Anonymous feedback wizard | Any user | Submit feedback | One-step shared form with server validation | One-step wizard added. Anonymous DB write and admin notification were not exercised. | Medium | WIP commit `553fd59` |
| Remaining forms and roles | All ten roles | Crawl every route/action | No broken link, blank page, server error, permission leak | Not completed. See `docs/decisions.md` for workflows not yet converted and `docs/test/test-report.md` for test limits. | Blocker | — |

## Production observations

- Vercel reported no runtime errors in the last 30 minutes at audit time. This does not prove older learner-print requests succeeded.
- Vercel listed the M-Pesa production environment variable names. Secret values were not decrypted or printed.
- No live production deployment was made from this worktree.

## Follow-up status — 2026-12-31

A focused integration suite passed the learner document/ZIP, finance report/receipt ZIP, multi-section payment, parent learner overview, Welfare Chair totals, and Head Teacher leave approval checks. The user confirmed the live production M-Pesa prompt, successful payment, and printed receipt. The parent learner dashboard query no longer uses the invalid `SELECT DISTINCT` grouping form that caused PostgreSQL to reject the report-card subquery.

Server-side wizard sequence enforcement now applies to fee recording, exams, lesson plans, welfare applications, leave requests, diary compose, and anonymous feedback. Admission and staff creation remain full forms per the user's direction. Full all-role crawling, browser-driven accessibility and responsive wizard checks, fixed-shell partial navigation, and a declined/no-response M-Pesa callback are still not verified. These remain explicit follow-up gaps; this report does not claim full-system certification.
