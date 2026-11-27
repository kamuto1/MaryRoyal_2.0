# Curriculum Assistant

The Curriculum Assistant is a deterministic, server-rendered workspace. It browses and searches approved scheme lessons stored in the school database; it does not call an AI model or external service.

## Scheme workspace

- CSV schemes are checked for the expected columns, lesson IDs, term/week/lesson numbers, consistent grade/subject/year, and duplicate lesson IDs before import.
- A single grade-wide CSV can contain multiple subjects. Upload detects the grade from lesson IDs, groups every row by subject, and imports all groups together; an optional grade selection can be used as a cross-check. The groups remain pending until academic approval.
- Authorized academic leaders can download a header-only CSV template or export the latest available scheme version for a selected grade and year from the CSV upload page. The exported grade file can be edited and re-uploaded; new versions remain pending until reviewed.
- Every row field is retained: outcomes, inquiry questions, competencies, values, learning experiences, resources, assessments and source labels.
- Lesson IDs are displayed as subject-specific identifiers, for example `G1-CHRI-T1-W01-L1` (Grade 1, Christian Religious Education Activities, Term 1, Week 1, Lesson 1) and `G2-IND-T1-W01-L1` (Grade 2, Indigenous Languages). The Grade 1 CRE IDs were migrated from the legacy `CRE` code to the supplied Grade 1 `CHRI` code; completion records are preserved.
- The subject codes represented in the Grade 1 and Grade 2 curriculum files are respectively `CHRI`, `CREA`, `ENGL`, `ENVI`, `KISW`, `MATH`; and `CRE`, `CREA`, `ENGL`, `ENV`, `IND`, `KISW`, `MATH`.
- The workspace groups complete lesson cards by week. Each lesson keeps the strand, sub-strand, learning outcomes, key inquiry questions, learning experiences, competencies, values, resources and assessment together.
- Reviewers and Developers can select every term and its weeks in a scheme. Teaching roles retain the Term 1 completion flow; later terms remain unavailable until their progression workflow is enabled. Scheme totals show the full lesson count across all terms.
- Teachers and Senior Teachers see the full week outline, including locked future weeks, but lesson details remain hidden until the earliest incomplete week is complete. All entries in a week, including assessments, must be marked complete before the next week opens. Completion is stored per user and scheme; lesson text and CSV IDs are not changed.
- The server applies the same week limit to direct week URLs and searches. Only authorized CSV upload roles can download scheme CSVs; teaching staff cannot use source files or full-source search to bypass the progression.
- Other authorized staff can browse all weeks in the visible term. Search results quote imported records rather than generate answers.
- Completed assistant lessons appear in Lesson Plans with a complete DOCX download and populate the teacher's Record of Work for the assigned class and learning area.
- Curriculum navigation opens the weekly lesson workspace instead of splitting strands, sub-strands and outcomes into separate rows.
- A newer upload for the same grade, subject and year becomes active; the previous scheme remains archived.
- Developer-uploaded KICD design PDFs are immediately available to teaching staff. Extracted curriculum items retain their separate human-review workflow.
- Developer-uploaded scheme PDFs are searchable by grade, subject, term and year, and can be previewed or downloaded without Head Teacher or Deputy approval.
- `npm run db:import-curriculum -- <curriculum.csv>` imports one or more subject groups through the same parser and data model used by the web upload. Set `CURRICULUM_YEAR` to override the CSV year; imported groups remain pending until an authorized reviewer approves them.
- `npm run db:import-curriculum-markdown -- <grade-1.md> <grade-2.md> [--apply]` validates and imports the provided structured curriculum files. Without `--apply`, it runs in dry-run mode. Newly imported schemes remain pending until an authorized reviewer approves them.
- Curriculum reviewers can inspect pending schemes in the assistant and follow the review link; pending schemes remain hidden from teaching staff until approved.
- Teacher completion state is stored in `curriculum_lesson_completions` and installed by migration `052_curriculum_lesson_completion.sql`.
- The lesson sequence follows competency-based components used in KICD curriculum designs. KICD publishes designs by education level, grade and learning area rather than prescribing one universal lesson-plan screen.

Reference: [KICD Regular Curriculum Designs](https://kicd.ac.ke/cbc-materials/curriculum-designs/regular-curriculum-designs/) and [KICD Lower Primary designs](https://kicd.ac.ke/cbc-materials/lower-primary/).

## Scheme review

- Reviewers see each week as a complete planning unit with strand, sub-strand, learning outcomes, key inquiry questions, learning experiences, resources and assessment.
- Submitted schemes are read-only during review. Head Teachers, Deputies and other authorized reviewers can approve or return a scheme with a required, actionable comment.
- Teachers can edit all of the weekly planning fields on draft or returned schemes; submitted or approved schemes cannot be changed through the edit form.

## Access

- Developers, Head Teachers, Deputies, Senior Teachers and Directors can download CSV templates, export grade CSVs and upload revised CSV schemes. Director imports are restricted to new pending records and do not grant approval permissions.
- Only users with the Developer role can upload KICD designs or scheme-of-work PDFs. The server and database enforce these separate permissions.
- Teachers, Senior Teachers, Deputies, Head Teachers and Directors can browse active schemes without a class or subject assignment.
- Each grade's subject selector uses the distinct subject-specific lesson IDs from its curriculum register; approval status controls teacher visibility, not subject availability to reviewers.
- Other roles cannot access the curriculum workspace.
- The assistant does not infer lessons when no approved scheme matches the selected filters.
