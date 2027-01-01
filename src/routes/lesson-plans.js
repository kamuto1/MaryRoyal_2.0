const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const {
  Document, Packer, Paragraph, AlignmentType, Table, TableRow,
  TableCell, WidthType, BorderStyle, VerticalAlign, TextRun, ImageRun
} = require('docx');
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, requireRole, logAudit, hasTeachingAssignment } = require('../middleware/auth');
const { createNotification, notifyRoles } = require('../lib/notifications');
const { metric } = require('@vercel/functions');
const { DAILY_PLAN_LIMIT } = require('../lib/kicd-assistant');
const { getCurrentSchoolYear } = require('../lib/school-year');
const { guardWizardSubmission, wizardStepResponse } = require('../lib/wizard-progress');
const { getSchoolIdentity, getSchoolCrestFilePath } = require('../lib/school-identity');
const { sectionOf } = require('../lib/school-sections');
const {
  activeCurriculumLessons,
  parseCurriculumLessonKey
} = require('../lib/curriculum-assistant-lessons');
const {
  buildLessonPlanContent, buildLessonPlanDraft, contentSections, contentFromPlan,
  GENERIC_OBJECTIVES
} = require('../lib/lesson-plan-builder');

const SCHOOL = getSchoolIdentity();
const SCHOOL_NAME = SCHOOL.name;
const SCHOOL_ADDRESS = SCHOOL.address;
const SCHOOL_MOTTO = SCHOOL.motto;
const SCHOOL_PHONE = SCHOOL.phone;
const SCHOOL_CREST = SCHOOL.crestPath;

const TEACHING_ROLES = ['teacher', 'senior_teacher', 'head_teacher', 'developer'];
const REVIEW_ROLES = ['deputy', 'senior_teacher', 'head_teacher', 'director', 'developer'];

/** Only human-approved, current curriculum items are usable for lesson plans. */
const APPROVED_ITEM = alias =>
  `${alias}.approved_at IS NOT NULL AND ${alias}.superseded_at IS NULL AND COALESCE(${alias}.approval_origin,'human') <> 'script'`;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function teacherClasses(req) {
  const isTeacher = ['teacher', 'senior_teacher'].includes(req.session.user.role);
  const classes = isTeacher
    ? await queryAll(
        `SELECT DISTINCT c.* FROM classes c
         LEFT JOIN class_subjects cs ON cs.class_id = c.id
         WHERE cs.teacher_id = $1 OR c.class_teacher_id = $1
         ORDER BY c.grade, c.name`,
        [req.session.user.id]
      )
    : await queryAll(`SELECT * FROM classes ORDER BY grade ASC, name ASC`);
  if (!isTeacher || !req.session.user.section) return classes;
  return classes.filter(classItem => sectionOf(classItem) === req.session.user.section);
}

async function subjectsForClass(req, classId) {
  const isTeacher = ['teacher', 'senior_teacher'].includes(req.session.user.role);
  return queryAll(
    `SELECT DISTINCT s.* FROM subjects s
     JOIN class_subjects cs ON cs.subject_id = s.id
     WHERE cs.class_id = $1
       AND ($2::uuid IS NULL OR cs.teacher_id = $2)
     ORDER BY s.name`,
    [classId, isTeacher ? req.session.user.id : null]
  );
}

async function curriculumClassesFor(req) {
  const classes = await teacherClasses(req);
  const isTeacher = ['teacher', 'senior_teacher'].includes(req.session.user.role);
  const [schemes, assignments] = await Promise.all([
    queryAll(`SELECT DISTINCT grade, subject FROM curriculum_schemes WHERE status = 'active'`),
    isTeacher
      ? queryAll(
          `SELECT cs.class_id, subject.name AS subject_name
           FROM class_subjects cs
           JOIN subjects subject ON subject.id = cs.subject_id
           WHERE cs.teacher_id = $1`,
          [req.session.user.id]
        )
      : Promise.resolve([])
  ]);
  return classes.filter(cls => {
    const gradeSchemes = schemes.filter(scheme => String(scheme.grade) === String(cls.grade));
    if (!gradeSchemes.length || !isTeacher) return true;
    if (cls.class_teacher_id === req.session.user.id) return true;
    const assignedSubjects = assignments
      .filter(assignment => assignment.class_id === cls.id)
      .map(assignment => assignment.subject_name);
    return gradeSchemes.some(scheme => assignedSubjects.some(subject => sameSubject(scheme.subject, subject)));
  });
}

async function curriculumSubjectsForClass(req, classItem) {
  const assignedSubjects = await subjectsForClass(req, classItem.id);
  const schemes = await queryAll(
    `SELECT DISTINCT subject FROM curriculum_schemes
     WHERE status = 'active' AND grade = $1`,
    [classItem.grade]
  );
  if (!schemes.length) return assignedSubjects;

  const isTeacher = ['teacher', 'senior_teacher'].includes(req.session.user.role);
  const isClassTeacher = isTeacher && classItem.class_teacher_id === req.session.user.id;
  const curriculumSubjects = isTeacher && !isClassTeacher
    ? []
    : (await queryAll('SELECT id, name FROM subjects ORDER BY name'))
      .filter(subject => schemes.some(scheme => sameSubject(scheme.subject, subject.name)));
  const eligibleAssignments = assignedSubjects.filter(subject =>
    schemes.some(scheme => sameSubject(scheme.subject, subject.name))
  );
  const combined = new Map(eligibleAssignments.map(subject => [subject.id, subject]));
  curriculumSubjects.forEach(subject => combined.set(subject.id, subject));
  return [...combined.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Approved sub-strands that remain usable when no imported scheme exists. */
async function approvedSubStrands(grade, subjectName) {
  return queryAll(
    `SELECT ci.*, parent.item_text AS strand_title
     FROM curriculum_items ci
     LEFT JOIN curriculum_items parent ON parent.id = ci.parent_id
     WHERE ci.grade = $1 AND LOWER(ci.subject) = LOWER($2)
       AND (ci.source_id IS NULL OR EXISTS (
         SELECT 1 FROM curriculum_sources source
         WHERE source.id = ci.source_id AND source.status = 'approved'
       ))
       AND ci.item_type = 'sub_strand' AND ${APPROVED_ITEM('ci')}
     ORDER BY parent.item_text ASC NULLS LAST, ci.item_text ASC`,
    [grade, subjectName]
  );
}

/**
 * Lessons from the same approved scheme tree that /curriculum/assistant uses.
 * A curriculum assistant lesson and a KICD sub-strand are linked by their
 * approved strand/sub-strand titles, so both tools describe the same lesson.
 */
const { sameSubject } = require('../lib/subject-aliases');
const { createRecordsOfWorkPdf } = require('../lib/records-of-work-pdf');

async function curriculumLessonsFor(grade, subjectName) {
  const rows = await queryAll(
    `SELECT lesson.*, scheme.title AS scheme_title,
            scheme.year AS scheme_year, scheme.grade AS scheme_grade,
            scheme.subject AS scheme_subject, scheme.status AS scheme_status
     FROM curriculum_lessons lesson
     JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
     WHERE scheme.status = 'active' AND scheme.grade = $1
     ORDER BY scheme.year DESC, lesson.strand, lesson.sub_strand, lesson.lesson_id`,
    [grade]
  );
  return activeCurriculumLessons(rows, grade, subjectName);
}

const sameName = (a, b) => Boolean(a && b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Match an approved sub-strand to its curriculum assistant lesson, if one exists. */
function curriculumLessonForSubStrand(subStrand, lessons = []) {
  if (!subStrand) return null;
  return lessons.find(l =>
    sameName(l.strand, subStrand.strand_title) && sameName(l.sub_strand, subStrand.item_text)
  ) || null;
}

/** Split imported scheme text into clean, renderable lines. */
function textLines(value) {
  return String(value || '').split(/\r?\n/).map(line => line.replace(/^\s*[-*\d.)]+\s*/, '').trim()).filter(Boolean);
}

/** Page references embedded in an imported curriculum scheme lesson. */
function lessonPageReferences(lesson) {
  const pages = [...new Set(String(lesson && lesson.source_text || '').match(/KICD\s*p\.?\s*\d+/gi) || [])];
  return pages.length ? pages.join(', ') : null;
}

/**
 * Copy every curriculum assistant lesson field into a lesson-plan content
 * object so the assistant, print view and .docx all describe the same lesson.
 * Curriculum Assistant lesson fields are copied verbatim; an approved KICD
 * tree remains the fallback when no active imported lesson matches.
 */
function applyCurriculumLesson(content, lesson) {
  if (!lesson || !content) return content;
  const outcomes = textLines(lesson.outcomes);
  content.curriculumLesson = {
    scheme_id: lesson.scheme_id,
    scheme_title: lesson.scheme_title || null,
    lesson_id: lesson.lesson_id,
    term: lesson.term,
    year: lesson.scheme_year || lesson.year || null,
    week: lesson.week,
    lesson_no: lesson.lesson_no,
    lesson_type: lesson.lesson_type,
    strand: lesson.strand,
    sub_strand: lesson.sub_strand,
    outcomes,
    key_questions: textLines(lesson.key_questions),
    learning_experiences: textLines(lesson.learning_experiences),
    competencies: textLines(lesson.competencies),
    values: textLines(lesson.values_text),
    resources: textLines(lesson.resources),
    assessment: textLines(lesson.assessment),
    source_text: lesson.source_text || null
  };
  const refs = lessonPageReferences(lesson);
  if (outcomes.length) {
    content.curriculumLessonOutcomes = outcomes;
    for (const outcome of outcomes) {
      if (!content.outcomes.includes(outcome)) content.outcomes.push(outcome);
    }
  }
  const inquiry = textLines(lesson.key_questions);
  if (inquiry.length) content.keyInquiryQuestions = inquiry;
  const suggested = textLines(lesson.assessment);
  if (suggested.length) content.suggestedAssessment = suggested;
  const experiences = textLines(lesson.learning_experiences);
  if (experiences.length) {
    const timing = content.activities.timing;
    content.activities.introduction = experiences[0];
    content.activities.main = experiences.slice(1, -1).join('\n') || experiences[0];
    content.activities.closing = experiences.length > 1 ? experiences[experiences.length - 1] : experiences[0];
    content.activities.full = experiences.join('\n');
  }
  const resources = textLines(lesson.resources);
  if (resources.length) content.resources = resources;
  const assessmentLines = textLines(lesson.assessment);
  if (assessmentLines.length) {
    content.assessment.question = assessmentLines[0];
    content.assessment.meetsChecks = assessmentLines.slice(1);
    content.assessment.full = assessmentLines.join('\n');
  }
  if (refs) {
    content.pageReferences = {
      outcomes: refs, inquiryQuestions: refs, suggestedAssessment: refs,
      activities: refs, resources: refs, assessment: refs
    };
    content.pageReferencesFlat = refs;
  } else {
    const unavailable = 'Not provided in the Curriculum Assistant scheme';
    content.pageReferences = {
      outcomes: unavailable, inquiryQuestions: unavailable, suggestedAssessment: unavailable,
      activities: unavailable, resources: unavailable, assessment: unavailable
    };
    content.pageReferencesFlat = unavailable;
  }
  content.header.lessonId = lesson.lesson_id;
  content.header.schemeId = lesson.scheme_id;
  content.header.term = lesson.term;
  content.header.year = lesson.scheme_year || lesson.year || null;
  content.sourceLabel = `Approved scheme: ${lesson.scheme_title || 'Curriculum Assistant'}`;
  content.sourceDisplay = `Curriculum Assistant: ${lesson.scheme_subject || lesson.subject || ''} Grade ${lesson.scheme_grade || ''}`.trim();
  return content;
}

function hasCurriculumAssistantLink(plan) {
  let stored = plan.content;
  if (typeof stored === 'string') {
    try { stored = JSON.parse(stored); } catch { stored = null; }
  }
  return Boolean(stored && stored.curriculumLesson && stored.curriculumLesson.lesson_id);
}

async function contentForPlan(plan) {
  let matchingLesson = null;
  if (!hasCurriculumAssistantLink(plan)) {
    const grade = plan.class_grade;
    const subjectName = plan.subject_name;
    const strand = plan.strand_title;
    const subStrand = plan.sub_strand_title;
    if (grade && subjectName && strand && subStrand) {
      const matches = (await curriculumLessonsFor(grade, subjectName)).filter(item =>
        sameName(item.strand, strand) && sameName(item.sub_strand, subStrand)
      );
      if (matches.length === 1) matchingLesson = matches[0];
    }
  }

  const planForContent = matchingLesson && !String(plan.objectives || '').trim()
    ? { ...plan, objectives: textLines(matchingLesson.outcomes).join('\n') }
    : plan;
  const content = contentFromPlan(planForContent);
  if (matchingLesson && !content.curriculumLesson?.lesson_id) {
    content.outcomes = [];
    applyCurriculumLesson(content, matchingLesson);
    content.outcomes = textLines(matchingLesson.outcomes);
    content.curriculumLessonOutcomes = [...content.outcomes];
    if (!String(plan.objectives || '').trim()) content.objectives = [...content.outcomes];
  }

  if (String(plan.objectives || '').trim()) content.objectives = textLines(plan.objectives);
  if (String(plan.activities || '').trim()) content.activities.full = plan.activities;
  if (String(plan.resources || '').trim()) content.resources = textLines(plan.resources);
  if (String(plan.assessment || '').trim()) content.assessment.full = plan.assessment;
  return content;
}

function planFieldsForView(plan, content) {
  const activityFallback = content.activities.full ||
    [content.activities.introduction, content.activities.main, content.activities.closing].filter(Boolean).join('\n');
  const assessmentFallback = content.assessment.full ||
    [content.assessment.question, ...(content.assessment.meetsChecks || [])].filter(Boolean).join('\n');
  const savedOrSource = (saved, source) => String(saved || '').trim() ? saved : source;
  return {
    ...plan,
    objectives: savedOrSource(plan.objectives, (content.objectives || []).join('\n')),
    activities: savedOrSource(plan.activities, activityFallback),
    resources: savedOrSource(plan.resources, (content.resources || []).join('\n')),
    assessment: savedOrSource(plan.assessment, assessmentFallback)
  };
}

/** Fetch the approved KICD tree for one sub-strand (outcomes, inquiry, assessment, chunks). */
async function getApprovedTree(subStrandId, grade, subjectName, classId, subjectId) {
  const subStrand = await queryOne(
    `SELECT ci.*, parent.item_text AS strand_title
     FROM curriculum_items ci
     LEFT JOIN curriculum_items parent ON parent.id = ci.parent_id
     WHERE ci.id = $1 AND ci.grade = $2 AND LOWER(ci.subject) = LOWER($3)
       AND ci.item_type = 'sub_strand' AND ${APPROVED_ITEM('ci')}`,
    [subStrandId, grade, subjectName]
  );
  if (!subStrand) {
    throw new Error('Choose an approved sub-strand for this class and subject.');
  }

  const children = await queryAll(
    `SELECT id, item_text, item_type, source_page, approved_at, approval_origin
     FROM curriculum_items
     WHERE parent_id = $1 AND ${APPROVED_ITEM('curriculum_items')}
     ORDER BY item_type ASC, item_text ASC`,
    [subStrandId]
  );
  const outcomes = children
    .filter(c => c.item_type === 'outcome')
    .map(c => ({ ...c, approved: true }));
  const assessmentItems = children.filter(c => c.item_type === 'suggested_assessment');

  let inquiryItems = [];
  try {
    inquiryItems = await queryAll(
      `SELECT sw.key_inquiry_questions AS item_text, NULL::int AS source_page
       FROM scheme_weeks sw JOIN schemes s ON s.id = sw.scheme_id
       WHERE s.class_id = $1 AND s.subject_id = $2 AND sw.sub_strand_id = $3
         AND sw.key_inquiry_questions IS NOT NULL AND btrim(sw.key_inquiry_questions) <> ''`,
      [classId, subjectId, subStrandId]
    );
  } catch (_) { /* key_inquiry_questions column may not exist in an old schema */ }

  // Source chunks are optional enrichment: page references and verbatim text
  // already come from the approved curriculum_items tree. Some deployments have
  // not granted mrs_app SELECT on curriculum_chunks yet, so degrade gracefully.
  let chunks = [];
  try {
    chunks = await queryAll(
      `SELECT page_no, source_text FROM curriculum_chunks
       WHERE grade = $1 AND LOWER(subject) = LOWER($2)
       ORDER BY page_no ASC LIMIT 10`,
      [grade, subjectName]
    );
  } catch (_) { chunks = []; }

  return { subStrand, outcomes, assessmentItems, inquiryItems, chunks };
}

async function dailyLimitMessage(teacherId) {
  const row = await queryOne(
    `SELECT COUNT(*)::int AS n FROM lesson_plans
     WHERE teacher_id = $1 AND created_at >= date_trunc('day', NOW())`,
    [teacherId]
  );
  const count = row ? row.n : 0;
  return count >= DAILY_PLAN_LIMIT
    ? `Daily limit reached: a teacher can create at most ${DAILY_PLAN_LIMIT} lesson plans per day. Please try again tomorrow.`
    : null;
}

async function insertDraft(req, { targetClass, targetSubject, subStrandId, planDate, durationMinutes, focus, recommendationReason, verifiedDesign, curriculumLesson }) {
  let selectedSubStrandId = subStrandId || null;
  let tree = null;
  if (curriculumLesson) {
    const subStrands = await approvedSubStrands(
      targetClass.grade, targetSubject.name
    );
    const matchingSubStrand = subStrands.find(item =>
      sameName(item.item_text, curriculumLesson.sub_strand)
      && sameName(item.strand_title, curriculumLesson.strand)
    );
    if (!selectedSubStrandId && matchingSubStrand) selectedSubStrandId = matchingSubStrand.id;
    const outcomes = textLines(curriculumLesson.outcomes)
      .map(item_text => ({ item_text, approved: true, source_page: null }));
    if (!outcomes.length) {
      throw new Error('This Curriculum Assistant strand has no learning outcomes yet and cannot be used to draft a plan.');
    }
    tree = {
      subStrand: {
        strand_title: curriculumLesson.strand,
        item_text: curriculumLesson.sub_strand,
        source_page: null
      },
      outcomes,
      inquiryItems: textLines(curriculumLesson.key_questions).map(item_text => ({ item_text })),
      assessmentItems: textLines(curriculumLesson.assessment).map(item_text => ({ item_text })),
      chunks: []
    };
  } else if (selectedSubStrandId) {
    tree = await getApprovedTree(
      selectedSubStrandId, targetClass.grade, targetSubject.name, targetClass.id, targetSubject.id
    );
  }
  if (!tree) throw new Error('Choose a strand from the Curriculum Assistant or an approved curriculum sub-strand.');

  const content = buildLessonPlanDraft({
    grade: targetClass.grade,
    subjectName: targetSubject.name,
    className: targetClass.name,
    strandTitle: tree.subStrand.strand_title,
    subStrandTitle: tree.subStrand.item_text,
    subStrandPage: tree.subStrand.source_page,
    outcomes: tree.outcomes,
    inquiryItems: tree.inquiryItems,
    assessmentItems: tree.assessmentItems,
    chunks: tree.chunks,
    planDate,
    durationMinutes,
    teacherName: req.session.user.full_name,
    focus,
    recommendationReason,
    curriculumAssistantLesson: Boolean(curriculumLesson)
  });

  if (curriculumLesson) applyCurriculumLesson(content, curriculumLesson);
  if (verifiedDesign) {
    content.sourceLabel = `${content.sourceLabel} · Verified design: ${verifiedDesign.subject} Grade ${verifiedDesign.grade} Term ${verifiedDesign.term} ${verifiedDesign.year}`;
  }

  const result = await queryOne(
    `INSERT INTO lesson_plans
       (teacher_id, class_id, subject_id, sub_strand_id, plan_date, status, version,
        objectives, activities, resources, assessment, content, source_label,
        recommendation_reason, page_references)
     VALUES ($1, $2, $3, $4, $5, 'draft', 1, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      req.session.user.id, targetClass.id, targetSubject.id, selectedSubStrandId, planDate,
      content.objectives.join('\n'), content.activities.full, content.resources.join('\n'),
      content.assessment.full, JSON.stringify(content), content.sourceLabel,
      recommendationReason || null, content.pageReferencesFlat
    ]
  );

  await logAudit(req.session.user.id, 'create', 'lesson_plans', result.id, null, {
    class_id: targetClass.id, subject_id: targetSubject.id, plan_date: planDate,
    source_label: content.sourceLabel
  });
  return result.id;
}

function loadPlan(planId) {
  return queryOne(
    `SELECT lp.*, c.name AS class_name, c.grade AS class_grade, s.name AS subject_name,
            ci.item_text AS sub_strand_title, parent.item_text AS strand_title,
            p.full_name AS teacher_name
     FROM lesson_plans lp
     JOIN classes c ON lp.class_id = c.id
     JOIN subjects s ON lp.subject_id = s.id
     LEFT JOIN curriculum_items ci ON lp.sub_strand_id = ci.id
     LEFT JOIN curriculum_items parent ON ci.parent_id = parent.id
     JOIN profiles p ON lp.teacher_id = p.id
     WHERE lp.id = $1`,
    [planId]
  );
}

function canOpenPlan(req, plan) {
  if (req.session.user.role === 'teacher') {
    return plan.teacher_id === req.session.user.id;
  }
  if (req.session.user.role === 'senior_teacher') {
    return plan.teacher_id === req.session.user.id || plan.status === 'submitted';
  }
  return true;
}

// Official Records of Work styling, shared by both .docx download routes.
const OFFICE_BLUE = '1F4E79';
const GRID_BORDER = { style: BorderStyle.SINGLE, size: 4, color: '9AA3B2' };
const TABLE_BORDERS = {
  top: GRID_BORDER, bottom: GRID_BORDER, left: GRID_BORDER, right: GRID_BORDER,
  insideHorizontal: GRID_BORDER, insideVertical: GRID_BORDER
};
const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_TABLE_BORDERS = {
  top: NO_BORDER, bottom: { style: BorderStyle.SINGLE, size: 6, color: OFFICE_BLUE },
  left: NO_BORDER, right: NO_BORDER, insideHorizontal: NO_BORDER, insideVertical: NO_BORDER
};
const CELL_MARGINS = { top: 70, bottom: 70, left: 100, right: 100 };

let crestBuffer;
/** Read the school crest once; the .docx format needs the PNG twin of logo.webp. */
function schoolCrest() {
  if (crestBuffer === undefined) {
    try {
      const crestPath = getSchoolCrestFilePath(SCHOOL);
      const pngPath = crestPath && crestPath.replace(/\.webp$/i, '.png');
      crestBuffer = pngPath ? fs.readFileSync(pngPath) : null;
    } catch (_) { crestBuffer = null; }
  }
  return crestBuffer;
}

function officeParagraph(text, options = {}) {
  return new Paragraph({
    children: [new TextRun({
      text: String(text ?? ''),
      bold: Boolean(options.bold),
      italics: Boolean(options.italics),
      size: options.size || 18,
      color: options.color || '222222'
    })],
    alignment: options.alignment,
    spacing: { before: options.before || 0, after: options.after === undefined ? 60 : options.after },
    border: options.border
  });
}

function metaCell(label, value) {
  return new TableCell({
    width: { size: 25, type: WidthType.PERCENTAGE },
    margins: CELL_MARGINS,
    verticalAlign: VerticalAlign.TOP,
    children: [
      officeParagraph(label, { size: 15, color: '666666', after: 20 }),
      officeParagraph(value || '-', { bold: true, size: 19, after: 0 })
    ]
  });
}

function sectionRow(section, isHeader) {
  const label = new TableCell({
    width: { size: 32, type: WidthType.PERCENTAGE },
    margins: CELL_MARGINS,
    verticalAlign: VerticalAlign.TOP,
    shading: { fill: isHeader ? OFFICE_BLUE : 'EAF0F7' },
    children: [officeParagraph(section.heading, {
      bold: true, size: 18, after: 0, color: isHeader ? 'FFFFFF' : OFFICE_BLUE
    })]
  });
  const detailLines = (section.lines || []).flatMap(line => String(line).split(/\r?\n/));
  const details = new TableCell({
    width: { size: 68, type: WidthType.PERCENTAGE },
    margins: CELL_MARGINS,
    verticalAlign: VerticalAlign.TOP,
    shading: { fill: isHeader ? OFFICE_BLUE : undefined },
    children: detailLines.length
      ? detailLines.map(line => officeParagraph(line, { size: 18, after: 30, color: isHeader ? 'FFFFFF' : '222222' }))
      : [officeParagraph('Not provided in the approved text.', { size: 18, after: 0, color: '777777' })]
  });
  return new TableRow({ tableHeader: isHeader, children: [label, details] });
}

/**
 * Render a Records-of-Work style lesson plan: crest header, title, metadata
 * grid, a single clean section table and a signature block. `meta` carries
 * the same field values the print view uses, so both outputs stay in step.
 */
function docxFromSections(sections, meta = {}) {
  const crest = schoolCrest();
  const children = [];

  if (crest) {
    children.push(new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
      children: [new ImageRun({
        data: crest, type: 'png', altText: { name: 'School crest', description: 'Mary Royal School crest' },
        transformation: { width: 64, height: 64 }
      })]
    }));
  }
  children.push(officeParagraph(SCHOOL_NAME.toUpperCase(), { bold: true, size: 30, color: OFFICE_BLUE, alignment: AlignmentType.CENTER, after: 40 }));
  children.push(officeParagraph(`${SCHOOL_ADDRESS} · Tel: ${SCHOOL_PHONE}`, { size: 17, alignment: AlignmentType.CENTER, after: 30 }));
  children.push(officeParagraph(`Motto: ${SCHOOL_MOTTO}`, { italics: true, size: 17, color: OFFICE_BLUE, alignment: AlignmentType.CENTER, after: 120 }));
  children.push(officeParagraph('LESSON PLAN', { bold: true, size: 26, color: OFFICE_BLUE, alignment: AlignmentType.CENTER, after: 30 }));
  children.push(officeParagraph('DAILY CBE LESSON PLAN', { size: 18, alignment: AlignmentType.CENTER, after: 40 }));
  children.push(officeParagraph(`Source: ${meta.sourceDisplay || 'Approved curriculum template'}`, {
    size: 16, alignment: AlignmentType.CENTER, after: 180,
    border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: OFFICE_BLUE } }
  }));

  const duration = meta.durationMinutes ? `${meta.durationMinutes} minutes` : '-';
  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: TABLE_BORDERS,
    rows: [
      new TableRow({ children: [
        metaCell('Class', meta.className ? `${meta.className} (Grade ${meta.grade ?? '-'})` : '-'),
        metaCell('Subject', meta.subject),
        metaCell('Teacher', meta.teacher),
        metaCell('Date', meta.date || '-')
      ] }),
      new TableRow({ children: [
        metaCell('Term / Year', meta.term ? `Term ${meta.term} · ${meta.year || ''}`.trim() : '-'),
        metaCell('Duration', duration),
        metaCell('Strand', meta.strand),
        metaCell('Sub-strand', meta.subStrand)
      ] })
    ]
  }));
  children.push(officeParagraph('', { after: 180 }));

  const bodySections = sections.filter(section =>
    section.heading !== SCHOOL_NAME && !/^lesson details$/i.test(section.heading)
  );
  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: TABLE_BORDERS,
    rows: [
      sectionRow({ heading: 'Section', lines: ['Details'] }, true),
      ...bodySections.map(section => sectionRow(section, false))
    ]
  }));
  children.push(officeParagraph('', { after: 180 }));

  children.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: NO_TABLE_BORDERS,
    rows: [new TableRow({ children: [
      new TableCell({ width: { size: 50, type: WidthType.PERCENTAGE }, margins: CELL_MARGINS, children: [
        officeParagraph('Subject Teacher: _______________________', { bold: true, size: 18, after: 120 }),
        officeParagraph('Date: _______________', { size: 18, after: 0 })
      ] }),
      new TableCell({ width: { size: 50, type: WidthType.PERCENTAGE }, margins: CELL_MARGINS, children: [
        officeParagraph('Academic Supervisor: _______________________', { bold: true, size: 18, after: 120 }),
        officeParagraph('Stamp & Date: _______________', { size: 18, after: 0 })
      ] })
    ] })]
  }));

  return new Document({ sections: [{ children }] });
}

function displayDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('en-KE');
}

/** CBE term for a calendar date (Kenya: T1 Jan–Apr, T2 May–Aug, T3 Sep–Dec). */
function termForDate(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '-';
  const month = date.getUTCMonth() + 1;
  return month <= 4 ? 1 : (month <= 8 ? 2 : 3);
}

/** One completed Curriculum Assistant lesson, scoped to the logged-in teacher. */
function loadCurriculumLesson(req) {
  return queryOne(
    `SELECT lesson.lesson_id, lesson.scheme_id, lesson.term, lesson.week, lesson.lesson_no, lesson.lesson_type,
            lesson.strand, lesson.sub_strand, lesson.outcomes, lesson.key_questions,
            lesson.competencies, lesson.values_text, lesson.learning_experiences,
            lesson.resources, lesson.assessment, scheme.grade, scheme.subject, scheme.year,
            completion.completed_at
     FROM curriculum_lesson_completions completion
     JOIN curriculum_lessons lesson
       ON lesson.scheme_id = completion.scheme_id AND lesson.lesson_id = completion.lesson_id
     JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
     WHERE completion.user_id = $1 AND completion.scheme_id = $2
       AND completion.lesson_id = $3 AND completion.delivery_status = 'completed'
       AND scheme.status IN ('active', 'archived')`,
    [req.session.user.id, req.params.schemeId, req.params.lessonId]
  );
}

/** Sections shared by the inline view and the .docx download of a completed lesson. */
function curriculumLessonSections(lesson) {
  const lines = value => String(value || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return [
    {
      heading: 'Lesson details',
      lines: [
        `Grade ${lesson.grade} · ${lesson.subject} · Term ${lesson.term} · ${lesson.year}`,
        `Lesson ID: ${lesson.lesson_id}`,
        `Week ${lesson.week} · Lesson ${lesson.lesson_no} · ${lesson.lesson_type}`,
        `Completed: ${new Date(lesson.completed_at).toLocaleDateString('en-KE')}`
      ]
    },
    { heading: 'Strand and sub-strand', lines: [lesson.strand, lesson.sub_strand].filter(Boolean) },
    { heading: 'Learning outcomes', lines: lines(lesson.outcomes) },
    { heading: 'Key inquiry questions', lines: lines(lesson.key_questions) },
    { heading: 'Learning experiences', lines: lines(lesson.learning_experiences) },
    { heading: 'Core competencies', lines: lines(lesson.competencies) },
    { heading: 'Values', lines: lines(lesson.values_text) },
    { heading: 'Learning resources', lines: lines(lesson.resources) },
    { heading: 'Assessment', lines: lines(lesson.assessment) }
  ];
}

// ===========================================================================
// LIST / SIMPLE CREATE
// ===========================================================================

router.get('/', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer', 'deputy', 'director'), async (req, res, next) => {
  try {
    const role = req.session.user.role;
    const isTeacher = role === 'teacher';
    let sql = `
      SELECT lp.*, sub.name AS subject_name, c.name AS class_name, ci.item_text AS sub_strand_title,
             p.full_name AS teacher_name
      FROM lesson_plans lp
      JOIN subjects sub ON lp.subject_id = sub.id
      JOIN classes c ON lp.class_id = c.id
      LEFT JOIN curriculum_items ci ON lp.sub_strand_id = ci.id
      JOIN profiles p ON lp.teacher_id = p.id
    `;
    const params = [];
    if (isTeacher) {
      params.push(req.session.user.id);
      sql += ` WHERE lp.teacher_id = $1`;
    } else if (role === 'senior_teacher') {
      params.push(req.session.user.id);
      sql += ` WHERE lp.teacher_id = $1 OR lp.status = 'submitted'`;
    }
    sql += ` ORDER BY lp.plan_date DESC, lp.created_at DESC`;
    const plans = await queryAll(sql, params);
    const completedCurriculumLessons = isTeacher
      ? await queryAll(
          `SELECT lesson.lesson_id, lesson.term, lesson.week, lesson.lesson_no, lesson.lesson_type,
                  lesson.strand, lesson.sub_strand, completion.completed_at,
                  scheme.id AS scheme_id, scheme.grade, scheme.subject, scheme.year, scheme.title
           FROM curriculum_lesson_completions completion
           JOIN curriculum_lessons lesson
             ON lesson.scheme_id = completion.scheme_id AND lesson.lesson_id = completion.lesson_id
           JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
           WHERE completion.user_id = $1 AND completion.delivery_status = 'completed'
             AND scheme.status IN ('active', 'archived')
           ORDER BY completion.completed_at DESC, lesson.week, lesson.lesson_no`,
          [req.session.user.id]
        )
      : [];
    res.render('lesson-plans/list.njk', {
      title: 'Lesson Plans', plans, completedCurriculumLessons, isTeacher,
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) { next(err); }
});

router.get('/new', requireAuth, requireRole(...TEACHING_ROLES), async (req, res, next) => {
  try {
    const schemeId = req.query.scheme_id;
    if (schemeId) {
      const scheme = await queryOne(`SELECT id, archived FROM schemes WHERE id=$1`, [schemeId]);
      if (!scheme || scheme.archived) {
        return res.status(404).render('error.njk', {
          title: 'Not Found', code: 404,
          message: 'Archived schemes cannot be used to start a lesson plan.'
        });
      }
    }
    const queryStr = req.url.includes('?') ? req.url.substring(req.url.indexOf('?')) : '';
    res.redirect(`/lesson-plans/create${queryStr}`);
  } catch (err) { next(err); }
});

async function recordsOfWorkData(req) {
  const isTeachingStaff = ['teacher', 'senior_teacher'].includes(req.session.user.role);
  const classes = await teacherClasses(req);
  const selectedClassId = classes.some(cls => cls.id === req.query.class_id)
    ? req.query.class_id : (classes[0] ? classes[0].id : null);
  const targetClass = classes.find(cls => cls.id === selectedClassId) || null;
  const subjects = targetClass ? await curriculumSubjectsForClass(req, targetClass) : [];
  const selectedSubjectId = subjects.some(subject => subject.id === req.query.subject_id)
    ? req.query.subject_id : (subjects[0] ? subjects[0].id : null);
  const targetSubject = subjects.find(subject => subject.id === selectedSubjectId) || null;
  const requestedYear = Number.parseInt(req.query.year, 10);
  const hasRequestedYear = Number.isInteger(requestedYear) && requestedYear >= 2020 && requestedYear <= 2100;
  let defaultYear = getCurrentSchoolYear();
  if (!hasRequestedYear && targetClass && targetSubject) {
    const recentDeliveryYears = await queryAll(
      `SELECT scheme.year, scheme.subject, MAX(completion.updated_at) AS last_delivery
       FROM curriculum_lesson_completions completion
       JOIN curriculum_schemes scheme ON scheme.id = completion.scheme_id
       JOIN class_subjects assignment
         ON assignment.class_id = $1 AND assignment.teacher_id = completion.user_id
        AND assignment.subject_id = $2
       WHERE scheme.grade = $3 AND scheme.status IN ('active', 'archived')
         AND ($4::uuid IS NULL OR completion.user_id = $4)
       GROUP BY scheme.year, scheme.subject
       ORDER BY last_delivery DESC, scheme.year DESC`,
      [selectedClassId, selectedSubjectId, targetClass.grade, isTeachingStaff ? req.session.user.id : null]
    );
    const recentMatchingDelivery = recentDeliveryYears.find(row => sameSubject(row.subject, targetSubject.name));
    if (recentMatchingDelivery) {
      defaultYear = Number(recentMatchingDelivery.year);
    } else {
      const availableSchemeYears = await queryAll(
        `SELECT DISTINCT year, subject FROM curriculum_schemes
         WHERE grade = $1 AND status = 'active'
         ORDER BY year DESC`,
        [targetClass.grade]
      );
      const latestMatchingScheme = availableSchemeYears.find(row => sameSubject(row.subject, targetSubject.name));
      if (latestMatchingScheme) defaultYear = Number(latestMatchingScheme.year);
    }
  }
  const year = hasRequestedYear ? requestedYear : defaultYear;
  const requestedTerm = Number.parseInt(req.query.term, 10);
  const term = [1, 2, 3].includes(requestedTerm) ? requestedTerm : null;
  const yearRows = await queryAll(
    `SELECT DISTINCT year FROM curriculum_schemes WHERE status IN ('active', 'archived') ORDER BY year DESC LIMIT 20`
  );
  const yearOptions = [...new Set([year, ...yearRows.map(row => Number(row.year))])].sort((a, b) => b - a);
  let records = [];

  if (targetClass && targetSubject) {
    const curriculumRecords = await queryAll(
      `SELECT completion.scheme_id, completion.lesson_id,
              COALESCE(completion.taught_on, completion.updated_at::date) AS plan_date,
              lesson.term, scheme.year, lesson.lesson_no, lesson.week,
              lesson.sub_strand AS sub_strand_title, lesson.strand AS strand_title,
              scheme.subject AS scheme_subject,
              COALESCE(NULLIF(completion.actual_work, ''), lesson.outcomes) AS objectives,
              lesson.learning_experiences AS activities, completion.delivery_status AS status,
              completion.taught_on AS covered_on, completion.rescheduled_to,
              completion.reflection, completion.remarks, completion.user_id AS teacher_id,
              profile.full_name AS teacher_name,
              'curriculum_assistant'::text AS record_source
       FROM curriculum_lesson_completions completion
       JOIN curriculum_lessons lesson
         ON lesson.scheme_id = completion.scheme_id AND lesson.lesson_id = completion.lesson_id
       JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
       JOIN classes class ON class.id = $1 AND class.grade = scheme.grade
       LEFT JOIN class_subjects assignment
         ON assignment.class_id = class.id AND assignment.teacher_id = completion.user_id
        AND assignment.subject_id = $2
       JOIN profiles profile ON profile.id = completion.user_id
       WHERE ($3::uuid IS NULL OR completion.user_id = $3)
         AND scheme.year = $4 AND ($5::int IS NULL OR lesson.term = $5)
         AND scheme.status IN ('active', 'archived')
         AND (assignment.teacher_id IS NOT NULL OR completion.user_id = $6)
       ORDER BY COALESCE(completion.taught_on, completion.updated_at::date), lesson.week, lesson.lesson_no`,
      [selectedClassId, selectedSubjectId, isTeachingStaff ? req.session.user.id : null, year, term, req.session.user.id]
    );
    records = curriculumRecords.filter(record => sameSubject(record.scheme_subject, targetSubject.name));
    if (!isTeachingStaff) {
      const plans = await queryAll(
        `SELECT lp.id, lp.plan_date, ci.item_text AS sub_strand_title,
                parent.item_text AS strand_title, lp.objectives, lp.activities, lp.status,
                ce.covered_on, p.full_name AS teacher_name,
                NULL::uuid AS scheme_id, NULL::text AS lesson_id, NULL::int AS term,
                EXTRACT(YEAR FROM lp.plan_date)::int AS year, NULL::int AS lesson_no,
                NULL::int AS week, NULL::date AS rescheduled_to,
                NULL::text AS reflection, NULL::text AS remarks,
                'lesson_plan'::text AS record_source
         FROM lesson_plans lp
         LEFT JOIN curriculum_items ci ON lp.sub_strand_id = ci.id
         LEFT JOIN curriculum_items parent ON ci.parent_id = parent.id
         LEFT JOIN profiles p ON lp.teacher_id = p.id
         LEFT JOIN coverage_entries ce ON ce.class_id = lp.class_id AND ce.sub_strand_id = lp.sub_strand_id
         WHERE lp.class_id = $1 AND lp.subject_id = $2 AND lp.status = 'approved'
           AND COALESCE(lp.archived, FALSE) = FALSE
           AND EXTRACT(YEAR FROM lp.plan_date)::int = $3
           AND ($4::int IS NULL OR CASE WHEN EXTRACT(MONTH FROM lp.plan_date) <= 4 THEN 1
             WHEN EXTRACT(MONTH FROM lp.plan_date) <= 8 THEN 2 ELSE 3 END = $4)
         ORDER BY lp.plan_date ASC`,
        [selectedClassId, selectedSubjectId, year, term]
      );
      records = [...records, ...plans];
    }
  }

  const role = req.session.user.role;
  return {
    title: 'Records of Work', classes, subjects, selectedClassId, selectedSubjectId,
    targetClass, targetSubject, isTeachingStaff,
    teacherName: isTeachingStaff ? (records[0]?.teacher_name || req.session.user.full_name || null)
      : (records[0]?.teacher_name || 'School records'),
    year, yearOptions, term, records,
    canEditDelivery: ['teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'].includes(role),
    canReviewSubmissions: ['deputy', 'senior_teacher', 'head_teacher', 'director', 'developer'].includes(role),
    saved: req.query.saved === '1'
  };
}

const RECORDS_OF_WORK_ROLES = ['teacher', 'senior_teacher', 'head_teacher', 'developer', 'deputy', 'director'];

router.get('/records', requireAuth, requireRole(...RECORDS_OF_WORK_ROLES), async (req, res, next) => {
  try {
    res.render('lesson-plans/records.njk', await recordsOfWorkData(req));
  } catch (err) { next(err); }
});

router.get('/records/submissions', requireAuth, requireRole('deputy', 'senior_teacher', 'head_teacher', 'director', 'developer'), async (req, res, next) => {
  try {
    const submissions = await queryAll(
      `SELECT submission.id, submission.teacher_id, submission.teacher_name, submission.class_name,
              submission.subject_name, submission.week_start, submission.week_end,
              submission.school_year, submission.term, submission.submitted_at,
              submission.approval_status, jsonb_array_length(submission.entries)::int AS lesson_count,
              profile.role AS teacher_role
       FROM record_of_work_submissions submission
       JOIN profiles profile ON profile.id = submission.teacher_id
       ORDER BY week_start DESC, submitted_at DESC LIMIT 100`
    );
    for (const submission of submissions) {
      submission.can_approve = submission.approval_status === 'pending'
        && canApproveWeeklyRecord(req.session.user.role, submission.teacher_role);
    }
    return res.render('lesson-plans/submissions.njk', { title: 'Weekly Records of Work', submissions,
      userRole: req.session.user.role });
  } catch (err) { return next(err); }
});

router.get('/records/submissions/:id', requireAuth, requireRole('deputy', 'senior_teacher', 'head_teacher', 'director', 'developer'), async (req, res, next) => {
  try {
    const submission = await queryOne(`SELECT * FROM record_of_work_submissions WHERE id = $1`, [req.params.id]);
    if (!submission) return res.status(404).render('error.njk', {
      title: 'Submission not found', code: 404,
      message: 'This weekly Record of Work submission is unavailable.'
    });
    const teacher = await queryOne(`SELECT role FROM profiles WHERE id = $1`, [submission.teacher_id]);
    return res.render('lesson-plans/submission.njk', { title: 'Weekly Record of Work', submission,
      teacherRole: teacher?.role || '', userRole: req.session.user.role,
      canApprove: canApproveWeeklyRecord(req.session.user.role, teacher?.role || '') && submission.approval_status === 'pending' });
  } catch (err) { return next(err); }
});

function canApproveWeeklyRecord(reviewerRole, teacherRole) {
  const reviewersByOwner = {
    teacher: ['deputy', 'senior_teacher'],
    senior_teacher: ['deputy'],
    deputy: ['head_teacher'],
    head_teacher: ['director'],
    director: ['developer'],
    developer: []
  };
  return (reviewersByOwner[teacherRole] || ['deputy', 'head_teacher', 'director', 'developer']).includes(reviewerRole);
}

router.post('/records/submissions/:id/decision', requireAuth,
  requireRole('deputy', 'senior_teacher', 'head_teacher', 'director', 'developer'), async (req, res, next) => {
    try {
      const submission = await queryOne(
        `SELECT submission.id, submission.teacher_id, submission.approval_status, profile.role AS teacher_role
         FROM record_of_work_submissions submission
         JOIN profiles profile ON profile.id = submission.teacher_id
         WHERE submission.id = $1`, [req.params.id]
      );
      if (!submission) return res.status(404).render('error.njk', {
        title: 'Submission not found', code: 404, message: 'This weekly Record of Work submission is unavailable.'
      });
      if (!canApproveWeeklyRecord(req.session.user.role, submission.teacher_role)) {
        return res.status(403).render('error.njk', {
          title: 'Approval not allowed', code: 403,
          message: 'Your role is not the designated reviewer for this staff member’s weekly Record of Work.'
        });
      }
      const decision = String(req.body.decision || '');
      if (!['approved', 'changes_requested'].includes(decision)) {
        return res.status(400).render('error.njk', {
          title: 'Choose a decision', code: 400, message: 'Choose approve or request changes.'
        });
      }
      const reviewerComment = String(req.body.reviewer_comment || '').trim().slice(0, 2000);
      if (decision === 'changes_requested' && !reviewerComment) {
        return res.status(400).render('error.njk', {
          title: 'Add a review comment', code: 400,
          message: 'Explain what needs to be corrected before requesting changes.'
        });
      }
      const updated = await queryOne(
        `UPDATE record_of_work_submissions
         SET approval_status = $2, reviewed_by = $3, reviewed_at = NOW(),
             reviewer_comment = $4
         WHERE id = $1 AND approval_status = 'pending'
         RETURNING id`,
        [req.params.id, decision, req.session.user.id, reviewerComment]
      );
      if (!updated) return res.status(409).render('error.njk', {
        title: 'Already reviewed', code: 409, message: 'This weekly Record of Work has already been reviewed.'
      });
      await logAudit(req.session.user.id, 'REVIEW_WEEKLY_RECORD_OF_WORK', 'record_of_work_submissions', updated.id,
        { approval_status: 'pending' }, { approval_status: decision, teacher_id: submission.teacher_id });
      await createNotification(submission.teacher_id, 'lesson-plans', decision === 'approved'
        ? 'Your weekly Record of Work has been approved.'
        : `Changes were requested for your weekly Record of Work: ${reviewerComment}`);
      return res.redirect(`/lesson-plans/records/submissions/${updated.id}`);
    } catch (err) { return next(err); }
  });

router.post('/records/:schemeId/:lessonId', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'), async (req, res, next) => {
  try {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidPattern.test(String(req.body.class_id || '')) || !uuidPattern.test(String(req.body.subject_id || ''))) {
      return res.status(400).render('error.njk', {
        title: 'Invalid assignment', code: 400, message: 'Choose a valid class and learning area.'
      });
    }
    const actorRole = req.session.user.role;
    const canManageDelivery = ['head_teacher', 'deputy', 'senior_teacher', 'director', 'developer'].includes(actorRole);
    const teacherId = ['teacher', 'senior_teacher'].includes(actorRole)
      ? req.session.user.id : String(req.body.teacher_id || '');
    const assignedTeacher = canManageDelivery && teacherId === req.session.user.id
      ? { id: teacherId }
      : canManageDelivery
        ? await queryOne(
        `SELECT profile.id FROM profiles profile
         JOIN class_subjects assignment ON assignment.teacher_id = profile.id
         WHERE profile.id = $1 AND profile.role IN ('teacher', 'senior_teacher')
           AND assignment.class_id = $2 AND assignment.subject_id = $3`,
        [teacherId, req.body.class_id, req.body.subject_id]
      )
      : (await hasTeachingAssignment(req.session.user.id, req.body.class_id, req.body.subject_id) ? { id: req.session.user.id } : null);
    if (!assignedTeacher) {
      return res.status(403).render('error.njk', {
        title: 'Access denied', code: 403, message: canManageDelivery
          ? 'Choose a teacher assigned to this class and learning area.'
          : 'This class or learning area is not assigned to you.'
      });
    }
    const lesson = await queryOne(
      `SELECT lesson.outcomes, scheme.subject AS scheme_subject, subject.name AS selected_subject
       FROM curriculum_lessons lesson
       JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
       JOIN classes class ON class.id = $3 AND class.grade = scheme.grade
       JOIN subjects subject ON subject.id = $4
       WHERE lesson.scheme_id = $1 AND lesson.lesson_id = $2`,
      [req.params.schemeId, req.params.lessonId, req.body.class_id, req.body.subject_id]
    );
    if (!lesson || !sameSubject(lesson.scheme_subject, lesson.selected_subject)) {
      return res.status(404).render('error.njk', {
        title: 'Lesson not found', code: 404,
        message: 'This lesson does not belong to the selected class and learning area.'
      });
    }
    const deliveryStatus = String(req.body.delivery_status || '');
    if (!['completed', 'partially_covered', 'not_covered', 'rescheduled'].includes(deliveryStatus)) {
      return res.status(400).render('error.njk', {
        title: 'Invalid lesson status', code: 400, message: 'Choose a valid lesson delivery status.'
      });
    }
    const dateValue = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null;
    const nairobiDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
    const taughtOn = ['completed', 'partially_covered'].includes(deliveryStatus)
      ? (dateValue(req.body.taught_on) || nairobiDate) : null;
    const rescheduledTo = deliveryStatus === 'rescheduled' ? dateValue(req.body.rescheduled_to) : null;
    if (deliveryStatus === 'rescheduled' && !rescheduledTo) {
      return res.status(400).render('error.njk', {
        title: 'Choose a new date', code: 400, message: 'Enter the rescheduled teaching date.'
      });
    }
    const result = await query(
      `UPDATE curriculum_lesson_completions
       SET delivery_status = $1, taught_on = $2::date, rescheduled_to = $3::date,
           actual_work = $4, reflection = $5, remarks = $6, recorded_by = $7,
           completed_at = CASE WHEN $1 = 'completed' THEN NOW() ELSE completed_at END,
           updated_at = NOW()
       WHERE user_id = $8 AND scheme_id = $9 AND lesson_id = $10`,
      [deliveryStatus, taughtOn, rescheduledTo,
        String(req.body.actual_work || lesson.outcomes || '').trim().slice(0, 12000),
        String(req.body.reflection || '').trim().slice(0, 6000),
        String(req.body.remarks || '').trim().slice(0, 4000),
        req.session.user.id, teacherId, req.params.schemeId, req.params.lessonId]
    );
    if (!result.rowCount) return res.status(404).render('error.njk', {
      title: 'Record not found', code: 404, message: 'Save this lesson from the Curriculum Assistant first.'
    });
    await logAudit(req.session.user.id, 'UPDATE_LESSON_DELIVERY', 'curriculum_lesson_completions', null,
      null, {
        scheme_id: req.params.schemeId, lesson_id: req.params.lessonId,
        delivery_status: deliveryStatus, taught_on: taughtOn, rescheduled_to: rescheduledTo,
        teacher_id: teacherId, edited_by_role: actorRole
      });
    const year = Number(req.body.year) || getCurrentSchoolYear();
    return res.redirect(`/lesson-plans/records?class_id=${encodeURIComponent(req.body.class_id)}&subject_id=${encodeURIComponent(req.body.subject_id)}&year=${year}&term=${encodeURIComponent(req.body.term || '')}&saved=1`);
  } catch (err) { return next(err); }
});

router.get('/records.pdf', requireAuth, requireRole(...RECORDS_OF_WORK_ROLES), async (req, res, next) => {
  try {
    const data = await recordsOfWorkData(req);
    const pdf = await createRecordsOfWorkPdf({
      className: data.targetClass && data.targetClass.name,
      subject: data.targetSubject && data.targetSubject.name,
      teacher: data.teacherName,
      year: `${data.year}${data.term ? ` · Term ${data.term}` : ''}`,
      records: data.records.map(record => ({
         ...record,
         plan_date: displayDate(record.plan_date),
         covered_on: record.covered_on ? displayDate(record.covered_on) : null,
         work: record.objectives || record.activities
      }))
    });
    const filenamePart = value => String(value || 'Unknown').trim()
      .replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Unknown';
    const filename = `MRS_RecordsOfWork_${filenamePart(data.targetClass && data.targetClass.name)}_${filenamePart(data.targetSubject && data.targetSubject.name)}_${data.year}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', pdf.length);
    res.send(pdf);
  } catch (err) { next(err); }
});

/** Render the inline view for a completed Curriculum Assistant lesson plan. */
async function renderCurriculumLessonView(req, res, next) {
  try {
    const lesson = await loadCurriculumLesson(req);
    if (!lesson) {
      return res.status(404).render('error.njk', {
        title: 'Lesson plan not found', code: 404,
        message: 'Complete this lesson in the Curriculum Assistant before viewing its plan.'
      });
    }
    res.render('lesson-plans/curriculum-view.njk', {
      title: `Lesson Plan: ${lesson.subject} - Grade ${lesson.grade}`,
      lesson,
      sections: curriculumLessonSections(lesson)
    });
  } catch (err) { next(err); }
}

// Both the canonical /view link used by the list and the bare lesson URL are
// supported so an older bookmarked/stale link never lands on the 404 handler.
router.get('/curriculum/:schemeId/:lessonId/view', requireAuth, requireRole('teacher', 'senior_teacher'), renderCurriculumLessonView);
router.get('/curriculum/:schemeId/:lessonId', requireAuth, requireRole('teacher', 'senior_teacher'), renderCurriculumLessonView);

router.get('/curriculum/:schemeId/:lessonId/download.docx', requireAuth, requireRole('teacher', 'senior_teacher'), async (req, res, next) => {
  try {
    const lesson = await loadCurriculumLesson(req);
    if (!lesson) {
      return res.status(404).render('error.njk', {
        title: 'Lesson plan not found', code: 404,
        message: 'Complete this lesson in the Curriculum Assistant before downloading its plan.'
      });
    }

    const doc = docxFromSections(curriculumLessonSections(lesson), {
      className: `Grade ${lesson.grade}`,
      grade: lesson.grade,
      subject: lesson.subject,
      teacher: req.session.user.full_name || '-',
      date: displayDate(lesson.completed_at),
      term: lesson.term,
      year: lesson.year || new Date(lesson.completed_at).getFullYear(),
      durationMinutes: null, // not recorded on an imported scheme lesson
      strand: lesson.strand,
      subStrand: lesson.sub_strand,
      sourceDisplay: `Curriculum Assistant: ${lesson.subject} Grade ${lesson.grade} · Week ${lesson.week} Lesson ${lesson.lesson_no}`
    });
    const buffer = await Packer.toBuffer(doc);
    const safeLessonId = lesson.lesson_id.replace(/[^A-Za-z0-9_-]/g, '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="lesson-plan-${safeLessonId}.docx"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) { next(err); }
});

router.get('/create', requireAuth, requireRole(...TEACHING_ROLES), async (req, res, next) => {
  try {
    const classes = await curriculumClassesFor(req);
    const selectedClassId = classes.some(c => c.id === req.query.class_id)
      ? req.query.class_id : (classes[0] ? classes[0].id : null);
    const selectedClass = classes.find(c => c.id === selectedClassId) || null;
    const subjects = selectedClass ? await curriculumSubjectsForClass(req, selectedClass) : [];
    const selectedSubjectId = subjects.some(s => s.id === req.query.subject_id)
      ? req.query.subject_id : (subjects[0] ? subjects[0].id : null);
    const selectedSubject = subjects.find(s => s.id === selectedSubjectId) || null;
    const curriculumLessons = selectedClass && selectedSubject
      ? await curriculumLessonsFor(selectedClass.grade, selectedSubject.name) : [];
    res.render('lesson-plans/create.njk', {
      title: 'Draft Lesson Plan', classes, subjects, selectedClassId, selectedSubjectId,
      curriculumLessons,
      today: new Date().toISOString().split('T')[0],
      flash_error: req.query.error
    });
  } catch (err) { next(err); }
});

router.post('/create/validate-step', requireAuth, requireRole(...TEACHING_ROLES), async (req, res, next) => {
  try {
    const step = String(req.body._wizard_step || '');
    const classes = await curriculumClassesFor(req);
    const targetClass = classes.find(item => item.id === req.body.class_id);
    if (!targetClass) return res.status(400).json({ ok: false, message: 'Choose a class you are allowed to teach.' });
    if (step === '1') {
      const subjects = await curriculumSubjectsForClass(req, targetClass);
      return wizardStepResponse(req, res, 'lesson-plan', 1, 4, { options: { subject_id: [{ value: '', label: 'Choose subject' }, ...subjects.map(subject => ({ value: subject.id, label: subject.name }))] } });
    }
    const subjects = await curriculumSubjectsForClass(req, targetClass);
    const targetSubject = subjects.find(item => item.id === req.body.subject_id);
    if (!targetSubject) return res.status(400).json({ ok: false, message: 'Choose a subject assigned to the selected class.' });
    if (step === '2') {
      const lessons = await curriculumLessonsFor(targetClass.grade, targetSubject.name);
      return wizardStepResponse(req, res, 'lesson-plan', 2, 4, { options: { curriculum_lesson_key: [{ value: '', label: 'Choose an approved lesson' }, ...lessons.map(lesson => ({ value: lesson.lesson_key, label: `${lesson.strand} · ${lesson.sub_strand} · ${lesson.lesson_id}` }))] } });
    }
    if (step === '3') {
      const date = String(req.body.plan_date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) return res.status(400).json({ ok: false, message: 'Choose a valid lesson date.' });
      const lessons = await curriculumLessonsFor(targetClass.grade, targetSubject.name);
      if (!lessons.some(lesson => lesson.lesson_key === req.body.curriculum_lesson_key)) return res.status(400).json({ ok: false, message: 'Choose a lesson from the approved curriculum for this class and subject.' });
      return wizardStepResponse(req, res, 'lesson-plan', 3, 4);
    }
    return res.status(400).json({ ok: false, message: 'This lesson plan step is invalid.' });
  } catch (error) { return next(error); }
});

router.post('/create', requireAuth, requireRole(...TEACHING_ROLES), async (req, res, next) => {
  try {
    const blocked = guardWizardSubmission(req, res, 'lesson-plan', 4, '/lesson-plans/create?error=' + encodeURIComponent('Complete each lesson plan step before submitting.'), 'redirect');
    if (blocked) return blocked;
    const { class_id, subject_id, sub_strand_id, curriculum_lesson_key, plan_date } = req.body;
    const dateVal = plan_date || new Date().toISOString().split('T')[0];
    const classes = await curriculumClassesFor(req);
    const targetClass = classes.find(c => c.id === class_id) || null;
    const subjects = targetClass ? await curriculumSubjectsForClass(req, targetClass) : [];
    const targetSubject = subjects.find(s => s.id === subject_id) || null;

    if (!targetClass || !targetSubject) {
      return res.redirect('/lesson-plans/create?error=' + encodeURIComponent('Choose a class and learning area available for your account.'));
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)
        && targetClass.class_teacher_id !== req.session.user.id
        && !await hasTeachingAssignment(req.session.user.id, class_id, subject_id)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can create plans only for assigned classes and subjects.', code: 403 });
    }
    let curriculumLesson = null;
    let selectedSubStrandId = '';
    if (curriculum_lesson_key) {
      const key = parseCurriculumLessonKey(curriculum_lesson_key);
      const lessons = await curriculumLessonsFor(targetClass.grade, targetSubject.name);
      curriculumLesson = key && lessons.find(lesson =>
        lesson.scheme_id === key.schemeId && lesson.lesson_id === key.lessonId
      );
      if (!curriculumLesson) {
        return res.redirect('/lesson-plans/create?error=' + encodeURIComponent('Choose an active strand from the Curriculum Assistant.'));
      }
    } else if (sub_strand_id) {
      const subStrands = await approvedSubStrands(targetClass.grade, targetSubject.name);
      selectedSubStrandId = subStrands.some(item => item.id === sub_strand_id) ? sub_strand_id : '';
      if (!selectedSubStrandId) {
        return res.redirect('/lesson-plans/create?error=' + encodeURIComponent('Choose an approved sub-strand for this class and learning area.'));
      }
    } else {
      return res.redirect('/lesson-plans/create?error=' + encodeURIComponent('Choose a strand before drafting a lesson plan.'));
    }

    const limitError = await dailyLimitMessage(req.session.user.id);
    if (limitError) {
      return res.redirect('/lesson-plans/create?error=' + encodeURIComponent(limitError));
    }

    let id;
    try {
      id = await insertDraft(req, {
        targetClass, targetSubject, subStrandId: selectedSubStrandId,
        planDate: dateVal, durationMinutes: 40, focus: '', recommendationReason: null,
        curriculumLesson
      });
    } catch (err) {
      return res.redirect('/lesson-plans/create?error=' + encodeURIComponent(err.message));
    }
    res.redirect(`/lesson-plans/${id}?success=` + encodeURIComponent('Lesson plan draft generated.'));
  } catch (err) { next(err); }
});

// ===========================================================================
// CONVERSATIONAL WIZARD  /lesson-plans/assistant
// ===========================================================================

function wizardState(req) {
  const s = { ...(req.query || {}), ...(req.body || {}) };
  return {
    step: parseInt(s.step, 10) || 1,
    class_id: String(s.class_id || ''),
    subject_id: String(s.subject_id || ''),
    sub_strand_id: String(s.sub_strand_id || ''),
    curriculum_lesson_key: String(s.curriculum_lesson_key || ''),
    curriculum_lesson_id: String(s.curriculum_lesson_id || ''),
    curriculum_scheme_id: String(s.curriculum_scheme_id || ''),
    design_source_id: String(s.design_source_id || ''),
    plan_date: String(s.plan_date || new Date().toISOString().split('T')[0]),
    duration: String(s.duration || '40'),
    focus: String(s.focus || '')
  };
}

function wizardUrl(state, step, error) {
  const p = new URLSearchParams({
    step: String(step), class_id: state.class_id, subject_id: state.subject_id,
    sub_strand_id: state.sub_strand_id, curriculum_lesson_key: state.curriculum_lesson_key,
    curriculum_lesson_id: state.curriculum_lesson_id,
    curriculum_scheme_id: state.curriculum_scheme_id, design_source_id: state.design_source_id,
    plan_date: state.plan_date,
    duration: state.duration, focus: state.focus
  });
  if (error) p.set('error', error);
  return `/lesson-plans/assistant?${p.toString()}`;
}

async function renderWizard(req, res, state, error) {
  const model = {
    title: 'Lesson Plan Assistant', step: state.step, state, error: error || req.query.error || null,
    action: '/lesson-plans/assistant', classes: [], subjects: [], subStrands: [],
    curriculumLessons: [], selectedCurriculumLesson: null,
    recommendation: null, selectedClass: null, selectedSubject: null, selectedSubStrand: null
  };

  if (state.step >= 2) {
    model.classes = await curriculumClassesFor(req);
    model.selectedClass = model.classes.find(c => c.id === state.class_id) || null;
    model.subjects = model.selectedClass ? await curriculumSubjectsForClass(req, model.selectedClass) : [];
    model.selectedSubject = model.subjects.find(s => s.id === state.subject_id) || null;
  }
  if (state.step >= 3 && model.selectedClass && model.selectedSubject) {
    model.subStrands = await approvedSubStrands(
      model.selectedClass.grade, model.selectedSubject.name
    );
    model.curriculumLessons = await curriculumLessonsFor(
      model.selectedClass.grade, model.selectedSubject.name
    );
    model.selectedSubStrand = model.subStrands.find(s => s.id === state.sub_strand_id) || null;
    const parsedLessonKey = parseCurriculumLessonKey(state.curriculum_lesson_key);
    const selectedLesson = parsedLessonKey && model.curriculumLessons.find(lesson =>
      lesson.scheme_id === parsedLessonKey.schemeId && lesson.lesson_id === parsedLessonKey.lessonId
    );
    model.selectedCurriculumLesson = selectedLesson ? {
      ...selectedLesson,
      outcomes: textLines(selectedLesson.outcomes),
      inquiry: textLines(selectedLesson.key_questions),
      experiences: textLines(selectedLesson.learning_experiences),
      resources: textLines(selectedLesson.resources),
      assessment: textLines(selectedLesson.assessment),
      pages: lessonPageReferences(selectedLesson)
    } : null;
    if (!model.selectedSubStrand && selectedLesson) {
      model.selectedSubStrand = model.subStrands.find(item =>
        sameName(item.item_text, selectedLesson.sub_strand)
        && sameName(item.strand_title, selectedLesson.strand)
      ) || { item_text: selectedLesson.sub_strand, strand_title: selectedLesson.strand };
    }
    // DEC-049: only a verified design (status approved, verifier recorded) may
    // be used as the source for a lesson plan.
    model.designs = await queryAll(
      `SELECT id, subject, grade, term, year, verified_at
       FROM curriculum_sources
       WHERE status = 'approved' AND verified_at IS NOT NULL
         AND grade = $1 AND LOWER(subject) = LOWER($2)
       ORDER BY verified_at DESC`,
      [model.selectedClass.grade, model.selectedSubject.name]
    );
  }
  if (state.step === 1) model.classes = await curriculumClassesFor(req);

  res.render('lesson-plans/assistant.njk', model);
}

router.get('/assistant', requireAuth, requireRole(...TEACHING_ROLES), async (req, res, next) => {
  try { await renderWizard(req, res, wizardState(req)); } catch (err) { next(err); }
});

router.post('/assistant', requireAuth, requireRole(...TEACHING_ROLES), async (req, res, next) => {
  try {
    const state = wizardState(req);
    const step = state.step;

    if (step === 1) {
      const classes = await curriculumClassesFor(req);
      if (!state.class_id || !classes.some(c => c.id === state.class_id)) {
        return renderWizard(req, res, state, 'Choose one of your assigned classes.');
      }
      return res.redirect(wizardUrl(state, 2));
    }
    if (step === 2) {
      const cls = (await curriculumClassesFor(req)).find(c => c.id === state.class_id);
      const subjects = cls ? await curriculumSubjectsForClass(req, cls) : [];
      if (!state.subject_id || !subjects.some(s => s.id === state.subject_id)) {
        return renderWizard(req, res, state, 'Choose a subject you teach in that class.');
      }
      return res.redirect(wizardUrl(state, 3));
    }
    if (step === 3) {
      const cls = (await curriculumClassesFor(req)).find(c => c.id === state.class_id);
      const sub = cls
        ? (await curriculumSubjectsForClass(req, cls)).find(s => s.id === state.subject_id)
        : null;
      if (!cls || !sub) return renderWizard(req, res, state, 'Choose a class and learning area available to you.');
      const subStrands = await approvedSubStrands(cls.grade, sub.name);
      const lessons = await curriculumLessonsFor(cls.grade, sub.name);
      let selectedLesson = null;
      if (state.curriculum_lesson_key) {
        const key = parseCurriculumLessonKey(state.curriculum_lesson_key);
        selectedLesson = key && lessons.find(lesson =>
          lesson.scheme_id === key.schemeId && lesson.lesson_id === key.lessonId
        );
        if (!selectedLesson) {
          return renderWizard(req, res, state, 'Choose an active strand from the Curriculum Assistant for this class and learning area.');
        }
        state.curriculum_lesson_id = selectedLesson.lesson_id;
        state.curriculum_scheme_id = selectedLesson.scheme_id;
        const matchingSubStrand = subStrands.find(item =>
          sameName(item.item_text, selectedLesson.sub_strand)
          && sameName(item.strand_title, selectedLesson.strand)
        );
        state.sub_strand_id = matchingSubStrand ? matchingSubStrand.id : '';
      } else {
        const selectedSubStrand = subStrands.find(item => item.id === state.sub_strand_id);
        if (!selectedSubStrand) {
          return renderWizard(req, res, state, 'Choose an approved sub-strand for this class and learning area.');
        }
        selectedLesson = curriculumLessonForSubStrand(selectedSubStrand, lessons);
        state.curriculum_lesson_key = selectedLesson ? selectedLesson.lesson_key : '';
        state.curriculum_lesson_id = selectedLesson ? selectedLesson.lesson_id : '';
        state.curriculum_scheme_id = selectedLesson ? selectedLesson.scheme_id : '';
      }
      if (state.design_source_id) {
        const design = await queryOne(
          `SELECT id FROM curriculum_sources
           WHERE id=$1 AND status='approved' AND verified_at IS NOT NULL`, [state.design_source_id]
        );
        if (!design) return renderWizard(req, res, state, 'Only a verified design may be used for a lesson plan.');
      }
      return res.redirect(wizardUrl(state, 4));
    }
    if (step === 4) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(state.plan_date)) {
        return renderWizard(req, res, state, 'Enter a valid lesson date.');
      }
      const duration = parseInt(state.duration, 10);
      if (!Number.isFinite(duration) || duration < 15 || duration > 240) {
        return renderWizard(req, res, state, 'Enter a duration between 15 and 240 minutes.');
      }
      return res.redirect(wizardUrl(state, 5));
    }
    if (step === 5) {
      if (state.focus.length > 300) {
        return renderWizard(req, res, state, 'The focus must be 300 characters or fewer.');
      }
      return res.redirect(wizardUrl(state, 6));
    }

    // Confirmation step: create the draft.
    const cls = (await curriculumClassesFor(req)).find(c => c.id === state.class_id);
    const sub = cls
      ? (await curriculumSubjectsForClass(req, cls)).find(s => s.id === state.subject_id)
      : null;
    if (!cls || !sub) {
      return renderWizard(req, res, state, 'Your selection is no longer valid. Please start again.');
    }
    const limitError = await dailyLimitMessage(req.session.user.id);
    if (limitError) return renderWizard(req, res, state, limitError);

    const verifiedDesign = state.design_source_id ? await queryOne(
      `SELECT id, subject, grade, term, year FROM curriculum_sources
       WHERE id=$1 AND status='approved' AND verified_at IS NOT NULL`, [state.design_source_id]
    ) : null;

    // Prefer the exact Curriculum Assistant lesson chosen at step 3; otherwise
    // match by approved sub-strand title. Invalid ids are ignored, never trusted.
    const availableLessons = await curriculumLessonsFor(cls.grade, sub.name);
    const subStrands = await approvedSubStrands(cls.grade, sub.name);
    const selectedSubStrand = subStrands
      .find(s => s.id === state.sub_strand_id);
    const selectedKey = parseCurriculumLessonKey(state.curriculum_lesson_key);
    let curriculumLesson = selectedKey
      ? availableLessons.find(l => l.scheme_id === selectedKey.schemeId && l.lesson_id === selectedKey.lessonId)
      : state.curriculum_lesson_id
      ? availableLessons.find(l => l.lesson_id === state.curriculum_lesson_id
          && (!state.curriculum_scheme_id || l.scheme_id === state.curriculum_scheme_id))
      : null;
    if (!curriculumLesson && selectedSubStrand) {
      curriculumLesson = curriculumLessonForSubStrand(selectedSubStrand, availableLessons);
    }
    if (!curriculumLesson && !selectedSubStrand) {
      return renderWizard(req, res, state, 'Choose a valid active Curriculum Assistant strand or approved sub-strand.');
    }
    let id;
    try {
      id = await insertDraft(req, {
        targetClass: cls, targetSubject: sub, subStrandId: selectedSubStrand ? selectedSubStrand.id : '',
        planDate: state.plan_date, durationMinutes: parseInt(state.duration, 10),
        focus: state.focus, verifiedDesign, curriculumLesson, recommendationReason: null
      });
    } catch (err) {
      return renderWizard(req, res, state, err.message);
    }
    res.redirect(`/lesson-plans/${id}?success=` + encodeURIComponent('Lesson plan draft created by the assistant.'));
  } catch (err) { next(err); }
});

// ===========================================================================
// VIEW / SAVE / SUBMIT / REVIEW / NEW VERSION / PRINT / DOWNLOAD
// ===========================================================================

router.get('/:id', requireAuth, async (req, res, next) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return next();
  try {
    const plan = await loadPlan(req.params.id);
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (!canOpenPlan(req, plan)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can view only your own lesson plans.', code: 403 });
    }
    const content = await contentForPlan(plan);
    res.render('lesson-plans/view.njk', {
      title: `Lesson Plan: ${plan.subject_name} - ${plan.class_name}`,
      plan: planFieldsForView(plan, content), content,
      outcomesText: (content.outcomes || []).join('\n'),
      sections: contentSections(content),
      isOwner: req.session.user.id === plan.teacher_id || ['head_teacher', 'director', 'developer'].includes(req.session.user.role),
      canReview: REVIEW_ROLES.includes(req.session.user.role),
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) { next(err); }
});

router.post('/:id/save', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'), async (req, res, next) => {
  const startedAt = performance.now();
  try {
    const plan = await loadPlan(req.params.id);
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && (plan.teacher_id !== req.session.user.id || !await hasTeachingAssignment(req.session.user.id, plan.class_id, plan.subject_id))) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can save only your plans for assigned classes and subjects.', code: 403 });
    }
    if (['approved', 'rejected'].includes(plan.status)) {
      return res.status(403).render('error.njk', {
        title: 'Document locked', code: 403,
        message: 'This lesson plan is approved and can no longer be edited. Create a new version instead.'
      });
    }

    const objectives = String(req.body.objectives || plan.objectives || '');
    const activities = String(req.body.activities || plan.activities || '');
    const resources = String(req.body.resources || plan.resources || '');
    const assessment = String(req.body.assessment || plan.assessment || '');
    const { plan_date, teacher_notes } = req.body;
    const content = await contentForPlan(plan);

    if (objectives.trim()) {
      const allowed = new Set([
        ...GENERIC_OBJECTIVES,
        ...(content.curriculumLessonOutcomes || [])
      ]);
      if (plan.sub_strand_id) {
        const targetClass = await queryOne(`SELECT grade FROM classes WHERE id = $1`, [plan.class_id]);
        const targetSubject = await queryOne(`SELECT name FROM subjects WHERE id = $1`, [plan.subject_id]);
        if (targetClass && targetSubject) {
          const tree = await getApprovedTree(plan.sub_strand_id, targetClass.grade, targetSubject.name, plan.class_id, plan.subject_id);
          tree.outcomes.forEach(outcome => allowed.add(outcome.item_text));
        }
      }
      for (const raw of String(objectives).split(/\r?\n/)) {
        const line = raw.replace(/^\s*\d+[.)]\s*/, '').replace(/^By the end of the lesson,.*$/i, '').trim();
        if (!line || allowed.has(line)) continue;
        const source = content.curriculumLesson ? 'the selected Curriculum Assistant lesson' : 'the approved KICD tree';
        return res.status(400).render('error.njk', {
          title: 'Outcome not approved', code: 400,
          message: `The objective "${line}" is not in ${source}. Use a source outcome or a generic planning objective.`
        });
      }
    }

    content.teacherNotes = teacher_notes || '';
    content.objectives = textLines(objectives);
    content.activities.full = activities;
    content.resources = textLines(resources);
    content.assessment.full = assessment;

    const newVersion = (plan.version || 1) + (['saved', 'submitted'].includes(plan.status) ? 1 : 0);
    await query(
      `UPDATE lesson_plans
       SET objectives = $1, activities = $2, resources = $3, assessment = $4,
           plan_date = COALESCE($5, plan_date), status = 'saved', version = $6,
           content = $7, updated_at = NOW()
       WHERE id = $8`,
      [objectives, activities, resources, assessment, plan_date || null, newVersion, JSON.stringify(content), plan.id]
    );

    await logAudit(req.session.user.id, 'save', 'lesson_plans', plan.id, plan, { status: 'saved', version: newVersion });
    metric('lesson_plans.saved', 1, { outcome: 'success', role: req.session.user.role });
    res.redirect(`/lesson-plans/${plan.id}?success=` + encodeURIComponent(`Lesson plan saved (v${newVersion}) and is now ready to print.`));
  } catch (err) {
    metric('lesson_plans.saved', 1, { outcome: 'error', role: req.session.user.role });
    next(err);
  } finally {
    metric('lesson_plans.save.duration_ms', performance.now() - startedAt, { role: req.session.user.role });
  }
});

router.post('/:id/submit', requireAuth, requireRole(...TEACHING_ROLES, 'deputy', 'director'), async (req, res, next) => {
  try {
    const plan = await queryOne(`SELECT * FROM lesson_plans WHERE id = $1`, [req.params.id]);
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && plan.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can submit only your own lesson plans.', code: 403 });
    }
    await query(`UPDATE lesson_plans SET status = 'submitted', approval_comment = NULL, updated_at = NOW() WHERE id = $1`, [plan.id]);
    await notifyRoles(['deputy', 'senior_teacher', 'head_teacher'], 'lesson-plans',
      `Lesson plan submitted for approval by ${req.session.user.full_name}.`, req.session.user.id);
    await logAudit(req.session.user.id, 'submit', 'lesson_plans', plan.id, plan, { status: 'submitted' });
    res.redirect(`/lesson-plans/${plan.id}?success=` + encodeURIComponent('Lesson plan submitted for Deputy, Senior Teacher or Head Teacher approval.'));
  } catch (err) { next(err); }
});

router.post('/:id/approve', requireAuth, requireRole(...REVIEW_ROLES), async (req, res, next) => {
  try {
    const plan = await queryOne(
      `SELECT lp.*, p.full_name AS teacher_name FROM lesson_plans lp
       JOIN profiles p ON lp.teacher_id = p.id WHERE lp.id = $1`, [req.params.id]
    );
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (plan.teacher_id === req.session.user.id) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'Self-approval is forbidden. Another administrator must approve your lesson plan.'
      });
    }
    await query(
      `UPDATE lesson_plans SET status = 'approved', approved_by = $1, approved_at = NOW(),
              approval_comment = NULL, updated_at = NOW() WHERE id = $2`,
      [req.session.user.id, plan.id]
    );
    await logAudit(req.session.user.id, 'approve', 'lesson_plans', plan.id, plan, { status: 'approved' });
    await createNotification(plan.teacher_id, 'lesson-plans', `Lesson plan approved for ${plan.teacher_name}`);
    res.redirect(`/lesson-plans/${plan.id}?success=` + encodeURIComponent(`Lesson plan approved for ${plan.teacher_name}`));
  } catch (err) { next(err); }
});

router.post('/:id/return', requireAuth, requireRole(...REVIEW_ROLES), async (req, res, next) => {
  try {
    const comment = req.body.comment ? String(req.body.comment).trim() : '';
    if (!comment) {
      return res.redirect(`/lesson-plans/${req.params.id}?error=` + encodeURIComponent('A comment is required when returning a lesson plan.'));
    }
    const plan = await queryOne(
      `SELECT lp.*, p.full_name AS teacher_name FROM lesson_plans lp
       JOIN profiles p ON lp.teacher_id = p.id WHERE lp.id = $1`, [req.params.id]
    );
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (plan.teacher_id === req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'Self-return is forbidden.', code: 403 });
    }
    await query(`UPDATE lesson_plans SET status = 'returned', approval_comment = $1, approved_by = NULL, approved_at = NULL, updated_at = NOW() WHERE id = $2`, [comment, plan.id]);
    await logAudit(req.session.user.id, 'return', 'lesson_plans', plan.id, plan, { status: 'returned', comment });
    await createNotification(plan.teacher_id, 'lesson-plans', `Lesson plan returned: ${comment}`);
    res.redirect(`/lesson-plans/${plan.id}?success=` + encodeURIComponent('Lesson plan returned with comments.'));
  } catch (err) { next(err); }
});

/** Create an explicit new draft version of an approved plan. */
router.post('/:id/new-version', requireAuth, requireRole(...TEACHING_ROLES), async (req, res, next) => {
  try {
    const plan = await queryOne(`SELECT * FROM lesson_plans WHERE id = $1`, [req.params.id]);
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && plan.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can version only your own lesson plans.', code: 403 });
    }
    if (plan.status !== 'approved') {
      return res.status(400).render('error.njk', { title: 'Not approved', code: 400, message: 'A new version can be created only from an approved lesson plan.' });
    }
    const limitError = await dailyLimitMessage(req.session.user.id);
    if (limitError) return res.status(400).render('error.njk', { title: 'Daily limit reached', code: 400, message: limitError });

    const result = await queryOne(
      `INSERT INTO lesson_plans
        (teacher_id, class_id, subject_id, sub_strand_id, plan_date, status, version,
         objectives, activities, resources, assessment, content, source_label,
         recommendation_reason, page_references)
       VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING id`,
      [plan.teacher_id, plan.class_id, plan.subject_id, plan.sub_strand_id, plan.plan_date,
       (plan.version || 1) + 1, plan.objectives, plan.activities, plan.resources, plan.assessment,
       plan.content, plan.source_label, plan.recommendation_reason, plan.page_references]
    );
    await logAudit(req.session.user.id, 'new_version', 'lesson_plans', result.id, plan, { version: (plan.version || 1) + 1 });
    res.redirect(`/lesson-plans/${result.id}?success=` + encodeURIComponent('New draft version created. The approved plan remains read-only.'));
  } catch (err) { next(err); }
});

router.get('/:id/print', requireAuth, async (req, res, next) => {
  try {
    const plan = await loadPlan(req.params.id);
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (!canOpenPlan(req, plan)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can print only your own lesson plans.', code: 403 });
    }
    if (req.session.user.role !== 'developer' && !['saved', 'approved'].includes(plan.status)) {
      return res.status(403).render('error.njk', { title: 'Not Ready to Print', message: 'Save or approve the lesson plan before printing it.', code: 403 });
    }
    const content = await contentForPlan(plan);
    const planDate = plan.plan_date || (content.header && content.header.date) || null;
    res.render('lesson-plans/print.njk', {
      title: `Print Lesson Plan: ${plan.subject_name} (${plan.class_name})`,
      plan, content, sections: contentSections(content),
      term: (content.header && content.header.term) || termForDate(planDate),
      year: planDate ? new Date(planDate).getUTCFullYear() : getCurrentSchoolYear(),
      schoolName: SCHOOL_NAME, schoolAddress: SCHOOL_ADDRESS,
      schoolMotto: SCHOOL_MOTTO, schoolPhone: SCHOOL_PHONE, schoolCrest: SCHOOL_CREST
    });
  } catch (err) { next(err); }
});

router.get('/:id/download.docx', requireAuth, async (req, res, next) => {
  try {
    const plan = await loadPlan(req.params.id);
    if (!plan) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Lesson plan not found.' });
    if (!canOpenPlan(req, plan)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can download only your own lesson plans.', code: 403 });
    }
    if (req.session.user.role !== 'developer' && !['saved', 'approved'].includes(plan.status)) {
      return res.status(403).render('error.njk', { title: 'Not Ready to Download', message: 'Save or approve the lesson plan before downloading it.', code: 403 });
    }
    const content = await contentForPlan(plan);
    const header = content.header || {};
    const cl = content.curriculumLesson || {};
    const planDate = plan.plan_date || header.date || null;
    const effectivePlanDate = planDate || new Date().toISOString().split('T')[0];
    const doc = docxFromSections(contentSections(content), {
      className: header.className || plan.class_name,
      grade: header.grade ?? plan.class_grade,
      subject: header.subject || plan.subject_name,
      teacher: header.teacher || plan.teacher_name,
      date: displayDate(planDate),
      term: header.term || termForDate(effectivePlanDate),
      year: new Date(effectivePlanDate).getUTCFullYear(),
      durationMinutes: header.durationMinutes || 40,
      strand: cl.strand || header.strand || plan.strand_title,
      subStrand: cl.sub_strand || header.subStrand || plan.sub_strand_title,
      sourceDisplay: content.sourceDisplay
    });
    const buffer = await Packer.toBuffer(doc);
    const safeDate = String(plan.plan_date || '').replace(/[^0-9-]/g, '');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="lesson-plan-${safeDate || plan.id}.docx"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) { next(err); }
});

router.get('/from-scheme', requireAuth, requireRole(...TEACHING_ROLES), (req, res) => {
  res.redirect('/curriculum/assistant');
});

router.get('/from-scheme/:schemeId', requireAuth, requireRole(...TEACHING_ROLES), (req, res) => {
  res.redirect('/curriculum/assistant');
});

router.post('/from-scheme/:weekId/new', requireAuth, requireRole(...TEACHING_ROLES), (req, res) => {
  res.redirect('/curriculum/assistant');
});

module.exports = router;
