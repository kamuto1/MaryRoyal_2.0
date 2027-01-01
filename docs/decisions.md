# Workflow decisions

## Multi-step wizard rollout

The shared SSR wizard controls and plain JavaScript controller are in `src/views-v2/partials/wizard-controls.njk` and `public/v2/js/wizard.js`. Final writes remain ordinary server POSTs. Step-validation endpoints do not write records. Without JavaScript, all fields remain visible and the normal server form submission still works.

| Workflow | Status | Decision / validation |
| --- | --- | --- |
| Admission | Kept as a full form | The user explicitly excluded the admission form from wizard conversion. It remains one complete server-rendered form with draft autosave, file uploads, inline field errors and a separate final Submit action; the learner account is created only on submit. |
| Staff account creation | Kept as full form | Staff creation stays a direct full form because the small wizard is unnecessary for this account setup flow. Server-side final validation remains authoritative; temporary credentials are shown once after creation. |
| Exam setup | Converted | Three steps: assessment details, scoring, review. Class/subject assignment is not part of the existing exam setup model; those are selected when opening a mark-entry session. The school EE1–BE2 scale is displayed and existing grading logic remains authoritative. |
| Lesson plan assistant | Converted | Four steps: class, subject, approved lesson/date, review. Server validation loads subject options after class selection and approved Curriculum Assistant lessons after subject selection. The existing final create handler validates the lesson again. |
| Welfare loan / advance | Converted | Three steps: type, amount/purpose, review. Server step validation checks the advance cap/outstanding advance and the available loan limit; the final POST repeats the business rules. |
| Leave request | Converted | Three steps: type/dates, reason, review. Annual leave limits and dates are checked on the server before continuing and again on submit. There is no attachment field in the current leave request schema, so attachments are not collected. |
| Secretary fee payment / receipt | Converted | Three server-validated steps: learner, payment details, review. Confirm now validates Step 3 on the server before recording. The Finance action extracts only the wizard form into a single dialog. Closing the dialog writes nothing; M-Pesa uses the same dialog body and has a Back path. Confirm records the payment and issues the receipt. |
| Fee invoice | Not converted | The current application has fee schedules and receipts but no separate invoice-create workflow. Do not treat a payment receipt as an invoice. |
| Curriculum upload | Not converted | Upload currently validates and stores the source file in one server action. The extraction preview/approval flow is a separate process and needs a draft upload record to safely span steps. |
| Diary message | Converted | Three steps: audience, message, review. Server validation checks class/learner authorization and message content before advancing. Confirm opens the existing recipient preview; the separate final send action remains explicit. |
| Anonymous feedback | Converted | One-step shared wizard with server validation. Submission continues to avoid storing the sender identity. |
| Schemes / records of work | Not converted | Scheme creation and record submission are currently separate screens. They need review of their existing approval and curriculum-linking paths before conversion. |
| Other create/edit forms | Existing conversions retained | Staff account creation remains a full form because the user explicitly excluded staff from the wizard request and all fields are visible together. Exam setup, lesson plans, welfare, leave, diary and anonymous feedback already use the shared controller. Scheme work remains on separate linked creation/review screens. |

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

## Verification status

- Focused local database checks: 23 passed across attendance, learner/admission, upload, finance receipt, parent dashboard, welfare and leave workflows. The database runner reset only its local dedicated test database.
- Payment-modal browser check: 2 passed in Mobile Chrome (375px) and Desktop Chrome (1280px), including one dialog shell, close paths, focus restoration, Back retaining entered amount, and the compact password-to-TOTP transition without a full-page navigation.
- Build: `npm run build` passed. Generated legacy minified assets were restored because this branch edits the directly served V2 assets and source templates.
- The M-Pesa UI has success, failure, review and no-response states and exposes the issued receipt after callback confirmation. This verification did not issue another external Safaricom prompt; the school previously confirmed the real sandbox success path. A real declined/no-response callback remains unverified here.
- Screenshots from the responsive modal run are in `docs/screens/`.

## Fee section selection and desktop density

- Fee payment entry supports any combination of Tuition, Uniform, Food, Transport, Activity and Other, including a select-all choice. The entered amount remains one payment row and is associated with the selected sections as a readable comma-separated value. This preserves one receipt per payment and compatibility with existing payment history. The server rejects empty or invalid section selections; older callers with a single `fee_section` value remain supported.
- Desktop presentation uses a smaller content width, top bar, sidebar and type scale, and a more compact workspace dialog. These overrides apply only at desktop widths; mobile sizing and navigation remain on the existing rules.

## Register and admission wizard follow-up (2027-01-01)

- Attendance has one default mark per learner (`present`) and accepts `present`, `absent`, `sick`, `late`, and `excused`. The responsive desktop/mobile controls mirror each other; form parsing tolerates their paired values only if they agree. A save upserts each learner for the existing class/date register. Confirmed dates return to the register with an inline locked-date notice.
- The attendance schema check was extended additively for Late and Excused. Existing attendance rows are retained.
- A register with no class learners cannot create learner marks; the existing empty state stays available.
- M-Pesa request completion is asynchronous. A staff prompt can remain pending for up to 4.5 minutes while callbacks update its state. A no-response result remains a failed attempt and is not recorded as a payment.
- Admission file uploads still use the project's configured private storage adapter. Integration tests replace only that adapter in-process with an in-memory mock; no live storage credentials are read or copied. Uploaded photos are checked as readable images before compression so invalid image bytes produce an inline field error instead of a 500.
- The payment modal is responsive with a 650px desktop maximum and a phone-width viewport height. It uses one top-level close button and retains wizard input values while switching to and from the M-Pesa form.
- Login pages are reduced on desktop. Successful password checks for TOTP users replace the login card with the verification card in place; the URL advances to the TOTP route while the page shell stays mounted. Server-rendered submission remains the fallback.
