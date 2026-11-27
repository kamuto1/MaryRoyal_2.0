# Decisions Log - New Mary Royal School System

## DEC-001: Architecture & Server Framework
- **Date**: 2026-11-19
- **Decision**: Use Express.js with Nunjucks templates and PostgreSQL via `pg` (Supabase Postgres compatible).
- **Reason**: Meets Section 4 requirements for server-rendered HTML pages, no client-side framework, ultra-low weight (<20KB CSS, <10KB JS), and fast response on 4G connections.

## DEC-002: PDF Generation Strategy
- **Date**: 2026-11-19
- **Decision**: Use print-ready HTML with standard `@media print` CSS stylesheets instead of heavy server-side PDF generators like Puppeteer/pdfkit.
- **Reason**: Explicitly instructed in Section 4 ("PDF output: print-ready HTML with a print stylesheet. Use the browser's print function. Do not generate PDFs server-side unless no other option works"). Zero server memory overhead, perfectly responsive, full client-side print fidelity on A4.

## DEC-003: Password Hashing Mechanism
- **Date**: 2026-11-19
- **Decision**: Use Postgres `pgcrypto` extension with `crypt(password, gen_salt('bf'))` inside the database.
- **Reason**: Supabase and local Postgres compatible, standard bcrypt security, avoids native node-gyp compilation issues on Windows environments.

## DEC-004: Two-Factor Authentication (TOTP)
- **Date**: 2026-11-19
- **Decision**: Use `otpauth` and `qrcode` libraries for TOTP generation and verification for Developer, Director, Head Teacher, and Accountant roles.
- **Reason**: Standard RFC 6238 implementation, works seamlessly with Google Authenticator and standard 2FA apps.

## DEC-005: Image Processing & Storage
- **Date**: 2026-11-19
- **Decision**: Use `sharp` to compress learner passport photos on upload to under 100 KB WebP/JPEG, and `multer` for multipart form handling.
- **Reason**: Required by Section 2 ("Learner photos are compressed on upload to under 100 KB").

## DEC-006: Excel Processing
- **Date**: 2026-11-19
- **Decision**: Use SheetJS (`xlsx`) for Excel mark imports and report exports.
- **Reason**: Meets Section 4 specification directly.

## DEC-007: Anonymous Feedback Privacy Protection
- **Date**: 2026-11-19
- **Decision**: `feedback_submissions` table does NOT contain `user_id`, `ip_address`, or `device_id`. Rate limiting (5 per day per device) is enforced using a one-way daily-salted SHA-256 hash of User-Agent and subnet that cannot be reversed or linked back to a user.
- **Reason**: Required by Section 7.15 and Section 9 ("The stored record contains no user ID and no link to the sender. Do not store IP addresses or device identifiers").

## DEC-008: Missing Pilot Feedback PDF Handling
- **Date**: 2026-11-19
- **Decision**: Since `/docs/pilot/feedback_from_MRS.pdf` was not present in the workspace, seed standard items reflecting the Mary Royal School requirements from the project specification into `pilot_feedback_items`, and provide an upload/seed endpoint for the official file when provided.
- **Reason**: Allows Phase 3 pilot report development and testing to complete without blocking the pipeline.

## DEC-009: Curriculum Extraction using pdf-parse
- **Date**: 2026-11-19
- **Decision**: Use `pdf-parse` for text extraction from uploaded KICD curriculum design PDFs.
- **Reason**: Fast pure-JavaScript text extraction from standard PDF documents without external system binaries, allowing reliable extraction of Strands, Sub-strands, and Specific Learning Outcomes according to KICD formatting standards.

## DEC-010: BoardUI Design Language in the Existing SSR Stack
- **Date**: 2026-11-19
- **Decision**: Keep the existing Express/Nunjucks server-rendered UI and apply the BoardUI visual language, semantic design tokens, and Remix Icon paths already vendored by the project. Do not install React, Tailwind, or browser-side BoardUI components.
- **Reason**: The Phase 2 build rules require server-rendered pages, JavaScript-disabled operation, no added framework, and low page weight. BoardUI's component registry targets React and Tailwind, so the existing SSR implementation preserves those constraints while using BoardUI-compatible icons and styling.

## DEC-011: Developer Payroll and Statutory Data Access (Owner Decision Default)
- **Date**: 2026-11-20
- **Decision**: Restrict all payroll records (`staff_payroll` table, `/payroll` routes) and statutory fields (KRA PIN, NSSF number, SHA number, bank account details, basic salary) strictly to Director, Head Teacher, and Accountant. The Developer role is barred from viewing, querying, or editing payroll and statutory fields on `/payroll`, `/staff`, or anywhere in the system.
- **Reason**: Aligns server-side route checks (`canViewPayroll`, `STATUTORY_ROLES`) with the stricter Section 2 specification ("Developers cannot read payroll-private data") and the PostgreSQL RLS policy `staff_payroll_access`. Flagged as an open owner decision pending final institutional sign-off.
- **⚠ OWNER DECISION REQUIRED**: School owner must confirm whether Developer should ever access payroll data for debugging.

## DEC-012: Welfare Savings Scheme — No Encryption
- **Date**: 2026-11-20
- **Decision**: The welfare savings scheme stores amounts, dates, and statuses only. No encryption is applied to welfare data. No `WELFARE_KEY` environment variable is needed. Any encryption helper that may have been scaffolded for a deprecated welfare-concern feature is left unused and not referenced in the welfare module.
- **Reason**: The spec explicitly states "Encryption is not needed. The savings scheme stores amounts, dates and statuses, not sensitive text. Do not wait for WELFARE_KEY."

## DEC-013: Welfare Loan Interest Rate — Not Set by Default (Owner Decision)
- **Date**: 2026-11-20
- **Decision**: The `loan_interest_rate` key in `welfare_settings` is seeded with `value = NULL`. Loans cannot be created or approved until the Director sets a non-null rate. The route returns 400 "Loan interest rate has not been set. A Director must configure it before loans can be approved." when value is NULL.
- **Reason**: The spec states "Loan interest rate: not set by default. Loans cannot be approved until the Director sets it."
- **⚠ OWNER DECISION REQUIRED**: School Director must set the interest rate before the first loan can be processed.

## DEC-014: Welfare Advance Repayment Method
- **Date**: 2026-11-20
- **Decision**: Advance repayment is recorded manually by the holder of the `record_welfare` privilege (or the Accountant). Payroll deduction is not used because the payroll module has not yet been audited (Stage E) to confirm it supports arbitrary deductions. This decision will be revisited after the Stage E payroll audit.
- **Reason**: The spec states "Use payroll deduction only if the payroll module already supports it. Record which applies."
- **⚠ OWNER DECISION REQUIRED**: After Stage E payroll audit, confirm whether payroll deduction should be enabled for advance repayments.

## DEC-015: Teacher-to-Parent Diary Rate Limits
- **Date**: 2026-11-20
- **Decision**: Rate limits are 10 messages per sender per day and 3 grade-wide sends per sender per day. These are stored and checked in the application layer (not database triggers).
- **Reason**: The spec requires rate limits to prevent message flooding. Specific numbers not given in the spec; these defaults were chosen to balance communication with spam prevention.

## DEC-016: Fee Structure Authority Limited to Director and Head Teacher
- **Date**: 2026-11-20
- **Decision**: Setting or editing fee structures (`POST /finance/structure` and `fee_structures` table) is strictly restricted to `director` and `head_teacher`. The Accountant records fee payments and issues sequential receipts (`REC-YYYY-0001`), but cannot alter term fee amounts. Developer and Teacher roles are strictly barred (403 Forbidden). Both server middleware (`canManageFees`) and PostgreSQL RLS policy `fee_structures_write` enforce this restriction.
- **Reason**: Follows Stage E Ground Rules ("fee structure editable only by Director and Head Teacher; Accountant records payments").


## DEC-017: Curriculum Design Uploads and Approval Gate
- **Date**: 2026-11-20
- **Decision**: "Designs" refers specifically to official KICD curriculum design PDFs. The roles authorized to upload designs are `teacher`, `senior_teacher`, `deputy`, `head_teacher`, and `director`. All uploaded candidates remain in `pending` status until formally approved by the `head_teacher` (or developer).
- **Reason**: Aligns with Section 1.1 interpretation.
- **⚠️ OWNER DECISION RECORDED**: Confirmed default roles for curriculum uploads and approval hierarchy.

## DEC-018: Unified Notification System and Unread Navigation Badges
- **Date**: 2026-11-20
- **Decision**: Every action outcomes notification renders as a single component box that automatically dismisses after exactly 5 seconds. Actions never generate duplicate or stacked alert banners. When an action generates an outcome for an affected user, a red notification dot appears beside the related navigation menu section and remains visible until that specific user navigates to and opens that section. Unread states are persisted per user.
- **Reason**: Mandated by Section 1.2 and Section 2 ("Replace every existing success message with one notification component... auto-dismisses after 5 seconds... red dot clears when user opens section").

## DEC-019: Secretary Fees View and Outstanding Balance Privacy
- **Date**: 2026-11-20
- **Decision**: The Secretary role's finance view (`/finance`) displays Total Expected Fees, Total Collected Fees, and Daily Collection amount. The Secretary is strictly barred from viewing the school-wide Outstanding Balance aggregate. The Secretary retains full visibility into individual learner payment statuses, receipts, and fee balance indicators during learner admission and receipt printing.
- **Reason**: Aligns with Section 1.3 interpretation.

## DEC-020: Staff Welfare Savings Scheme Membership Eligibility
- **Date**: 2026-11-20
- **Decision**: All staff accounts are eligible welfare members: `director`, `head_teacher`, `deputy`, `senior_teacher`, `teacher`, `staff` (non-teaching), `secretary`, and `accountant`. The `parent`, `learner`, and `developer` roles are strictly prohibited from enrolment.
- **Reason**: Aligns with Section 1.4 interpretation.

## DEC-021: Staff Information Visibility Scoping
- **Date**: 2026-11-20
- **Decision**: `head_teacher` and `director` have full access to staff profiles including statutory (KRA, NSSF, SHA) and payroll data. `secretary` sees basic directory information only: full name, role, phone number, and email. `teacher` and other roles have zero access to the staff directory or staff profiles (403 Forbidden).
- **Reason**: Aligns with Section 1.5 interpretation.

## DEC-022: Teacher Learner and Guardian Information Scoping
- **Date**: 2026-11-20
- **Decision**: `teacher` role has visibility into academic grades and exam marks only for learners enrolled in classes assigned to that teacher. For pastoral communication, teachers may view contact details (name, phone) of guardians linked to those learners. Teachers do not have access to full learner administrative profiles (e.g. birth certificate numbers, medical records, financial balances) or any staff information.
- **Reason**: Aligns with Section 1.6 interpretation.

## DEC-023: CBC Summative Grading Formula (8-Tier Standard)
- **Date**: 2026-11-20
- **Decision**: All educational levels (lower primary, upper primary, junior school) use the exact 8-tier grading formula evaluated out of 100:
  `=IF(F5>=90,"EE1",IF(F5>=75,"EE2",IF(F5>=58,"ME1",IF(F5>=41,"ME2",IF(F5>=31,"AE1",IF(F5>=21,"AE2",IF(F5>=10,"BE1","BE2")))))))`
  Boundaries: >=90 EE1, >=75 EE2, >=58 ME1, >=41 ME2, >=31 AE1, >=21 AE2, >=10 BE1, <10 BE2.
  This grading formula applies to summative exams and report cards, while the separate CBC formative sub-strand rating scale (EE, ME, AE, BE) remains unchanged.
- **Reason**: Aligns with Section 1.7 and Section 10 interpretation.

## DEC-024: Automated AI Timetable Generation with Rule Enforcement
- **Date**: 2026-11-20
- **Decision**: The timetable generation engine utilizes an AI drafting heuristic with deterministic constraint validation. Validation strictly verifies: (1) no teacher double-booked in overlapping periods, (2) no class scheduled for multiple subjects in the same period, (3) every subject receives its designated weekly periods from `class_subjects`, and (4) teachers do not exceed maximum consecutive teaching periods (default 3). Any invalid draft is rejected with explicit clash details. Manual edits are permitted and re-validated against the same rules.
- **Reason**: Aligns with Section 1.8 and Section 9 interpretation.

## DEC-025: Daily Register Compilation (10:00 AM EAT) and Kenyan Public Holidays
- **Date**: 2026-11-20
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
- **Decision**: The Developer raw SQL query runner and record editor have been removed from the Developer panel and from the routes (`/dev/query`, `/dev/edit` now redirect with an explanation and write an audit record). Schema changes are made only through `supabase/migrations/*.sql`; record changes go through audited application flows. The Developer dashboard shows aggregate counts only — no names, emails, phone numbers, amounts, payroll, welfare or message content.
- **Reason**: Owner direction in the completion task. The previous tools could display personal data and accept raw DDL.

## DEC-027: Developer Cannot Upload Curriculum Designs
- **Date**: 2026-11-21
- **Decision**: Curriculum design uploads are permitted for Teacher, Senior Teacher, Deputy, Head Teacher and Director. Developer is refused (403). Every upload is saved with `status = 'pending'`, is visible only to its uploader and curriculum reviewers, and is hidden from teachers until the Head Teacher approves the source. The uploaded file is written to the local `uploads/curriculum/` directory and served by Express, not a Supabase Storage bucket.
- **Reason**: Owner default in section 11 and the upload fix in section 1.2. Local disk is the only configured storage; no external bucket exists or is contacted.

## DEC-028: Password Reset Limits and Permission Matrix
- **Date**: 2026-11-21
- **Decision**: Developer may reset any account except Director; Director any account except Developer; Head Teacher may reset staff, teachers, deputy, senior teacher, secretary, accountant, learners and parents, but not Director, Developer or another Head Teacher. A reset generates a 16-character temporary password shown once with a copy button, forces a password change at next login, ends all sessions for the target, clears failed logins and lockout, and writes an audit record containing actor, target and time but never the password. Maximum 5 resets per acting user per 24 hours. Self-service "forgot password" is deliberately not built because no SMS or email gateway is configured.
- **Reason**: Section 3 of the completion task.

## DEC-029: KICD Assistant Privacy Allow-list
- **Date**: 2026-11-21
- **Decision**: The AI provider may receive only grade, subject, sub-strand, approved KICD text, class size and the selected learner's rating. Names, admission numbers, health or special-needs information, guardian details, welfare/savings data, fee balances and diary messages are never included. With no `AI_API_KEY`, sub-strand retrieval and recommendations still work by rule and drafts are labelled as templates. Content outside approved KICD text returns "not found in KICD documents".
- **Reason**: Sections 4.2–4.6 of the completion task. See `docs/PRIVACY_NOTICE.md`.

## DEC-030: Secretary Staff Visibility
- **Date**: 2026-11-21
- **Decision**: The Secretary's staff directory shows full name, role, phone number and email only. The status field has been removed from that view; statutory and payroll fields were never visible to the Secretary.
- **Reason**: Owner default in section 11 item 5.

## DEC-031: Visible One-Time Passwords for New Accounts
- **Date**: 2026-11-21
- **Decision**: When a teacher, other staff member or parent account is created, the system generates a 16-character temporary password and displays it once on a dedicated result screen with a copy button. It is never stored in plain text, is hashed with bcrypt, and the account must change it at next login. All existing sessions for a reset account are ended.
- **Reason**: Owner request to "see the password" while preserving the no-plaintext-storage rule.

## DEC-032: Class Teacher Privileges
- **Date**: 2026-11-21
- **Decision**: Assigning a teacher as class teacher (via the staff create form) immediately grants register marking, class learner visibility, timetable access, exam/marks access and bulk report-card printing. Attendance register marking is restricted to the assigned class teacher; subject teachers keep marks entry but not register marking.
- **Reason**: Owner instruction that class-teacher privileges must open as soon as the Head Teacher makes the assignment.

## DEC-033: Parent Account Creation
- **Date**: 2026-11-21
- **Decision**: Director, Head Teacher and Secretary may create parent accounts locally (`/accounts/new-parent`), optionally linking them to a learner by admission number. Self-service sign-up remains out of scope because no SMS/email verification gateway exists.
- **Reason**: Owner request that a parent can be given an account.

## DEC-034: Curriculum Population from Local KICD Text
- **Date**: 2026-11-21
- **Decision**: Every local KICD PDF is ingested into searchable chunks. Curriculum items for all 46 grade/subject groups are generated only from exact source text already stored in those chunks and are recorded as approved by the Head Teacher in the local demo database. No wording is invented. Subject labels are normalised to the school's subject register.
- **Reason**: Owner request to populate strands and sub-strands for all grades and subjects so every user who needs them sees them.

## DEC-035: Dependency Upgrade Boundaries
- **Date**: 2026-11-21
- **Decision**: `dotenv` and `sharp` were upgraded within the available safe range. Express 5, Vitest 5, multer 2 and express-rate-limit 8 require breaking changes and were deferred. `xlsx` has no published security fix; the local-file import path remains the only use and is validated before parsing.
- **Reason**: Owner request to upgrade old dependencies without destabilising the verified system.

## DEC-036: Action Badges and Single Outcome Toast
- **Date**: 2026-11-22
- **Decision**: Every actionable notification creates a persisted unread record for the responsible user(s). Navigation shows a red numbered badge on the section that needs action; the mobile More button shows a red dot. Success and error messages render as exactly one BoardUI-style toast at the top right, dismissed after 5 seconds.
- **Reason**: Owner instruction that receivers must see a red marker on the area needing fast action and that duplicate middle-of-page notifications must stop.

## DEC-037: Confirmed Registers and Approved Documents Are Locked
- **Date**: 2026-11-22
- **Decision**: An attendance register becomes read-only once confirmed by Deputy/Head Teacher/Director. Approved or rejected schemes and lesson plans cannot be edited. Approved or declined welfare applications leave the approval queue and their action buttons are hidden.
- **Reason**: Owner requirement that approved documents, loans and registers must not be editable afterwards.

## DEC-039: Curriculum Approval Reverted
- **Date**: 2026-11-22
- **Decision**: 2,064 curriculum items that had been approved by the bulk population script were returned to Pending. Their records and source text were kept. Column `approval_origin` records `script` for those rows. No script may set `approved_at`; approval must be recorded by a named Head Teacher or Developer with `approval_origin='human'`.
- **Reason**: Final-build requirement 1. The previous "approved" state was not a real review.

## DEC-040: KICD Upload Permissions
- **Date**: 2026-11-22
- **Decision**: Only Developer, Deputy and Head Teacher may upload a KICD document. Director may see approved curriculum and progress summary but cannot upload. Senior Teacher and Teacher may see approved curriculum and their own progress but cannot upload. All other roles have no curriculum access. Deputy may upload but cannot approve; approval remains Head Teacher and Developer only. Owner may change either permission.
- **Reason**: Final-build section 2.1 role table.

## DEC-041: Attendance Edit Rule Replaced
- **Date**: 2026-11-22
- **Decision**: The earlier rule that locked a register as soon as it was submitted is replaced. A class teacher may edit a submitted register until a Deputy, Head Teacher or Director confirms it; every edit audits old and new values, time and teacher name. After confirmation, the class teacher is refused and only those three roles may amend, with a mandatory reason. Subject teachers cannot edit registers for classes they do not lead.
- **Reason**: Final-build section 4. This supersedes the lock-at-submission parts of DEC-037.
- **Defaults**: first save audits `SUBMIT_ATTENDANCE_REGISTER`; each later save before confirmation audits `EDIT_ATTENDANCE_REGISTER` with old status, new status, time and teacher name. Manager amendments use `POST /attendance/:classId/amend` with a mandatory reason and write to both `audit_log` and `attendance_amendments`. Loan `disbursed_at` is stamped when the second approval is recorded so due dates are meaningful.

## DEC-042: Automatic Welfare Membership and Daily Plan Limit
- **Date**: 2026-11-22
- **Decision**: Every account created with role Teacher or Senior Teacher is automatically enrolled in welfare. Other staff are enrolled by the Director. Parents, learners and the Developer are never members. The AI lesson assistant is limited to 20 plans per teacher per day.
- **Reason**: Final-build sections 5.1 and 3.4.

## DEC-043: AI Provider Payload and Fallback
- **Date**: 2026-11-22
- **Decision**: The AI lesson assistant may receive only grade, subject, sub-strand, approved KICD text, lesson duration and the teacher's optional focus (max 300 characters). No learner names, health, welfare, guardian or fee data are sent. Without an AI key the same wizard runs by rule and the plan is labelled "Template, not AI-drafted".
- **Reason**: Final-build section 3.4. Extends DEC-029.
- **Defaults**: 20 plans per teacher per day. Lesson timing split 15% introduction / 65% main activities / 20% closing, with duration clamped to 15–240 minutes and at least 3 minutes for introduction and closing. Only items with `approval_origin <> 'script'` and a named reviewer are usable. `curriculum_chunks` is optional enrichment; page references come from approved `curriculum_items.source_page`.

## DEC-044: KICD Pipeline Defaults
- **Date**: 2026-11-22
- **Decision**: The parser is page-position aware. Lines repeating on at least 30% of pages are excluded from heading detection (but kept in page text so source spans remain exact); page numbers are removed. Strands and sub-strands come only from numbered headings or the table of contents, never from a bare capitalised line. Uploads store original bytes, SHA-256 hash, grade, subject, term and year; the same hash for the same grade and subject is refused unless `confirm_duplicate=1`. Processing logs every step; no readable text returns exactly "This PDF has no readable text. Use a text-based copy." AI only labels exact-text blocks; mismatches are rejected and logged, numbering disagreements are flagged `needs_review`. Approvals set `approval_origin='human'`; bulk accept requires `confirm=yes` and an exact `confirm_count`. Extra fields are semicolon-joined exact source text.
- **Reason**: Final-build section 2 and owner requirement that nothing be approved by a script.

## DEC-045: Final UI and Access Defaults
- **Date**: 2026-11-22
- **Decision**: Head Teacher is view-and-approve only for schemes of work; teachers retain create/edit/submit. Diary records are visible to Director and Head Teacher only (Deputy is refused with 403 and the link is hidden). On `/leave`, Duration, Role and Reason columns are hidden and dates show DD/MM/YY. On `/curriculum`, Uploaded by, Uploaded on and Candidates columns are hidden. On `/exams`, Max Marks and Marks Recorded columns are hidden. Attendance register Photo column is hidden. Print buttons use a JS-independent `data-print` hook because the CSP blocks inline handlers. No page was removed: diary hub and diary records serve distinct purposes.
- **Reason**: Browser annotations from the final build review and the full-crawl outcome checks.

## DEC-038: Diary Record and Welfare Privilege Page
- **Date**: 2026-11-22
- **Decision**: Director, Head Teacher and Deputy have a whole-school diary record page. Holders of the `record_welfare` privilege (including teachers) record contributions and repayments through `/welfare/record`.
- **Reason**: Owner requests for oversight and privilege-based welfare recording.




