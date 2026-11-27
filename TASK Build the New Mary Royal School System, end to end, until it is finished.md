# TASK: Build the New Mary Royal School System, end to end, until it is finished

You are building **New Mary Royal School System**, a school management system for Mary Royal School, Obunga, Kisumu, Kenya. It replaces the current school portal. Work through every phase below without stopping for approval between phases. Keep going until every acceptance check in Section 12 passes, or until you hit a blocker you cannot resolve (Section 13).

Do not modify the live portal. Do not connect to any database or service other than the new project's own.

## 0. Working rules

- Keep a progress file at `/PROGRESS.md`. Update it after every completed step with: what was done, which tests passed, page weight or timing measurements, and what is next.
- After each phase, run the full test suite and fix failures before starting the next phase.
- Make small, frequent commits with clear messages, one per completed step.
- When a decision is not covered here, choose the simplest option that meets the speed and role rules, record it in `/DECISIONS.md`, and continue.
- Do not ask questions unless you are blocked (Section 13). Make reasonable assumptions and write them down.
- Do not add libraries beyond those listed in Section 4 without recording the reason in `/DECISIONS.md`.

## 1. Local-first

Everything runs on the developer's machine until Phase 4 is complete and checked.

- Run the database locally with the Supabase CLI or Docker, using the same Postgres version as the hosted service.
- Use only seeded fake data until the local build passes all tests. Never load real learner data.
- Put all secrets in `.env.local`, which is git-ignored. Provide `.env.example` with empty values.
- Hosting and a staging domain are set up only in Phase 4, and only as a staging deployment.

## 2. Speed and weight (top priority)

Most users are on phones, often on slow connections. Every rule here applies to every page.

- Plain HTML, CSS and vanilla JavaScript. No frontend framework, UI library, icon font or animation library.
- Server-rendered pages. Each page arrives as a complete document. Forms are plain HTML forms. JavaScript is used only for small helpers such as print and table sorting. Every core page works with JavaScript disabled.
- One shared stylesheet under 20 KB (minified). One script file under 10 KB (minified). No external scripts, fonts or CSS.
- System fonts only. Base size 15px on mobile.
- The only image is the school crest, as SVG or a small PNG under 20 KB. Learner photos are compressed on upload to under 100 KB.
- Lists are paginated at 25 rows. No page loads a full table.
- Index every column used for search or filtering: admission number, class, term, subject, learner ID, teacher ID, date.
- Cache static assets with long-lived cache headers.
- Each core page must transfer under 100 KB, excluding learner photos.
- Target: core pages interactive within 2 seconds on a simulated slow 4G connection (Lighthouse throttled profile). Measure and record this for every core page.

## 3. Look and feel

- Royal blue `#002EA8` as the main colour. White backgrounds. A light blue tint `#E8EEFB` for cards. Dark text `#1A1A1A` for readability.
- Flat design: thin 1px borders, no gradients, no shadows.
- Buttons at least 44px tall. Status colours: green for approved or paid, amber for pending or draft, red for declined or overdue.
- Light mode only. Dark mode is out of scope.
- Layout: top bar with the crest and school name. On phones, a bottom tab bar with four tabs for the user's most-used pages plus a "More" tab. On desktop, a left side menu.
- No horizontal scrolling anywhere. Wide tables scroll inside their own container.
- Every page has a clear page title and a back link where it makes sense.

## 4. Stack

- Database: Supabase Postgres, one new project.
- Server: a minimal server framework (Express or Fastify) that renders HTML templates (Nunjucks or EJS). No client-side framework.
- Authentication: Supabase Auth, with username or phone plus password. Two-step verification (TOTP) for Developer, Director, Head Teacher and Accountant.
- Storage: Supabase Storage for photos and uploaded PDFs and Excel files.
- Excel: SheetJS (`xlsx`) for import and export.
- PDF output: print-ready HTML with a print stylesheet. Use the browser's print function. Do not generate PDFs server-side unless no other option works, and record that decision in `/DECISIONS.md`.
- AI: a single provider adapter module, so the model can be changed in one place. Read the API key from the environment. Use AI only for: extracting curriculum from PDFs, drafting schemes of work activities, drafting lesson plans, and drafting the pilot report.
- Testing: a test runner (Vitest or Jest) for unit and integration tests, and Playwright for end-to-end tests on mobile and desktop viewports.

## 5. Roles and permissions

Enforce all permissions in the database with row-level security, and also check them in the server. Never rely on hiding a button alone.

**Developer.** Full access to everything. Can edit any record, role, setting, page content and curriculum entry. Every Developer action is written to the audit log. Cannot be edited or removed by anyone except another Developer. Two-step verification required.

**Director.** Main administrator. Creates and manages all accounts, including staff and learner accounts. Approves or declines leave. Sets the fee structure with the Head Teacher. Views all reports, dashboards, the audit log and the pilot report. Cannot edit the Developer account.

**Head Teacher.** Academic oversight: all classes, the syllabus coverage dashboard, teacher progress, term reports, curriculum approval, and staff statutory and payroll details (KRA PIN, NSSF, SHA, bank). Approves teacher leave. Edits learner profiles. Has every permission the Accountant has. Sets the fee structure with the Director. Two-step verification required.

**Deputy.** Sets exams and global rubrics. Runs the attendance dashboard across all classes. Views all academic records.

**Secretary.** Admissions. Creates learner accounts. Edits learner profiles. Shared finance tasks: records fee payments, prints receipts, views fee balances. Cannot change the fee structure, payroll or staff details.

**Accountant.** Full finance access: fee structure (with the Head Teacher and Director), payments, receipts, balances, payroll, finance reports. Two-step verification required.

**Teacher.** Primary user. Own classes and subjects only. Takes attendance, enters marks, rates strands and sub-strands, records syllabus coverage, creates schemes of work and lesson plans, views Records of Work, submits leave requests, submits anonymous feedback.

**Learner.** Own login. Views own results, attendance, report cards, fee balance and timetable. Views own profile, cannot edit it. Submits complaints, which go only to the Head Teacher and Director. Sees only their own rows.

**Parent.** Views linked learners' results, attendance and fee balance. Submits complaints only to the Head Teacher and Director.

Only the Secretary and Head Teacher edit learner profiles. The Developer can edit anything.

Login rate limit: 5 failed attempts per account per 15 minutes, then a lockout period.

## 6. Home screens

- **Teacher home** is the default after login. It shows: classes and subjects for today; attendance to take today, with one-tap present and absent entry; marks to enter for the active exam; strands and sub-strands awaiting rating or coverage; leave balance and pending requests; a shortcut to create a lesson plan. Every core teacher action is reachable within two taps.
- **Director home**: key counts, pending leave approvals, pending anonymous feedback, pilot report status.
- **Head Teacher home**: coverage dashboard summary, pending leave approvals, curriculum items awaiting approval.
- **Secretary, Accountant, Deputy, Learner, Parent**: a simple home with their most-used links.

## 7. Feature specifications

### 7.1 Learners and admissions

- Admission form: passport photo (compressed on upload), birth certificate upload, parent or guardian details, residence, medical information.
- Save as draft, edit a draft, delete a draft.
- Submit an admission to create the learner record and a learner login.
- Printable admission slip and printable admission form.
- Learner list: searchable by name and admission number, paginated, sortable by class.
- Every learner name and admission number links to the learner profile.
- Learner profile: biography, class, parent contacts, attendance summary, results summary, fee balance.
- Secretary and Head Teacher can reset a learner password.

### 7.2 Staff

- Staff list and profile pages with bio information.
- Director and Head Teacher create staff accounts.
- Statutory and payroll details visible only to Head Teacher, Director, Accountant and Developer.

### 7.3 Classes, subjects and timetable

- Classes and subjects. Assign subjects to teachers per class.
- Simple weekly timetable per class, viewable by teachers, learners and parents.

### 7.4 Attendance

- Daily register per class. One tap per learner to mark present or absent. Save once for the whole class.
- Deputy and Head Teacher dashboard: attendance rate per class for the selected week, and a list of classes whose register has not been taken today.
- Learners and parents see their own attendance record.

### 7.5 Curriculum extraction (Developer and Head Teacher)

This turns the KICD PDFs in `/docs/kicd/` into the curriculum table.

- Upload one PDF at a time. Select grade and subject for it.
- The extraction step reads the PDF text and produces candidate strands, sub-strands, specific learning outcomes and suggested assessment. Each candidate stores its source page number and the exact source text it was taken from.
- Rules for extraction:
  - Only create entries that appear in the uploaded document. If a value cannot be found in the text, leave it out.
  - If the PDF has no readable text (scanned image), stop with a clear message: "This PDF has no readable text. Run OCR or use a text-based copy."
  - Never invent or rephrase an outcome. Copy the wording from the source, trimmed of page headers and numbering.
- Review screen: each candidate is shown next to its source page and source text. The reviewer can accept, edit or reject each candidate. Only accepted candidates enter the curriculum table.
- A grade and subject are marked **Approved** only when the Head Teacher or Developer approves them. Record who approved and when. Teachers see only approved curriculum.
- Keep the source PDF stored, so any entry can be checked later.

### 7.6 Strand and sub-strand performance (Teacher)

- For each subject, show the strands and sub-strands from the approved curriculum.
- Teacher rates each learner per sub-strand: Exceeds, Meets, Approaching, Not yet. Rating a whole class at once is supported (one row per learner, one dropdown per row).
- Ratings aggregate into term summaries and report cards without manual copying.

### 7.7 Syllabus coverage and Head Teacher dashboard

- Teacher marks each sub-strand as covered and records the date.
- Coverage percentage per class, subject and teacher, calculated from approved sub-strands.
- Head Teacher dashboard: coverage by class and subject, individual teacher progress, and a list of sub-strands behind schedule.

### 7.8 Schemes of work (Teacher)

- Teacher selects subject, grade and term. The system builds a scheme from the approved curriculum: weeks, sub-strands, learning outcomes and suggested resources.
- AI may draft suggested activities for each week. Activities are labelled as AI-drafted.
- Teacher edits, then saves. Status: Draft until saved, then Saved. Saved schemes can be printed.

### 7.9 Daily lesson plans (Teacher)

- Generated on demand. Teacher selects a date, class and sub-strand.
- The plan is drafted from the saved scheme and includes: objectives, activities, resources and a short assessment question.
- Rules:
  - Every plan starts as Draft. Only a teacher can save it.
  - Plans may reference only approved outcomes.
  - Teachers can edit a plan and save it as a new version.
  - Saved plans appear in the teacher's Records of Work.

### 7.10 Records of Work (Teacher)

- Printable template filled automatically from saved lesson plans and coverage entries, grouped by week.

### 7.11 Exams, marks and results

- Deputy creates exams (for example, End Term 1) and global rubrics.
- Teachers see only active exams.
- Marks entry per class and subject, with validation (marks within the exam's maximum).
- Excel import of learner results, arranged by class:
  - Upload a file in the provided template.
  - Show a preview of every row with validation results.
  - Flag duplicate admission numbers, missing admission numbers, unknown learners and out-of-range marks.
  - Save only after the user confirms. Re-importing updates existing records and never creates duplicates.
- Printable term report cards and results sheets.

### 7.12 Fees, receipts and finance

- Fee structure set by the Director and Head Teacher, visible to the Secretary and Accountant.
- Record a payment with amount, method, date and reference. Generate a printable receipt with a sequential number.
- Balances per learner, visible to the learner, parent, Secretary, Accountant and Head Teacher.
- Finance reports: totals by class, by term, and outstanding balances.
- Finance pages designed for quick use on a phone.

### 7.13 Payroll

- Staff salary and deductions.
- Printable staff information slip.
- Visible only to Head Teacher, Director and Accountant.

### 7.14 Leave and permissions

- Teacher submits a request with leave type, dates and reason.
- Director or Head Teacher approves or declines. A decline requires a reason.
- Full log of every request and status, visible to the Director and Head Teacher.

### 7.15 Anonymous feedback

- Teacher submits a suggestion, concern or recommendation with a category.
- The stored record contains no user ID and no link to the sender. Do not store IP addresses or device identifiers with the submission.
- Director and Head Teacher review submissions by category and date, and mark them as Read or Actioned.
- Rate limit: 5 submissions per day per device, enforced without storing the user's identity.
- Show teachers a plain statement of exactly what is and is not recorded.

### 7.16 Complaints

- Parents and learners submit complaints. They are visible only to the Head Teacher and Director.

### 7.17 Pilot report (Director, with Head Teacher review)

- A pilot feedback table holds each item from `/docs/pilot/feedback_from_MRS.pdf`, with its text verbatim and a status (Not started, In progress, Built, Tested, Open).
- AI drafts a report: for each item, what the school asked for, what the system now does, what is still open, and a suggested priority.
- The verbatim feedback text is always shown beside each drafted entry. The draft cannot replace or shorten it.
- Director reviews and edits. Save the approved version with the date and approver's name.
- Printable and downloadable.

### 7.18 Developer tools

- Edit any record, page text, role or setting.
- Audit log of every Developer action, with user, time, table, record and before and after values. Viewable by the Director.

## 8. Data model (minimum)

Create tables with these names and fields, adjusting types as needed. Every table has `id`, `created_at`, `updated_at`.

- `profiles`: user id, role, full name, username, phone, status
- `learners`: admission\_no (unique), full\_name, class\_id, dob, gender, photo\_path, residence, medical\_notes, status, user\_id
- `guardians`, `learner_guardians`: parent details and links
- `admissions`: draft and submitted admission data, status
- `classes`, `subjects`, `class_subjects` (with teacher\_id)
- `timetable_slots`
- `attendance_registers`, `attendance_records`
- `curriculum_sources`: grade, subject, pdf\_path, uploaded\_by
- `curriculum_candidates`: source\_id, page\_no, source\_text, proposed\_type, proposed\_text, status (pending, accepted, rejected)
- `curriculum_items`: grade, subject, type (strand, sub\_strand, outcome), parent\_id, text, source\_page, approved\_by, approved\_at
- `ratings`: learner\_id, sub\_strand\_id, class\_id, term, rating, rated\_by, rated\_at
- `coverage_entries`: class\_id, sub\_strand\_id, teacher\_id, covered\_on
- `schemes`, `scheme_weeks`: status, versioned
- `lesson_plans`: teacher\_id, class\_id, sub\_strand\_id, plan\_date, status (draft, saved), version, content
- `exams`, `rubrics`, `marks`
- `import_jobs`, `import_rows`
- `fee_structures`, `payments`, `receipts`
- `staff_payroll`: salary and deduction fields, restricted by RLS
- `leave_requests`, `leave_decisions`
- `feedback_submissions`: category, body, status, no user reference
- `complaints`: from\_user\_id, to\_roles, body, status
- `pilot_feedback_items`, `pilot_reports`
- `audit_log`: actor\_id, action, table\_name, record\_id, before, after, created\_at

Add indexes on every search and filter column listed in Section 2.

## 9. Security and privacy

- Row-level security on every table. Learners see only their own rows. Parents see only linked learners.
- Anonymous feedback has no path back to a user. Test this.
- All secrets in environment variables. No secrets in code or in the repository.
- Input validation on every form, on the server.
- HTTPS only in staging and production. Secure, HTTP-only cookies.
- Rate limiting on login and on feedback submissions.
- Automatic backups configured. Include a tested restore procedure in `/docs/RESTORE.md`.
- Write `/docs/PRIVACY_NOTICE.md` and `/docs/DATA_RETENTION.md`. Learner data is sensitive under Kenya's Data Protection Act, 2019. Mark the system as not ready for real learner data until these are reviewed by the school.
- Printed documents and exports show only data the printing user is allowed to see.

## 10. Build phases

Complete each phase fully, run its tests, update `/PROGRESS.md`, then continue to the next phase.

**Phase 0: Local setup.**

- Create the repository, folder structure and local database.
- Add the schema for every table in Section 8, with RLS policies per role.
- Seed script: 3 classes, 10 teachers, 60 learners with learner logins, one active exam, 30 days of attendance, sample marks, fee structure, sample payments.
- Create one test account per role, credentials in `.env.local`.
- Role tests: each role sees only what its permissions allow, and a Learner cannot read another learner's rows.
- Report: schema, seed counts, role test results, login page weight.

**Phase 1: Core.**

- Login with two-step verification for required roles, and the lockout rule.
- Role-based home screens, including the Teacher home.
- Learners and admissions, with printable slips.
- Classes, subjects and timetable.
- Attendance and the attendance dashboard.
- Staff list and profiles.
- Developer audit log.
- Performance check on every Phase 1 page.

**Phase 2: Academics.**

- Curriculum extraction tool and review screen, tested on one grade and subject first (Grade 4 Mathematics, or the first KICD PDF available). Show the extracted candidates and their source pages in `/PROGRESS.md` for the Head Teacher to check.
- Curriculum approval workflow.
- Strand and sub-strand rating, including whole-class rating.
- Syllabus coverage and the Head Teacher dashboard.
- Exams, rubrics, marks entry.
- Excel import with preview and validation.
- Report cards and results sheets.
- Schemes of work with AI-drafted activities.
- Daily lesson plans with draft status and versioning.
- Records of Work.

**Phase 3: Finance, workflow and pilot report.**

- Fee structure, payments, receipts, balances, finance reports.
- Payroll.
- Leave requests, approvals and log.
- Anonymous feedback, with the no-identity test.
- Complaints.
- Pilot feedback table seeded from `/docs/pilot/feedback_from_MRS.pdf`.
- Pilot report generator with verbatim feedback shown beside every drafted entry.

**Phase 4: Learner and parent views, and staging.**

- Learner and parent dashboards.
- Timetable views for all roles.
- Printable slips and receipts checked on A4 print preview.
- Full mobile audit (Playwright on a 375px viewport) across every role.
- Speed audit on every core page, recorded in `/PROGRESS.md`.
- Deploy to a staging URL only. Do not point the live domain at it.

## 11. Testing requirements

- Unit tests for permission checks, validation rules, the Excel import, mark range checks, coverage calculations, receipt numbering and the anonymous feedback rules.
- Integration tests for each role's access to each page.
- End-to-end tests in Playwright for: login, teacher takes attendance, teacher rates a class, teacher creates a lesson plan, Head Teacher sees coverage, Secretary admits a learner, learner logs in and sees only their results, anonymous feedback submission.
- Mobile test at 375px and desktop test at 1280px for each core page.
- No test may be skipped to make the suite pass.

## 12. Acceptance checks (all must pass before you finish)

1. All Phase 0 to Phase 4 tests pass.
2. Every role's access matches Section 5, verified by tests.
3. Every core page transfers under 100 KB and is interactive within 2 seconds on the simulated slow 4G profile. Results are recorded in `/PROGRESS.md`.
4. No horizontal scrolling on any page at 375px.
5. The curriculum extraction has been run on at least one KICD PDF, and its candidates are listed in `/PROGRESS.md` with page numbers for review.
6. Anonymous feedback has a passing test confirming no user reference is stored.
7. The pilot report shows verbatim feedback beside every drafted entry.
8. Staging deployment is live, and `/PROGRESS.md` lists its URL.
9. `/PROGRESS.md` ends with a final summary: what was built, what was tested, speed results, known gaps, and the steps the school must take before real data is loaded.

When all nine checks pass, stop and report.

## 13. When to stop and ask

Stop only for these blockers. For everything else, make a reasonable decision, record it in `/DECISIONS.md` and continue.

- A required API key or secret is missing from `.env.local`.
- The KICD PDFs or the pilot feedback PDF are missing from `/docs/`.
- A KICD PDF has no readable text and no OCR is available.
- A deployment target is needed and no credentials exist.

When you stop for a blocker, write the exact missing item in `/PROGRESS.md`, complete everything that does not depend on it, and state the blocker clearly.
