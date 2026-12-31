# Workflow decisions

## Multi-step wizard rollout

The shared SSR wizard controls and plain JavaScript controller are in `src/views-v2/partials/wizard-controls.njk` and `public/v2/js/wizard.js`. Final writes remain ordinary server POSTs. Step-validation endpoints do not write records. Without JavaScript, all fields remain visible and the normal server form submission still works.

| Workflow | Status | Decision / validation |
| --- | --- | --- |
| Admission | Kept as full form | Admissions remain a complete multi-section form because they collect extensive learner, guardian, health and document information. The existing explicit Save Draft and Submit actions remain. It does not use the small sequential wizard. |
| Staff account creation | Kept as full form | Staff creation stays a direct full form because the small wizard is unnecessary for this account setup flow. Server-side final validation remains authoritative; temporary credentials are shown once after creation. |
| Exam setup | Converted | Three steps: assessment details, scoring, review. Class/subject assignment is not part of the existing exam setup model; those are selected when opening a mark-entry session. The school EE1–BE2 scale is displayed and existing grading logic remains authoritative. |
| Lesson plan assistant | Converted | Four steps: class, subject, approved lesson/date, review. Server validation loads subject options after class selection and approved Curriculum Assistant lessons after subject selection. The existing final create handler validates the lesson again. |
| Welfare loan / advance | Converted | Three steps: type, amount/purpose, review. Server step validation checks the advance cap/outstanding advance and the available loan limit; the final POST repeats the business rules. |
| Leave request | Converted | Three steps: type/dates, reason, review. Annual leave limits and dates are checked on the server before continuing and again on submit. There is no attachment field in the current leave request schema, so attachments are not collected. |
| Secretary fee payment / receipt | Converted | Three steps: learner, payment details, review. Active learner, amount, date, method, and fee section are server-validated. Confirm records the payment and issues the receipt. |
| Fee invoice | Not converted | The current application has fee schedules and receipts but no separate invoice-create workflow. Do not treat a payment receipt as an invoice. |
| Curriculum upload | Not converted | Upload currently validates and stores the source file in one server action. The extraction preview/approval flow is a separate process and needs a draft upload record to safely span steps. |
| Diary message | Converted | Three steps: audience, message, review. Server validation checks class/learner authorization and message content before advancing. Confirm opens the existing recipient preview; the separate final send action remains explicit. |
| Anonymous feedback | Converted | One-step shared wizard with server validation. Submission continues to avoid storing the sender identity. |
| Schemes / records of work | Not converted | Scheme creation and record submission are currently separate screens. They need review of their existing approval and curriculum-linking paths before conversion. |
| Other create/edit forms | Not yet inventoried | The remaining forms still require a page-by-page audit. Use a wizard for compact, sequential data-entry tasks where choices depend on earlier answers; keep long forms such as admissions and staff creation as full forms. |

## Receipt and environment defaults

- Receipts use the attached MRR sample's school title, contact line, royal-blue hierarchy, fee particulars, totals, notice, endorsement lines and generated timestamp in the shared screen/print/PDF renderer. The motto text is rendered as “Hard Work Pays”; the supplied crest itself appears to say “HARD WORKS PAYS”, so the school should verify the artwork before replacing the logo asset.
- The source database has no separate fee-invoice entity or invoice-create route. The fee-structure editor remains the existing fee setup workflow; a new invoice wizard cannot be safely added as a receipt-only form.
- Vercel production has M-Pesa sandbox environment variables configured with secret visibility for credential fields. The values remain encrypted and were not read. The user has confirmed the live success path: prompt sent, payment completed, and receipt printed. A separate declined/no-response callback remains unverified.
- Local database integration testing uses a dedicated `mrs_codex_test_*` database and never the configured school database.

## Wizard interaction rules

- A step-validation request only validates submitted values and may return dependent options; it never creates or updates a record.
- Back changes only the visible step. Values remain in the same HTML form.
- Confirm is the first wizard action that submits a create or change-record form.
- The final POST validates all values again and rejects direct requests that bypass intermediate steps.
- Native form controls remain the no-JavaScript fallback.

## Verification status (2026-12-31)

- The targeted database integration suite passes six checks covering learner print/full-form views, named admission ZIP, monthly finance PDF, daily receipt ZIP, multi-section payment recording, parent learner dashboard, Welfare Chair totals, and Head Teacher leave approval.
- Wizard progression is recorded in the server session for fee payment, exam setup, lesson plans, welfare applications, leave requests, diary compose, and anonymous feedback. Final requests carrying a wizard marker are rejected until earlier steps pass server validation. Ordinary no-JavaScript form submissions remain available and still receive complete final validation.
- A full integration-suite run was not clean; multiple older UI assertions expect obsolete text/layout. Wizard Back-value retention and keyboard/screen-reader/phone-width behavior still need browser automation. Actual M-Pesa success/failure still needs a sandbox phone and callback. Fixed-shell navigation has not been converted to partial page updates.

## Fee section selection and desktop density

- Fee payment entry supports any combination of Tuition, Uniform, Food, Transport, Activity and Other, including a select-all choice. The entered amount remains one payment row and is associated with the selected sections as a readable comma-separated value. This preserves one receipt per payment and compatibility with existing payment history. The server rejects empty or invalid section selections; older callers with a single `fee_section` value remain supported.
- Desktop presentation uses a smaller content width, top bar, sidebar and type scale, and a more compact workspace dialog. These overrides apply only at desktop widths; mobile sizing and navigation remain on the existing rules.
