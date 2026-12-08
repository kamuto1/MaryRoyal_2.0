# DECISIONS Audit — 2026-11-22

Frozen source: `docs/decisions_backup_2026-11-22.md` (exact copy of `DECISIONS.md` before editing).
No external source was consulted. Every item needing an official source is marked **owner to supply**.

## Every DEC ID, date and rule

| ID | Date | Rule it sets |
|---|---|---|
| DEC-001 | 2026-11-19 | Express + Nunjucks + PostgreSQL; server-rendered, no client framework. |
| DEC-002 | 2026-11-19 | Print-ready HTML with `@media print`; no server-side PDF generation. |
| DEC-003 | 2026-11-19 | Passwords hashed with pgcrypto `crypt`/`gen_salt('bf')`. |
| DEC-004 | 2026-11-19 | TOTP 2FA for Developer, Director, Head Teacher, Accountant. |
| DEC-005 | 2026-11-19 | `sharp` compresses learner photos under 100 KB; `multer` handles uploads. |
| DEC-006 | 2026-11-19 | SheetJS `xlsx` for Excel import/export. |
| DEC-007 | 2026-11-19 | Anonymous feedback stores no user/IP/device; daily-salted hash rate limit. |
| DEC-008 | 2026-11-19 | Seed placeholder pilot feedback items because the official PDF is missing; upload endpoint for real file. |
| DEC-009 | 2026-11-19 | `pdf-parse` for KICD text extraction. |
| DEC-010 | 2026-11-19 | BoardUI visual language in SSR stack; no React/Tailwind runtime. |
| DEC-011 | 2026-11-20 | Payroll restricted to Director/HT/Accountant; Developer barred. **Owner decision required — do not change.** |
| DEC-012 | 2026-11-20 | Welfare stores amounts/dates/statuses; no encryption or `WELFARE_KEY`. |
| DEC-013 | 2026-11-20 | Welfare loan interest rate NULL by default; Director must set it. **Owner decision required — do not change.** |
| DEC-014 | 2026-11-20 | Advance repayment recorded manually, not by payroll deduction. **Owner decision required — do not change.** |
| DEC-015 | 2026-11-20 | Diary rate limits: 10 messages/day, 3 grade-wide/day. |
| DEC-016 | 2026-11-20 | Fee structures editable only by Director and Head Teacher. **Owner decision required — do not change.** |
| DEC-017 | 2026-11-20 | Curriculum upload roles: teacher, senior teacher, deputy, head teacher, director. Superseded by DEC-040. |
| DEC-018 | 2026-11-20 | One notification component, 5 s auto-dismiss, red dot on unread section. |
| DEC-019 | 2026-11-20 | Secretary sees fee totals but not school-wide outstanding balance. |
| DEC-020 | 2026-11-20 | Welfare membership eligible staff roles; parent/learner/developer excluded. |
| DEC-021 | 2026-11-20 | Staff visibility: HT/Director full, Secretary name/role/phone/email, others no access. |
| DEC-022 | 2026-11-20 | Teacher sees own learners' grades and guardian contacts only. |
| DEC-023 | 2026-11-20 | Exact 8-tier CBC grading formula; formative EE/ME/AE/BE unchanged. |
| DEC-024 | 2026-11-20 | Timetable AI drafting with four deterministic validation rules. |
| DEC-025 | 2026-11-20 | Daily register at 10:00 EAT; holidays suppressed; movable Eid dates and gazette source absent. |
| DEC-026 | 2026-11-21 | Developer query runner/editor removed; migrations only; dashboard numbers only. |
| DEC-027 | 2026-11-21 | Developer cannot upload designs; other five roles can. Superseded by DEC-040. |
| DEC-028 | 2026-11-21 | Password reset matrix, 16-char one-time password, 5 resets/day, no self-service forgot-password. |
| DEC-029 | 2026-11-21 | KICD assistant privacy allow-list; fallback template without AI key. |
| DEC-030 | 2026-11-21 | Secretary staff view excludes status field. |
| DEC-031 | 2026-11-21 | One-time visible password on new account creation. |
| DEC-032 | 2026-11-21 | Class-teacher privileges open immediately on assignment. |
| DEC-033 | 2026-11-21 | Parent account creation by Director/HT/Secretary; no self-service sign-up. |
| DEC-034 | 2026-11-21 | Bulk KICD population marked items approved by Head Teacher. Superseded by DEC-039. |
| DEC-035 | 2026-11-21 | Dependency upgrade boundaries; breaking majors deferred; `xlsx` unfixed. |
| DEC-036 | 2026-11-22 | Red per-section notification badges and single 5 s toast. |
| DEC-037 | 2026-11-22 | Lock after register confirmation and approved document lock. Partly superseded by DEC-041. |
| DEC-038 | 2026-11-22 | Diary records for Director/HT/Deputy and welfare privilege page. Partly superseded by DEC-045 (Deputy part only). |
| DEC-039 | 2026-11-22 | Script approvals reverted; `approval_origin` added; no script may approve. |
| DEC-040 | 2026-11-22 | Upload only Developer/Deputy/HT; Deputy cannot approve; approval HT/Developer. |
| DEC-041 | 2026-11-22 | Class teacher edits until confirmation; manager amends with reason. Contains misplaced loan `disbursed_at` text. |
| DEC-042 | 2026-11-22 | Teacher/Senior Teacher auto-enrolled in welfare; 20 AI plans/day. |
| DEC-043 | 2026-11-22 | AI payload allow-list and rule fallback; plan timing defaults. |
| DEC-044 | 2026-11-22 | KICD parser defaults; extra fields currently "semicolon-joined exact source text" (to be replaced). |
| DEC-045 | 2026-11-22 | Final UI/access defaults; HT view-only schemes, diary records Director/HT only. |

## Structural problems found

1. **Out of order**: DEC-038 is physically last, after DEC-045. It must move between DEC-037 and DEC-039 without changing its ID.
2. **No duplicate IDs** were found in the frozen file.
3. **Contradictions / superseded rules**:
   - DEC-017 allows teacher, senior teacher and director to upload; DEC-040 forbids them. DEC-017 is superseded by DEC-040.
   - DEC-027 forbids Developer upload and allows five roles; DEC-040 allows Developer and only three roles. DEC-027 is superseded by DEC-040.
   - DEC-034 records script-era "approval"; DEC-039 reverts it and forbids script approval. DEC-034 is superseded by DEC-039.
   - DEC-037 locks a register at confirmation; DEC-041 says lock starts at confirmation and edits are allowed until then. Partly superseded (the attendance part), while approved-document locking remains active.
   - DEC-038 grants Deputy diary-record access; DEC-045 restricts it to Director and Head Teacher. Partly superseded for the Deputy part only.
   - DEC-041 contains welfare loan `disbursed_at` text in the defaults bullet; it belongs in a new DEC-046.
   - DEC-044 says extra fields are semicolon-joined; this breaks on source text containing semicolons and must become arrays of exact source lines.
   - DEC-025 lists movable holidays without dates or a source; 2026 gazette reference is **owner to supply**.
4. **No status lines** exist on any entry in the frozen file; step 2 will add them.
5. **Owner decision entries** DEC-011, DEC-013, DEC-014, DEC-016 must be left unchanged and marked "Status: Owner decision required".

## Grade 9 verification (step 2)

`docs/GRADE9_VERIFICATION.md` is complete. The PDF states 4 lessons per week (p6) and ten sub-strand lesson counts totalling 120 (p10–29). Three expected names were **not found verbatim**: 1.2 (PDF "Conserving leftover feed"), 3.2 (PDF "Disinfecting household articles"), 4.2 (PDF "Homemade sun dryier"). These need an owner decision on whether to use the PDF wording or the expected wording. 13 teaching weeks per term is a project default, not from the PDF; the school calendar is owner-supplied.

## Whole-school UI redesign 2026-11-24

All dashboard, curriculum, scheme, lesson-plan, exam, diary, attendance and
navigation changes were applied for every role. New anonymous teacher→admin
messages store no sender identity. CSV scheme upload and its RLS policies were
opened to all four DEC-055 upload roles. Scheme PDFs are rendered as page images
locally so they open inside the app on mobile. No owner decision is pending.

## Production clean slate 2026-11-22 (DEC-063)

Owner instructed "clear all" and chose a full wipe with fresh master accounts
plus removal of all other operational data. DEC-058 (archive, never delete) is
overridden for this one reset only. All operational rows and all users were
deleted with `DELETE` (no DROP/TRUNCATE); the school structure (12 classes, 19
subjects), schema and migration ledger were kept. Nine master staff accounts
were re-created with one-time passwords and `must_change_password=TRUE`.
No deploy was performed. `scripts/clean_for_production.js` records the exact
procedure.

## School sections 2026-11-22 (DEC-062)

Four sections (Eye PG/PP1/PP2, Lower 1–3, Upper 4–6, JSS 7–9) own their own
timetables and learning areas. Teacher accounts must be placed in one section;
classes, timetable, lesson planning and marks are scoped to it. Curriculum
upload no longer asks for a term and lists every local learning area. No owner
decision is pending for this change.

## Working-system defaults 2026-11-22 (DEC-061, DEFAULT-IN-USE)

DEC-061 adopts `pdfjs-dist` for layout-aware extraction and keeps `pdf-parse`
until the new path passes the golden fixtures. All defaults used to proceed
while inputs or owner choices are missing are recorded in the
**DEFAULT-IN-USE register** at the end of `/DECISIONS.md`: library approval,
DEC-011/013/014/016 unchanged, canonical name variants (1.2/3.2/4.2),
Appendix 2 strand-level scope, 46 local PDFs, rule-based AI fallback,
labelled pilot placeholders, 13 weeks per term, 15/65/20 timing, and no local
AI hardware. Each is reviewable by the owner; none was silently applied.

## Curriculum rebuild 2026-11-22 (DEC-055 to DEC-060)

New decisions recorded before coding: upload roles (DEC-055), generated schemes (DEC-056), one-step approval (DEC-057), archive-not-delete (DEC-058), Gemini blueprint rejected (DEC-059), lesson timing pending (DEC-060). Superseded: DEC-052 upload cell and DEC-054 upload roles. Open owner items for this task: school scheme template and calendar, weeks per term and term dates, lessons per week where the PDF is silent, lesson-timing choice, AI key, pilot feedback/status corrections, staging credentials.

## Owner-supplied items

| Item | Status |
|---|---|
| 2026 Kenya public holiday gazette reference | **owner to supply** |
| `docs/pilot/feedback_from_MRS.pdf` | **owner to supply** |
| Expected date of the official pilot feedback file | **owner to supply** |

## New task — rule changes recorded 2026-11-22

| New rule | Supersedes | Owner status |
|---|---|---|
| DEC-047 Every teacher may view any class list/timetable read-only; marking remains taught/led classes only | Part of DEC-032 and DEC-022 | **Owner confirmed 2026-11-22** |
| DEC-048 Any teaching role may upload a design/scheme; Developer uploads official KICD only | DEC-040 (upload roles), DEC-027 | **Owner confirmed 2026-11-22** |
| DEC-049 HT/ST/Deputy verify others' work, never their own; verified designs feed lesson plans | DEC-040 (approval), DEC-045 (HT cannot create/submit schemes) | **Owner confirmed 2026-11-22** |
| DEC-050 Essential-first staff creation; "Profile incomplete" | New | Implemented as stated |
| DEC-051 Temporary password change before any other page | DEC-031 extended | Implemented as stated |
| DEC-052 Permissions table | DEC-040, DEC-045, DEC-027 | Owner may change any cell |

Second owner review 2026-11-22 added as **DEC-054**: auto welfare enrolment for all staff, upload roles narrowed to Dev/HT/Deputy/ST, teacher scheme auto-selection and confirmation, subject-based marks and full class viewing, Secretary profile completion and attendance view-only, Deputy staff-info and Developer exams/classes hidden, Senior Teacher nav upgrade, learner fee balance hidden, real PP1–Grade 9 classes, and a batch of UI/board styling requests. Supersedes the upload-role part of DEC-048.

Owner UI annotation 2026-11-22 added as **DEC-053**: Director attendance view-only (partly supersedes DEC-041), Financial statements as a Director dashboard tab, and removal of Username/Phone/Basic Salary/KRA PIN columns from the staff list.

Still-open owner decisions not touched: **DEC-011, DEC-013, DEC-014, DEC-016**. Blockers: missing local KICD PDFs for several learning areas; missing `docs/pilot/feedback_from_MRS.pdf`; missing staging host/credentials (no deploy). Curriculum assistance uses deterministic application code and does not need an AI provider key.

## Director operational access 2026-12-08 (DEC-067)

The Director may operate school-wide attendance and learning workflows, including
creating and publishing assignments, marking and returning submissions, and
using a personal question bank. Developer-only system controls remain restricted,
and actions stay attributed to the Director rather than impersonating another
user. DEC-053's attendance view-only restriction is superseded; its dashboard
and staff-directory display decisions remain active. Authenticator replacement
still requires the account password and verification of the new code.
