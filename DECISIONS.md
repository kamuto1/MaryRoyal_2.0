# Decisions Log - New Mary Royal School System

## DEC-001: Architecture & Server Framework
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Use Express.js with Nunjucks templates and PostgreSQL via `pg` (Supabase Postgres compatible).
- **Reason**: Meets Section 4 requirements for server-rendered HTML pages, no client-side framework, ultra-low weight (<20KB CSS, <10KB JS), and fast response on 4G connections.

## DEC-002: PDF Generation Strategy
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Use print-ready HTML with standard `@media print` CSS stylesheets instead of heavy server-side PDF generators like Puppeteer/pdfkit.
- **Reason**: Explicitly instructed in Section 4 ("PDF output: print-ready HTML with a print stylesheet. Use the browser's print function. Do not generate PDFs server-side unless no other option works"). Zero server memory overhead, perfectly responsive, full client-side print fidelity on A4.

## DEC-003: Password Hashing Mechanism
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Use Postgres `pgcrypto` extension with `crypt(password, gen_salt('bf'))` inside the database.
- **Reason**: Supabase and local Postgres compatible, standard bcrypt security, avoids native node-gyp compilation issues on Windows environments.

## DEC-004: Two-Factor Authentication (TOTP)
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Use `otpauth` and `qrcode` libraries for TOTP generation and verification for Developer, Director, Head Teacher, and Accountant roles.
- **Reason**: Standard RFC 6238 implementation, works seamlessly with Google Authenticator and standard 2FA apps.

## DEC-005: Image Processing & Storage
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Use `sharp` to compress learner passport photos on upload to under 100 KB WebP/JPEG, and `multer` for multipart form handling.
- **Reason**: Required by Section 2 ("Learner photos are compressed on upload to under 100 KB").

## DEC-006: Excel Processing
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Use SheetJS (`xlsx`) for Excel mark imports and report exports.
- **Reason**: Meets Section 4 specification directly.

## DEC-007: Anonymous Feedback Privacy Protection
- **Date**: 2026-11-19
- Status: Active
- **Decision**: `feedback_submissions` table does NOT contain `user_id`, `ip_address`, or `device_id`. Rate limiting (5 per day per device) is enforced using a one-way daily-salted SHA-256 hash of User-Agent and subnet that cannot be reversed or linked back to a user.
- **Reason**: Required by Section 7.15 and Section 9 ("The stored record contains no user ID and no link to the sender. Do not store IP addresses or device identifiers").

## DEC-008: Missing Pilot Feedback PDF Handling
- **Date**: 2026-11-19
- Status: Active until the official PDF is supplied
- **Decision**: Since `/docs/pilot/feedback_from_MRS.pdf` was not present in the workspace, seed standard items reflecting the Mary Royal School requirements from the project specification into `pilot_feedback_items`, and provide an upload/seed endpoint for the official file when provided.
- **Reason**: Allows Phase 3 pilot report development and testing to complete without blocking the pipeline.
- **Expected date**: not known (owner to supply). Placeholder items are labelled in the pilot page until the official PDF is supplied.

## DEC-009: Curriculum Extraction using pdf-parse
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Use `pdf-parse` for text extraction from uploaded KICD curriculum design PDFs.
- **Reason**: Fast pure-JavaScript text extraction from standard PDF documents without external system binaries, allowing reliable extraction of Strands, Sub-strands, and Specific Learning Outcomes according to KICD formatting standards.

## DEC-010: BoardUI Design Language in the Existing SSR Stack
- **Date**: 2026-11-19
- Status: Active
- **Decision**: Keep the existing Express/Nunjucks server-rendered UI and apply the BoardUI visual language, semantic design tokens, and Remix Icon paths already vendored by the project. Do not install React, Tailwind, or browser-side BoardUI components.
- **Reason**: The Phase 2 build rules require server-rendered pages, JavaScript-disabled operation, no added framework, and low page weight. BoardUI's component registry targets React and Tailwind, so the existing SSR implementation preserves those constraints while using BoardUI-compatible icons and styling.

## DEC-011: Developer Payroll and Statutory Data Access (Owner Decision Default)
- **Date**: 2026-11-20
- Status: Owner decision required
- **Decision**: Restrict all payroll records (`staff_payroll` table, `/payroll` routes) and statutory fields (KRA PIN, NSSF number, SHA number, bank account details, basic salary) strictly to Director, Head Teacher, and Accountant. The Developer role is barred from viewing, querying, or editing payroll and statutory fields on `/payroll`, `/staff`, or anywhere in the system.
- **Reason**: Aligns server-side route checks (`canViewPayroll`, `STATUTORY_ROLES`) with the stricter Section 2 specification ("Developers cannot read payroll-private data") and the PostgreSQL RLS policy `staff_payroll_access`. Flagged as an open owner decision pending final institutional sign-off.
- **⚠ OWNER DECISION REQUIRED**: School owner must confirm whether Developer should ever access payroll data for debugging.

## DEC-012: Welfare Savings Scheme — No Encryption
- **Date**: 2026-11-20
- Status: Active
- **Decision**: The welfare savings scheme stores amounts, dates, and statuses only. No encryption is applied to welfare data. No `WELFARE_KEY` environment variable is needed. Any encryption helper that may have been scaffolded for a deprecated welfare-concern feature is left unused and not referenced in the welfare module.
- **Reason**: The spec explicitly states "Encryption is not needed. The savings scheme stores amounts, dates and statuses, not sensitive text. Do not wait for WELFARE_KEY."

## DEC-013: Welfare Loan Interest Rate — Not Set by Default (Owner Decision)
- **Date**: 2026-11-20
- Status: Owner decision required
- **Decision**: The `loan_interest_rate` key in `welfare_settings` is seeded with `value = NULL`. Loans cannot be created or approved until the Director sets a non-null rate. The route returns 400 "Loan interest rate has not been set. A Director must configure it before loans can be approved." when value is NULL.
- **Reason**: The spec states "Loan interest rate: not set by default. Loans cannot be approved until the Director sets it."
- **⚠ OWNER DECISION REQUIRED**: School Director must set the interest rate before the first loan can be processed.

## DEC-014: Welfare Advance Repayment Method
- **Date**: 2026-11-20
- Status: Owner decision required
- **Decision**: Advance repayment is recorded manually by the holder of the `record_welfare` privilege (or the Accountant). Payroll deduction is not used because the payroll module has not yet been audited (Stage E) to confirm it supports arbitrary deductions. This decision will be revisited after the Stage E payroll audit.
- **Reason**: The spec states "Use payroll deduction only if the payroll module already supports it. Record which applies."
- **⚠ OWNER DECISION REQUIRED**: After Stage E payroll audit, confirm whether payroll deduction should be enabled for advance repayments.

## DEC-015: Teacher-to-Parent Diary Rate Limits
- **Date**: 2026-11-20
- Status: Active
- **Decision**: Rate limits are 10 messages per sender per day and 3 grade-wide sends per sender per day. These are stored and checked in the application layer (not database triggers).
- **Reason**: The spec requires rate limits to prevent message flooding. Specific numbers not given in the spec; these defaults were chosen to balance communication with spam prevention.

## DEC-016: Fee Structure Authority Limited to Director and Head Teacher
- **Date**: 2026-11-20
- Status: Owner decision required
- **Decision**: Setting or editing fee structures (`POST /finance/structure` and `fee_structures` table) is strictly restricted to `director` and `head_teacher`. The Accountant records fee payments and issues sequential receipts (`REC-YYYY-0001`), but cannot alter term fee amounts. Developer and Teacher roles are strictly barred (403 Forbidden). Both server middleware (`canManageFees`) and PostgreSQL RLS policy `fee_structures_write` enforce this restriction.
- **Reason**: Follows Stage E Ground Rules ("fee structure editable only by Director and Head Teacher; Accountant records payments").


## DEC-017: Curriculum Design Uploads and Approval Gate
- **Date**: 2026-11-20
- Status: Superseded by DEC-040
- **Decision**: "Designs" refers specifically to official KICD curriculum design PDFs. The roles authorized to upload designs are `teacher`, `senior_teacher`, `deputy`, `head_teacher`, and `director`. All uploaded candidates remain in `pending` status until formally approved by the `head_teacher` (or developer).
- **Reason**: Aligns with Section 1.1 interpretation.
- **⚠️ OWNER DECISION RECORDED**: Confirmed default roles for curriculum uploads and approval hierarchy.

## DEC-018: Unified Notification System and Unread Navigation Badges
- **Date**: 2026-11-20
- Status: Active
- **Decision**: Every action outcomes notification renders as a single component box that automatically dismisses after exactly 5 seconds. Actions never generate duplicate or stacked alert banners. When an action generates an outcome for an affected user, a red notification dot appears beside the related navigation menu section and remains visible until that specific user navigates to and opens that section. Unread states are persisted per user.
- **Reason**: Mandated by Section 1.2 and Section 2 ("Replace every existing success message with one notification component... auto-dismisses after 5 seconds... red dot clears when user opens section").

## DEC-019: Secretary Fees View and Outstanding Balance Privacy
- **Date**: 2026-11-20
- Status: Active
- **Decision**: The Secretary role's finance view (`/finance`) displays Total Expected Fees, Total Collected Fees, and Daily Collection amount. The Secretary is strictly barred from viewing the school-wide Outstanding Balance aggregate. The Secretary retains full visibility into individual learner payment statuses, receipts, and fee balance indicators during learner admission and receipt printing.
- **Reason**: Aligns with Section 1.3 interpretation.

## DEC-020: Staff Welfare Savings Scheme Membership Eligibility
- **Date**: 2026-11-20
- Status: Active
- **Decision**: All staff accounts are eligible welfare members: `director`, `head_teacher`, `deputy`, `senior_teacher`, `teacher`, `staff` (non-teaching), `secretary`, and `accountant`. The `parent`, `learner`, and `developer` roles are strictly prohibited from enrolment.
- **Reason**: Aligns with Section 1.4 interpretation.

## DEC-021: Staff Information Visibility Scoping
- **Date**: 2026-11-20
- Status: Active
- **Decision**: `head_teacher` and `director` have full access to staff profiles including statutory (KRA, NSSF, SHA) and payroll data. `secretary` sees basic directory information only: full name, role, phone number, and email. `teacher` and other roles have zero access to the staff directory or staff profiles (403 Forbidden).
- **Reason**: Aligns with Section 1.5 interpretation.

## DEC-022: Teacher Learner and Guardian Information Scoping
- **Date**: 2026-11-20
- Status: Partly superseded by DEC-047. Teachers may view any class list and timetable read-only; learner profiles, marks, ratings and attendance remain limited to classes they teach or lead.
- **Decision**: `teacher` role has visibility into academic grades and exam marks only for learners enrolled in classes assigned to that teacher. For pastoral communication, teachers may view contact details (name, phone) of guardians linked to those learners. Teachers do not have access to full learner administrative profiles (e.g. birth certificate numbers, medical records, financial balances) or any staff information.
- **Reason**: Aligns with Section 1.6 interpretation.

## DEC-023: CBC Summative Grading Formula (8-Tier Standard)
- **Date**: 2026-11-20
- Status: Active
- **Decision**: All educational levels (lower primary, upper primary, junior school) use the exact 8-tier grading formula evaluated out of 100:
  `=IF(F5>=90,"EE1",IF(F5>=75,"EE2",IF(F5>=58,"ME1",IF(F5>=41,"ME2",IF(F5>=31,"AE1",IF(F5>=21,"AE2",IF(F5>=10,"BE1","BE2")))))))`
  Boundaries: >=90 EE1, >=75 EE2, >=58 ME1, >=41 ME2, >=31 AE1, >=21 AE2, >=10 BE1, <10 BE2.
  This grading formula applies to summative exams and report cards, while the separate CBC formative sub-strand rating scale (EE, ME, AE, BE) remains unchanged.
- **Reason**: Aligns with Section 1.7 and Section 10 interpretation.

## DEC-024: Automated AI Timetable Generation with Rule Enforcement
- **Date**: 2026-11-20
- Status: Active
- **Decision**: The timetable generation engine utilizes an AI drafting heuristic with deterministic constraint validation. Validation strictly verifies: (1) no teacher double-booked in overlapping periods, (2) no class scheduled for multiple subjects in the same period, (3) every subject receives its designated weekly periods from `class_subjects`, and (4) teachers do not exceed maximum consecutive teaching periods (default 3). Any invalid draft is rejected with explicit clash details. Manual edits are permitted and re-validated against the same rules.
- **Reason**: Aligns with Section 1.8 and Section 9 interpretation.

## DEC-025: Daily Register Compilation (10:00 AM EAT) and Kenyan Public Holidays
- **Date**: 2026-11-20
- Status: Active
- **Decision**: The daily school register is compiled every school day at 10:00 AM Africa/Nairobi time. A "Download due" indicator is displayed on the Secretary dashboard until downloaded, auditing the download date, user, and file type (Excel or printable A4). Compilation and download alerts are suppressed on weekends (Saturday, Sunday) and official Kenyan Public Holidays:
  - January 1: New Year's Day
  - Movable: Good Friday & Easter Monday
  - May 1: Labour Day
  - June 1: Madaraka Day
  - Movable: Idd-ul-Fitr & Idd-ul-Azha
  - October 10: Utamaduni Day
  - October 20: Mashujaa Day
  - December 12: Jamhuri Day
  - December 25: Christmas Day
  - December 26: Utumishi / Boxing Day
- **Reason**: Aligns with Section 8.6 interpretation.

## DEC-026: Developer Tools Removed; Schema Changes by Migration
- **Date**: 2026-11-21
- Status: Active
- **Decision**: The Developer raw SQL query runner and record editor have been removed from the Developer panel and from the routes (`/dev/query`, `/dev/edit` now redirect with an explanation and write an audit record). Schema changes are made only through `supabase/migrations/*.sql`; record changes go through audited application flows. The Developer dashboard shows aggregate counts only — no names, emails, phone numbers, amounts, payroll, welfare or message content.
- **Reason**: Owner direction in the completion task. The previous tools could display personal data and accept raw DDL.

## DEC-027: Developer Cannot Upload Curriculum Designs
- **Date**: 2026-11-21
- Status: Superseded by DEC-048. The Developer may upload official KICD documents only.
- **Decision**: Curriculum design uploads are permitted for Teacher, Senior Teacher, Deputy, Head Teacher and Director. Developer is refused (403). Every upload is saved with `status = 'pending'`, is visible only to its uploader and curriculum reviewers, and is hidden from teachers until the Head Teacher approves the source. The uploaded file is written to the local `uploads/curriculum/` directory and served by Express, not a Supabase Storage bucket.
- **Reason**: Owner default in section 11 and the upload fix in section 1.2. Local disk is the only configured storage; no external bucket exists or is contacted.

## DEC-028: Password Reset Limits and Permission Matrix
- **Date**: 2026-11-21
- Status: Active
- **Decision**: Developer may reset any account except Director; Director any account except Developer; Head Teacher may reset staff, teachers, deputy, senior teacher, secretary, accountant, learners and parents, but not Director, Developer or another Head Teacher. A reset generates a 16-character temporary password shown once with a copy button, forces a password change at next login, ends all sessions for the target, clears failed logins and lockout, and writes an audit record containing actor, target and time but never the password. Maximum 5 resets per acting user per 24 hours. Self-service "forgot password" is deliberately not built because no SMS or email gateway is configured.
- **Reason**: Section 3 of the completion task.

## DEC-029: KICD Assistant Privacy Allow-list
- **Date**: 2026-11-21
- Status: Active
- **Decision**: The AI provider may receive only grade, subject, sub-strand, approved KICD text, class size and the selected learner's rating. Names, admission numbers, health or special-needs information, guardian details, welfare/savings data, fee balances and diary messages are never included. With no `AI_API_KEY`, sub-strand retrieval and recommendations still work by rule and drafts are labelled as templates. Content outside approved KICD text returns "not found in KICD documents".
- **Reason**: Sections 4.2–4.6 of the completion task. See `docs/PRIVACY_NOTICE.md`.

## DEC-030: Secretary Staff Visibility
- **Date**: 2026-11-21
- Status: Active
- **Decision**: The Secretary's staff directory shows full name, role, phone number and email only. The status field has been removed from that view; statutory and payroll fields were never visible to the Secretary.
- **Reason**: Owner default in section 11 item 5.

## DEC-031: Visible One-Time Passwords for New Accounts
- **Date**: 2026-11-21
- Status: Active, extended by DEC-051 (forced change before any other page)
- **Decision**: When a teacher, other staff member or parent account is created, the system generates a 16-character temporary password and displays it once on a dedicated result screen with a copy button. It is never stored in plain text, is hashed with bcrypt, and the account must change it at next login. All existing sessions for a reset account are ended.
- **Reason**: Owner request to "see the password" while preserving the no-plaintext-storage rule.

## DEC-032: Class Teacher Privileges
- **Date**: 2026-11-21
- Status: Partly superseded by DEC-047. Every teacher may view any class list and timetable read-only; marking and data access remain limited to classes the teacher teaches or leads.
- **Decision**: Assigning a teacher as class teacher (via the staff create form) immediately grants register marking, class learner visibility, timetable access, exam/marks access and bulk report-card printing. Attendance register marking is restricted to the assigned class teacher; subject teachers keep marks entry but not register marking.
- **Reason**: Owner instruction that class-teacher privileges must open as soon as the Head Teacher makes the assignment.

## DEC-033: Parent Account Creation
- **Date**: 2026-11-21
- Status: Active
- **Decision**: Director, Head Teacher and Secretary may create parent accounts locally (`/accounts/new-parent`), optionally linking them to a learner by admission number. Self-service sign-up remains out of scope because no SMS/email verification gateway exists.
- **Reason**: Owner request that a parent can be given an account.

## DEC-034: Curriculum Population from Local KICD Text
- **Date**: 2026-11-21
- Status: Superseded by DEC-039. The 2,064 items were approved by a script, not a named reviewer, so the approval was not real.
- **Decision**: Every local KICD PDF is ingested into searchable chunks. Curriculum items for all 46 grade/subject groups are generated only from exact source text already stored in those chunks and are recorded as approved by the Head Teacher in the local demo database. No wording is invented. Subject labels are normalised to the school's subject register.
- **Reason**: Owner request to populate strands and sub-strands for all grades and subjects so every user who needs them sees them.

## DEC-035: Dependency Upgrade Boundaries
- **Date**: 2026-11-21
- Status: Active
- **Decision**: `dotenv` and `sharp` were upgraded within the available safe range. Express 5, Vitest 5, multer 2 and express-rate-limit 8 require breaking changes and were deferred. `xlsx` has no published security fix; the local-file import path remains the only use and is validated before parsing.
- **Reason**: Owner request to upgrade old dependencies without destabilising the verified system.

## DEC-036: Action Badges and Single Outcome Toast
- **Date**: 2026-11-22
- Status: Active
- **Decision**: Every actionable notification creates a persisted unread record for the responsible user(s). Navigation shows a red numbered badge on the section that needs action; the mobile More button shows a red dot. Success and error messages render as exactly one BoardUI-style toast at the top right, dismissed after 5 seconds.
- **Reason**: Owner instruction that receivers must see a red marker on the area needing fast action and that duplicate middle-of-page notifications must stop.

## DEC-037: Confirmed Registers and Approved Documents Are Locked
- **Date**: 2026-11-22
- Status: Partly superseded by DEC-041
- **Decision**: An attendance register becomes read-only once confirmed by Deputy/Head Teacher/Director. Approved or rejected schemes and lesson plans cannot be edited. Approved or declined welfare applications leave the approval queue and their action buttons are hidden.
- **Reason**: Owner requirement that approved documents, loans and registers must not be editable afterwards.

## DEC-039: Curriculum Approval Reverted
- **Date**: 2026-11-22
- Status: Active
- **Decision**: 2,064 curriculum items that had been approved by the bulk population script were returned to Pending. Their records and source text were kept. Column `approval_origin` records `script` for those rows. No script may set `approved_at`; approval must be recorded by a named Head Teacher or Developer with `approval_origin='human'`.
- **Reason**: Final-build requirement 1. The previous "approved" state was not a real review.

## DEC-040: KICD Upload Permissions
- **Date**: 2026-11-22
- Status: Superseded by DEC-048 and DEC-054 (upload roles). Original text kept for audit.
- **Decision**: Only Developer, Deputy and Head Teacher may upload a KICD document. Director may see approved curriculum and progress summary but cannot upload. Senior Teacher and Teacher may see approved curriculum and their own progress but cannot upload. All other roles have no curriculum access. Deputy may upload but cannot approve; approval remains Head Teacher and Developer only. Owner may change either permission.
- **Reason**: Final-build section 2.1 role table.

## DEC-041: Attendance Edit Rule Replaced
- **Date**: 2026-11-22
- Status: Partly superseded by DEC-053 — the Director is now view-only; Deputy and Head Teacher still confirm and amend with a reason.
- **Decision**: The earlier rule that locked a register as soon as it was submitted is replaced. A class teacher may edit a submitted register until a Deputy, Head Teacher or Director confirms it; every edit audits old and new values, time and teacher name. After confirmation, the class teacher is refused and only those three roles may amend, with a mandatory reason. Subject teachers cannot edit registers for classes they do not lead.
- **Reason**: Final-build section 4. This supersedes the lock-at-submission parts of DEC-037.
- **Defaults**: first save audits `SUBMIT_ATTENDANCE_REGISTER`; each later save before confirmation audits `EDIT_ATTENDANCE_REGISTER` with old status, new status, time and teacher name. Manager amendments use `POST /attendance/:classId/amend` with a mandatory reason and write to both `audit_log` and `attendance_amendments`.

## DEC-042: Automatic Welfare Membership and Daily Plan Limit
- **Date**: 2026-11-22
- Status: Active
- **Decision**: Every account created with role Teacher or Senior Teacher is automatically enrolled in welfare. Other staff are enrolled by the Director. Parents, learners and the Developer are never members. The AI lesson assistant is limited to 20 plans per teacher per day.
- **Reason**: Final-build sections 5.1 and 3.4.

## DEC-043: AI Provider Payload and Fallback
- **Date**: 2026-11-22
- Status: Active
- **Decision**: The AI lesson assistant may receive only grade, subject, sub-strand, approved KICD text, lesson duration and the teacher's optional focus (max 300 characters). No learner names, health, welfare, guardian or fee data are sent. Without an AI key the same wizard runs by rule and the plan is labelled "Template, not AI-drafted".
- **Reason**: Final-build section 3.4. Extends DEC-029.
- **Defaults**: 20 plans per teacher per day. Lesson timing split 15% introduction / 65% main activities / 20% closing, with duration clamped to 15–240 minutes and at least 3 minutes for introduction and closing. Only items with `approval_origin <> 'script'` and a named reviewer are usable. `curriculum_chunks` is optional enrichment; page references come from approved `curriculum_items.source_page`.

## DEC-044: KICD Pipeline Defaults
- **Date**: 2026-11-22
- Status: Active
- **Decision**: The parser is page-position aware. Lines repeating on at least 30% of pages are excluded from heading detection (but kept in page text so source spans remain exact); page numbers are removed. Strands and sub-strands come only from numbered headings or the table of contents, never from a bare capitalised line. Uploads store original bytes, SHA-256 hash, grade, subject, term and year; the same hash for the same grade and subject is refused unless `confirm_duplicate=1`. Processing logs every step; no readable text returns exactly "This PDF has no readable text. Use a text-based copy." AI only labels exact-text blocks; mismatches are rejected and logged, numbering disagreements are flagged `needs_review`. Approvals set `approval_origin='human'`; bulk accept requires `confirm=yes` and an exact `confirm_count`. Extra fields (`key_inquiry_questions`, `suggested_assessment`, `learning_resources`) are arrays of exact source lines in source order, stored as JSON with a per-field page map; the review page renders one line per block and never joins them with semicolons. Each line is checked back against its stated page.
- **Reason**: Final-build section 2 and owner requirement that nothing be approved by a script.

## DEC-045: Final UI and Access Defaults
- **Date**: 2026-11-22
- Status: Partly superseded by DEC-049. The Head Teacher may now create and submit a scheme of work; verification must be by another person. All UI defaults in this entry remain active.
- **Decision**: Head Teacher is view-and-approve only for schemes of work; teachers retain create/edit/submit. Diary records are visible to Director and Head Teacher only (Deputy is refused with 403 and the link is hidden). On `/leave`, Duration, Role and Reason columns are hidden and dates show DD/MM/YY. On `/curriculum`, Uploaded by, Uploaded on and Candidates columns are hidden. On `/exams`, Max Marks and Marks Recorded columns are hidden. Attendance register Photo column is hidden. Print buttons use a JS-independent `data-print` hook because the CSP blocks inline handlers. No page was removed: diary hub and diary records serve distinct purposes.
- **Reason**: Browser annotations from the final build review and the full-crawl outcome checks.

## DEC-046: Welfare loan disbursement dates
- **Date**: 2026-11-22
- **Status**: Active
- **Decision**: `welfare_loans.disbursed_at` is stamped when the second approval is recorded. Loan instalment numbers, next due dates and final due dates are calculated from that date, not from the application date.
- **Reason**: Moved out of DEC-041, which governs attendance editing, because welfare money dates need their own decision and outcome test.

## DEC-053: Director attendance view-only and dashboard/staff display
- **Date**: 2026-11-22
- Status: Partly superseded by DEC-067; dashboard and staff-display decisions remain active.
- **Decision**: The Director may operate attendance registers under the broader Director operational-access decision in DEC-067. The Director dashboard offers "Financial statements" as a tab alongside Overview and Audit logs. The staff directory omits Username, Phone, Basic Salary and KRA PIN columns; those details remain on the individual staff profile.
- **Reason**: Owner UI annotation on 2026-11-22; reduces unnecessary exposure of staff and payroll fields in the list view.

## DEC-054: Staff roles, welfare, curriculum and UI defaults (owner review 2026-11-22)
- **Date**: 2026-11-22
- Status: Active — owner instruction from the browser review.
- **Decision**:
  - Every staff role, including Secretary, Accountant and non-teaching staff, is enrolled in welfare automatically. The Head Teacher and Deputy see the welfare navigation.
  - Only Developer, Head Teacher, Deputy and Senior Teacher may upload designs/KICD documents. Teachers see only uploaded schemes and designs; the scheme assistant auto-selects strand 1 / week 1 sub-strands for the subjects and grades the teacher teaches, and the teacher confirms teaching them.
  - Subject allocations made at staff creation apply immediately: a teacher may enter marks for every subject they teach, in every grade they teach, and may view all classes. Class-teacher-only rules continue to govern attendance registers.
  - Secretary cannot mark attendance (view and download only) and may complete a new staff member's remaining profile fields; once complete the form disappears. Secretary sees only staff contact information and teaching responsibilities.
  - Deputy cannot see staff information; Developer cannot see Exams or Classes. Senior Teacher gains Classes and a full mobile nav with back buttons.
  - Learners do not see a fee balance on their dashboard. School classes cover PP1 to Grade 9; test fixture classes are not part of the school register.
  - UI: centred login card with password visibility toggle; working timetable back button in a box; learner-name autocomplete for parent linking; fee sections on payment entry; whole-school daily attendance download; finance/payroll column clean-up; half-screen blurred nav sheet; BoardUI styling on the welfare summary. Pages stay under the existing weight/speed budgets.
- **Reason**: Owner browser annotations and role review on 2026-11-22. Supersedes the upload-role part of DEC-048; DEC-047 teacher class viewing is retained and widened for marks.
- **Contact details on official documents**: telephone 0718216374, email `maryroyalschool@gmail.com`.

## DEC-038: Diary Record and Welfare Privilege Page
- **Date**: 2026-11-22
- Status: Partly superseded by DEC-045, for the Deputy part only. The record_welfare privilege page is still active.
- **Decision**: Director, Head Teacher and Deputy have a whole-school diary record page. Holders of the `record_welfare` privilege (including teachers) record contributions and repayments through `/welfare/record`.
- **Reason**: Owner requests for oversight and privilege-based welfare recording.

## DEC-047: Read-only class viewing for every teacher
- **Date**: 2026-11-22
- Status: Active — Owner confirmed 2026-11-22.
- **Decision**: Every teacher may list every class in the school and open any class's learner list, timetable and subjects in read-only mode. Learner profiles, marks, ratings, attendance marking and fees remain available only for classes the teacher teaches or leads; those controls are hidden and refused with 403 on the server.
- **Reason**: Owner task section 0. Partly supersedes DEC-032 and DEC-022, whose text is kept above.

## DEC-048: Upload roles for designs and schemes
- **Date**: 2026-11-22
- Status: Active — Owner confirmed 2026-11-22.
- **Decision**: Any teaching role may upload a curriculum design or scheme of work: Teacher, Senior Teacher, Deputy and Head Teacher. The Developer may upload official KICD documents only. Director and non-teaching roles may not upload. Uploads are a PDF or editable document with grade, subject, term and year; the original file, uploader, time and hash are stored, and processing uses the DEC-044 page-aware pipeline. Every upload starts Pending verification.
- **Reason**: Owner task section 0 and section 6. Supersedes the upload roles in DEC-040 and DEC-027, whose text is kept above.

## DEC-049: Verification of designs and schemes
- **Date**: 2026-11-22
- Status: Active — Owner confirmed 2026-11-22.
- **Decision**: A Head Teacher, Senior Teacher or Deputy reviews a design or scheme tree and approves it or returns it with a comment. The verifier can never be the uploader or author: a Head Teacher, Senior Teacher or Deputy who uploads a design is verified by one of the other two. Every teacher, including Head Teacher, Senior Teacher and Deputy, creates and submits a scheme of work; only Head Teacher, Senior Teacher and Deputy verify schemes, never their own. Verification records the verifier and the time. Only a verified design or verified scheme may be used to draft a lesson plan, and the plan states which source it used.
- **Reason**: Owner task sections 0, 6.3–6.5. Supersedes the approval rule in DEC-040 and the "Head Teacher cannot create or submit schemes" rule in DEC-045; both original texts are kept above.

## DEC-050: Essential-first staff creation
- **Date**: 2026-11-22
- Status: Active
- **Decision**: A new staff account is created with only full name, role, phone, email, username, and for a teacher an optional class to lead and subjects to teach. Statutory numbers, bank details, qualifications, TSC number, address and photo are completed later from the staff profile. Until then the profile displays "Profile incomplete".
- **Reason**: Owner task section 3.1. Fixes the RLS rejection seen by the Head Teacher when saving a new staff member.

## DEC-051: Temporary password must be changed first
- **Date**: 2026-11-22
- Status: Active, extends DEC-031
- **Decision**: A 16-character temporary password is generated on account creation, shown once with a copy button and stored only as a hash. On first login with that password the user is redirected to a "Change your password" page before any other page is reachable; the user must supply the temporary password, a new password of at least 12 characters and a confirmation. Only a successful change opens the normal home page. Only the change-password page and logout are reachable while the temporary password is active.
- **Reason**: Owner task section 3.2–3.3.

## DEC-052: Role permission matrix
- **Date**: 2026-11-22
- Status: Superseded for curriculum uploads by DEC-064 and for lesson-plan sources by DEC-060. The remaining access rules stay active.

| Role | Upload design or scheme | Verify scheme or design | View any class (read-only) | Mark attendance, marks, ratings | Use verified designs for lesson plans |
|---|---|---|---|---|---|
| Developer | All curriculum sources and schemes | No | Yes | No | No |
| Head Teacher | No | Yes, not own | Yes | Only classes it teaches or leads | Yes |
| Deputy | No | Yes, not own | Yes | Only classes it teaches or leads | Yes |
| Senior Teacher | No | Yes, not own | Yes | Only classes it teaches or leads | Yes |
| Teacher | No | No | Yes | Only classes it teaches or leads | Yes |
| Director | No | No | Yes, summary | No | No |
| Non-teaching staff | No | No | No | No | No |
| Secretary, Accountant | No | No | No | No | No |
| Learner, Parent | No | No | No | No | No |

## DEC-055: Upload roles for curriculum designs
- **Date**: 2026-11-22
- Status: Superseded by DEC-064. Earlier text kept for audit.
- **Decision**: Only the Developer (official KICD documents), Head Teacher, Deputy and Senior Teacher may upload a curriculum design. A Teacher may not upload. The role is enforced in the server, the database and the UI.

## DEC-056: Scheme generated from the design
- **Date**: 2026-11-22
- Status: Active
- **Decision**: Uploading an accepted curriculum design generates a scheme of work automatically from its approved curriculum tree, in the ten-column layout: Week, Lesson, Strand, Sub-strand, Specific learning outcomes, Key inquiry questions, Learning experiences, Learning resources, Assessment methods, Reflection (blank for the teacher). The school's own template overrides the generated layout when supplied. Weeks default to 13 teaching weeks per term until the owner supplies the calendar. Lessons per week come from the timetable or from the PDF; no value is assumed.

## DEC-057: One-step approval of schemes
- **Date**: 2026-11-22
- Status: Active
- **Decision**: A generated scheme is approved by one action from a verifier who is neither its uploader nor its author. The verifier may edit any cell on the same screen before pressing Approve. Approval records the verifier, time and `approval_origin='human'`. Return with a comment is an alternative decision, not a second approval step. An approved scheme is read-only; a change creates a new pending version and archives the old one.

## DEC-058: Archive, never delete
- **Date**: 2026-11-22
- Status: Active
- **Decision**: Old curriculum items, schemes, scheme weeks, lesson plans and records of work are archived with a status, reason and date. Nothing is deleted. Archived rows are hidden from teachers and visible to the Director in the audit view. An archived scheme cannot start a lesson plan.

## DEC-059: Gemini blueprint not adopted
- **Date**: 2026-11-22
- Status: Active
- **Decision**: The supplied Gemini SQL blueprint is not used. Reasons: it drops tables, uses different table and role names, allows self-approval, and exposes unapproved schemes. Its factual claims about the Grade 9 Agriculture and Nutrition PDF are treated as unverified until checked against the local PDF.

## DEC-060: Lesson timing pending owner choice
- **Date**: 2026-11-22
- Status: Active — owner choice pending
- **Decision**: Keep the DEC-043 timing split (15% introduction / 65% main activities / 20% closing) unless the owner approves 5/30/5 for 40-minute lessons. Record the owner's choice here when given.

## DEC-061: Layout-aware PDF extraction library
- **Date**: 2026-11-22
- Status: Active — **DEFAULT-IN-USE** (owner review pending)
- **Decision**: Adopt `pdfjs-dist` for the layout-aware extractor: it supplies text items with positions, font name and size, and ruled table cells, which `pdf-parse` cannot. Keep `pdf-parse` installed and available as a fallback until the new path passes the golden fixtures and the full extraction tests. The new path never contacts an external service.
- **Reason**: Section 2 requires positional/layout extraction, running-header removal, highlighted regions and page images. Until the owner signs off, the old library remains as a safety net.

## DEC-063: Owner-authorized production reset (overrides DEC-058 for this reset)
- **Date**: 2026-11-22
- Status: Active — owner instructed "clear all" and chose a full wipe with fresh master accounts and removal of all other operational data.
- **Decision**: For this production reset only, all curriculum designs/items, schemes, lesson plans, users and all other operational data (attendance, marks, finance, welfare, diary, notifications, audit log, uploaded design PDFs) are deleted with `DELETE`, not archived. The school structure (classes, subjects), schema and migration ledger are kept. Essential master staff accounts are re-created with one-time temporary passwords that must be changed at first login. DEC-058 (archive, never delete) remains in force for normal operations; this decision is a one-off owner instruction and does not authorise future deletions. No deploy is performed.

## DEC-064: Developer-only curriculum uploads
- **Date**: 2026-11-24
- Status: Active — supersedes curriculum upload permissions in DEC-052 and DEC-055.
- **Decision**: Only the Developer may upload curriculum PDFs, scheme CSVs, or scheme PDFs. Upload controls are hidden from every other role, and upload routes enforce the same restriction. Other curriculum review and approval roles remain unchanged.
- **Reason**: Owner direction to keep curriculum uploads available only to the Developer.

## DEC-062: School sections and teacher placement
- **Date**: 2026-11-22
- Status: Active
- **Decision**: The school register is organised into four sections: Eye Section (PG, PP1, PP2), Lower Classes (Grades 1–3), Upper Classes (Grades 4–6) and Junior School / JSS (Grades 7–9). Each section has its own timetable shape and learning areas. A newly created teacher must be placed in exactly one section; that section decides which classes, timetable, lesson plans and marks sheets the teacher can see. A curriculum design has no term; the upload form records one design for the year and the generator creates the three term schemes. Learning areas from PP1 to Grade 9 are all available on the upload form, and the marks sheet offers class and subject selectors.
- **Timetable editing access**: Deputy, Head Teacher and Senior Teacher can edit timetable lessons and times. Existing Director and Developer timetable access remains unchanged.

## DEFAULT-IN-USE register — owner review list
- **Date**: 2026-11-22
- These are the recorded defaults used to keep the local system working while inputs or owner choices are missing. Each is tagged **DEFAULT-IN-USE** so it can be reviewed and overridden later. Nothing here changes DEC-011, DEC-013, DEC-014 or DEC-016.

| Blocker | Default in use | Tag / reference |
|---|---|---|
| DEC-061 library approval | `pdfjs-dist` adopted for layout extraction; `pdf-parse` retained until the new path passes | **DEFAULT-IN-USE** / DEC-061 |
| DEC-011, DEC-013, DEC-014, DEC-016 | Current defaults unchanged; not edited by this build | **DEFAULT-IN-USE** — owner review pending (see original decisions) |
| Canonical names for 1.2, 3.2, 4.2 | Use the body name as canonical; store the summary/TOC name as a variant so both resolve to one node | **DEFAULT-IN-USE** |
| Appendix 2 scope | Apply Appendix 2 resources/assessments to every sub-strand in its strand, flagged `strand_level` | **DEFAULT-IN-USE** |
| Missing KICD PDFs | Use only the 46 local PDFs; all other KICD designs remain listed as missing | `/docs/CURRICULUM_SOURCES.md` |
| AI key missing | Rule-based/template path; every draft is labelled as a template, not AI-authored | **DEFAULT-IN-USE** (DEC-043 fallback) |
| Pilot feedback PDF missing | Seeded placeholder items stay labelled until the official file is supplied | DEC-008 |

## DEC-065: Private Developer Support Conversations
- **Date**: 2026-11-27
- Status: Active
- **Decision**: Every non-Developer account may initiate a private, identified support conversation with the Developer and choose whether it is urgent. Only the requester and Developer may read that conversation. The Developer may reply, ask the requester to verify a fix, and close a confirmed issue into a Developer-only evidence ticket.
- **Reason**: The school requested a direct technical-support channel. This is a narrow exception for messages deliberately submitted to support; it does not grant Developer access to anonymous feedback, parent diaries, payroll, welfare, or unrelated private records.

## DEC-066: Date-Driven Academic Progression
- **Date**: 2026-11-27
- Status: Active
- **Decision**: Term status is calculated from school-entered dates using the Africa/Nairobi school date. Automatic annual progression is disabled until the Director or Head Teacher enters all three sequential term dates and explicitly enables it. After Term 3, learners move only to an unambiguous next class, Grade 9 learners are graduated, and unresolved placements remain in a leadership review queue.
- **Reason**: No official term dates were provided. Requiring confirmed dates and explicit opt-in prevents invented calendar assumptions or unexpected learner moves.

## DEC-067: Director Operational Access and Authenticator Recovery
- **Date**: 2026-12-08
- Status: Active
- **Decision**: The Director may access operational routes available to school users, including marking, confirming and amending attendance registers. Confirmed attendance amendments continue to require a reason and audit record. Developer-only system controls remain restricted. Actions remain attributed to the Director; this does not impersonate a learner, parent or staff member. A privileged user may replace a lost authenticator after confirming their account password; the previous authenticator remains active until the replacement code is verified.
- **Reason**: The school requested that the Director be able to carry out school operations directly and recover access to scan a replacement authenticator.
| School template and calendar | 13 teaching weeks per term, no break weeks until the calendar is provided | **DEFAULT-IN-USE** |
| Lesson timing | DEC-043 split 15/65/20; the 5/30/5 alternative is not applied | **DEFAULT-IN-USE** / DEC-060 |
| Local AI hardware | Not needed for this build; rule-based path runs on the local machine | Out of scope |


