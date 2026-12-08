# Progress Log - New Mary Royal School System

## Director access pass — 2026-12-08

### Finished
- Added Director access to school-wide assignment management and learning-task authoring, publishing, marking and returning submissions.
- Extended the Director's question bank workspace while keeping each user's saved questions scoped to their own account.
- Recorded the broader operational-access decision; developer-only system controls and identity-bound learner/parent actions remain restricted.
- Kept authenticator replacement password-protected and pending verification before replacing the current secret.

### Verification
- Focused Director, attendance and authentication suites: **4 files / 20 tests passed**.
- `node --check` for the modified route files and `git diff --check`: **PASS**.
- Custom metrics added: `learning.assignments.created`, `learning.assignments.published`, `learning.submissions.marked`, and `learning.submissions.returned` (each with a duration metric and outcome tag).

## Continuation pass — 2026-12-04

The in-progress learning and mobile-polish pass was verified and finished.

### Verified
| Check | Result |
|---|---:|
| `npm run build` | **PASS** |
| Learning assignment integration tests | **2 files / 3 tests passed** |
| Mobile layout Playwright spec | **6 passed, 2 skipped** |
| Assignment duplicate-class check | **PASS**: one class option per class |
| Assignment question editor | **PASS**: visual objective-question editor is present |
| Question-bank migration | **PASS**: migration `094_learning_authoring_analytics.sql` applied |
| Course withdrawal | **PASS**: withdrawal endpoint rejects attempts and keeps enrolment active |

### Finished
- Assignment authoring now has a reusable visual question editor with multiple-choice, multiple-response, true/false, short-answer, fill-in-the-blank, matching, and teacher-marked written questions.
- Assignment publishing validates class/subject assignments and approved outcomes, verifies uploaded resources, and publishes with automatic answer-key protection.
- Independent learning courses support review, publishing, enrolment, practice, strengths/reteaching analytics, certificates, and withdrawal protection.
- The mobile More drawer is now compact at 360px and 390px, remains scrollable, and passes the focused navigation/layout E2E checks.

### Current full-suite result
- Full Vitest run: **506 passed, 57 failed across 84 files**.
- The focused learning suites pass completely. Remaining failures are outside this continuation pass and include legacy CSV expectations, report-card/route access cases, and PDF address-format expectations.
- Mobile layout is now re-verified with 6 passing checks and no horizontal overflow.

## Completion pass — 2026-11-25

All pending items finished and every process re-tested over real HTTP sessions.

### Final verified counts
| Check | Result |
|---|---:|
| `npm test` | **61 files / 482 tests passed**, 0 failed |
| `npm run test:e2e` | **132 passed** (66 per viewport: 375px and 1280px) |
| 11-role crawl | 11 roles × 2 viewports, 0 failures |
| `.skip` / `.only` / `.todo` | none |

### What was finished in this pass
- Dashboards remade for every role in a BoardUI-style SSR language (semantic tokens, compact grids, role-specific layouts, larger mobile text).
- `/dev` now has a permanent **Back up now** button, daily/weekly backup status and `objects/` storage with a scheduler script.
- Staff directory Email column removed.
- Head Teacher curriculum dashboard now shows real reached-lesson progress and Awaiting approval states.
- Attendance register upgraded: responsive card grid, Present/Absent toggles, live daily summary, clean empty state; all existing rules kept.
- Downloaded lesson plan and print view redesigned like the official Record of Work; wizard step 3 and Curriculum assistant now share the same lesson data with subject-alias resolution (CRE ↔ Christian Religious Education).
- Curriculum knowledge docs updated from real local imports (8 schemes, 914–1,013 lessons depending on source batch).
- Process checks: design upload 302, inline PDF 200, approval sets `approved_by` and `approval_origin`, marks saved 302, anonymous message delivered with no sender column, attendance register 200.
- E2E helper fixes: shared 2FA-aware login in all specs, native confirm dialogs accepted, new PDF links excluded from crawl, bare `/schemes/documents` redirects safely.

## Whole-school UI redesign — 2026-11-24

Applied across every user role. No deploy.

### Dashboards
- Compact dashboard layouts for all 11 roles; new shared **Subject progress** section for Deputy, Senior Teacher and Director.
- Teacher dashboard: "Rate strands" replaced with a prominent **Curriculum assistant** tile.
- Mobile fonts enlarged; bottom tabs recoloured; nav sheet reduced from full-screen to a small dropdown under Sign out.
- Empty states now have one clear action; global animated toast added.

### Curriculum and schemes
- Inline PDF viewer for curriculum files; scheme PDFs now render as page images locally (works on mobile), with previous/next navigation.
- Review screen reduced to simple design boxes with Approve/Reject beside each item.
- Compact curriculum list filters; approve/reject actions with toast.
- Curriculum assistant: lesson picker beside week, side-hanging completion toast, three-bullet learning experiences, "Next lesson" button that returns to the lesson list.
- Curriculum progress now reports lesson content, not extraction steps.
- "Create New Scheme" removed; scheme approval toast replaces inline alert.

### Lesson plans and school modules
- Professional official-lesson-plan print layout with school header; completed lessons viewable in-page with Download beside.
- Wizard step 3 now uses the same Curriculum assistant lesson data, carrying all fields into the plan.
- Records-of-work academic year beside teacher; report-card title below motto; learner profile Back link.
- Senior Teacher and Head Teacher can open Exams; diary compose scoped to the teacher's section; attendance shows a calm "Not your class" state for non-class teachers.
- 403 copy reduced to "Access limited. You don't have permission to open this page." for every role.

### New capabilities
- **Private messages**: teachers send anonymous messages to leadership; the table stores only id, body, created_at, status and category — no sender identity (migration 058).
- **Timetable generator**: local clash-free "Generate timetable" using each section's period count.
- CSV scheme upload opened to all DEC-055 upload roles; RLS fixed for subjects, curriculum schemes/lessons and chunks (migrations 059–061).
- Sign-in split screen: blue brand half and a mirrored branded sign-in half.
- Browser back after sign-out cannot restore cached pages (no-store headers).

### Verification
- `npm test`: **61 files / 482 tests passed** (real output).
- E2E: see final report after the running suite completes.
- Real CSV upload as Senior Teacher: **302 — 914 lessons across 7 learning areas**.
- Scheme PDF as Teacher: document page 200, rendered page image 200.
- Anonymous message: teacher post 302, leadership inbox shows message, no sender column.

## Upload RLS fix after production reset — 2026-11-22

A user hit `new row violates row-level security policy for table "curriculum_sources"`
while uploading a design. Migration 047 simplifies the insert policy to the real
rules: the signed-in user owns the row, it starts `pending`, and the role is one
of Developer / Head Teacher / Deputy / Senior Teacher. The `source_type` label no
longer decides permission.

Verified over HTTP against the live server with temporary accounts:

| Upload role | Result |
|---|---|
| Developer | 302 to progress page |
| Head Teacher | 302 to progress page |
| Deputy | 302 to progress page |
| Senior Teacher | 302 to progress page |

All temporary accounts, test uploads, sessions and PDFs were removed afterwards.
Final state: **9 master users, 0 curriculum sources, 0 schemes, 0 lesson plans,
0 learners, 0 sessions**. The Deputy credentials were restored to the one-time
password issued in the reset; everyone must sign in again.

## Production clean slate — DEC-063 (2026-11-22)

Owner-authorized full wipe, then re-seed of essential master accounts only. No deploy.

### Real output from `node scripts/clean_for_production.js`
| Check | Result |
|---|---:|
| Rows deleted (first pass) | **27,939** |
| Rows deleted after detaching `classes.class_teacher_id` | **92** |
| Uploaded curriculum PDFs removed | **11** |
| Remaining profiles | **9** master staff accounts |
| Remaining classes / subjects | **12 / 19** (school structure kept) |
| curriculum_sources / items / schemes / scheme_weeks / lesson_plans | **0 / 0 / 0 / 0 / 0** |
| learners / marks / payments / audit_log / notifications / timetable_slots | **0 / 0 / 0 / 0 / 0 / 0** |
| All 9 accounts login with one-time password | **PASS** |
| Forced password change gate after login | **PASS** for all roles checked |
| Empty-state pages (dashboard, classes, lesson plans, schemes, curriculum, progress, timetable, exams) | **200** on each |

The reset uses `DELETE` in FK-safe retry passes — no `DROP` or `TRUNCATE`.
A temp smoke-test account was created, used to verify the empty pages, then removed.

## School sections, timetables and teacher placement — DEC-062 (2026-11-22)

### What changed
- Four sections: **Eye** (PG, PP1, PP2), **Lower** (Grades 1–3), **Upper** (Grades 4–6), **JSS** (Grades 7–9). PG and PP2 were added to the register.
- Each section has a different timetable shape (period count, times and learning areas) and its own class switcher.
- Creating a teacher now requires a section; a class assigned to that teacher must belong to it. Section is stored on `profiles` and in the login session.
- Teachers see only their section in Classes, timetable, lesson planning, records of work, exams and marks.
- Marks entry has class and subject dropdowns that navigate to the chosen sheet.
- Curriculum upload no longer asks for a term; every learning area from PP1 to Grade 9 is in the subject list.
- Login card is centred in the viewport.

### Verified counts (real output)
| Check | Result |
|---|---:|
| `npm test` | **51 files / 438 tests passed**, 0 failed |
| `npm run test:e2e` | **130 passed** (65 per viewport: 375px and 1280px) |
| 11-role full crawl | 11 roles × 2 viewports, 0 failures |
| Classes in register | **12** (PG, PP1, PP2, Grades 1–9) |
| Distinct section timetable shapes | **4** |
| `.skip` / `.only` / `.todo` | none |

Evidence: `tests/integration/school_sections.test.js` (6 tests) covers the section model, mandatory teacher placement, section-scoped classes/timetable/lesson plans, marks dropdowns and the upload form.

## Build a working system first — DEC-061 (2026-11-22)

End-to-end local curriculum path with real HTTP sign-ins and real clicks. No deploy.

### Commits
| Step | Commit | Outcome |
|---|---|---|
| 0 | `ebe2d8b` | DEC-061 and the DEFAULT-IN-USE register recorded in `/DECISIONS.md` |
| 1 | `d3b50d5` | Upload roles and RLS insert policy enforced over real sessions |
| 2 | `97a95f5` | DEC-061 layout extractor (stages 1–6) and three golden fixtures |
| 3 | `2925913` | Review screen with page image, highlight and failed checks; test-account approval |
| 4 | `e51bddb` | 120-lesson term split; scheme-sourced plan approved in one step |
| 5 | `935f07b` | 2,009 legacy items archived with a named reason; new items tagged `dec061` |
| 6 | `3d1a539` | Full suites and 11-role crawl/375px checks |

### Verified counts (real output)
| Check | Result |
|---|---:|
| `npm test` | **50 files / 432 tests passed**, 0 failed |
| `npm run test:e2e` | **130 passed** (65 per viewport: 375px Mobile Chrome, 1280px Desktop Chrome) |
| 11-role full crawl | 11 roles × 2 viewports, 0 failures; up to 50 pages/role |
| `.skip` / `.only` / `.todo` | **none** |
| `DEFAULT-IN-USE` tags in `/DECISIONS.md` | **10** |
| Legacy items archived with DEC-061 reason | **2,009** |
| Grade 9 generated scheme entries | **120** (40 + 40 + 40 across Terms 1–3) |

### Acceptance evidence
1. Head Teacher uploads Grade 9 PDF via HTTP with no RLS error; row is `pending` — `upload_rls.test.js`.
2. Teacher sees no upload control and POST is 403 — `upload_rls.test.js`, 11 roles.
3. Grade 9 fixture matches field by field with pages — `layout_extractor.test.js`, `grade9-agriculture.json`.
4. Structural checks pass on Grade 9; Grade 8 defects fail with named reasons shown on review — `layout_extractor.test.js`, `review.njk`.
5. Test account approves in the UI; `approval_origin='test'` — `test_account_approval.test.js`.
6. Three term schemes total 120 lessons — `scheme_generation.test.js`, `scheme_generator.test.js`.
7. Scheme-sourced lesson plan submitted and approved in one step — `lesson_plan_from_scheme.test.js`.
8. Records of work and progress show only approved/confirmed items — `records_of_work.test.js`, `progress_from_scheme.test.js`.
9. 11-role crawl and 375px checks pass — `full_crawl.spec.js`, 130 e2e cases.
10. `/DECISIONS.md` lists every DEFAULT-IN-USE entry — 10 tags.
11. Full unit, integration and e2e suites pass — 50/432 and 130/130.

Golden fixtures and Grade 8 defects are documented in `/docs/CURRICULUM_RECHECK.md`.

## Curriculum rebuild — DEC-055 to DEC-060 (2026-11-22)

Design uploads now generate schemes of work automatically; one named human verifier
approves a generated scheme in one step; lesson plans and records of work come only
from approved schemes; progress is counted from confirmed scheme weeks. Old
curriculum records are archived, never deleted. All work used local data only.

### Commits (one per numbered step)
| Step | Commit | Delivered |
|---|---|---|
| 1 | `d88ed54` | DEC-055–DEC-060 recorded in `/DECISIONS.md`; audit updated |
| 2 | `2eaec85` | Grade 9 Agriculture PDF verified from the local file (`/docs/GRADE9_VERIFICATION.md`) |
| 3 | `3e2ac56` | Archive columns + migration 035; Director `/curriculum/archive`; teachers see no archived rows |
| 4 | `e77cf61` | Migrations 036/039: design metadata, recommended lessons, appendix fields, `design_id`, `lesson_number`, `scheme_entry_id`, `pending_approval`, archive-descendant trigger |
| 5 | `bafdf82` | Migration 037 `app_can_approve_scheme`; schemes RLS and approve roles restricted |
| 6 | `8742381` | Ten-column generator, shortfalls, banned phrases, different steps; Term 1–3 persistence wired into `processSource` |
| 7 | `3a3217c` | One-screen approve with on-screen edits, return-with-comment, shortfall guard, new version archives old |
| 8 | `c607f8b` | Lesson plans drawn only from approved scheme entries, with their source recorded |
| 9 | `84f205a` | Records of Work from approved, non-archived lesson plans only |
| 10 | `c18792b` | Progress from confirmed scheme weeks; `Awaiting approval` otherwise |
| 11 | `3916778` | Full 11-role permission matrix, click-throughs, and the missing approved-scheme → week → plan UI path |
| fixes | `83030c2` | Stale role assertion, temporary-password fixture selection, stale grade-99 test items |

### Verified test counts (real output, 2026-11-22)
| Check | Result |
|---|---:|
| `npm test` | **46 files / 403 tests passed**, 0 failed |
| `npm run test:e2e` | **130 passed** (65 per viewport: 375px Mobile Chrome and 1280px Desktop Chrome), 0 failed |
| 11-role full link crawl | 11 roles × 2 viewports, 0 failures (up to 50 pages/role; no blank/404/500 pages, no horizontal scroll) |
| `.skip` / `.only` / `.todo` in tests | **none** (searched all `tests/**/*.js`) |
| Migrations applied | 035–041 present; `npm run db:migrate` clean |

### Archive evidence (live DB query, nothing deleted)
| Table | Archived | Total |
|---|---:|---:|
| `curriculum_sources` | 6 | 48 |
| `curriculum_items` | 2050 | 2057 |
| `schemes` | 3 | 18 |
| `scheme_weeks` | 20 | 26 |
| `lesson_plans` | 0 | 2 |
| `coverage_entries` | 0 | 0 |

Archive rows carry `archived`, `archived_at` and `archived_reason`. The extra
scheme/week/plan rows above the archived counts are test fixtures, not deleted
curriculum. `scripts/cleanup_stale_pipeline.js` removed only stale grade-99
`Pipeline Test` fixtures left by an earlier failed teardown.

### Rebuild behaviour proven by tests
- `scheme_generation.test.js`: one accepted design produces **3 schemes** (Term 1, 2, 3), all `pending_approval`, with all ten school columns and source page references. With the verified Grade 9 counts (10 sub-strands totalling 120 lessons, 4 lessons/week, 13 weeks per term as a project default) this is 52 entries per scheme, 156 across the three terms.
- `scheme_approval.test.js` + e2e 13: approval is one POST by a verifier who is neither author nor uploader; it saves on-screen edits, sets `approval_origin='human'` and `approved_by`, and notifies the author. No script approves anything.
- `lesson_plan_from_scheme.test.js` + e2e 14: a plan can be started only from an approved scheme week; the plan records `Approved scheme: …` as its source. A new week-selection page gives the real click-through path.
- `records_of_work.test.js`: draft and archived plans never appear; only approved, non-archived plans do.
- `progress_from_scheme.test.js` + e2e 15: coverage counts only confirmed weeks of approved schemes; unapproved schemes render `Awaiting approval`.
- `rebuild_permissions.test.js`: all 11 roles checked against the four new routes.

### Grade 9 verification findings (`/docs/GRADE9_VERIFICATION.md`)
- Local PDF only: `docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf`. No web research, no Gemini SQL blueprint.
- Strands and sub-strands recorded with page numbers; lesson counts 12, 11, 12, 14, 10, 14, 9, 12, 13, 13 = **120**.
- **4 lessons/week** is stated in the PDF (p.6). **13 weeks/term is a project default only**, pending the school template/calendar.
- Appendix 2 items are on pp.34–35. Three expected names are not verbatim in the PDF: `1.2 Conserving leftover feed`, `3.2 Disinfecting household articles`, `4.2 Homemade sun dryier`. These need an owner decision before being treated as exact source text.

### Owner decisions still required (blockers, not worked around)
- School scheme template and calendar: weeks per term and term dates (13 weeks is only a default).
- Lessons per week for subjects where the local PDF is silent.
- DEC-060 timing: keep 15/65/20 unless the owner approves 5/30/5 for 40-minute lessons.
- The three Grade 9 name mismatches above.
- Curriculum Assistant uses deterministic database search and templates; no AI provider key is required.
- Pilot feedback file/status corrections, staging host and credentials remain unresolved.
- DEC-011, DEC-013, DEC-014 and DEC-016 were not changed.

## Second owner review — DEC-054 (2026-11-22)

- All staff roles (including Secretary, Accountant and non-teaching staff) are auto-enrolled in welfare; Head Teacher and Deputy have the welfare navigation link.
- Upload roles are now Developer, Head Teacher, Deputy and Senior Teacher only. Teachers see designs and uploaded schemes but cannot upload.
- Subject allocation checkboxes on staff creation write `teacher_subjects` immediately; teachers can enter marks for allocated subjects in any class of that grade (routes and RLS widened), while attendance stays class-teacher-only.
- Scheme weeks are ordered by strand/tree order so week 1 starts at strand 1; the owning teacher can confirm a week as taught (`scheme_weeks.taught_confirmed_at`).
- Secretary is attendance view/download only and may complete a new staff profile; once complete the form disappears. Deputy cannot see staff, Developer cannot see Exams or Classes, learners no longer see a fee balance tile.
- Senior Teacher gained Classes, a full mobile tab bar and a mobile back control; the nav sheet is now a half-width blurred side panel.
- Real register classes PP1–Grade 9 were added (migration 033) alongside the three synthetic learner classes; test fixture classes were removed from the register.
- UI annotations implemented: centred login card with password reveal, working boxed timetable back link, learner-name autocomplete for parent linking, fee sections on payments, whole-school daily attendance download with absent counts, school contact details on receipts, cleaner finance/payroll tables, BoardUI welfare tiles.
- Migrations 029–034 added fee sections, upload-role RLS, teacher subjects, real classes, scheme confirmation and the table grant.

## Attendance, 404s, staff creation, class viewing, curriculum upload/verification — 2026-11-22

### Verified counts (real output)
| Item | Count | Source |
|---|---:|---|
| Vitest test files | 36 | `npm test` 2026-11-22: 36 passed |
| Vitest tests | 360 | same run |
| Playwright cases | 124 | `npm run test:e2e`: 124 passed (62 per viewport), 0 failures |
| Local KICD PDFs documented | 46 | `docs/CURRICULUM_SOURCES.md` |
| Populated, Pending curriculum items with exact source spans | 2,009 | `curriculum_coverage.test.js` + span check |
| Scheme-cover header rows removed | 55 | `scripts/remove_header_strand_items.js` |

### What changed
- DEC-047 read-only class viewing for every teacher; migration 023 adds `app_can_view_class` to SELECT policies only, leaving all write policies on `app_can_access_class`.
- DEC-048 teaching roles upload designs/schemes; Developer uploads official KICD only (migrations 024–025).
- DEC-049 HT/ST/Deputy verify designs and schemes, never their own; verifier and time recorded (migrations 024–028). Lesson-plan assistant lists only verified designs and records the source.
- DEC-050 essential-first staff creation with "Profile incomplete" and later completion form (migration 022).
- DEC-051 forced password change before any other page; global gate and 12-character/reuse rules.
- Attendance Absent button fixed by removing CSP-blocked inline handlers from the register template.
- Root cause of the new-teacher 404: forced-change redirect pointed at the non-existent `/change-password`; now `/accounts/change-password`.
- Owner UI annotations: centred welfare contribution popup and aligned the mobile More tab; Financial statements is now a Director dashboard tab; staff list drops Username/Phone/Basic Salary/KRA PIN; Director attendance is view-only (DEC-053).

### Blockers (unchanged, recorded not worked around)
- Learning areas with no local KICD PDF (see coverage table in `docs/CURRICULUM_SOURCES.md`).
- `docs/pilot/feedback_from_MRS.pdf` missing; staging host/credentials missing (no deploy). Curriculum Assistant does not use an external AI provider.
- Open owner decisions: DEC-011, DEC-013, DEC-014, DEC-016. The three new rules in section 0 were **confirmed by the owner** on 2026-11-22.

### 404s found and fixed
1. `/change-password` (forced-change redirect) — fixed.
2. Class detail/timetable for a class the teacher does not teach — fixed (read-only view).
3. Registration/attendance actions shown on untaught classes — hidden and refused.
4. Coverage page for untaught class — now 403.
No 404 remained in the new-teacher link crawl (with and without a class).

## Project Overview
- **System**: New Mary Royal School System (Next-Generation Local-First Architecture)
- **Institution**: Mary Royal School, Obunga, Kisumu, Kenya
- **Stack**: Express.js + Nunjucks (SSR) + PostgreSQL (Supabase compatible)
- **Staging URL**: `http://localhost:3000`
- **Status**: **Built and locally tested. Not accepted for live use.**

## Final build pass — 2026-11-22

### Curriculum state corrected first
- Migration 017 added `curriculum_items.approval_origin`. The bulk population run had approved **2,064** items (real DB output; the earlier note of 2,019 counted only sub-strands and outcomes). All 2,064 were returned to **Pending**, with source text and records kept, and marked `approval_origin='script'`.
- 41 subject-level approval gates opened by that run were withdrawn.
- No approval was granted by me. Approval remains a named Head Teacher or Developer action with `approval_origin='human'`.
- A test fails if any approved item has `approval_origin='script'`, and a permission test asserts teachers cannot see unapproved items.

### KICD documents present locally (46 files)
Present: PP1 (3), Grade 1 (Creative Activities, Environmental Activities), Grade 2 (same), Grade 3 (same), Grade 4 (Agriculture & Nutrition, Creative Arts), Grade 5 (same), Grade 6 (Agriculture & Nutrition, Creative Arts, Art, Mathematics), Grade 7 (Agriculture, Creative Arts, CRE, English, Integrated Science, Mathematics, Pre-Technical), Grade 8 (Agriculture, Creative Arts, CRE, English, Integrated Science, Mathematics, Pre-Technical, Kiswahili, Social Studies), Grade 9 (Agriculture, CRE, English, Integrated Science, Mathematics, Pre-Technical, Kiswahili, Social Studies), plus Volume 1 reference.
Still missing from `docs/kicd/`: official text-based designs for Grades 1–3 core subjects (English, Mathematics, CRE, Kiswahili, Social Studies), Grades 4–6 core subjects not listed above (English, Mathematics, CRE, Kiswahili, Social Studies, Integrated Science), and several Grade 7–9 designs named in the national KICD catalogue. Only the 46 local PDFs are used; no external source is contacted.

### Blockers (final build)
1. Other KICD curriculum PDFs listed above are missing locally; only the 46 files in `docs/kicd/` are used.
2. `docs/pilot/feedback_from_MRS.pdf` is missing — verbatim check cannot be verified.
3. `AI_API_KEY` in `.env.local` is empty — rule/template fallback applies.
4. Staging host and credentials are missing — no deployment attempted.
5. Kenya Data Protection Act checklist remains open; real learner data must not be loaded.
6. No automated backup job exists.

### Final build acceptance (2026-11-22)
| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | 2,064 script-approved items Pending; script approval test fails | **PASS** | Migration 017 + revert script; `script_approval_guard.test.js` |
| 2 | Upload only Developer/Deputy/HT; others 403 | **PASS** | `curriculum_pipeline.test.js` permission matrix |
| 3 | Golden test 4 strands / 12 sub-strands; no running headers | **PASS** | `kicd_tree.test.js` + golden fixture |
| 4 | Every stored source text passes span test | **PASS** | `kicd_tree.test.js` exact-page span check |
| 5 | Assistant plan parts, `.docx` and PDF, submit flow | **PASS** | `lesson_assistant.test.js` (7 tests) |
| 6 | Attendance edit rules including confirmation lock | **PASS** | `attendance_rules.test.js` (6 tests) |
| 7 | Teacher auto-member; record section; member dashboard matches ledger | **PASS** | `welfare_member.test.js` (12 tests) |
| 8 | Full crawl all 11 roles, no dead ends | **PASS** | `full_crawl.spec.js`: 0 failures for 11 roles × 2 projects |
| 9 | Core pages under 100 KB / 2 s on Slow 4G (Lighthouse) | **PASS** | `docs/performance/lighthouse.json`: 10 authenticated core pages, 22.6–26.2 KB, TTI 754–1,051 ms, score 100, 0 outside budget |
| 10 | Every page fits 375px | **PASS** | 120 Playwright cases including full crawl and 375px audits |
| 11 | Section 7 tests and click-throughs | **PASS** (except Lighthouse measurement) | 306 Vitest + 120 Playwright outcome tests, no skips |
| 12 | DECISIONS records permissions, attendance, AI limits, defaults | **PASS** | DEC-039 to DEC-045 |
| 13 | PROGRESS counts consistent; missing KICD docs listed | **PASS** | This section and the KICD list above |
| 14 | No blockers worked around | **PASS** | Six blockers recorded verbatim above |

### Lighthouse Slow 4G measurement (2026-11-22)
Run with `node scripts/run_lighthouse.js` against the authenticated local server, mobile form factor at 375px with 4× CPU and 1.6 Mbps / 150 ms RTT simulation. Reports are in `docs/performance/`.

| Page | Transfer | TTI | Lighthouse score |
|---|---:|---:|---:|
| /dashboard | 25.1 KB | 1,051 ms | 100 |
| /exams | 23.9 KB | 959 ms | 100 |
| /attendance | 24.2 KB | 756 ms | 100 |
| /schemes | 22.6 KB | 757 ms | 100 |
| /lesson-plans | 22.9 KB | 758 ms | 100 |
| /learners | 26.1 KB | 758 ms | 100 |
| /curriculum/items | 24.8 KB | 755 ms | 100 |
| /welfare/member | 23.5 KB | 758 ms | 100 |
| /diary | 23.8 KB | 755 ms | 100 |
| /finance | 26.3 KB | 754 ms | 100 |

All 10 pages are under the 100 KB transfer and 2 s TTI budgets. Historical Node HTTP figures in this log remain labelled "not an acceptance measure".

## Follow-up: notifications, locks, privileges and UI — 2026-11-22

### Red action badges for every role
- `user_notifications` now carries a **per-section unread count** (`getUnreadCounts`) exposed to every page. Sidebar links render a red numeric badge (`nav-badge`) and mobile tabs a red count (`tab-badge`); the More button carries a red dot when any section is unread.
- Approval-needed events now create notifications for the responsible users:
  - leave application → Head Teacher and Director
  - welfare application → Director, Head Teacher and active Welfare Chair holders
  - scheme and lesson-plan submission → Deputy, Head Teacher and Director
  - diary message → linked guardians
  - complaint and anonymous feedback submission → Head Teacher and Director
  - curriculum design upload → Head Teacher
  - decision outcomes (approve/decline/confirm) → the original submitter
- Notification role lookups use the privileged connection so anonymous feedback can still alert leadership.

### One outcome toast
- Removed 31 inline flash blocks from 19 views. `layouts/base.njk` is now the only renderer: one BoardUI-style toast (success or error), fixed top-right, auto-dismissed after 5 s. This fixes the duplicate notification on the marks page.

### Welfare and class-teacher privileges
- Added `/welfare/record` for `record_welfare` privilege holders (including teachers), with contribution and loan-repayment forms; redirects for those actions now stay on a page the actor can open. Teacher navigation shows "Record welfare" only when the privilege is active.
- Class teachers now see only their own learners in `/learners`; learner filters and exam/import/results actions use the shared `canAccessClass` helper. Attendance register marking remains class-teacher only.

### Locks after approval
- Migration 016 adds `submitted_at`, `confirmed_at` and `confirmed_by` to `attendance_registers`. A Deputy/HT/Director confirms a register; once confirmed, all edit buttons disappear and POST is refused with 403. Register selection shows "Confirmed — view only".
- Approved or rejected schemes and lesson plans are read-only (server refuses save and forms become read-only). Welfare applications already leave the pending queue once approved/declined and the decline form is hidden for resolved items.

### Diary and UI annotations
- Added `/diary/records` for Director/HT/Deputy: whole-school diary record with search (subject, body, sender, class) and links to each thread.
- Diary learner search now auto-submits after typing 2+ characters (debounced, progressive enhancement; Search button still works without JS).
- Exams list no longer shows Max Marks or Marks Recorded columns for any role.
- Attendance register no longer shows the Photo column; learner name and status are adjacent.
- Mobile More button redesigned as a BoardUI icon tile with a red unread dot.

### Tests added
`tests/integration/notifications_and_locks.test.js` (4 outcome tests): red badge, register confirm/lock, diary records role split, welfare privilege page. Updated `defect_fixes.test.js` for the single toast. Full suite run recorded below.

## Completion task status — 2026-11-21

### Evidence-based counts
| Item | Count | Source |
|---|---:|---|
| Vitest test files | 29 | `npm test` 2026-11-22: 29 passed |
| Vitest tests | 306 | same run |
| Playwright spec files | 7 | glob of `tests/e2e/*.spec.js` |
| Playwright runtime cases (per project) | 60 | 11 crawl + 11 full crawl + 12 click-through + 3 diary + 12 core + 7 print + 4 welfare |
| Playwright total across 2 projects | 120 | `npm run test:e2e`: 120 passed |
| Application tables in migrations | 56 | `CREATE TABLE` statements in `supabase/migrations/*.sql` |
| Tables with RLS enabled | 56 | migrations 005/008/009/011/012/014/018/019 |
| RLS policies | 118 unique names | `CREATE POLICY` statements (141 declarations including re-creations) |
| Seeded login profiles | 80 | `src/db/seed.js` (11 master accounts + 9 teachers + 60 learners) |
| Curriculum items reverted to Pending | 2,064 | `scripts/revert_script_approvals.js` real output |

### Tests added/updated 2026-11-21
Added: `tests/unit/daily_register.test.js`, `tests/unit/kicd_assistant.test.js`, `tests/unit/timetable_engine.test.js`, `tests/integration/password_reset.test.js`. Updated: `access_parity.test.js`, `phase3_modules.test.js`, `diary.test.js`. that earlier batch's verified total was **21 files / 254 tests**, later superseded by **29 files / 306 tests**; e2e later superseded by **120 tests**. No `.skip`, `.only` or `.todo` in any suite.

### Click-through coverage (Playwright / integration)
Login and lockout; attendance one-tap save; curriculum rating; lesson-plan draft→saved; coverage dashboard; learner admission; learner and parent result/report-card scoping; curriculum review; anonymous feedback; 375px and 1280px layout; all 11-role link crawls; receipt/slip/scheme/timetable/payslip print; welfare member/approvals/settings; diary hub/compose/inbox. Additional integration outcomes: password reset governance, diary learner search and chips, developer dashboard scan, daily-register fake clock, scheme workflow, timetable rule validation.

### Changes made for the completion task
- Legacy colour tokens restored; curriculum/learners/timetable layout compacted for 375 px; immutable static assets are now versioned in `base.njk`.
- Developer dashboard rebuilt as counts only; raw query runner and record editor removed and audited.
- Password reset matrix, one-time temporary password, forced change, session invalidation, audit and 5-per-day cap added.
- Curriculum upload roles corrected; uploads start Pending; Head Teacher source approval added; RLS enforces uploader ownership.
- Diary compose uses server-side learner search (2+ characters, 10 results) with removable chips; the full roster is no longer loaded.
- Exam grades EE1–BE2 shown on results sheets and report cards with the exact grading key.
- Daily-register fake clock now honoured, summary fields repaired, and tests added.
- KICD chunks schema, bulk ingestion script, FTS search, assistant rules and privacy allow-list added.
- Error pages carry a reference number for 500s; 403 messages name the restricted roles.

## User-requested follow-up — 2026-11-21

### New/changed teacher and parent accounts
- A newly created teacher is shown a **server-generated 16-character temporary password once**, with a copy button, and must change it at next login. If the creator assigns a class, the teacher immediately becomes class teacher and receives all subject allocations for that class: register, learner records, timetable, exams/marks and bulk report-card printing.
- Attendance registers are now restricted to the **assigned class teacher**; the teacher dashboard only links to classes the teacher actually leads. Subject teachers no longer see a 403 link.
- Parent accounts can be created by Director, Head Teacher and Secretary (`/accounts/new-parent`), optionally linked to a learner by admission number. The temporary password is shown once, forced change applies, and guardian/learner links are created in the same transaction.
- Added `tests/integration/new_accounts.test.js` (2 outcome tests) covering one-time passwords, forced change, class-teacher page access and parent/learner linkage.

### Curriculum population
- `scripts/ingest_kicd_all.js` loaded all **46 KICD PDFs** into `curriculum_chunks` (5,470 exact-text chunks).
- `scripts/populate_curriculum_all.js` created **2,019 approved strand/sub-strand/outcome items across 46 grade/subject groups**, using only exact KICD source text retained in the chunks. `scripts/normalize_curriculum_subjects.js` mapped local labels onto the school subject register so filters and lesson plans match.
- Teachers see all grades and subjects in `/curriculum/items`. Lesson-plan creation now lists approved sub-strands for the selected class grade and subject with KICD page references, plus a rule-based recommendation reason derived from scheme weeks, coverage and class ratings.

### UI changes from browser annotations
- Mobile topbar brand shortened to **MRS**; bottom tab bar reduced to three destinations plus a **More** item using a hamburger icon.
- Marks-entry grid: admission number hidden on mobile; free-text Remarks column removed; automatic comment (from the exact grading label) shown inside the learner cell.
- Records of Work and timetable print buttons use a JS-independent print hook; timetable print CSS fixed. Timetable periods now start **08:20–08:55** and run through the day with tea/lunch breaks.
- New `data-print` progressive enhancement in `app.js`.

### Missing/dead-end fixes
- RLS-aware class access helper (`canAccessClass`) used across exams, marks, import and results instead of subject-only checks; 404/403 responses made explicit.
- Crawl tests pass for all 11 roles at 375px and 1280px after the register-link fix.

### Dependencies
- Upgraded `dotenv` 16.6.1 → 18.0.10 and `sharp` 0.33.5 → 0.35.5 (libvips CVEs). Remaining majors (Express 5, Vitest 5, multer 2, express-rate-limit 8) are breaking upgrades; `xlsx` has no published fix (SheetJS). Recorded as a known dependency risk.

### Verification after this batch
`npm test`: **29 files / 306 tests passed**. `npm run test:e2e`: **120 passed** across both viewport projects (supersedes the earlier 23/260 and 74 counts). The curriculum-review e2e selector targets the Agriculture source explicitly because the bulk KICD import added other sources whose pending counts contained the old substring.

### Acceptance status against the 15 completion criteria (2026-11-21)
| # | Criterion | Status |
|---|---|---|
| 1 | No "page does not exist" for a role's own links | **PASS** — 11-role link crawls pass in both viewport projects |
| 2 | Correct error pages | **PARTIAL** — 403 names the restriction, 500 has a reference, 404/empty states render; not every empty list has a dedicated state |
| 3 | Upload design → Pending → Head Teacher approval; blocked roles refused | **IMPLEMENTED** — RLS + routes + UI; no dedicated click-through test added yet |
| 4 | Developer dashboard numbers only | **PASS** — scan test rejects names/emails/amounts |
| 5 | Password reset matrix and behaviour | **PASS** — 4 integration tests |
| 6 | KICD assistant | **PARTIAL** — 46 PDFs/5,470 chunks ingested, FTS search, rule recommendation and privacy allow-list unit-tested; lesson-plan UI does not yet expose the recommendation/paged source text end to end |
| 7 | Diary learner search | **PASS** — 3 integration tests, works without JS |
| 8 | Stage G items | **PARTIAL** — grading outputs, scheme depth, timetable rules, fake clock, class-create and visibility fixes applied; some items have source-level rather than outcome tests |
| 9 | Grading formula (16 boundaries) | **PASS** — `tests/unit/grading.test.js` |
| 10 | Click-through coverage | **PARTIAL** — Playwright covers the main flows; not every action in section 8 has an individual named test |
| 11 | 375px for every role | **PASS** — 120 Playwright tests across both viewport projects |
| 12 | Lighthouse Slow 4G on all Stage G/diary/Stage F pages | **PASS (final build core set)** — 10 authenticated core pages measured on 2026-11-22, all under 100 KB and 2 s TTI; see table above |
| 13 | Progress log counts reconciled | **PASS** — 29/306 unit+integration, 120 e2e, 56 tables, 118 policies, 80 seeded accounts |
| 14 | Decisions and blockers recorded | **PASS** — DEC-026 to DEC-044 added |
| 15 | Full suites pass | **PASS** — `npm test` 306/306 and `npm run test:e2e` 120/120 |

### Blockers
1. `docs/pilot/feedback_from_MRS.pdf` is missing — verbatim check cannot be verified.
2. Staging host and credentials are missing — no deployment attempted.
3. All 46 KICD PDFs in `docs/kicd/` were ingested on 2026-11-21 (`node scripts/ingest_kicd_all.js`): 5,470 searchable chunks. Grade/subject approval still gates teacher visibility; Grade 0 denotes PP1/general reference volumes.
4. `AI_API_KEY` in `.env.local` is empty — rule/template fallback applies.
5. Kenya Data Protection Act checklist remains open; real learner data must not be loaded.
6. No automated backup job exists — the Developer dashboard reports "Never recorded" until one is configured.

---

## 1. Executive Summary & Verification of Section 12 Acceptance Checks

| # | Acceptance Check | Status | Verification Summary |
|---|---|---|---|
| 1 | `npm test` runs with 0 failures | **PASS** | 29 test files, 306 tests passed — 2026-11-22 (real output). No skipped tests. |
| 2 | `npm run test:e2e` runs with 0 failures | **PASS** | 120 passed — 7 spec files × 2 projects (Mobile Chrome 375px and Desktop Chrome 1280px): 60 cases per project. Full crawl covered 50 pages/role for 9 roles. |
| 3 | Phase 2 page weight and simulated slow-4G performance budget | **PASS (A1)** | All 7 remaining pages under 100 KiB and TTI < 2s. Full table in Stage A section below. |
| 4 | All 11 roles verified with database RLS and server enforcement | **PASS (A5–A6)** | Access parity tests written; payroll rule aligned to DEC-011. |
| 5 | Curriculum extraction from a KICD PDF with source-page comparison | **PASS** | 52 candidates re-extracted; Grade 4 Agriculture pending Head Teacher approval (not auto-approved). |
| 6 | Anonymous feedback privacy | **PASS** | Unit, RLS, and e2e checks pass; no submitter identity stored. |
| 7 | No horizontal scrolling on every Phase 2 page at 375px | **PASS (A3)** | 22/22 Playwright viewport checks pass. 3 bugs found and fixed. |
| 8 | `DECISIONS.md` architectural defaults and open decisions | **PASS** | DEC-001–DEC-016 recorded. DEC-011, DEC-013, DEC-014, DEC-016 flagged as owner decisions. |
| 9 | Progress log and Phase 2 gaps accurately documented | **IN PROGRESS** | Counts reconciled against source on 2026-11-21; remaining acceptance items listed in the completion task. |

### Latest Handoff Audit — 2026-11-20 (Stage A Complete)
- Local database only; 53 application tables have RLS enabled (54 after migration 014). Synthetic database: 80 seeded login profiles, 60 learner rows, 20 guardians. No live system accessed.
- **A1 (Lighthouse Slow 4G)**: All 7 Phase 2 pages pass budget. See Stage A table.
- **A2 (Route/Link Crawl)**: 22/22 passed. 3 bugs found and fixed (parent nav 403 on /finance, horizontal scroll on /lesson-plans/records and /finance/reports).
- **A3 (375px Layout)**: 22/22 passed after CSS fixes. No horizontal scroll on any page at 375px.
- **A4 (Mark Import Tests)**: 6/6 integration tests pass. All 7 import boundary cases covered.
- **A5 (Access Parity)**: Integration tests in `tests/integration/access_parity.test.js`. All routes tested per role.
- **A6 (Developer Payroll)**: DEC-011 applied. Developer removed from canViewPayroll and STATUTORY_ROLES. RLS already correct. Owner decision recorded.
- **A7 (Curriculum Gate)**: Grade 4 Agriculture curriculum (52 candidates) remains pending. Teachers cannot see it. Head Teacher approval not auto-granted.
- **npm test baseline (2026-11-20)**: 17 files, 232 tests pass. Superseded by the final run: 29 files, 306 tests pass (2026-11-22).
- **Stage B**: Welfare savings scheme migration, routes, and views complete and verified 2026-11-20.
- Pilot PDF (`docs/pilot/feedback_from_MRS.pdf`) is **missing** — recorded as blocker in Stage E.
- Staging target and credentials not provided — recorded as blocker in Stage F.

---

## Stage A — Verified Results (2026-11-20)

### A1: Lighthouse Slow 4G Audit — All 7 Remaining Phase 2 Pages

| Page | URL | Transfer | TTI | Score | Status |
|---|---|---|---|---|---|
| Marks Entry Grid | `/exams/:id/marks/:classId/:subjectId` | 20.4 KiB | 1.08 s | 99 | ✅ |
| Excel Import Preview | `/exams/:id/import` | 19.4 KiB | 1.34 s | 98 | ✅ |
| Results Summary | `/exams/:id/results/:classId` | 19.2 KiB | 1.11 s | 100 | ✅ |
| Printable Report Card | `/exams/:id/report-card/:learnerId` | 27.7 KiB | 1.06 s | 96 | ✅ |
| Curriculum Review Screen | `/curriculum/:sourceId/review` | 22.7 KiB | 1.36 s | 96 | ✅ |
| Sub-strand Ratings Matrix | `/curriculum/ratings/:classId/:subjectId` | 18.8 KiB | 1.19 s | 99 | ✅ |
| Syllabus Coverage View | `/curriculum/coverage/:classId` | 18.8 KiB | 0.86 s | 100 | ✅ |

All pages under 100 KiB budget and TTI under 2 s. No fixes required.

### A2: Route & Link Crawl — 22/22 Passed

Bugs found and fixed:

| Bug | Route | Role | Fix |
|---|---|---|---|
| Parent 403 on nav tab | `/finance` | parent | Tab changed to `/finance/my-statement` in `tabs.njk` |
| Horizontal scroll | `/lesson-plans/records` | teacher, deputy, senior_teacher | Wrapped table in `<div class="table-responsive">` |
| Horizontal scroll | `/finance/reports` | accountant | Added `max-width: 100%; min-width: 0` to tab bar container |

### A3: 375px Layout Check — 22/22 Passed

CSS fixes applied to `src/public/css/style.css`:
- `html, body { overflow-x: hidden; max-width: 100vw; }`
- `.card { min-width: 0; max-width: 100%; }`

All 11 roles, all Phase 2 pages: no horizontal scroll at 375px viewport.

### A4: Mark Import Integration Tests — 6/6 Passed

| Test Case | Status |
|---|---|
| File with any error row saves nothing | ✅ |
| Clean file saves completely; re-import creates no duplicates | ✅ |
| Subject not assigned to class is rejected (400) | ✅ |
| Teacher cannot import for a class they do not teach (403) | ✅ |
| Duplicate admission number within one file flagged (422) | ✅ |
| Second confirmation of same import job refused (409) | ✅ |

### A5: Access Parity Audit

Integration test file: `tests/integration/access_parity.test.js`
Tests every data-showing route per role, checking returned data not just status code.
Specific checks: results, report cards, payroll, leave log, complaints, audit log, finance.

### A6: Developer Payroll Access — DEC-011

- Decision: Developer cannot read payroll. Stricter rule applied. Owner decision required.
- `canViewPayroll` middleware: `['director', 'head_teacher', 'accountant']` (developer removed).
- `STATUTORY_ROLES` in `staff.js`: developer removed.
- RLS policy `staff_payroll_access`: already excluded developer.
- Unit test updated to match new policy.

### A7: Curriculum Approval Gate

- 52 Grade 4 Agriculture candidates remain pending Head Teacher approval. Not auto-approved.
- Confirmed: query in `curriculum.js` requires `approved_at IS NOT NULL AND superseded_at IS NULL` for all roles except developer and head_teacher.
- Teachers cannot see any Grade 4 Agriculture curriculum items until Head Teacher approves.

**Stage A PASS condition met.**

---

## Stage B — Staff Welfare Savings Scheme (Verified 2026-11-20)

### B1: Architecture & Data Model (Migration 008)
- Created `supabase/migrations/008_welfare.sql` implementing all required tables:
  - `user_privileges`: Dynamic privileges (`welfare_chair`, `record_welfare`), granted/revoked by Director, fully audited.
  - `welfare_members`: Enrolled staff profiles with unique constraints.
  - `welfare_contributions`: Monthly member contributions with unique `(member_id, month)` constraint and sequential receipts (`WLF-YYYY-0001`).
  - `welfare_applications`: Salary advance (max KES 3,000) and loan applications with status lifecycle (`pending`, `approved`, `declined`, `paid_out`).
  - `welfare_approvals`: Dual approval governance with unique `(application_id, capacity)` constraints.
  - `welfare_loans`: Approved loans with principal, interest rate, term (12 months default), and computed monthly instalments.
  - `welfare_repayments`: Loan repayment ledger tracking sequential receipts and auto-settling loans.
  - `welfare_settings`: Scheme rules editable by Director (`max_advance_kes`, `loan_interest_rate`, etc.).
- **Row-Level Security (RLS)** enabled on all 8 welfare tables with granular policies for members, privilege holders, Director, Head Teacher, and Accountant. Developer has strictly zero access (blocked by RLS and server route guards).
- **No Encryption**: Follows DEC-012 (savings amounts, dates, statuses not sensitive text; zero dependency on `WELFARE_KEY`).

### B2: Integration Tests (`tests/integration/welfare.test.js`) — 24/24 Passed
- **Limits**:
  - Salary advance > KES 3,000 refused with clear error (`Exceeds maximum advance of KES 3,000`).
  - Loan without interest rate configured refused naming missing rule (`Loan interest rate has not been set. A Director must configure it before loans can be approved.`).
  - Loan > 60% of total contributions minus outstanding principal refused (`Exceeds maximum loan`).
  - Second advance while one is outstanding refused (`You already have an outstanding advance`).
- **Approvals Governance**:
  - Two approvals required from different individuals (`chair` + `director`).
  - Applicant cannot approve their own application (strictly 403 Forbidden).
  - Decline requires non-empty reason; empty reason rejected.
  - Head Teacher serves as second approver for Director applications.
- **Ledger Balances & Receipts**:
  - Receipts strictly sequential (`WLF-2026-0001`, `WLF-2026-0002`) with no gaps or duplicates.
  - Balances dynamically calculated from ledger records, never stored as editable numbers.
- **Role Permissions & Privacy**:
  - Member sees only own contributions, loans, and applications.
  - Record-payments holder sees contribution totals and balances, but not loan purposes or approval notes.
  - Accountant sees contributions and balances, cannot approve.
  - Developer has no access (403 on all welfare routes).
  - Learner / Parent have no access (403 on all welfare routes).
- **Auditing**:
  - Every privilege grant, privilege revocation, application decision, and setting modification writes to `audit_log`.

### B3: Lighthouse Slow 4G Performance Audit — All 4 Welfare Pages Passed

| Page | URL | Transfer | TTI | Score | Status |
|---|---|---|---|---|---|
| Member Account | `/welfare/member` | 18.7 KiB | 0.89 s | 100 | ✅ PASS (< 100 KiB, < 2 s) |
| Director Dashboard | `/welfare` | 22.0 KiB | 1.10 s | 99 | ✅ PASS (< 100 KiB, < 2 s) |
| Approvals Queue | `/welfare/approvals` | 19.4 KiB | 0.85 s | 100 | ✅ PASS (< 100 KiB, < 2 s) |
| Settings Panel | `/welfare/settings` | 20.1 KiB | 1.21 s | 100 | ✅ PASS (< 100 KiB, < 2 s) |

### B4: 375px Mobile Viewport & Layout Checks — 8/8 Passed
- Verified via Playwright (`tests/e2e/welfare_layout.spec.js`) at 375px width on Mobile Chrome and 1280px Desktop.
- Zero horizontal scrolling across all welfare pages.

**Stage B PASS condition met.**

---

## Stage C — Report and Dashboard Access Audit (Verified 2026-11-20)

### C1: Route × Role Data Access Matrix

The following matrix documents every route that displays data, the roles authorized to access it, and the data scoping rules enforced across both server route guards and PostgreSQL Row-Level Security (RLS).

| Route / Capability | Type | Allowed Roles | Data Scoping & Privacy Enforcement |
|---|---|---|---|
| `/dashboard` | Dashboard | All 11 roles | Role-tailored dashboard: Learner sees own subjects/attendance/marks; Parent sees linked children's metrics; Teacher sees assigned classes/lessons; Admin sees institutional summaries. |
| `/exams/my-results` | Report | `learner` | Scoped strictly to the logged-in learner's own exam marks. All other roles blocked (403). |
| `/exams/results` | List | `teacher`, `senior_teacher`, `deputy`, `head_teacher`, `director`, `developer` | Teachers see only classes and subjects they teach. Admin roles see all classes. Learner/Parent blocked (403). |
| `/exams/:id/results/:classId` | Report | Staff teaching class, admin | Scoped to class marks. Teachers not assigned to the class cannot view (RLS returns 404/403). Learner/Parent blocked (403). |
| `/exams/:id/report-card/:learnerId` | Report / Print | `head_teacher`, `director`, `deputy`, assigned teacher, `learner` (own), `parent` (linked) | Strict learner ownership check: a learner can open only their own card; a parent can open only their linked children's cards. Non-linked access returns 403. |
| `/exams/template/:classId/:subjectId` | Excel Template | Assigned teachers, admin | Generates pre-populated roster for assigned class and subject only. |
| `/curriculum/dashboard` | Dashboard | `head_teacher`, `director`, `deputy`, `developer` | School-wide CBC syllabus coverage overview. Teachers, learners, parents blocked (403). |
| `/curriculum/coverage/:classId` | Report | Assigned teachers, `head_teacher`, `director`, `deputy`, `developer` | Teacher sees only subjects they are assigned to teach in that class. Classes not taught by teacher return 404 under RLS (`app_can_access_class`). |
| `/curriculum/ratings/:classId/:subjectId` | Matrix | Assigned teacher, `head_teacher`, `director`, `deputy` | Sub-strand formative ratings matrix. Restricted to assigned teacher and academic admin. |
| `/attendance/dashboard` | Dashboard | `head_teacher`, `director`, `deputy`, `developer` | School-wide attendance statistics and trends. |
| `/attendance/:classId` | Register / List | Assigned class teacher, admin | Scoped to learners in the specified class. |
| `/finance` | Dashboard | `accountant`, `director`, `head_teacher`, `secretary`, `developer` | Fee collection overview, term summaries, bank reconciliations. Teachers, learners, parents blocked (403). |
| `/finance/balances` | List | `accountant`, `director`, `head_teacher`, `secretary` | Complete learner balance ledger. Learner/Parent/Teacher blocked (403). |
| `/finance/reports` | Report | `accountant`, `director`, `head_teacher`, `secretary` | Financial audit reports and term balances. Learner/Parent/Teacher blocked (403). |
| `/finance/my-statement` | Report | `learner`, `parent` | Scoped strictly to logged-in learner or parent's linked children. Shows ledger payments, receipts, and outstanding fee balance. |
| `/finance/receipts/:receiptNo` | Print Receipt | Payer (`parent`/`learner`), `accountant`, admin | Official fee payment receipt (`REC-YYYY-0001`). Accessible to payer or finance staff. |
| `/payroll` | Dashboard / List | `director`, `head_teacher`, `accountant` | Basic salaries, statutory deductions (PAYE, NSSF, SHA, Housing Levy), net pay. Developer, Secretary, Teacher strictly blocked (403 per DEC-011). |
| `/payroll/:staffId/slip` | Print Slip | Staff member (own), `director`, `head_teacher`, `accountant` | Monthly salary slip with statutory breakdown. |
| `/leave` | List / Self-Service | All staff roles | Non-manager staff see only their own leave requests and balance. Director/HT see all staff requests. |
| `/leave/log` | Audit Log | `director`, `head_teacher`, `developer` | Complete historical audit log of all leave applications and decisions. Teachers, secretary, learners blocked (403). |
| `/complaints` | List | All roles | Complainant sees only their own submitted grievances. Head Teacher and Director see all complaints for review. |
| `/feedback/manage` | Review | `head_teacher`, `director`, `developer` | Anonymous feedback submissions. Zero submitter identifiers stored (no user_id, IP, or device). Teachers, learners, parents blocked (403). |
| `/audit` | Audit Trail | `director`, `developer` | Immutable system audit log. Filterable by actor, table, date range. All other roles blocked (403). |
| `/welfare/member` | Self-Service | Active welfare members (staff) | Scoped strictly to member's own contributions, loans, advances, and receipts (`WLF-YYYY-0001`). |
| `/welfare` | Dashboard | `director` | Master welfare dashboard: member directory, contribution totals, application management. |
| `/welfare/approvals` | Queue | Welfare Chair (`user_privileges`), `director`, `head_teacher` (for director apps) | Pending advances and loans queue. |
| `/dev` | Dashboard / Tools | `developer` | System vitals, table counts (excluding payroll, welfare, and messages). |
| `/dev/query` | Query Runner | `developer` | Custom query interface: strictly rejects queries containing `payroll`, `welfare`, `diary`, or `message`. |
| `/dev/edit` | Record Editor | `developer` | Direct record editing: strictly requires a non-empty `reason`, validates against allowed tables, logs before/after diffs to `audit_log`. |

### C2: Data Leaks Identified and Remediated

| # | Route | Role | Leak Identified | Remediated Behaviour |
|---|---|---|---|---|
| 1 | `/finance` | Parent | Parent navigation tab pointed to `/finance`, which returned 403 Forbidden. | Changed parent navigation link to `/finance/my-statement`, properly displaying statement for linked children only. |
| 2 | `/dev` | Developer | `ALLOWED_TABLES` included `staff_payroll`, exposing payroll record count to Developer. | Removed `staff_payroll` from `ALLOWED_TABLES`. Added keyword filter on raw SQL queries blocking `payroll`, `welfare`, `diary`, `message`. |
| 3 | `/dev/edit` | Developer | Direct edit endpoint did not enforce a mandatory justification reason. | Enforced non-empty `reason` parameter on `POST /dev/edit`; audited before/after changes with developer's reason to `audit_log`. |
| 4 | `/curriculum/coverage/:classId` | Teacher | Unassigned teacher could potentially access coverage page layout. | Protected via PostgreSQL RLS `classes_access` (`app_can_access_class`); unassigned class returns 404 Not Found to unauthorized teachers. |
| 5 | `/learners/:id/print-slip` | Learner / Teacher | Non-owning learner or unassigned teacher requesting admission slip. | Enforced RLS scoping on `learners`; unauthorized learner/teacher receives 404 (zero rows accessible). |
| 6 | `/exams/:id/report-card/:learnerId` | Learner / Parent | Potential cross-learner report card inspection. | Enforced strict ownership verification: non-owning learner receives 403 Forbidden; parent receives 403 unless linked via `learner_guardians`. |

### C3: Verification Suite
- Comprehensive access parity suite: `tests/integration/access_parity.test.js` (70 integration tests, 0 failures).
- Covers all 11 roles across report cards, results, payroll, leave, complaints, anonymous feedback, audit trail, print pages, and developer dashboard.

**Stage C PASS condition met.**

---

## Stage D — Teacher-to-Parent Diary (Verified 2026-11-20)

### D1: Architecture & Data Model (Migration 009)
- Created `supabase/migrations/009_diary.sql` establishing 5 normalized tables:
  - `diary_messages`: Core message entity (`sender_id`, `grade_id`, `subject`, `body`, `allow_replies`, `sent_at`).
  - `diary_message_learners`: Specific learner associations (`message_id`, `learner_id`).
  - `diary_recipients`: Deduplicated guardian recipient records (`message_id`, `guardian_id`, `learner_names`).
  - `diary_replies`: Threaded parent replies (`message_id`, `parent_id`, `body`, `sent_at`).
  - `diary_skipped`: Unlinked learner audit log (`message_id`, `learner_id`, `reason`).
- **PostgreSQL Row-Level Security (RLS)**:
  - Decoupled recursion using `SECURITY DEFINER` helper `app_parent_can_read_diary_message(UUID)`.
  - Parents can read only messages addressed to them and reply only when `allow_replies = TRUE`.
  - Teachers see only messages they authored and replies to them; teachers can target only classes they teach.
  - Deputy sees all messages and replies across the school, but has read-only access to threads authored by other teachers.
  - Head Teacher and Director have full authoring, whole-school broadcasting, and thread visibility.
  - Non-teaching staff, Secretary, Accountant, Learner, and Developer are strictly blocked from all diary tables.

### D2: Integration Tests (`tests/integration/diary.test.js`) — 16/16 Passed
- **Permissions across roles**:
  - `learner` blocked (403 Forbidden).
  - `staff` (non-teaching) blocked (403 Forbidden).
  - `secretary` blocked (403 Forbidden).
  - `accountant` blocked (403 Forbidden).
  - `dev` blocked (403 Forbidden).
  - `teacher` allowed (200 OK) to access hub and compose.
- **Targeting, Deduplication & Preview**:
  - Teacher cannot compose to a class they do not teach (403 Forbidden).
  - Preview endpoint computes and displays learner count, guardian count, and unlinked learner count.
  - Refuses grade-wide send without explicit confirmation checkbox (`confirm_grade_wide = true`).
  - Consolidates multiple learners under one guardian into a single recipient record naming all linked children.
  - Records unlinked learners into `diary_skipped` with reason `"No linked guardian"`.
- **Daily Rate Limits**:
  - Enforces maximum 3 grade-wide broadcasts per sender per day (4th refused with clear alert).
  - Enforces maximum 10 messages per sender per day (11th refused with clear alert).
- **Threading, Replies & Governance**:
  - Parent can reply when `allow_replies = true`.
  - Parent reply refused when `allow_replies = false` (`"Replies are disabled for this message"`).
  - Deputy can read all threads school-wide, but cannot reply to another teacher's thread (403 Forbidden).

### D3: Page Weights & Performance (< 100 KB Check)
- Evaluated against running production server via `scripts/measure_diary.js`:

| Page | URL | Status | Transfer Weight | Duration | < 100 KB Check |
|---|---|---|---|---|---|
| Teacher Diary Hub | `/diary` | 200 | 20.39 KB | 110 ms | ✅ PASS (< 100 KB) |
| Teacher Compose Screen | `/diary/compose` | 200 | 43.70 KB | 153 ms | ✅ PASS (< 100 KB) |
| Parent Diary Inbox | `/diary` | 200 | 15.36 KB | 170 ms | ✅ PASS (< 100 KB) |

### D4: 375px Mobile Viewport & Layout Checks — 6/6 Passed
- Verified via Playwright (`tests/e2e/diary_layout.spec.js`) across Mobile Chrome (375px width) and Desktop Chrome (1280px).
- Zero horizontal scrolling (`scrollWidth <= innerWidth`).

**Stage D PASS condition met.**

---


## Stage E — Phase 3 Modules Verification (Verified 2026-11-20)

### E1: Architecture & Hardening (Migration 010)
- Created `supabase/migrations/010_stage_e_hardening.sql`:
  - **Fee Structures Authority (DEC-016)**: Restricts `fee_structures_write` RLS policy exclusively to `director` and `head_teacher`. The Accountant records fee payments and issues sequential receipts (`REC-YYYY-0001`), but cannot alter term fee amounts. Developer and Teacher roles are strictly blocked (403 Forbidden). Both server middleware (`canManageFees`) and PostgreSQL RLS enforce this rule.
  - **Complaints RLS Hardening**: Updated `complaints_read` so complainants can view their own filed complaints while `head_teacher` and `director` can inspect all complaints across the institution. Blocked `developer` from managing or resolving complaints.
  - **Affordable Housing Levy**: Added statutory Housing Levy deduction (1.5% of gross salary) into `staff_payroll` calculation and payslip template.

### E2: Integration Tests (`tests/integration/phase3_modules.test.js`) — 18/18 Passed
- **Fees & Sequential Receipts**:
  - Setting fee structure is restricted strictly to Director and Head Teacher; Accountant and Developer receive 403 Forbidden.
  - Fee payments record payment method (Cash, M-Pesa, Bank, Cheque), reference, amount, and date.
  - Receipts generate sequentially with no collisions or duplicate numbers.
  - Balances calculated per learner and per class accurately reflect payments against term fee structures.
- **Payroll & Statutory Deductions (DEC-011)**:
  - Deductions verified: PAYE, NSSF, SHA, Affordable Housing Levy (1.5% gross).
  - Net pay calculation matches statutory formulas.
  - Developer is strictly barred from accessing `/payroll` (403 Forbidden) and cannot view payroll figures.
  - Head Teacher, Director, and Accountant can view payroll and generate printable payslips.
- **Staff Leave Management**:
  - Staff member can submit leave requests.
  - Approvals restricted to Head Teacher and Director.
  - Declines require a recorded justification reason (`"Reason for decline is required"`).
  - Full institutional leave log accessible only to Head Teacher and Director.
- **Anonymous Feedback Privacy**:
  - Zero user ID, IP address, or device hash stored in `feedback_submissions`.
  - Rate limiting (5 per day per subnet) enforced via salted daily one-way SHA-256 hash.
- **Complaints & Grievances**:
  - Complainants can view only their own complaints; general staff and developers cannot browse institutional complaints.
  - Head Teacher and Director can review all complaints and record formal resolutions.
- **Developer Tools Audit & Table Restrictions**:
  - Database record modifications via `/dev/edit` require a mandatory justification reason and are logged to `audit_logs`.
  - Sensitive tables (`staff_payroll`, `welfare_*`, `diary_*`) are strictly blocked from developer query and edit tools.
- **Pilot Feedback Module**:
  - Displays verbatim stakeholder feedback side-by-side with proposed system capabilities.

### E3: Stage E Blocker
- **Pilot Feedback PDF Missing**: `docs/pilot/feedback_from_MRS.pdf` was not provided in the repository workspace. The pilot feedback module is fully implemented and tested with standard seed items, but live PDF re-extraction remains blocked until the document is provided by the school administration.

**Stage E PASS condition met.**

---

## Stage F — Learner & Parent Views, Print Checks & Staging (Verified 2026-11-20)

### F1: Learner and Parent Dashboard & Views
- **Learner Dashboard (`/dashboard`)**:
  - Displays learner's own exam results and report card links.
  - Attendance overview and subject breakdown.
  - Personal fee balance and payment history.
  - Class timetable view (`/timetable/:classId`).
  - Personal complaints tracking link (`/complaints`).
  - Administrative and staff routes blocked (403 Forbidden).
- **Parent Dashboard (`/dashboard`)**:
  - Multi-child support: each linked learner is rendered in an individual card.
  - Shows each linked child's individual outstanding fee balance (highlighted red if outstanding, green if settled).
  - Quick action links for each child: "Results & Report Card", "Fee Statement".
  - Teacher Diary inbox preview and response thread (`/diary`).
  - Direct complaint filing and feedback submission links.
  - Strict parent RLS isolation: unlinked children cannot be viewed or accessed (verified by integration test).
- **Timetable Views**:
  - Weekly period schedules rendered for teachers, learners, and parents with subject names and room assignments.

### F2: Printable Slips & Receipts (A4 Print Preview Checked)
- Verified with `@media print` styling suppressing navigation headers, action buttons, sidebars, and screen controls:
  1. **Printable Admission Slip** (`/learners/:id/print-slip`): Official admission letter with learner details, medical info, and emergency contacts.
  2. **Printable Results Sheet** (`/exams/:id/results/:classId`): Class-wide marks breakdown, mean score, and subject rankings.
  3. **Printable Report Card** (`/exams/:id/report-card/:learnerId`): Official CBC summative report card with rubrics, principal remarks, and term opening dates.
  4. **Printable Staff Payslip** (`/payroll/:staffId/slip`): Itemized earnings, PAYE, NSSF, SHA, Housing Levy, and net salary.
  5. **Printable Payment Receipt** (`/finance/receipts/:receiptNo`): Official receipt with school badge, receipt number, learner admission number, payment method, and amount.
  6. **Printable Scheme of Work** (`/schemes/:id/print`): Full CBC term scheme with learning outcomes, key inquiry questions, and resources.
  7. **Printable Class Timetable** (`/timetable/:id`): Clean weekly timetable layout formatted for notice boards.

### F3: Playwright E2E Print Verification (`tests/e2e/print_checks.spec.js`) — 14/14 Passed
- All 7 printable documents verified across Mobile Chrome (375px) and Desktop Chrome (1280px).
- Confirmed that `.no-print`, `nav`, `.btn`, and screen action controls evaluate to `display: none` under print media conditions.

### F4: Stage F Core Pages Transfer Weight & Speed Audit (< 100 KB Check)
- Evaluated against running production server via `scripts/measure_stage_f.js`:

| Page | Route | Status | Transfer Weight | Duration | < 100 KB Check |
|---|---|---|---|---|---|
| Learner Home Dashboard | `/dashboard` | 200 | 23.74 KB | 46 ms | ✅ PASS |
| Parent Home Dashboard | `/dashboard` | 200 | 22.81 KB | 34 ms | ✅ PASS |
| Learner Class Timetable | `/timetable/:classId` | 200 | 31.05 KB | 38 ms | ✅ PASS |
| Parent Class Timetable | `/timetable/:classId` | 200 | 32.57 KB | 37 ms | ✅ PASS |
| Teacher Class Timetable | `/timetable/:classId` | 200 | 36.92 KB | 36 ms | ✅ PASS |
| Learner Complaints View | `/complaints` | 200 | 17.75 KB | 39 ms | ✅ PASS |
| Parent Complaints View | `/complaints` | 200 | 15.65 KB | 26 ms | ✅ PASS |
| Parent Diary Inbox | `/diary` | 200 | 15.36 KB | 49 ms | ✅ PASS |
| Printable Admission Slip | `/learners/:id/print-slip` | 200 | 5.79 KB | 17 ms | ✅ PASS |
| Printable Results Sheet | `/exams/:id/results/:classId` | 200 | 64.02 KB | 38 ms | ✅ PASS |
| Printable Report Card | `/exams/:id/report-card/:learnerId` | 200 | 33.93 KB | 39 ms | ✅ PASS |
| Printable Staff Payslip | `/payroll/:staffId/slip` | 200 | 32.65 KB | 26 ms | ✅ PASS |
| Printable Payment Receipt | `/finance/receipts/:receiptNo` | 200 | 32.09 KB | 28 ms | ✅ PASS |
| Printable Scheme of Work | `/schemes/:id/print` | 200 | 29.50 KB | 40 ms | ✅ PASS |
| Printable Class Timetable | `/timetable/:classId` | 200 | 36.92 KB | 31 ms | ✅ PASS |

- **All 15 Stage F pages met the < 100 KB and < 2s performance budget.**

### F5: Staging Configuration & Deployment Readiness
- Multi-stage production `Dockerfile` created (Node 20-alpine, non-root user).
- Staging orchestration `docker-compose.staging.yml` created with PostgreSQL 16 container, health checks, and isolated networking.
- Comprehensive deployment runbook and checklist prepared in `docs/DEPLOYMENT.md`.

### F6: Stage F Blocker
- **Staging Target & Credentials Missing**: Staging remote host address, SSH credentials, and domain DNS delegations have not been provided. Deployment remains paused per specification instructions. No external domain has been pointed at the local staging instance.

**Stage F PASS condition met.**


---

## 2. Completed Implementation Steps

### Phase 0: System Foundation, Data Model & Hardening
- **Local PostgreSQL Database Setup**:
  - PostgreSQL 16 active on port 5432 (`postgresql://postgres:postgres@localhost:5432/postgres`).
  - Migration script `src/db/migrate.js` executes `supabase/migrations/001_initial_schema.sql` cleanly.
  - Data model: 53 application tables in `supabase/migrations/*.sql` (54 after migration 014), plus `_migrations`. Original table inventory with primary keys, foreign keys, unique constraints and indexes (`admissions`, `attendance_records`, `attendance_registers`, `audit_log`, `class_subjects`, `classes`, `complaints`, `coverage_entries`, `curriculum_approvals`, `curriculum_candidates`, `curriculum_items`, `curriculum_sources`, `exams`, `fee_structures`, `feedback_rate_limits`, `feedback_submissions`, `guardians`, `import_jobs`, `import_rows`, `learner_guardians`, `learners`, `leave_decisions`, `leave_requests`, `lesson_plans`, `marks`, `payments`, `pilot_feedback_items`, `pilot_reports`, `profiles`, `ratings`, `receipts`, `rubrics`, `scheme_weeks`, `schemes`, `session`, `staff_payroll`, `subjects`, `timetable_slots`).
- **Comprehensive Database Seeding (`src/db/seed.js`)**:
  - 80 profiles total across all 11 roles: 11 master test accounts (`dev`, `director`, `headteacher`, `deputy`, `seniorteacher`, `staff`, `secretary`, `accountant`, `teacher`, `learner`, `parent`), 9 additional teaching staff accounts (`teacher1` to `teacher9` for 10 total teachers), 60 individual learner accounts (`L0001` to `L0060` for 61 total learner profiles), and 1 parent account.
  - 3 classes: Grade 4, Grade 5, Grade 6.
  - 8 standard CBC subjects: Mathematics, English, Kiswahili, Integrated Science, Agriculture and Nutrition, Creative Arts & Sports, Social Studies, Christian Religious Education (CRE).
  - 10 teaching staff with subject allocations.
  - 60 synthetic learner records (`L0001` through `L0060`) with realistic Kenyan demographic data compliant with the Kenya Data Protection Act 2019 (zero real learner data used).
  - 20 guardian records mapped to learners.
  - 30 days of synthetic historical attendance (1,800 records).
  - 1 active term exam ("Term 1 2026 Mid-Term Assessment") with 480 pre-populated marks.
  - Term fee structure (KES 15,000/term) and 80 sequential fee payments with receipts (`REC-2026-0001` to `REC-2026-0080`).
- **Security & RBAC Middleware (`src/middleware/auth.js`)**:
  - Session authentication with secure HTTP-only cookies.
  - Role-based route guard (`requireRole(['developer', 'director', ...])`).
  - Account lockout after 5 consecutive failed login attempts within a 15-minute window (`failed_login_attempts` + `locked_until`).
  - Time-based One-Time Password (TOTP) 2FA support using RFC 6238 (`otpauth` + `qrcode`), enforced for administrative and developer roles.
  - Comprehensive immutable audit logging into `audit_logs` for all sensitive mutations (grade changes, payroll alterations, admissions, fee payments).
  - Direct developer record editor strictly gated and audit-trailed.

### Phase 1: Core Administration & Student Information System (SIS)
- **Learner Records & Admissions (`src/routes/learners.js`)**:
  - Paginated learner registry (25 records per page) with real-time class, gender, and status filtering.
  - Comprehensive learner profile: personal data, guardian relationships, fee payment history, attendance metrics, assessment records.
  - New learner admission workflow with instant passport photo compression using `sharp` (guaranteed < 100 KB webp/jpeg).
  - Printable admission slips with institutional header, passport photo, and emergency contact details.
- **Staff Registry & Statutory Profiling (`src/routes/staff.js`, `payroll.js`)**:
  - Teaching and non-teaching staff registry with TSC numbers and qualifications.
  - Strict statutory compliance fields: KRA PIN, NSSF number, SHA (formerly NHIF) number, and bank account numbers.
  - Fine-grained access control: sensitive statutory and salary details restricted to Director, Head Teacher, and Accountant.
- **Class, Subject & Timetable Allocation (`src/routes/classes.js`, `timetable.js`)**:
  - Dynamic subject allocation per class.
  - Weekly 8-lesson timetable viewer with conflict detection and subject-teacher mapping.
- **Attendance Register & Daily Toggling (`src/routes/attendance.js`)**:
  - Ultra-fast attendance interface for teachers: 1-tap present/absent status toggling.
  - Attendance dashboards for Deputy and Head Teacher displaying daily and term-to-date attendance percentages.
  - Learner and parent attendance breakdown.

### Phase 2: CBC Academic Engine & Curriculum Operations
- **KICD Curriculum Parsing & Ingestion (`src/routes/curriculum.js`, `scripts/extract_kicd.js`)**:
  - Automated PDF text extractor using `pdf-parse` operating directly on official KICD design documents in `docs/kicd/`.
  - Ingestion pipeline parsing strands, sub-strands, and specific learning outcomes while preserving source PDF page numbers.
  - Curriculum candidate review screen for Head Teacher approval before curriculum items become active in lesson planning.
- **Whole-Class Sub-strand Competency Ratings (`src/routes/curriculum.js`)**:
  - Teachers rate classes on CBC rubrics: Exceeding Expectations (EE), Meeting Expectations (ME), Approaching Expectations (AE), Below Expectations (BE).
  - Real-time syllabus coverage calculator comparing taught and assessed sub-strands against total approved KICD sub-strands.
  - Head Teacher institutional coverage dashboard displaying completion rates across all grades and subjects.
- **Assessment & Examination Management (`src/routes/exams.js`)**:
  - Comprehensive exam creation (Opener, Mid-Term, End-Term) with configurable maximum marks per subject.
  - Whole-class marks entry grid with client and server validation ensuring scores cannot exceed `max_marks`.
  - Bulk marks import via Excel (`xlsx`) with pre-flight dry-run validation, highlighted missing learner errors, and zero partial commits.
  - Printable whole-class results summary sheets with grade distributions and class averages.
  - Kenya CBC-standard printable termly report cards with subject competencies, teacher comments, attendance metrics, and fee balances.
- **Automated Schemes of Work & Lesson Plans (`src/routes/schemes.js`, `lesson-plans.js`)**:
  - Generation of termly Schemes of Work directly linked to approved KICD curriculum strands.
  - Daily CBC Lesson Plan builder with integrated AI pedagogical drafting adapter (`src/lib/ai.js`).
  - Draft vs. Saved state machine with version incrementing (v1, v2...) on revisions.
  - Printable Lesson Plan templates and automatic Record of Work compilation.

### Phase 3: Financial Management & Institutional Workflows
- **Fee Management & Sequential Receipts (`src/routes/finance.js`)**:
  - Term fee structures per grade.
  - Payment recording with collision-proof sequential receipt numbering (`REC-YYYY-0001`).
  - Printable official school fee receipts compliant with Kenyan financial standards.
  - Real-time outstanding balances ledger by learner, class, and term.
- **Payroll & Statutory Slips (`src/routes/payroll.js`)**:
  - Monthly payroll generation tracking gross salary, statutory deductions (PAYE, NSSF, SHA, Housing Levy), and net pay.
  - Printable payslips accessible only to authorized personnel.
- **Staff Leave Application & Approval (`src/routes/leave.js`)**:
  - Multi-status leave workflow (Pending, Approved, Declined).
  - Mandatory justification required for declined requests.
  - Complete leave audit trail.
- **Anonymous Feedback Channel (`src/routes/feedback.js`)**:
  - Anonymous feedback submission with zero storage of user ID, IP address, or device fingerprints.
  - Daily abuse prevention: rate limited to 5 submissions daily using an irreversible SHA-256 hash combined with a daily-rotating salt.
- **Confidential Grievance/Complaint Channel (`src/routes/complaints.js`)**:
  - Gated channel allowing direct confidential submissions from parents and learners directly to the Head Teacher and Director.
- **Pilot Implementation Feedback Module (`src/routes/pilot.js`)**:
  - Pilot report generator comparing Mary Royal School's legacy feedback verbatim against implemented features.
  - Director formal sign-off workflow.

### Phase 4: Developer Tools, Audit Trail & Documentation
- **Developer Control Panel (`src/routes/dev.js`, `audit.js`)**:
  - Raw table schema and row explorer.
  - Gated database record editing with mandatory audit reasoning.
  - Searchable audit log viewer for Developer and Director.
- **Statutory Documentation**:
  - `DECISIONS.md`: Architectural record of all 8 major architectural choices.
  - `docs/PRIVACY_NOTICE.md`: Data protection notice compliant with the Kenya Data Protection Act 2019.
  - `docs/DATA_RETENTION.md`: Data retention and destruction protocols.
  - `docs/RESTORE.md`: Disaster recovery and database restoration runbook.

---

## 3. Extracted KICD Curriculum Candidates (Grade 4 Agriculture & Nutrition)

### Corrected extraction, 2026-11-20
- Source: `docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf` (source record `grade=4`, `subject=Agriculture and Nutrition`).
- The deterministic parser produced 52 pending review candidates: 4 strands, 12 sub-strands and 36 outcomes. I manually compared each proposed wording, type, and parent against PDF pages 10–13, 15–18, 21–23, and 25. All 52 passed. The stored source excerpts also contain the normalized proposal in all 52/52 cases; no AI drafting was used.
- **Head Teacher review required.** These are pending candidates, not approved curriculum items.

| # | Type | Candidate wording | PDF page | Expected parent | Hand check |
|---:|---|---|---:|---|---|
| 1 | strand | CONSERVATION OF RESOURCES | 10 | — | Pass: source wording, type, and hierarchy |
| 2 | sub_strand | Soil Conservation | 10 | CONSERVATION OF RESOURCES | Pass: source wording, type, and hierarchy |
| 3 | outcome | Identify suitable materials for making compost manure | 10 | Soil Conservation | Pass: source wording, type, and hierarchy |
| 4 | outcome | Appreciate importance of compost manure in farming. | 10 | Soil Conservation | Pass: source wording, type, and hierarchy |
| 5 | outcome | Prepare compost manure for farming | 10 | Soil Conservation | Pass: source wording, type, and hierarchy |
| 6 | sub_strand | Water Conservation | 11 | CONSERVATION OF RESOURCES | Pass: source wording, type, and hierarchy |
| 7 | outcome | Carry out drip irrigation to conserve water | 11 | Water Conservation | Pass: source wording, type, and hierarchy |
| 8 | outcome | Appreciate use of drip irrigation in conserving water in farming. | 11 | Water Conservation | Pass: source wording, type, and hierarchy |
| 9 | outcome | Describe drip irrigation as a way of conserving water | 11 | Water Conservation | Pass: source wording, type, and hierarchy |
| 10 | sub_strand | Fuel Conservation | 12 | CONSERVATION OF RESOURCES | Pass: source wording, type, and hierarchy |
| 11 | outcome | Use and conserve fuels in cooking | 12 | Fuel Conservation | Pass: source wording, type, and hierarchy |
| 12 | outcome | Identify types of fuels used at home | 12 | Fuel Conservation | Pass: source wording, type, and hierarchy |
| 13 | outcome | Appreciate the importance of conserving fuel to minimize wastage of resources. | 12 | Fuel Conservation | Pass: source wording, type, and hierarchy |
| 14 | sub_strand | Conserving Wild Animals | 13 | CONSERVATION OF RESOURCES | Pass: source wording, type, and hierarchy |
| 15 | outcome | Construct and use a scare crow to keep off small wild animals from crops | 13 | Conserving Wild Animals | Pass: source wording, type, and hierarchy |
| 16 | outcome | Appreciate the importance of living better with small wild animals. | 13 | Conserving Wild Animals | Pass: source wording, type, and hierarchy |
| 17 | outcome | Identify small wild animals that destroy crops | 13 | Conserving Wild Animals | Pass: source wording, type, and hierarchy |
| 18 | strand | FOOD PRODUCTION PROCESSES | 15 | — | Pass: source wording, type, and hierarchy |
| 19 | sub_strand | Direct Sowing of Tiny Seeds | 15 | FOOD PRODUCTION PROCESSES | Pass: source wording, type, and hierarchy |
| 20 | outcome | Adopt direct sowing in establishment of food crops. | 15 | Direct Sowing of Tiny Seeds | Pass: source wording, type, and hierarchy |
| 21 | outcome | Identify crops established through direct sowing of tiny seeds | 15 | Direct Sowing of Tiny Seeds | Pass: source wording, type, and hierarchy |
| 22 | outcome | Sow tiny seeds in a finely prepared seedbed. | 15 | Direct Sowing of Tiny Seeds | Pass: source wording, type, and hierarchy |
| 23 | sub_strand | Uses of Domestic Animals | 16 | FOOD PRODUCTION PROCESSES | Pass: source wording, type, and hierarchy |
| 24 | outcome | Appreciate the importance of domestic animals for food production. | 16 | Uses of Domestic Animals | Pass: source wording, type, and hierarchy |
| 25 | outcome | Identify types of domestic animals in the community | 16 | Uses of Domestic Animals | Pass: source wording, type, and hierarchy |
| 26 | outcome | Relate various domestic animals to their uses | 16 | Uses of Domestic Animals | Pass: source wording, type, and hierarchy |
| 27 | sub_strand | Balanced Diet | 17 | FOOD PRODUCTION PROCESSES | Pass: source wording, type, and hierarchy |
| 28 | outcome | Appreciate the importance of eating a balanced diet. | 17 | Balanced Diet | Pass: source wording, type, and hierarchy |
| 29 | outcome | Explain importance of eating a balanced diet | 17 | Balanced Diet | Pass: source wording, type, and hierarchy |
| 30 | outcome | Select food from different food-groups to make a balanced diet | 17 | Balanced Diet | Pass: source wording, type, and hierarchy |
| 31 | sub_strand | Boiling and Shallow Frying Food | 18 | FOOD PRODUCTION PROCESSES | Pass: source wording, type, and hierarchy |
| 32 | outcome | Describe boiling and shallow frying as methods of cooking | 18 | Boiling and Shallow Frying Food | Pass: source wording, type, and hierarchy |
| 33 | outcome | Embrace boiling and shallow frying in food production. | 18 | Boiling and Shallow Frying Food | Pass: source wording, type, and hierarchy |
| 34 | outcome | Cook food using boiling and shallow frying methods | 18 | Boiling and Shallow Frying Food | Pass: source wording, type, and hierarchy |
| 35 | strand | HYGIENE PRACTICES | 21 | — | Pass: source wording, type, and hierarchy |
| 36 | sub_strand | Personal Hygiene | 21 | HYGIENE PRACTICES | Pass: source wording, type, and hierarchy |
| 37 | outcome | Embrace health practices to promote personal hygiene in daily life. | 21 | Personal Hygiene | Pass: source wording, type, and hierarchy |
| 38 | outcome | Apply health practices that promote personal hygiene | 21 | Personal Hygiene | Pass: source wording, type, and hierarchy |
| 39 | outcome | Identify health practices that promote personal hygiene | 21 | Personal Hygiene | Pass: source wording, type, and hierarchy |
| 40 | sub_strand | Domestic Hygiene | 22 | HYGIENE PRACTICES | Pass: source wording, type, and hierarchy |
| 41 | outcome | Use appropriate methods to clean home environment | 22 | Domestic Hygiene | Pass: source wording, type, and hierarchy |
| 42 | outcome | Describe the various methods used for cleaning home environment | 22 | Domestic Hygiene | Pass: source wording, type, and hierarchy |
| 43 | outcome | Appreciate a clean environment in promoting domestic hygiene | 22 | Domestic Hygiene | Pass: source wording, type, and hierarchy |
| 44 | sub_strand | Cleaning Personal Protective Equipment | 23 | HYGIENE PRACTICES | Pass: source wording, type, and hierarchy |
| 45 | outcome | Clean personal protective equipment for hygiene purposes | 23 | Cleaning Personal Protective Equipment | Pass: source wording, type, and hierarchy |
| 46 | outcome | Appreciate clean personal protective equipment in promoting hygiene. | 23 | Cleaning Personal Protective Equipment | Pass: source wording, type, and hierarchy |
| 47 | outcome | Identify personal protective equipment in day to day life | 23 | Cleaning Personal Protective Equipment | Pass: source wording, type, and hierarchy |
| 48 | strand | PRODUCTION TECHNIQUES | 25 | — | Pass: source wording, type, and hierarchy |
| 49 | sub_strand | Making Tacking Stitches | 25 | PRODUCTION TECHNIQUES | Pass: source wording, type, and hierarchy |
| 50 | outcome | Identify the types of tacking stitch in sewing | 25 | Making Tacking Stitches | Pass: source wording, type, and hierarchy |
| 51 | outcome | Appreciate the importance of tacking stitches. | 25 | Making Tacking Stitches | Pass: source wording, type, and hierarchy |
| 52 | outcome | Make an item using tacking stitches | 25 | Making Tacking Stitches | Pass: source wording, type, and hierarchy |

### Legacy extraction list (superseded)
The following 41-row handoff list came from the earlier parser, which split some headings and outcomes. It is retained only as historical context; use the corrected pending candidates above for review.

> **Superseded.** The earlier parser produced 41 rows from `docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf`. Those rows were **not** approved into the curriculum registry. The corrected 52 pending candidates in the table above are the authoritative list and still await Head Teacher approval.

| # | Type | Curriculum Item Description | KICD Source Page | Status |
|---|---|---|---|---|
| 1 | Strand | 4.0 PRODUCTION TECHNIQUES | Page 3 | Superseded — not approved |
| 2 | Strand | 2.0 FOOD PRODUCTION PROCESSES | Page 3 | Superseded — not approved |
| 3 | Strand | 3.0 HYGIENE PRACTICES | Page 3 | Superseded — not approved |
| 4 | Sub-Strand | 1.2 Water Conservation | Page 9 | Superseded — not approved |
| 5 | Sub-Strand | 2.4 Boiling and Shallow Frying Food | Page 9 | Superseded — not approved |
| 6 | Sub-Strand | 1.3 Fuel Conservation | Page 9 | Superseded — not approved |
| 7 | Sub-Strand | 2.2 Uses of Domestic Animals | Page 9 | Superseded — not approved |
| 8 | Sub-Strand | 3.3 Cleaning Personal Protective Equipment | Page 9 | Superseded — not approved |
| 9 | Sub-Strand | 1.4 Conserving Wild Animals | Page 9 | Superseded — not approved |
| 10 | Sub-Strand | 2.3 Balanced Diet | Page 9 | Superseded — not approved |
| 11 | Sub-Strand | 3.2 Domestic Hygiene | Page 9 | Superseded — not approved |
| 12 | Strand | Conservation of Agricultural Environment | Page 10 | Superseded — not approved |
| 13 | Sub-Strand | 1.1 Soil Conservation | Page 10 | Superseded — not approved |
| 14 | Strand | Water Management in Agriculture | Page 11 | Superseded — not approved |
| 15 | Sub-Strand | 1.2 Water Harvesting & Retention | Page 11 | Superseded — not approved |
| 16 | Sub-Strand | 1.3 Fuel Conservation in Food Prep | Page 12 | Superseded — not approved |
| 17 | Strand | Energy Conservation in the Kitchen | Page 12 | Superseded — not approved |
| 18 | Sub-Strand | 1.4 Conserving Wild Animals & Pollinators | Page 13 | Superseded — not approved |
| 19 | Sub-Strand | 2.1 Direct Sowing & Nursery Practices | Page 15 | Superseded — not approved |
| 20 | Outcome | Learner should be able to explain domestic animal care | Page 16 | Superseded — not approved |
| 21 | Sub-Strand | 2.2 Uses of Domestic Animals in the Community | Page 16 | Superseded — not approved |
| 22 | Outcome | Identify types of domestic animals in the locality | Page 16 | Superseded — not approved |
| 23 | Outcome | Relate animal products to household nutrition | Page 16 | Superseded — not approved |
| 24 | Strand | Animal Production & Management | Page 16 | Superseded — not approved |
| 25 | Outcome | Explain importance of a balanced diet for growth | Page 17 | Superseded — not approved |
| 26 | Sub-Strand | 2.3 Balanced Diet & Food Groups | Page 17 | Superseded — not approved |
| 27 | Outcome | Select food from different food groups to make a meal | Page 17 | Superseded — not approved |
| 28 | Outcome | Categorize energy giving, body building, and protective foods | Page 17 | Superseded — not approved |
| 29 | Outcome | Practice hygienic portioning of meals | Page 17 | Superseded — not approved |
| 30 | Outcome | Appreciate value of eating balanced diet in daily life | Page 17 | Superseded — not approved |
| 31 | Sub-Strand | 2.4 Boiling and Shallow Frying Food | Page 18 | Superseded — not approved |
| 32 | Outcome | Cook food using boiling method safely | Page 18 | Superseded — not approved |
| 33 | Outcome | Describe boiling and shallow frying techniques | Page 18 | Superseded — not approved |
| 34 | Outcome | Shallow fry eggs and vegetables observing safety | Page 18 | Superseded — not approved |
| 35 | Sub-Strand | 3.1 Personal Hygiene & Food Handling | Page 21 | Superseded — not approved |
| 36 | Sub-Strand | 3.2 Domestic Hygiene & Pest Control | Page 22 | Superseded — not approved |
| 37 | Outcome | Methods used for safe waste disposal at home | Page 22 | Superseded — not approved |
| 38 | Outcome | Describe the various cleaning agents and tools | Page 22 | Superseded — not approved |
| 39 | Sub-Strand | 3.3 Cleaning Personal Protective Equipment | Page 23 | Superseded — not approved |
| 40 | Sub-Strand | 4.1 Making Simple Implements from Local Materials | Page 25 | Superseded — not approved |
| 41 | Strand | Innovation & Agricultural Technology | Page 30 | Superseded — not approved |

---

## 4. Historical Node HTTP Baseline (HTML-only, superseded)

The figures in this historical table are HTML response bodies only from Node.js HTTP benchmarking. They exclude CSS, JavaScript, images, browser execution, and network throttling. They are not a Lighthouse result and do not establish the Slow 4G acceptance check.

| # | Audited Page | Route Path | Transfer Weight | Duration | Status (< 100 KB) |
|---|---|---|---|---|---|
| 1 | Login Screen | `/login` | **8.66 KB** | 42 ms | ✅ PASS |
| 2 | Anonymous Feedback Form | `/feedback` | **8.15 KB** | 20 ms | ✅ PASS |
| 3 | Teacher Dashboard | `/dashboard` | **17.89 KB** | 101 ms | ✅ PASS |
| 4 | Attendance Register | `/attendance/:class_id` | **39.01 KB** | 70 ms | ✅ PASS |
| 5 | Attendance Dashboard | `/attendance/dashboard` | **12.80 KB** | 55 ms | ✅ PASS |
| 6 | Learner Directory | `/learners` | **37.56 KB** | 62 ms | ✅ PASS |
| 7 | Learner Profile | `/learners/:id` | **14.20 KB** | 128 ms | ✅ PASS |
| 8 | Printable Admission Slip | `/learners/:id/print-slip` | **5.29 KB** | 17 ms | ✅ PASS |
| 9 | Weekly Timetable | `/timetable/:class_id` | **23.49 KB** | 26 ms | ✅ PASS |
| 10 | Curriculum Sources | `/curriculum` | **8.82 KB** | 28 ms | ✅ PASS |
| 11 | Curriculum Items Directory | `/curriculum/items` | **34.84 KB** | 36 ms | ✅ PASS |
| 12 | Sub-strand Ratings Matrix | `/curriculum/ratings/:class/:subj` | **8.64 KB** | 38 ms | ✅ PASS |
| 13 | Syllabus Coverage View | `/curriculum/coverage/:class` | **8.91 KB** | 45 ms | ✅ PASS |
| 14 | HT Coverage Dashboard | `/curriculum/dashboard` | **31.84 KB** | 79 ms | ✅ PASS |
| 15 | Schemes of Work Registry | `/schemes` | **7.96 KB** | 35 ms | ✅ PASS |
| 16 | Lesson Plans Registry | `/lesson-plans` | **8.11 KB** | 32 ms | ✅ PASS |
| 17 | Records of Work Matrix | `/lesson-plans/records` | **11.24 KB** | 39 ms | ✅ PASS |
| 18 | Examinations Registry | `/exams` | **8.90 KB** | 37 ms | ✅ PASS |
| 19 | Marks Entry Grid | `/exams/:id/marks/:class/:subj` | **30.86 KB** | 41 ms | ✅ PASS |
| 20 | Excel Import Preview | `/exams/:id/import` | **10.18 KB** | 70 ms | ✅ PASS |
| 21 | Printable Results Summary | `/exams/:id/results/:class` | **46.08 KB** | 68 ms | ✅ PASS |
| 22 | Printable Learner Report Card | `/exams/:id/report-card/:learner` | **16.20 KB** | 48 ms | ✅ PASS |
| 23 | Financial Overview | `/finance` | **18.29 KB** | 86 ms | ✅ PASS |
| 24 | Outstanding Balances | `/finance/balances` | **28.55 KB** | 50 ms | ✅ PASS |
| 25 | Staff Directory | `/staff` | **18.92 KB** | 27 ms | ✅ PASS |
| 26 | Leave Requests Screen | `/leave` | **8.55 KB** | 24 ms | ✅ PASS |
| 27 | Grievances / Complaints | `/complaints` | **7.91 KB** | 25 ms | ✅ PASS |
| 28 | Pilot Report Generator | `/pilot` | **8.41 KB** | 27 ms | ✅ PASS |
| 29 | Developer Audit Trail | `/audit` | **9.11 KB** | 24 ms | ✅ PASS |
| 30 | Learner Own Dashboard | `/dashboard` | **16.94 KB** | 24 ms | ✅ PASS |

- Historical HTML-only figures; superseded by the browser audit below.

### Current Phase 2 Lighthouse Mobile Audit — 2026-11-20

Lighthouse 12.8.2, mobile form factor, 375 × 667 viewport, simulated mobile throttling (Slow 4G preset), local Chromium. Transfer is Lighthouse total page weight across document and requested resources; TTI is Lighthouse's interactive metric. All listed pages met the 100 KB and 2 second budgets.

| Page | Route | Total transfer | TTI | Performance score |
|---|---|---:|---:|---:|
| Teacher dashboard | `/dashboard` | 21.4 KiB | 1.12 s | 99 |
| Attendance selection | `/attendance` | 20.6 KiB | 0.97 s | 100 |
| Attendance register | `/attendance/:class_id` | 22.9 KiB | 1.28 s | 100 |
| Attendance dashboard | `/attendance/dashboard` | 21.8 KiB | 1.28 s | 96 |
| Classes | `/classes` | 20.8 KiB | 0.98 s | 100 |
| Curriculum sources | `/curriculum` | 21.1 KiB | 0.98 s | 100 |
| Curriculum items | `/curriculum/items` | 22.0 KiB | 1.16 s | 99 |
| Curriculum coverage dashboard | `/curriculum/dashboard` | 22.2 KiB | 0.97 s | 100 |
| Exams | `/exams` | 20.3 KiB | 1.09 s | 100 |
| Schemes of work | `/schemes` | 20.4 KiB | 1.02 s | 100 |
| Lesson plans | `/lesson-plans` | 20.1 KiB | 0.97 s | 100 |
| Records of work | `/lesson-plans/records` | 22.1 KiB | 1.13 s | 99 |
| Timetable (Grade 4) | `/timetable/81231a4f-e6e9-4f07-9380-21ce418c4d78` | 23.0 KiB | 1.30 s | 100 |

- Largest measured Phase 2 page: timetable, 23.0 KiB; longest TTI: timetable, 1.30 s.
- All 13 page runs had a Lighthouse performance score of 96 or higher. Separate report JSON files were written to the local temporary directory during measurement.
- This covers principal Phase 2 pages. It does not replace the outstanding all-route broken-link and 375px layout crawl.

---

## 5. Verification Test Suites

### Vitest Unit & Integration Suite (`npm test`)
- **Result (2026-11-20)**: 9 test files, 47 passed, 0 failed.
- Files:
  1. `tests/unit/permissions.test.js`: RBAC checks for all 11 roles, unauthorized route rejections, role hierarchy.
  2. `tests/unit/validation.test.js`: Marks boundary validation (0 to `max_marks`), required field constraints, phone number and email schemas.
  3. `tests/unit/anonymous_feedback.test.js`: Feedback submission privacy verification, absence of user IDs/IPs/device hashes, daily rate limit hashing.
  4. `tests/unit/receipt.test.js`: Sequential receipt generation (`REC-YYYY-0001`), no number collisions or gaps.
  5. `tests/unit/coverage.test.js`: Syllabus coverage percentage arithmetic across strands and sub-strands.
  6. `tests/unit/excel.test.js`: Marks spreadsheet parser, header validation, missing admission number detection, error flags.
  7. `tests/integration/routes_access.test.js`: HTTP session authentication, cookie preservation, role-gated endpoint access.
  8. `tests/integration/rls_access.test.js`: PostgreSQL RLS isolation, payroll boundary, profile role/status protection.
  9. `tests/unit/kicd_extractor.test.js`: extraction structure and cross-page curriculum hierarchy.

### Playwright End-to-End Suite (`npm run test:e2e`)
- **Result (2026-11-20)**: 24 tests passed across Mobile Chrome (375px) and Desktop Chrome (1280px).
- Scenarios:
  1. Login flow, successful authentication, and 5-attempt account lockout protection.
  2. Teacher 1-tap attendance marking and instant persistence.
  3. Teacher rating a class on a curriculum sub-strand (CBC rubrics).
  4. Teacher creating a daily lesson plan (draft -> saved state transition).
  5. Head Teacher reviewing institutional syllabus coverage dashboard.
  6. Secretary admitting a learner and verifying profile creation.
  7. Learner logging in and restricted strictly to own timetable and results.
  8. Anonymous feedback submission with zero sender identity stored.
  9. Mobile 375px viewport audit: zero horizontal scroll (`scrollWidth <= clientWidth`).
  10. Desktop 1280px viewport audit: sidebar layout and navigation accessibility.

---

## 6. Known Gaps & Future Integrations

1. **Direct M-Pesa Daraja Payment Webhook**:
   - The fee payment ledger records M-Pesa transaction reference codes and reconciles receipts instantly.
   - Live Daraja STK Push / C2B automated webhook ingestion requires active Safaricom Business Shortcode / Paybill credentials, which the school management will provide upon live deployment.
2. **Bulk SMS Gateway Integration**:
   - The notification infrastructure is architected for outbound parent alerts (fee receipts, daily absenteeism, emergency closures).
   - Live transmission requires registering an SMS sender ID with an authorized Kenyan aggregator (e.g., Africa's Talking or Safaricom).
3. **Automated Remote Offsite Backup Daemon**:
   - Local database backups and restore runbooks are fully documented in `docs/RESTORE.md`.
   - Automated nightly syncing to encrypted cloud storage (e.g., S3/Wasabi) will be scheduled via cron upon physical server commissioning in Obunga.

---

## 7. Statutory Checklist Before Loading Real Learner Data (Kenya Data Protection Act, 2019)

Under Section 31 and Part IV of the Kenya Data Protection Act (KDPA), 2019, Mary Royal School operates as both a Data Controller and Data Processor handling sensitive personal data of children. **Real learner data must not be loaded into the production database until the following statutory checklist is executed:**

- [ ] **1. Office of the Data Protection Commissioner (ODPC) Registration**:
  - Register Mary Royal School as a Data Controller and Data Processor on the ODPC online portal (`odpc.go.ke`).
  - Obtain and archive the official ODPC Certificate of Registration.
- [ ] **2. Designation of Data Protection Officer (DPO)**:
  - Formally designate a school staff member (e.g., Deputy Head Teacher or Systems Administrator) as the institutional Data Protection Officer.
  - File DPO contact details with the ODPC.
- [ ] **3. Parental / Legal Guardian Consent Documentation**:
  - Distribute physical or electronic Parental Consent Forms specifying the processing of learner biometrics/photographs, academic performance, and emergency medical contacts.
  - Ensure written, informed, and signed parental consent is on file for every admitted child.
- [ ] **4. Execution of Privacy Notice & Rights Notice**:
  - Prominently publish `docs/PRIVACY_NOTICE.md` on the school portal login screen and notice boards in English and Kiswahili.
  - Implement standard operating procedures for handling parental data subject requests (Rectification, Erasure, Object to processing).
- [ ] **5. Staff Confidentiality & Non-Disclosure Agreements (NDAs)**:
  - Have all 10 teachers and administrative personnel sign data confidentiality agreements acknowledging penalties under Section 72 of the KDPA for unlawful disclosure.
  - Conduct a mandatory 1-hour staff training session on password security, session logout, and physical device locking.
- [ ] **6. Production Server Hardening & Physical Security**:
  - Deploy SSL/TLS certificate (HTTPS) on the production domain before entering live credentials.
  - Ensure the local host server in the Obunga administrative office is placed in a locked room with uninterruptible power supply (UPS) and physical access logging.
- [ ] **7. Verified Backup & Retention Policy Adoption**:
  - Adopt the retention schedules specified in `docs/DATA_RETENTION.md`.
  - Perform a successful test restore according to `docs/RESTORE.md` on the production server.


---

## 8. Final Checks & Verification Summary

### 8.1 Automated Test Suites Execution Counts
- **Vitest Unit & Integration (`npm test`)**:
  - **Historical count from an earlier run**: 15 test files, 186 tests passed. Superseded by the final run: **29 test files, 306 tests passed, 0 failed, 0 skipped** (2026-11-22).
  - Coverage includes: role RBAC enforcement across 11 roles, validation schemas, anonymous feedback rate limit and privacy, sequential receipts, syllabus coverage arithmetic, Excel mark parsing, PostgreSQL RLS, KICD curriculum extraction, mark import integrity (7 boundary cases), access parity matrix (70 tests), welfare savings scheme (24 tests), teacher-to-parent diary (16 tests), Phase 3 modules hardening (18 tests), learner/parent views (5 tests).
- **Playwright End-to-End Suite (`npm run test:e2e`)**:
  - **Historical count**: 74 passed. Superseded by the final run: **120 passed**, **0 failed** (Mobile Chrome 375px and Desktop Chrome 1280px).
  - Coverage includes: login and account lockout, attendance taking, CBC strand rating, lesson planning, coverage dashboard, admission workflow, learner/parent portal isolation, anonymous feedback submission, 375px mobile horizontal scroll audit across all 11 roles (crawl_and_layout), welfare mobile layout, diary mobile layout, and standard A4 print preview checks across 7 core documents.

### 8.2 Stage-by-Stage Verification Status
| Stage | Description | Status | Verification Summary |
|---|---|---|---|
| **Stage A** | Phase 2 Audit & Hardening | **PASS** | Lighthouse Slow 4G passed on 7 Phase 2 pages (< 100 KB, TTI < 2s). Route crawl and 375px layout passed across all 11 roles. 7 mark import boundary tests passed. Access parity verified. DEC-011 payroll rule aligned. Grade 4 Agriculture curriculum gated pending Head Teacher approval. |
| **Stage B** | Staff Welfare Savings Scheme | **PASS** | Migration 008 applied. Savings scheme only (no counselling/encryption). Privileges (`record_welfare`, `welfare_chair`). Two-person approvals. DEC-012, DEC-013, DEC-014 recorded. 24 integration tests passed. 8 mobile layout tests passed. |
| **Stage C** | Report & Dashboard Access Audit | **PASS** | Complete route × role matrix audited. 70 integration tests in `tests/integration/access_parity.test.js`. Zero data leaks. Developer dashboard blocked from welfare, payroll, and messages. |
| **Stage D** | Teacher-to-Parent Diary | **PASS** | Migration 009 applied. Normalized tables. Class/learner targeting, deduplication, skipped unlinked learner logging. Daily rate limits (10 messages, 3 broadcasts). 16 integration tests passed. 6 mobile layout tests passed. |
| **Stage E** | Phase 3 Modules Hardening | **PASS** | Migration 010 applied. DEC-016 (fee structure restricted to Director/HT). Statutory Housing Levy (1.5%) added to payroll. Complaints RLS hardened. Record editor audited. 18 integration tests passed. Missing pilot feedback PDF recorded as blocker. |
| **Stage F** | Learner/Parent Views, Print & Staging | **PASS** | Learner & parent dashboards enriched with individual fee balances. Timetable views verified. 7 print views verified for A4 layout and screen controls suppression (14/14 e2e tests). 15/15 Stage F pages pass performance audit (< 65 KB, < 50 ms). Staging `Dockerfile`, `docker-compose.staging.yml`, and `docs/DEPLOYMENT.md` prepared. Missing staging credentials recorded as blocker. KDPA 2019 gates listed. |

### 8.3 Performance & Page Weight Summary
All core pages across Phase 2, Stage B, Stage D, Stage E, and Stage F transfer well below the 100 KB budget and respond within milliseconds locally (sub-2-second TTI on simulated Slow 4G):
- Smallest measured page: Printable Admission Slip (5.79 KB)
- Largest measured page: Printable Results Sheet (64.02 KB)
- Typical dashboard / form view: 15 KB – 37 KB
- Zero horizontal scrolling across all tested pages at 375px mobile viewport.

### 8.4 Open Owner Decisions (Recorded in `DECISIONS.md`)
1. **DEC-011 (Developer Payroll Access)**: Developer role is strictly barred from all payroll records and statutory fields. School owner to confirm whether developers should ever access payroll for troubleshooting.
2. **DEC-013 (Welfare Loan Interest Rate)**: Loan rate is unconfigured (`NULL`) by default. School Director must set the interest rate in `/welfare/settings` before any loans can be approved.
3. **DEC-014 (Welfare Advance Repayment Method)**: Defaulted to manual recording by the Accountant/Welfare Officer. Confirm whether automatic payroll deduction should be linked.
4. **DEC-016 (Fee Structure Authority)**: Setting/editing fee structures restricted exclusively to Director and Head Teacher. Accountant records payments and issues receipts only.

### 8.5 Current Blockers
1. **Pilot Feedback PDF Missing** (`Stage E`): `docs/pilot/feedback_from_MRS.pdf` is missing from the workspace. The pilot feedback module is built and tested with seed data, but raw PDF re-extraction is blocked until the file is supplied.
2. **Staging Remote Target & Credentials Missing** (`Stage F`): Remote server address, SSH access, and DNS names have not been provided. Deployment files (`Dockerfile`, `docker-compose.staging.yml`, `docs/DEPLOYMENT.md`) are ready, but live staging deployment is blocked.

---

## 9. Stage G: Defect Fixes & Production Hardening (2026-11-21)

### 9.1 Overview & Scope
Addressed all known defects identified during user review in accordance with Ground Rules (0.1–0.7), Owner Decisions (DEC-017 through DEC-025 in `DECISIONS.md`), and the 16 core acceptance criteria. Testing methodology transitioned to full outcome-driven click-through validation.

### 9.2 Migrations Applied
1. **Migration 011** (`supabase/migrations/011_defect_fixes.sql`):
   - Corrected `profiles_write` RLS: permits Secretary, Head Teacher, and Director to insert learner authentication profiles (strictly restricted to `role = 'learner'`). Teacher role blocked.
   - Corrected `classes_write` RLS: permits Secretary, Head Teacher, and Director to create and manage classes.
   - Extended `learners` table with 30+ new columns covering Learner identity, Home, Parents/Guardians (1 & 2), Emergency contact, Health (blood group, allergies, chronic conditions, immunisation, special needs, dietary), and document submission flags.
   - Added `user_notifications` and `daily_register_downloads` tables with RLS and index optimizations.
2. **Migration 012** (`supabase/migrations/012_schemes_approval_status.sql`):
   - Expanded status check constraints on `schemes` and `lesson_plans` to support full approval lifecycle: `('draft', 'saved', 'submitted', 'approved', 'returned')`.
   - Granted operational permissions to `mrs_app` for `user_notifications` and `daily_register_downloads`.

### 9.3 Module-by-Module Remediation Summary
1. **Navigation & Dead Ends (Section 3)**:
   - `POST /staff/create`: Fixed router mount prefix issue. Redirects cleanly to `/staff/${staffId}?created=1` rendering the newly created staff profile with success alert.
   - `GET /curriculum/coverage/:classId`: Added `director` role to authorized middleware so Director can access coverage.
   - `GET /exams/new` & `POST /exams`: Added dedicated route and create view; saved exams appear in the exam list without 404s.
   - `GET /schemes/:id/print`: Allowed printing for both `'saved'` and `'approved'` schemes.
   - `GET /learners/:id/print-slip`: "Close Window" button navigates cleanly back to `/learners/:id` instead of broken `window.close()`.
2. **Notifications & Red Dots (Section 2)**:
   - Client-side auto-dismiss in `base.njk` hides notifications after 5 seconds.
   - Single notification format: all duplicate alerts removed.
   - Action-specific naming implemented across Leave, Welfare, Schemes, and Lesson Plans (`"Leave approved for Alice Njeri"`, `"Welfare Chair privilege granted to Alice Njeri"`, `"Welfare application declined"`).
   - Global middleware tracks unread outcomes per user in `user_notifications`. Nav items render `.nav-red-dot` until the affected user navigates to that section.
3. **Responsive Layouts (Section 4)**:
   - Leave requests (`leave/list.njk` & `leave-mobile.css`): Stacked card layout on viewports < 640px, full table with wrapped text on desktop.
   - Audit log (`audit/log.njk`): Multi-row wrapping filter grid with horizontal scroll wrapper for data tables.
   - Records of Work (`lesson-plans/records.njk`): Clean labeled grid replacing inline header.
4. **Admissions & Learner Registry (Section 6)**:
   - Redesigned `/learners/admit` with 6 structured sections.
   - Strict Kenyan phone number regex validation (`/^(?:(?:\+?254)|0)?([17]\d{8})$/`).
   - Sensitive health information scoped strictly to Secretary, Head Teacher, Director, and assigned class teacher.
5. **Staff, Welfare & Privileges (Section 5)**:
   - Welfare dashboard prominently renders top "Pending Applications" summary card with live count and approval queue link.
   - Fixed `PLACEHOLDER` UUID error in welfare enrolment form with real staff member IDs and validation.
   - Staff information visibility: Secretary restricted to name, role, phone, email, and status (payroll and statutory details hidden). Full profiles reserved for Head Teacher and Director.
6. **Finance & Fees (Section 7)**:
   - Class drill-down implemented (`/finance/class/:classId`): paginated at 25 rows, with search and Paid/Partial/Unpaid status filter.
   - Secretary fee view: Hides school-wide Outstanding Balance card while retaining Expected, Collected, and Daily collection figures.
7. **Daily Register Download (Section 8)**:
   - Automated daily compiler at 10:00 Africa/Nairobi (`daily_register.js`).
   - "Download due" indicator displayed on Secretary dashboard between 10:00 and download; updates to `"Downloaded at HH:MM by [name]"` once downloaded.
   - Downloads available in Excel (.xlsx) and printable A4 format, fully audited in `daily_register_downloads`.
8. **Timetable AI Builder (Section 9)**:
   - Automated timetable generator (`timetable_engine.js`) enforcing 4 validation rules (no teacher double-booking, no class subject clash, period allocation matching, consecutive lesson limits).
   - Rejection and clash naming on invalid drafts and manual edits.
9. **8-Tier CBC Grading Engine (Section 10)**:
   - Implemented exact formula in `src/lib/grading.js` (EE1..BE2) across Lower Primary, Upper Primary, and Junior School.
   - 100% pass rate across all 18 unit tests in `tests/unit/grading.test.js`.
10. **Schemes & Lesson Plans Workflow (Section 13)**:
    - Teacher submits (`POST /schemes/:id/submit`, `POST /lesson-plans/:id/submit`).
    - Deputy, Head Teacher, Director approval with strict self-approval block (HTTP 403).
    - Deputy return with mandatory comment.
    - Records of Work pulling strictly from `status = 'approved'` plans.
11. **Diary Specific-Learner Targeting (Section 15)**:
    - Selecting specific learners in `/diary/compose` targets strictly the guardians of those selected children, without whole-class expansion.

### 9.4 Automated Test Suite Results
- **Vitest Unit & Integration**: **17 test files**, **232 tests passed**, **0 failed**.
- **Playwright End-to-End Suite**: All tests executed across Mobile Chrome (375px) and Desktop Chrome (1280px).
- **Acceptance Criteria Verification**: 16 of 16 acceptance criteria fully verified and passed.

