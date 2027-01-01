const express = require('express');
const router = express.Router();
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const fileStorage = require('../lib/file-storage');
const { query, queryOne, queryAll, transaction, transactionHandler, runWithSecurityContext } = require('../db/connection');
const { requireAuth, requireRole, requireExactRole, logAudit, paginate, hasTeachingAssignment, canAccessClass } = require('../middleware/auth');
const { metric } = require('@vercel/functions');
const { createNotification, notifyRoles } = require('../lib/notifications');
const {
  extractPagesFromPdf,
  flattenTree
} = require('../lib/kicd-extractor');
const { extractLayoutTree } = require('../lib/layout-extractor');
const { HEADERS, parseCurriculumCsv, serializeCurriculumCsv } = require('../lib/curriculum-csv');
const {
  importCurriculumScheme,
  archivePendingCurriculumSchemes,
  approveImportedCurriculumScheme
} = require('../lib/curriculum-import');
const { resolveWeekProgress, isWeekUnlocked } = require('../lib/curriculum-progress');
const { buildCoverageStats, groupCoverageByGrade } = require('../lib/curriculum-dashboard');
const { ALL_LEARNING_AREAS, curriculumGradesForSection } = require('../lib/school-sections');
const { getCurrentSchoolYear } = require('../lib/school-year');
const { sameSubject } = require('../lib/subject-aliases');
const { gradeLabel } = require('../lib/grade-label');

/** DEC-061: expected counts for the hand-checked golden designs. */
const EXPECTED_TREES = {
  '9|agriculture and nutrition': {
    strands: 4, sub_strands: 10, lessons: 120, outcomes: 33, printed_page_offset: 9
  },
  '4|agriculture and nutrition': {
    strands: 4, sub_strands: 12, outcomes: 36, printed_page_offset: 9
  }
};
function expectedFor(source) {
  return EXPECTED_TREES[`${source.grade}|${String(source.subject).toLowerCase().trim()}`] || {};
}

/**
 * DEC-061/step 3: approvals performed by a named test account are labelled
 * 'test' so they can never be confused with a human owner's approval.
 */
function approvalOriginFor(user) {
  return /^test[_-]/i.test(String(user && user.username || '')) ? 'test' : 'human';
}

/** A page-region highlight for one candidate, taken from the extracted lines. */
function highlightFor(pages, item) {
  const page = (pages || []).find(p => p.num === item.page_no);
  if (!page) return null;
  const text = String(item.source_text || item.proposed_text || '');
  const line = (page.lines || []).find(l =>
    text.includes(l.text) || String(item.proposed_text || '').includes(l.text));
  if (!line) return null;
  return {
    page_no: page.num, x: line.x, y: line.y,
    start: line.start, end: line.end, text: line.text,
    fontName: line.fontName || '', fontSize: line.fontSize || 0
  };
}

const NO_TEXT_MESSAGE = 'This PDF has no readable text. Use a text-based copy.';
const UPLOAD_ROLES = ['developer', 'head_teacher', 'deputy', 'senior_teacher'];
const CSV_UPLOAD_ROLES = ['developer', 'deputy', 'senior_teacher', 'director'];
const REVISED_CSV_UPLOAD_ROLES = ['developer'];
const CSV_UPLOAD_VISIBLE_ROLES = REVISED_CSV_UPLOAD_ROLES;
const LESSON_EDIT_ROLES = ['developer', 'head_teacher', 'deputy', 'senior_teacher', 'teacher'];
const REVIEW_ROLES = ['developer', 'head_teacher', 'deputy', 'senior_teacher'];
const VERIFY_ROLES = ['developer', 'head_teacher', 'deputy', 'senior_teacher', 'director'];
const APPROVE_ROLES = ['developer', 'head_teacher'];
const PROGRESS_ROLES = ['developer', 'head_teacher', 'deputy', 'director', 'teacher', 'senior_teacher'];
const TEACHING_ROLES = ['teacher', 'senior_teacher'];
const DELIVERY_ROLES = [...TEACHING_ROLES, 'head_teacher', 'deputy', 'senior_teacher', 'director', 'developer'];
const CURRICULUM_DOWNLOAD_ROLES = [...new Set([...CSV_UPLOAD_ROLES, ...TEACHING_ROLES])];

function canApproveCurriculumSource(source, user) {
  if (!source || !user || !VERIFY_ROLES.includes(user.role) || source.status !== 'pending') return false;
  if (user.role === 'director') {
    return source.source_type === 'school_scheme' && source.uploaded_by !== user.id;
  }
  const uploaderRole = source.uploaded_by_role || '';
  if (uploaderRole === 'senior_teacher') return user.role === 'deputy';
  if (uploaderRole === 'deputy') return user.role === 'head_teacher';
  if (uploaderRole === 'head_teacher') {
    return ['deputy', 'senior_teacher'].includes(user.role) || (source.source_type === 'school_design' && user.role === 'head_teacher');
  }
  return ['developer', 'head_teacher', 'deputy', 'senior_teacher'].includes(user.role)
    && (source.uploaded_by !== user.id || (source.source_type === 'school_design' && user.role === 'head_teacher'));
}

function curriculumGradesForUser(user) {
  if (!user || !TEACHING_ROLES.includes(user.role)) {
    return Array.from({ length: 10 }, (_, grade) => grade);
  }
  return curriculumGradesForSection(user.section);
}

function canAccessCurriculumGrade(user, grade) {
  return curriculumGradesForUser(user).includes(Number(grade));
}

function denyCurriculumGrade(res, asJson = false) {
  const message = 'This curriculum grade is outside your school section.';
  if (asJson) return res.status(403).json({ error: message });
  return res.status(403).render('error.njk', { title: 'Access Denied', code: 403, message });
}

function todayInNairobi() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

function storedUploadName(originalName) {
  const safeName = path.basename(String(originalName || 'file')).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'file';
  return `${Date.now()}-${crypto.randomBytes(8).toString('hex')}-${safeName}`;
}

const CURRICULUM_PDF_MAX_BYTES = 30 * 1024 * 1024;

function normalizeCurriculumPdfMetadata(body = {}) {
  const grade = Number(body.grade);
  const year = Number(body.year);
  const subject = String(body.subject || '').trim();
  const fileName = path.basename(String(body.fileName || ''));
  const fileSize = Number(body.fileSize);
  const fileHash = String(body.fileHash || '').toLowerCase();
  if (String(body.grade ?? '').trim() === '' || !Number.isInteger(grade) || grade < 0 || grade > 9
      || !subject || subject.length > 120
      || !Number.isInteger(year) || year < 2000 || year > 2100
      || !fileName || !/\.pdf$/i.test(fileName)
      || !Number.isSafeInteger(fileSize) || fileSize < 5 || fileSize > CURRICULUM_PDF_MAX_BYTES
      || !/^[a-f0-9]{64}$/.test(fileHash)) return null;
  return { grade, subject, year, fileName, fileSize, fileHash };
}

function curriculumPdfUploadProof(userId, filePath, metadata) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('Session signing is not configured.');
  const payload = JSON.stringify([userId, filePath, metadata.grade, metadata.subject,
    metadata.year, metadata.fileName, metadata.fileSize, metadata.fileHash]);
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function matchesUploadProof(actual, expected) {
  if (!/^[a-f0-9]{64}$/i.test(String(actual || ''))) return false;
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

/**
 * DEC-044: extra KICD fields are stored as a JSON array of exact source
 * lines. Legacy semicolon-joined text is converted once on write; it is never
 * displayed as semicolon-joined text.
 */
function serializeLines(value) {
  if (value == null || value === '') return null;
  if (Array.isArray(value)) return value.length ? JSON.stringify(value) : null;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.length ? JSON.stringify(parsed) : null;
    } catch (_) { /* legacy semicolon-joined text */ }
    const legacy = value.split(';').map(part => part.trim()).filter(Boolean);
    return legacy.length ? JSON.stringify(legacy) : null;
  }
  return null;
}

function serializePageMap(value) {
  return value && typeof value === 'object' ? JSON.stringify(value) : null;
}

/**
 * Link a candidate to its parent item so the strand → sub-strand → outcome
 * hierarchy is preserved. Uses the most recently accepted item of the
 * appropriate parent type in the same source.
 */
async function resolveParentId(client, candidate) {
  if (candidate.proposed_type === 'strand') return null;

  const parentType = candidate.proposed_type === 'sub_strand' ? 'strand' : 'sub_strand';
  const parent = await client.query(
    `SELECT id FROM curriculum_items
     WHERE grade = $1 AND subject = $2 AND item_type = $3 AND superseded_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [candidate.grade, candidate.subject, parentType]
  );
  return parent.rows.length ? parent.rows[0].id : null;
}

/** Append a step to the durable processing log (never throws into the flow). */
async function logProcessing(sourceId, step, detail, level = 'info', pageNo = null) {
  try {
    await query(
      `INSERT INTO kicd_processing_log (source_id, page_no, step, detail, level)
       VALUES ($1, $2, $3, $4, $5)`,
      [sourceId, pageNo, step, typeof detail === 'string' ? detail : JSON.stringify(detail), level]
    );
  } catch (err) {
    console.error('KICD processing log failed:', err.message);
  }
}

function fullPdfPath(source) {
  return fileStorage.keyFromUploadPath(source?.pdf_path);
}

/**
 * A curriculum design is visible to academic leaders and to its uploader while
 * pending; classroom staff see it once it has been released to teachers.
 */
function canViewSource(req, source) {
  if (!source) return false;
  const role = req.session.user.role;
  if (role === 'teacher' || role === 'senior_teacher') {
    if (!canAccessCurriculumGrade(req.session.user, source.grade)) return false;
    return source.status === 'approved' || source.uploaded_by === req.session.user.id;
  }
  return PROGRESS_ROLES.includes(role);
}

/** A validated private-storage key for a curriculum PDF, or null. */
function storedPdfPath(source) {
  const storedPath = String(source?.pdf_path || '').replace(/\\/g, '/');
  if (!/^\/?uploads\/curriculum\/[^/]+\.pdf$/i.test(storedPath)) return null;
  return fullPdfPath(source);
}

function isPdfOnlyDesign(source) {
  return ['school_design', 'official_kicd'].includes(String(source?.source_type || ''));
}

function curriculumText(value) {
  return String(value || '').replace(/\r/g, '').trim();
}

function markedPoints(value) {
  const text = curriculumText(value);
  if (!text) return [];
  return text
    .replace(/(?:^|,\s*)[•●▪◦]\s*/g, '\n')
    .split('\n')
    .map(point => point.replace(/^\s*[-*•●▪◦]+\s*/, '').trim())
    .filter(Boolean);
}

function outcomePoints(value) {
  const text = curriculumText(value);
  if (!text) return [];
  const markers = [...text.matchAll(/(?:^|\s)(?:\(?[a-z]\)|\d+[.)])\s+/gi)];
  if (markers.length < 2) return markedPoints(text);
  return markers.map((marker, index) => {
    const start = marker.index + marker[0].length;
    const end = markers[index + 1]?.index ?? text.length;
    return text.slice(start, end).trim();
  }).filter(Boolean);
}

function experiencePoints(value) {
  const structuralLine = /^(?:specific learning(?: outcomes?)?|suggested learning experiences?|learning experiences?|by the end of the sub[-\s\w]*|the learner is guided to:?|core competencies to be developed:?|values:?|pertinent and contemporary issues?(?:\s*\([^)]*\))?:?|suggested vocabulary:?|theme\b)/i;
  return markedPoints(value).filter(point => !structuralLine.test(point));
}

function questionAndExperiencePoints(questionValue, experienceValue) {
  const experiences = experiencePoints(experienceValue);
  let questions = markedPoints(questionValue);

  // Some imported tables place activity bullets in the questions column and
  // leave only a page heading in the experiences column. Recover those exact
  // source phrases into their intended sections without changing stored data.
  if (!experiences.length && questions.length > 1 && questions.some(point => /\?/.test(point))) {
    const recovered = [];
    const retained = [];
    for (const point of questions) {
      const trailingQuestion = point.match(/([.!])\s+((?:what|why|how|when|where|who|which|is|are|do|does|can|could|should|would|will|has|have)\b[^?]*\?)$/i);
      if (trailingQuestion) {
        const activity = point.slice(0, trailingQuestion.index + 1).trim();
        if (activity) recovered.push(activity);
        retained.push(trailingQuestion[2].trim());
      } else if (point.includes('?')) {
        retained.push(point);
      } else {
        recovered.push(point);
      }
    }
    if (recovered.length) {
      questions = retained;
      experiences.push(...recovered);
    }
  }

  return { questions, experiences };
}

function competencyPoints(value) {
  const text = curriculumText(value).replace(/\s+\d{1,3}\s*$/, '');
  if (!text) return [];
  return text
    .replace(/\s+(?=[A-Z][A-Za-z/& -]{1,55}:)/g, '\n')
    .split(/\n+/)
    .map(point => point.replace(/^\s*[-*•●▪◦]+\s*/, '').trim())
    .filter(Boolean);
}

/**
 * Extract, validate and persist a source's curriculum tree. Runs once per
 * state change; every step is logged. No text is ever invented: all proposed
 * text is copied from an exact page slice by kicd-extractor.
 */
async function processSource(sourceId) {
  const claimed = await query(
    `UPDATE curriculum_sources
     SET processing_status = 'processing', processing_progress = 5, processing_error = NULL, updated_at = NOW()
     WHERE id = $1 AND processing_status IN ('pending', 'failed') RETURNING id`,
    [sourceId]
  );
  if (!claimed.rows.length) return { skipped: true };

  const source = await queryOne(`SELECT * FROM curriculum_sources WHERE id = $1`, [sourceId]);
  try {
    await logProcessing(sourceId, 'started', `Processing ${gradeLabel(source.grade)} ${source.subject}`);
    const fileKey = fullPdfPath(source);
    const storedFile = await fileStorage.download(fileKey);
    if (!storedFile) throw new Error('Source PDF file not found in private storage.');
    const pages = await extractPagesFromPdf(storedFile.buffer);
    const hasText = pages.some(page => cleanPageText(page.text));
    if (!hasText) {
      await query(
        `UPDATE curriculum_sources SET processing_status = 'failed', processing_progress = 0,
         processing_error = $2, updated_at = NOW() WHERE id = $1`,
        [sourceId, NO_TEXT_MESSAGE]
      );
      await logProcessing(sourceId, 'no_readable_text', NO_TEXT_MESSAGE, 'error');
      return { error: NO_TEXT_MESSAGE };
    }
    await logProcessing(sourceId, 'text_extracted', `${pages.length} pages`, 'info');
    await query(
      `UPDATE curriculum_sources SET processing_progress = 30 WHERE id = $1`, [sourceId]
    );

    const logs = [];
    const tree = await extractLayoutTree(pages, {
      grade: source.grade,
      subject: source.subject,
      ...expectedFor(source),
      log: (step, detail) => logs.push({ step, detail })
    });
    await logProcessing(sourceId, 'headers_removed', tree.headers.length);
    await logProcessing(sourceId, 'toc_read', tree.toc.length);
    for (const entry of logs) await logProcessing(sourceId, entry.step, entry.detail, 'warning');
    const subCount = tree.strands.reduce((n, strand) => n + strand.sub_strands.length, 0);
    const outcomeCount = tree.strands.reduce(
      (n, strand) => n + strand.sub_strands.reduce((m, sub) => m + sub.outcomes.length, 0), 0);
    await logProcessing(sourceId, 'tree_built',
      `${tree.strands.length} strands, ${subCount} sub-strands, ${outcomeCount} outcomes`);
    for (const check of tree.checks || []) {
      await logProcessing(sourceId, `structural_check:${check.name}`,
        check.status === 'pass' ? `pass (${check.actual})` : `REVIEW: ${check.reason}`,
        check.status === 'pass' ? 'info' : 'warning');
    }
    await query(
      `UPDATE curriculum_sources SET needs_review = $2, structural_checks = $3 WHERE id = $1`,
      [sourceId, Boolean(tree.needs_review), JSON.stringify(tree.checks || [])]
    ).catch(() => {});

    const candidates = flattenTree(tree);
    if (!candidates.length) {
      await query(
        `UPDATE curriculum_sources SET processing_status = 'failed', processing_progress = 0,
         processing_error = $2, updated_at = NOW() WHERE id = $1`,
        [sourceId, 'No curriculum headings could be extracted from this document.']
      );
      await logProcessing(sourceId, 'empty_tree', 'No candidates extracted', 'error');
      return { error: 'No curriculum headings could be extracted from this document.' };
    }

    await transaction(async client => {
      // Only unreviewed rows are replaceable; accepted/rejected decisions stay.
      await client.query(
        `DELETE FROM curriculum_candidates WHERE source_id = $1 AND status = 'pending'`, [sourceId]
      );
      for (const item of candidates) {
        await client.query(
          `INSERT INTO curriculum_candidates (
             source_id, page_no, source_text, proposed_type, proposed_text, proposed_parent_text,
             key_inquiry_questions, suggested_assessment, learning_resources, extra_field_pages,
             extraction_method, validation_status, page_range, parent_text, node_number, unplaced, status,
             highlight_json, failed_checks
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [sourceId, item.page_no, item.source_text, item.proposed_type, item.proposed_text,
            item.proposed_parent_text, serializeLines(item.key_inquiry_questions),
            serializeLines(item.suggested_assessment), serializeLines(item.learning_resources),
            serializePageMap(item.extra_field_pages),
            item.extraction_method, item.validation_status, item.page_range,
            item.proposed_parent_text, item.node_number, Boolean(item.unplaced), item.status,
            serializePageMap(highlightFor(pages, item)),
            serializeLines(tree.failed_checks || [])]
        );
      }
    });
    await logProcessing(sourceId, 'candidates_saved', `${candidates.length} candidates`);
    // Importing a design never creates schemes. A teacher creates a scheme
    // after human approval and uses the configured term allocation.
    await query(
      `UPDATE curriculum_sources SET processing_status = 'completed', processing_progress = 100,
       processing_error = NULL, updated_at = NOW() WHERE id = $1`, [sourceId]
    );
    await logProcessing(sourceId, 'completed', 'Ready for review');
    return { count: candidates.length };
  } catch (err) {
    await query(
      `UPDATE curriculum_sources SET processing_status = 'failed', processing_error = $2, updated_at = NOW()
       WHERE id = $1`, [sourceId, err.message]
    );
    await logProcessing(sourceId, 'failed', err.message, 'error');
    throw err;
  }
}

function cleanPageText(text) {
  return String(text || '').replace(/\s/g, '');
}

/** Grades/subjects a teacher or senior teacher is responsible for. */
async function teacherScope(userId) {
  const rows = await queryAll(
    `SELECT DISTINCT c.grade, s.name AS subject
     FROM classes c
     LEFT JOIN class_subjects cs ON cs.class_id = c.id AND cs.teacher_id = $1
     LEFT JOIN subjects s ON s.id = cs.subject_id
     WHERE c.class_teacher_id = $1 OR cs.teacher_id = $1`,
    [userId]
  );
  return rows.map(row => ({ grade: row.grade, subject: row.subject }));
}

const schemeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.originalname.toLowerCase().endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV scheme files are permitted.'));
    }
  }
});

/**
 * GET /curriculum
 * Curriculum sources. Teachers see approved sources only; academic leaders
 * else with academic access sees all.
 */
router.get('/', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    const { page, limit, offset } = paginate(req, 15);
    const clauses = ['COALESCE(cs.archived, FALSE) = FALSE'];
    const params = [];
    const search = String(req.query.q || '').trim();
    const statusFilter = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : '';
    const gradeFilter = String(req.query.grade || '').trim() === ''
      ? null : Number.parseInt(req.query.grade, 10);
    const role = req.session.user.role;
    const isTeachingRole = TEACHING_ROLES.includes(role);
    const isProgressTracked = DELIVERY_ROLES.includes(role);

    if (role === 'teacher') {
      params.push(req.session.user.id);
      clauses.push(`(cs.status = 'approved' OR cs.uploaded_by = $${params.length})`);
    }
    if (isTeachingRole) {
      params.push(curriculumGradesForUser(req.session.user));
      clauses.push(`cs.grade = ANY($${params.length}::int[])`);
    }
    if (search) {
      params.push(`%${search}%`);
      clauses.push(`(LOWER(cs.subject) LIKE LOWER($${params.length}) OR CAST(cs.grade AS TEXT) LIKE $${params.length})`);
    }
    if (statusFilter) {
      params.push(statusFilter);
      clauses.push(`cs.status = $${params.length}`);
    }
    if (Number.isInteger(gradeFilter) && gradeFilter >= 0 && gradeFilter <= 9) {
      params.push(gradeFilter);
      clauses.push(`cs.grade = $${params.length}`);
    }

    const totalRow = await queryOne(
      `SELECT COUNT(*) AS total
       FROM curriculum_sources cs
       WHERE ${clauses.join(' AND ')}`,
      params
    );
    const total = Number(totalRow?.total || 0);
    const sources = await queryAll(
      `SELECT cs.*, p.full_name AS uploader_name,
        scheme.id AS scheme_id, scheme.title AS scheme_title, scheme.status AS scheme_status,
        (SELECT COUNT(*)::int FROM curriculum_lessons lesson WHERE lesson.scheme_id = scheme.id) AS lesson_count,
        (SELECT COUNT(*) FROM curriculum_candidates cc WHERE cc.source_id = cs.id) AS candidate_count,
        (SELECT COUNT(*) FROM curriculum_candidates cc WHERE cc.source_id = cs.id AND cc.status = 'pending') AS pending_count,
        (SELECT COUNT(*) FROM curriculum_candidates cc WHERE cc.source_id = cs.id AND cc.status = 'accepted') AS accepted_count,
        (SELECT COUNT(*) FROM kicd_processing_log pl WHERE pl.source_id = cs.id) AS log_count
       FROM curriculum_sources cs
       LEFT JOIN profiles p ON cs.uploaded_by = p.id
       LEFT JOIN curriculum_schemes scheme ON scheme.source_id = cs.id
       WHERE ${clauses.join(' AND ')}
       ORDER BY (cs.status = 'pending') DESC, cs.created_at DESC, cs.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    for (const source of sources) {
      source.can_approve = canApproveCurriculumSource(source, req.session.user);
    }

    const subjects = await queryAll(`SELECT id, name FROM subjects ORDER BY name ASC`);
    const gradeParams = isTeachingRole ? [curriculumGradesForUser(req.session.user)] : [];
    const grades = await queryAll(
      `SELECT DISTINCT grade FROM curriculum_sources
       ${isTeachingRole ? 'WHERE grade = ANY($1::int[])' : ''}
       ORDER BY grade ASC`,
      gradeParams
    );

    const baseParams = new URLSearchParams();
    if (search) baseParams.set('q', search);
    if (statusFilter) baseParams.set('status', statusFilter);
    if (Number.isInteger(gradeFilter) && gradeFilter >= 0 && gradeFilter <= 9) {
      baseParams.set('grade', String(gradeFilter));
    }

    res.render('curriculum/list.njk', {
      title: 'Curriculum Sources',
      sources,
      subjects,
      grades: grades.map(row => row.grade),
      search,
      statusFilter,
      gradeFilter,
      page,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      baseUrl: baseParams.size ? `/curriculum?${baseParams.toString()}` : '/curriculum',
      canUpload: UPLOAD_ROLES.includes(role),
      canUploadCsv: CSV_UPLOAD_VISIBLE_ROLES.includes(role),
      canReview: APPROVE_ROLES.includes(role) || VERIFY_ROLES.includes(role),
      canApproveSource: VERIFY_ROLES.includes(role),
      flash: ['approved', 'rejected'].includes(req.query.flash) ? req.query.flash : '',
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/upload
 * Display upload form for academic leads.
 */
router.get('/upload', requireAuth, requireExactRole(...UPLOAD_ROLES), async (req, res, next) => {
  try {
    const subjects = await queryAll(`SELECT id, name FROM subjects ORDER BY name ASC`);
    res.render('curriculum/upload.njk', {
      title: 'Upload Curriculum Design',
      subjects,
      learningAreas: ALL_LEARNING_AREAS,
      currentYear: getCurrentSchoolYear(),
      confirmDuplicate: false,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/** Create an authenticated, short-lived upload URL so PDFs bypass Vercel's body-size limit. */
router.post('/upload/sign', requireAuth, requireExactRole(...UPLOAD_ROLES), async (req, res) => {
  const metadata = normalizeCurriculumPdfMetadata(req.body);
  if (!metadata) return res.status(400).json({ error: 'Check the grade, subject, year and PDF. Files must be valid PDFs under 30 MB.' });
  try {
    const filePath = `/uploads/curriculum/${storedUploadName(metadata.fileName)}`;
    const signedUpload = await fileStorage.createSignedUploadUrl(filePath);
    return res.json({ signedUrl: signedUpload.signedUrl, filePath,
      proof: curriculumPdfUploadProof(req.session.user.id, filePath, metadata) });
  } catch (err) {
    const reference = 'MRS-CUR-' + Date.now().toString(36).toUpperCase();
    console.error(reference, 'Could not create signed curriculum PDF upload URL', err);
    return res.status(503).json({ error: `Secure file storage is unavailable. Please try again later. Quote ${reference} if this continues.` });
  }
});

/** Verify a direct storage upload, register its curriculum source and begin processing. */
router.post('/upload/complete', requireAuth, requireExactRole(...UPLOAD_ROLES), async (req, res) => {
  const metadata = normalizeCurriculumPdfMetadata(req.body);
  const filePath = String(req.body.filePath || '').replace(/\\/g, '/');
  const proof = String(req.body.proof || '');
  if (!metadata || !/^\/uploads\/curriculum\/[A-Za-z0-9._-]+\.pdf$/i.test(filePath)) {
    return res.status(400).json({ error: 'The upload details are incomplete. Please choose the PDF and try again.' });
  }
  let expectedProof;
  try {
    expectedProof = curriculumPdfUploadProof(req.session.user.id, filePath, metadata);
  } catch (_) {
    return res.status(503).json({ error: 'PDF upload verification is not configured. Contact the system developer.' });
  }
  if (!matchesUploadProof(proof, expectedProof)) {
    return res.status(403).json({ error: 'This upload session expired. Please start the upload again.' });
  }

  let savedInDatabase = false;
  try {
    const stored = await fileStorage.objectInfo(filePath);
    if (!stored || stored.size !== metadata.fileSize
        || (stored.contentType && stored.contentType !== 'application/pdf')) {
      return res.status(400).json({ error: 'The PDF did not finish uploading. Please try again.' });
    }
    const duplicate = await queryOne(
      `SELECT id FROM curriculum_sources
       WHERE file_hash = $1 AND grade = $2 AND LOWER(subject) = LOWER($3) LIMIT 1`,
      [metadata.fileHash, metadata.grade, metadata.subject]
    );
    if (duplicate && req.body.confirm_duplicate !== '1') {
      await fileStorage.remove(fileStorage.keyFromUploadPath(filePath)).catch(() => {});
      return res.status(409).json({
        error: 'This exact PDF has already been uploaded for this grade and subject. Confirm the duplicate to upload it again.',
        confirmDuplicate: true
      });
    }

    // A curriculum design is a whole-year document; term 1 anchors the three generated term schemes.
    const storedTerm = 1;
    const result = await queryOne(
      `INSERT INTO curriculum_sources
       (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
        processing_status, processing_progress, source_type, uploaded_by_role)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, 'completed', 100, 'school_design', $8)
       RETURNING id`,
      [metadata.grade, metadata.subject, filePath, req.session.user.id, metadata.fileHash, storedTerm,
        metadata.year, req.session.user.role]
    );
    savedInDatabase = true;

    await logProcessing(result.id, 'uploaded',
      `${metadata.fileName} · SHA-256 ${metadata.fileHash} · Year ${metadata.year}`);
    try {
      await logAudit(req.session.user.id, 'upload', 'curriculum_sources', result.id, null, {
        grade: metadata.grade, subject: metadata.subject, term: storedTerm, year: metadata.year,
        pdf_path: filePath, file_hash: metadata.fileHash
      });
    } catch (auditError) {
      console.error('Curriculum upload audit failed', result.id, auditError);
    }
    try {
      await notifyRoles(['deputy', 'senior_teacher', 'head_teacher'], 'curriculum',
        `New ${metadata.subject} ${gradeLabel(metadata.grade)} curriculum design uploaded by ${req.session.user.full_name}; approval is pending.`,
        req.session.user.id);
    } catch (notificationError) {
      console.error('Curriculum upload notification failed', result.id, notificationError);
    }
    return res.json({ success: true, redirect: `/curriculum/${result.id}/review` });
  } catch (err) {
    if (!savedInDatabase) await fileStorage.remove(fileStorage.keyFromUploadPath(filePath)).catch(() => {});
    const reference = 'MRS-CUR-' + Date.now().toString(36).toUpperCase();
    console.error(reference, 'Could not register uploaded curriculum design', err);
    if (err.code === '23505') return res.status(409).json({ error: 'This exact PDF has already been uploaded for this grade and subject.' });
    return res.status(500).json({ error: `The PDF could not be added to curriculum sources. Quote ${reference} if this continues.` });
  }
});

router.get('/csv-template', requireAuth, requireRole(...REVISED_CSV_UPLOAD_ROLES), (req, res) => {
  res.type('text/csv');
  res.attachment('curriculum-scheme-template.csv');
  res.send(serializeCurriculumCsv());
});

router.get('/grade-csv', requireAuth, requireRole(...CURRICULUM_DOWNLOAD_ROLES), async (req, res, next) => {
  try {
    const gradeYear = String(req.query.grade_year || '');
    const [selectedGrade, selectedYear] = gradeYear ? gradeYear.split(':') : [];
    const gradeText = String(selectedGrade || req.query.grade || '');
    const yearText = String(selectedYear || req.query.year || '');
    const grade = Number(gradeText);
    const year = Number(yearText);
    if (!/^\d+$/.test(gradeText) || !Number.isInteger(grade) || grade < 0 || grade > 9
        || !/^\d{4}$/.test(yearText) || !Number.isInteger(year) || year < 2000 || year > 2100) {
      return res.status(400).type('text').send('Choose a valid grade and academic year.');
    }
    if (!canAccessCurriculumGrade(req.session.user, grade)) return denyCurriculumGrade(res);

    const schemes = await queryAll(
      `SELECT DISTINCT ON (LOWER(subject)) id, subject, version, updated_at, created_at
       FROM curriculum_schemes
       WHERE grade = $1 AND year = $2 AND status IN ('active', 'pending_approval')
       ORDER BY LOWER(subject), version DESC, updated_at DESC, created_at DESC`,
      [grade, year]
    );
    if (!schemes.length) {
      return res.status(404).type('text').send(`No curriculum schemes are available for ${gradeLabel(grade)}, ${year}.`);
    }

    const lessons = await queryAll(
      `SELECT scheme.subject, lesson.lesson_id, lesson.term, lesson.year, lesson.week,
              lesson.lesson_no, lesson.lesson_type, lesson.strand, lesson.sub_strand,
              lesson.outcomes, lesson.key_questions, lesson.competencies, lesson.values_text,
              lesson.learning_experiences, lesson.resources, lesson.assessment,
              lesson.source_text AS source
       FROM curriculum_lessons lesson
       JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
       WHERE lesson.scheme_id = ANY($1::uuid[])
       ORDER BY LOWER(scheme.subject), lesson.term, lesson.week, lesson.lesson_no, lesson.lesson_id`,
      [schemes.map(scheme => scheme.id)]
    );
    if (!lessons.length) {
      return res.status(404).type('text').send(`No lessons are available for ${gradeLabel(grade)}, ${year}.`);
    }

    const csvRows = lessons.map(lesson => {
      const content = questionAndExperiencePoints(lesson.key_questions, lesson.learning_experiences);
      return {
        ...lesson,
        type: lesson.lesson_type,
        values: lesson.values_text,
        outcomes: outcomePoints(lesson.outcomes)
          .map((point, index) => `${String.fromCharCode(97 + index)}) ${point}`).join('\n'),
        key_questions: content.questions.map(point => `• ${point}`).join('\n'),
        learning_experiences: content.experiences.map(point => `• ${point}`).join('\n'),
        competencies: competencyPoints(lesson.competencies).map(point => `• ${point}`).join('\n')
      };
    });
    res.type('text/csv');
    res.attachment(`grade-${grade}-curriculum-${year}.csv`);
    return res.send(serializeCurriculumCsv(csvRows));
  } catch (err) {
    return next(err);
  }
});

router.get('/upload-scheme', requireAuth, requireRole(...REVISED_CSV_UPLOAD_ROLES), async (req, res, next) => {
  try {
    const availableGradeYears = await queryAll(
      `SELECT DISTINCT grade, year FROM curriculum_schemes
       WHERE status IN ('active', 'pending_approval')
       ORDER BY grade, year DESC`
    );
    res.render('curriculum/upload-scheme.njk', {
      title: 'Upload Grade Curriculum CSV',
      availableGradeYears,
      flash_error: req.query.error,
      flash_success: req.query.success
    });
  } catch (err) {
    next(err);
  }
});

router.post('/upload-scheme', requireAuth, requireRole(...REVISED_CSV_UPLOAD_ROLES), (req, res, next) => {
  schemeUpload.single('scheme_csv')(req, res, err => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'The CSV file is larger than the 10 MB limit.'
      : err.message;
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.status(400).json({ success: false, error: message });
    }
    return res.status(400).render('curriculum/upload-scheme.njk', {
      title: 'Upload Grade Curriculum CSV',
      flash_error: message
    });
  });
}, async (req, res, next) => {
  const startedAt = performance.now();
  let uploadMetricsRecorded = false;
  const recordUploadMetrics = outcome => {
    if (uploadMetricsRecorded) return;
    uploadMetricsRecorded = true;
    metric('curriculum.csv.uploads', 1, { outcome });
    metric('curriculum.csv.upload.duration_ms', performance.now() - startedAt, { outcome });
  };
  const renderError = (status, message) => {
    recordUploadMetrics('rejected');
    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.status(status).json({ success: false, error: message });
    }
    return res.status(status).render('curriculum/upload-scheme.njk', {
      title: 'Upload Grade Curriculum CSV',
      flash_error: message,
      flash_success: null
    });
  };

  if (!req.file) return renderError(400, 'Choose a scheme CSV file to upload.');

  const gradeText = String(req.body.grade || '').trim();
  const grade = gradeText ? Number(gradeText) : null;
  if (gradeText && (!Number.isInteger(grade) || grade < 0 || grade > 9)) {
    return renderError(400, 'Choose a valid grade from PG / PP1 / PP2 to Grade 9.');
  }

  const bytes = req.file.buffer;
  const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
  let parsed;
  try {
    parsed = parseCurriculumCsv(bytes.toString('utf8'), grade);
  } catch (err) {
    return renderError(400, err.message);
  }
  if (parsed.groups.some(group => !group.subject)) {
    return renderError(400, 'This curriculum CSV needs a subject column so lessons can be organized by learning area.');
  }

  const filePath = `/uploads/curriculum/${storedUploadName(req.file.originalname)}`;
  let importCommitted = false;
  try {
    await fileStorage.uploadPath(filePath, bytes, 'text/csv');
    await runWithSecurityContext(req.session.user, async () => {
      const results = await transaction(async client => {
        const imported = [];
        const existingSchemes = (await client.query(
          `SELECT subject, year FROM curriculum_schemes
           WHERE grade = $1 ORDER BY version DESC`,
          [parsed.grade]
        )).rows;
        for (const group of parsed.groups) {
          const sameYear = existingSchemes.filter(scheme => Number(scheme.year) === Number(group.year));
          const matchingScheme = sameYear.find(scheme =>
            String(scheme.subject).trim().toLowerCase() === group.subject.trim().toLowerCase())
            || sameYear.find(scheme => sameSubject(scheme.subject, group.subject));
          let subject = matchingScheme?.subject;
          if (!subject) {
            subject = (await client.query(
              `SELECT name FROM subjects WHERE LOWER(name) = LOWER($1) ORDER BY name LIMIT 1`,
              [group.subject]
            )).rows[0]?.name;
            if (!subject) {
              subject = (await client.query(
                `INSERT INTO subjects (name) VALUES ($1)
                 ON CONFLICT (name) DO NOTHING
                 RETURNING name`,
                [group.subject]
              )).rows[0]?.name;
            }
            if (!subject) {
              subject = (await client.query(
                `SELECT name FROM subjects WHERE LOWER(name) = LOWER($1) ORDER BY name LIMIT 1`,
                [group.subject]
              )).rows[0]?.name;
            }
          }
          if (!subject) throw new Error(`Could not add ${group.subject} to the school subject catalogue.`);

          const groupHash = crypto.createHash('sha256')
            .update(`${fileHash}:${group.subjectCode}:${subject.toLowerCase()}`)
            .digest('hex');
          const result = await importCurriculumScheme(client, {
            grade: parsed.grade,
            subject,
            year: group.year,
            title: `${gradeLabel(parsed.grade)} ${subject} - ${group.year} curriculum`,
            fileName: req.file.originalname,
            filePath,
            fileHash: groupHash,
            uploadedBy: req.session.user.id,
            uploadedByRole: req.session.user.role,
            lessons: group.lessons
          });
          const superseded = await archivePendingCurriculumSchemes(client, {
            grade: parsed.grade,
            subject,
            year: group.year,
            uploaderRole: req.session.user.role,
            replacementSchemeId: result.schemeId
          });
          imported.push({
            ...result,
            supersededSchemeIds: superseded.map(item => item.schemeId)
          });
        }
        return imported;
      });
      importCommitted = true;
      for (const result of results) {
        await logAudit(req.session.user.id, 'upload_scheme_csv', 'curriculum_schemes', result.schemeId, null, {
          grade: parsed.grade,
          subject: result.subject,
          year: result.year,
          lesson_count: result.lessonCount,
          source_file: req.file.originalname,
          superseded_scheme_ids: result.supersededSchemeIds
        });
      }
      try {
        await notifyRoles(['deputy', 'senior_teacher', 'head_teacher'], 'curriculum',
          `${gradeLabel(parsed.grade)} curriculum CSV ${req.file.originalname} uploaded by ${req.session.user.full_name}: ${parsed.groups.length} learning areas and ${parsed.lessons.length} lessons are awaiting approval.`,
          req.session.user.id);
      } catch (notificationError) {
        console.error('Curriculum CSV saved, but reviewer notification could not be sent', notificationError);
      }
      const supersededCount = results.reduce(
        (total, result) => total + result.supersededSchemeIds.length,
        0
      );
      const replacementNote = supersededCount
        ? ` ${supersededCount} older unapproved version${supersededCount === 1 ? '' : 's'} for matching learning areas were archived and will be retained for 30 days.`
        : '';
      const message = `Upload complete: ${parsed.lessons.length} lessons across ${parsed.groups.length} learning areas are saved and awaiting academic approval.${replacementNote}`;
      recordUploadMetrics('success');
      metric('curriculum.csv.pending_versions_superseded', supersededCount);
      if (req.headers.accept && req.headers.accept.includes('application/json')) {
        return res.json({ success: true, message });
      }
      return res.redirect(`/curriculum/upload-scheme?success=${encodeURIComponent(message)}`);
    });
  } catch (err) {
    if (!importCommitted) {
      await fileStorage.remove(fileStorage.keyFromUploadPath(filePath)).catch(() => {});
    }
    if (err.code === '23505' || err.message === 'This exact CSV has already been imported.') {
      return renderError(409, 'This exact CSV has already been imported. Upload a revised file with a different set of lessons.');
    }
    recordUploadMetrics('error');
    next(err);
  }
});

/**
 * GET /curriculum/progress — scoped progress overview.
 */
router.get('/progress', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    const role = req.session.user.role;
    const params = [];
    let where = '';
    if (['teacher', 'senior_teacher'].includes(role)) {
      const scope = await teacherScope(req.session.user.id);
      if (!scope.length) {
        return res.render('curriculum/progress.njk', {
          title: 'Curriculum processing progress', sources: [], summary: null,
          summaryOnly: false, scoped: true, autoRefresh: false, stats: {}, flash_error: null
        });
      }
      const clauses = scope.map(item => {
        params.push(item.grade, item.subject);
        return `(cs.grade = $${params.length - 1} AND LOWER(cs.subject) = LOWER($${params.length}))`;
      });
      where = ` AND (${clauses.join(' OR ')})`;
    }
    // Content progress: confirmed scheme weeks and lessons taught in the
    // approved scheme for each design — not extraction/processing progress.
    const sources = await queryAll(
      `SELECT cs.*,
        (SELECT COUNT(*)::int FROM scheme_weeks sw
          JOIN schemes sc ON sc.id = sw.scheme_id
          JOIN subjects su ON su.id = sc.subject_id
          WHERE sc.grade = cs.grade AND LOWER(su.name) = LOWER(cs.subject)
            AND sc.status = 'approved' AND COALESCE(sc.archived, FALSE) = FALSE
            AND COALESCE(sw.archived, FALSE) = FALSE) AS total_sub_strands,
        (SELECT COUNT(*)::int FROM scheme_weeks sw
          JOIN schemes sc ON sc.id = sw.scheme_id
          JOIN subjects su ON su.id = sc.subject_id
          WHERE sc.grade = cs.grade AND LOWER(su.name) = LOWER(cs.subject)
            AND sc.status = 'approved' AND COALESCE(sc.archived, FALSE) = FALSE
            AND COALESCE(sw.archived, FALSE) = FALSE
            AND sw.taught_confirmed_at IS NOT NULL) AS taught_sub_strands,
        (SELECT COUNT(*)::int FROM curriculum_lessons cl
          JOIN curriculum_schemes csc ON csc.id = cl.scheme_id
          WHERE csc.grade = cs.grade AND LOWER(csc.subject) = LOWER(cs.subject)
            AND csc.status IN ('active', 'approved')) AS total_lessons,
        (SELECT COUNT(DISTINCT cl.lesson_id)::int FROM curriculum_lessons cl
          JOIN curriculum_schemes csc ON csc.id = cl.scheme_id
          JOIN curriculum_lesson_completions cmp
            ON cmp.scheme_id = cl.scheme_id AND cmp.lesson_id = cl.lesson_id
          WHERE csc.grade = cs.grade AND LOWER(csc.subject) = LOWER(cs.subject)
            AND csc.status IN ('active', 'approved') AND cmp.delivery_status = 'completed') AS taught_lessons,
        (SELECT MAX(sw.taught_confirmed_at) FROM scheme_weeks sw
          JOIN schemes sc ON sc.id = sw.scheme_id
          JOIN subjects su ON su.id = sc.subject_id
          WHERE sc.grade = cs.grade AND LOWER(su.name) = LOWER(cs.subject)
            AND sw.taught_confirmed_at IS NOT NULL) AS last_update
       FROM curriculum_sources cs WHERE COALESCE(cs.archived, FALSE) = FALSE ${where}
       ORDER BY cs.created_at DESC`,
      params
    );
    const summary = await queryOne(
      `SELECT COUNT(*)::int AS sources,
        COUNT(*) FILTER (WHERE status = 'approved')::int AS approved_sources,
        COUNT(*) FILTER (WHERE status <> 'approved')::int AS awaiting_approval
       FROM curriculum_sources WHERE COALESCE(archived, FALSE) = FALSE`
    );
    res.render('curriculum/progress.njk', {
      title: 'Curriculum processing progress',
      sources,
      summary,
      summaryOnly: role === 'director',
      scoped: ['teacher', 'senior_teacher'].includes(role),
      canViewSchemeFiles: role === 'developer',
      stats: {},
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:sourceId/document', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    const source = await queryOne(
      `SELECT cs.id, cs.grade, cs.subject, cs.term, cs.year, cs.pdf_path, cs.source_type,
              cs.status, cs.uploaded_by, cs.uploaded_by_role, cs.created_at, uploader.full_name AS uploader_name
       FROM curriculum_sources cs
       LEFT JOIN profiles uploader ON uploader.id = cs.uploaded_by
       WHERE cs.id = $1`,
      [req.params.sourceId]
    );
    if (!source || source.source_type === 'school_scheme'
        || path.extname(String(source.pdf_path || '')).toLowerCase() !== '.pdf'
        || !canViewSource(req, source) || !storedPdfPath(source)) {
      return res.status(404).render('error.njk', {
        title: 'Document not found', code: 404,
        message: 'This curriculum PDF is not available.'
      });
    }
    res.render('curriculum/document.njk', {
      title: `${source.subject} — ${gradeLabel(source.grade)}`,
      source,
      canApproveSource: canApproveCurriculumSource(source, req.session.user),
      canDownloadPdf: !['teacher', 'senior_teacher'].includes(req.session.user.role),
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:sourceId/preview-url', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    const source = await queryOne(
      `SELECT id, grade, pdf_path, source_type, status, uploaded_by
       FROM curriculum_sources WHERE id = $1`,
      [req.params.sourceId]
    );
    if (!source || source.source_type === 'school_scheme' || !canViewSource(req, source)) {
      return res.sendStatus(404);
    }
    const fileKey = storedPdfPath(source);
    if (!fileKey) return res.sendStatus(404);
    const url = await fileStorage.createSignedDownloadUrl(fileKey, 3600);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ url });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/:sourceId/pdf — the canonical inline PDF viewer source.
 * The bytes are served with Content-Disposition: inline so the browser renders
 * them inside the iframe on the document page instead of downloading or
 * opening a separate tab. Access matches the document page for every role.
 */
router.get('/:sourceId/pdf', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    const source = await queryOne(
      `SELECT id, grade, pdf_path, source_type, status, uploaded_by
       FROM curriculum_sources WHERE id = $1`,
      [req.params.sourceId]
    );
    if (!source || source.source_type === 'school_scheme' || !canViewSource(req, source)) {
      return res.sendStatus(404);
    }
    const fileKey = storedPdfPath(source);
    if (!fileKey) return res.sendStatus(404);
    const file = await fileStorage.download(fileKey);
    if (!file) return res.sendStatus(404);

    const fileName = path.basename(source.pdf_path).replace(/["\\]/g, '_');
    res.type('application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.buffer);
  } catch (err) {
    next(err);
  }
});

router.get('/:sourceId/file', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    const source = await queryOne(
      `SELECT source.grade, source.pdf_path, source.source_type, source.status, source.uploaded_by, scheme.file_name
       FROM curriculum_sources source
       LEFT JOIN curriculum_schemes scheme ON scheme.source_id = source.id
       WHERE source.id = $1`,
      [req.params.sourceId]
    );
    if (source?.source_type === 'school_scheme') {
      if (!CSV_UPLOAD_ROLES.includes(req.session.user.role) || !source.file_name
          || !canAccessCurriculumGrade(req.session.user, source.grade)
          || !['pending', 'approved'].includes(source.status)) {
        return res.sendStatus(404);
      }
      const fileKey = fullPdfPath(source);
      if (!fileKey || !fileKey.startsWith('uploads/curriculum/')) return res.sendStatus(404);
      const file = await fileStorage.download(fileKey);
      if (!file) return res.sendStatus(404);
      const fileName = path.basename(source.file_name).replace(/["\\\r\n]/g, '_');
      res.type('text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      return res.send(file.buffer);
    }
    if (!canViewSource(req, source)) return res.sendStatus(404);
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)) return res.sendStatus(404);
    const fileKey = storedPdfPath(source);
    if (!fileKey) return res.sendStatus(404);
    const file = await fileStorage.download(fileKey);
    if (!file) return res.sendStatus(404);

    const fileName = path.basename(source.pdf_path).replace(/["\\]/g, '_');
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.type('application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.buffer);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/:sourceId/progress — one source, works without JS via meta refresh.
 */
router.get('/:sourceId/progress', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    const role = req.session.user.role;
    const source = await queryOne(
      `SELECT cs.*, p.full_name AS uploader_name FROM curriculum_sources cs
       LEFT JOIN profiles p ON cs.uploaded_by = p.id WHERE cs.id = $1`, [req.params.sourceId]
    );
    if (!source) {
      return res.status(404).render('error.njk', { title: 'Not Found', code: 404, message: 'Curriculum source not found.' });
    }
    if (TEACHING_ROLES.includes(role)) {
      if (!canAccessCurriculumGrade(req.session.user, source.grade)) {
        return res.status(403).render('error.njk', {
          title: 'Access Denied', code: 403,
          message: 'You can see curriculum design progress only for your school section.'
        });
      }
    }

    if (isPdfOnlyDesign(source)) {
      return res.redirect(`/curriculum/${source.id}/document`);
    }

    // Only an uploader or curriculum reviewer may start processing. Views by
    // classroom staff and the Director remain read-only.
    const canStart = UPLOAD_ROLES.includes(role) || APPROVE_ROLES.includes(role);
    if (canStart && source.processing_status === 'pending') {
      const result = await processSource(source.id);
      if (result.error) return res.redirect(`/curriculum/${source.id}/progress?error=${encodeURIComponent(result.error)}`);
      Object.assign(source, await queryOne(`SELECT * FROM curriculum_sources WHERE id = $1`, [source.id]));
    }

    // Content progress: confirmed scheme weeks and lessons taught. An
    // unapproved design/scheme shows "Awaiting approval" in the view.
    const stats = await queryOne(
      `SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE sw.taught_confirmed_at IS NOT NULL)::int AS taught,
        MAX(sw.taught_confirmed_at) AS last_update,
        (SELECT COUNT(*)::int FROM curriculum_lessons cl
          JOIN curriculum_schemes csc ON csc.id = cl.scheme_id
          WHERE csc.grade = $1 AND LOWER(csc.subject) = LOWER($2)
            AND csc.status IN ('active', 'approved')) AS lesson_total,
        (SELECT COUNT(DISTINCT cl.lesson_id)::int FROM curriculum_lessons cl
          JOIN curriculum_schemes csc ON csc.id = cl.scheme_id
          JOIN curriculum_lesson_completions cmp
            ON cmp.scheme_id = cl.scheme_id AND cmp.lesson_id = cl.lesson_id
          WHERE csc.grade = $1 AND LOWER(csc.subject) = LOWER($2)
            AND csc.status IN ('active', 'approved') AND cmp.delivery_status = 'completed') AS lesson_taught
       FROM scheme_weeks sw
       JOIN schemes sc ON sc.id = sw.scheme_id
       JOIN subjects su ON su.id = sc.subject_id
       WHERE sc.grade = $1 AND LOWER(su.name) = LOWER($2)
         AND sc.status = 'approved' AND COALESCE(sc.archived, FALSE) = FALSE
         AND COALESCE(sw.archived, FALSE) = FALSE`,
      [source.grade, source.subject]
    );
    const sourceLink = source.source_type === 'school_scheme' ? ''
      : `/curriculum/${source.id}/pdf`;

    res.render('curriculum/progress.njk', {
      title: `${source.subject} ${gradeLabel(source.grade)} — curriculum progress`,
      source, stats, sourceLink,
      summary: null,
      summaryOnly: role === 'director',
      scoped: ['teacher', 'senior_teacher'].includes(role),
      canViewSchemeFiles: role === 'developer',
      flash_error: req.query.error || source.processing_error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/:sourceId/extract
 * Extract strands/sub-strands/outcomes from PDF text.
 * Rule: only extract what's in the document, never invent.
 * If no readable text, return error message.
 * Store candidates with page_no and source_text.
 */
router.post('/:sourceId/extract', requireAuth, requireRole(...UPLOAD_ROLES), async (req, res, next) => {
  try {
    const sourceId = req.params.sourceId;
    const source = await queryOne(`SELECT * FROM curriculum_sources WHERE id = $1`, [sourceId]);
    if (!source) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Curriculum source not found.' });
    }
    if (isPdfOnlyDesign(source)) {
      return res.status(409).render('error.njk', {
        title: 'PDF review only', code: 409,
        message: 'Curriculum designs are reviewed as PDFs. They are not extracted into candidate items.'
      });
    }
    if (TEACHING_ROLES.includes(req.session.user.role)
        && !canAccessCurriculumGrade(req.session.user, source.grade)) {
      return res.status(404).render('error.njk', {
        title: 'Design not found', code: 404, message: 'This curriculum design is not available.'
      });
    }

    if (source.uploaded_by !== req.session.user.id && !APPROVE_ROLES.includes(req.session.user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'You can extract curriculum only from a design you uploaded or as a curriculum reviewer.'
      });
    }

    const result = await processSource(sourceId);
    if (result.error) {
      return res.redirect(`/curriculum/${sourceId}/review?error=${encodeURIComponent(result.error)}`);
    }
    await logAudit(req.session.user.id, 'extract', 'curriculum_candidates', sourceId, null, {
      count: result.count || 0
    });
    res.redirect(`/curriculum/${sourceId}/review?extracted=${result.count || 0}`);
  } catch (err) {
    next(err);
  }
});

async function getCurriculumAssistantView(req, query = req.query) {
  const role = req.session.user.role;
  const isProgressTracked = DELIVERY_ROLES.includes(role);
  const isTeachingRole = TEACHING_ROLES.includes(role);
  const canReviewPending = REVIEW_ROLES.includes(role);
  const allowedGrades = curriculumGradesForUser(req.session.user);
  const schemes = await queryAll(
    `SELECT id, source_id, grade, subject, year, title, file_name, version, status, created_at
     FROM curriculum_schemes
     WHERE (status = 'active' OR ($1::boolean AND status = 'pending_approval'))
       AND ($2::boolean = FALSE OR grade = ANY($3::int[]))
     ORDER BY grade, subject, year DESC, created_at DESC`,
    [canReviewPending, isProgressTracked, allowedGrades]
  );
  const subjectOptions = [];
  const seenSubjectOptions = new Set();
  for (const scheme of schemes) {
    const key = `${scheme.grade}|${String(scheme.subject).trim().toLowerCase()}`;
    if (seenSubjectOptions.has(key)) continue;
    seenSubjectOptions.add(key);
    subjectOptions.push(scheme);
  }
  const requestedScheme = String(query.scheme || '');
  const requestedGrade = String(query.grade || '');
  const requestedSubject = String(query.subject || '');
  const selectedById = schemes.find(scheme =>
    scheme.id === requestedScheme &&
    (!requestedGrade || String(scheme.grade) === requestedGrade)
  );
  const selectedByFilters = schemes.find(scheme =>
    (!requestedGrade || String(scheme.grade) === requestedGrade) &&
    (!requestedSubject || scheme.subject === requestedSubject)
  );
  const selectedByGrade = requestedGrade
    ? schemes.find(scheme => String(scheme.grade) === requestedGrade)
    : null;
  const selectedScheme = selectedById || selectedByFilters || selectedByGrade ||
    (requestedGrade ? null : schemes[0]) || null;
  const search = String(query.q || '').trim().slice(0, 120);
  const selectedType = ['teaching', 'assessment'].includes(query.type) ? query.type : 'all';
  const imported = Number.parseInt(query.imported, 10);
  const canManageApproval = ['developer', 'head_teacher'].includes(role);

  if (!selectedScheme) {
    return {
      title: 'Curriculum Assistant',
      schemes: [],
      subjectOptions: [],
      grades: [],
      selectedScheme: null,
      selectedGrade: '',
      selectedSubject: '',
      termOptions: [],
      weekOptions: [],
      selectedTerm: null,
      selectedWeek: null,
      stats: {},
      lessons: [],
      search,
      selectedType,
      answer: 'No active scheme is available yet.',
      imported: Number.isInteger(imported) ? imported : null,
      sourceUrl: '',
      canUpload: role === 'developer',
      canEditLesson: LESSON_EDIT_ROLES.includes(role),
      canManageApproval: false,
      subjectApproval: null,
      isProgressTracked,
      todayNairobiDate: todayInNairobi(),
      weekProgress: null,
      currentWeekData: null,
      lockedWeek: null,
      progressMessage: null
    };
  }

  const availableTerms = await queryAll(
    `SELECT lesson.term, COUNT(*)::int AS lesson_count,
            COUNT(*) FILTER (WHERE lesson.lesson_type = 'assessment')::int AS assessment_count,
            COUNT(completion.lesson_id) FILTER (WHERE completion.delivery_status = 'completed')::int AS completed_count
     FROM curriculum_lessons lesson
     LEFT JOIN curriculum_lesson_completions completion
       ON completion.scheme_id = lesson.scheme_id
      AND completion.lesson_id = lesson.lesson_id
      AND completion.user_id = $2
     WHERE lesson.scheme_id = $1
     GROUP BY lesson.term
     ORDER BY lesson.term`,
    [selectedScheme.id, req.session.user.id]
  );
  const firstTerm = availableTerms.find(row => Number(row.term) === 1) || availableTerms[0] || null;
  const requestedTermNumber = Number(query.term);
  const requestedTerm = Number.isInteger(requestedTermNumber)
    ? availableTerms.find(row => Number(row.term) === requestedTermNumber)
    : null;
  const selectedTermRow = isTeachingRole ? firstTerm : (requestedTerm || firstTerm);
  const selectedTerm = selectedTermRow?.term ?? null;
  const termOptions = isTeachingRole ? (firstTerm ? [firstTerm] : []) : availableTerms;
  const lockedTerm = isTeachingRole && requestedTerm
    && Number(requestedTerm.term) !== Number(selectedTerm)
    ? requestedTerm.term
    : null;
  const schemeStats = availableTerms.reduce((total, term) => ({
    lessons: total.lessons + Number(term.lesson_count),
    assessments: total.assessments + Number(term.assessment_count)
  }), { lessons: 0, assessments: 0 });
  const statsQuery = queryOne(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE lesson_type = 'teaching')::int AS teaching,
            COUNT(*) FILTER (WHERE lesson_type = 'assessment')::int AS assessments,
            COUNT(DISTINCT strand) FILTER (WHERE lesson_type = 'teaching')::int AS strand_count,
            COUNT(DISTINCT sub_strand) FILTER (WHERE lesson_type = 'teaching')::int AS sub_strand_count
     FROM curriculum_lessons
     WHERE scheme_id = $1 AND term = $2`,
    [selectedScheme.id, selectedTerm]
  );
  const weekOptionsQuery = selectedTerm ? queryAll(
    `SELECT lesson.week, COUNT(*)::int AS lesson_count,
            COUNT(*) FILTER (WHERE lesson.lesson_type = 'assessment')::int AS assessment_count,
            COUNT(completion.lesson_id) FILTER (WHERE completion.delivery_status = 'completed')::int AS completed_count
     FROM curriculum_lessons lesson
     LEFT JOIN curriculum_lesson_completions completion
       ON completion.scheme_id = lesson.scheme_id
      AND completion.lesson_id = lesson.lesson_id
      AND completion.user_id = $3
     WHERE lesson.scheme_id = $1 AND lesson.term = $2
     GROUP BY lesson.week
     ORDER BY lesson.week`,
    [selectedScheme.id, selectedTerm, req.session.user.id]
  ) : Promise.resolve([]);
  const sourceQuery = queryOne(
    `SELECT source.pdf_path, source.source_type, scheme.file_name
     FROM curriculum_schemes scheme
     JOIN curriculum_sources source ON source.id = scheme.source_id
     WHERE scheme.id = $1`,
    [selectedScheme.id]
  );
  const subjectApprovalQuery = canManageApproval
    ? queryOne(
      `SELECT * FROM curriculum_approvals
       WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND withdrawn_at IS NULL
       ORDER BY approved_at DESC LIMIT 1`,
      [selectedScheme.grade, selectedScheme.subject]
    )
    : Promise.resolve(null);
  const [stats, allWeekOptions, source, subjectApproval] = await Promise.all([
    statsQuery, weekOptionsQuery, sourceQuery, subjectApprovalQuery
  ]);
  const weekProgress = resolveWeekProgress(allWeekOptions, isTeachingRole);
  const weekOptions = weekProgress.weeks;
  const unlockedWeeks = new Set(weekOptions.map(row => Number(row.week)));
  const weekOverview = allWeekOptions.map(row => ({
    ...row,
    locked: isTeachingRole && !unlockedWeeks.has(Number(row.week)),
    complete: !isTeachingRole || Number(row.completed_count) >= Number(row.lesson_count)
  }));
  const currentWeekData = weekProgress.currentWeek === null
    ? null
    : weekOptions.find(row => row.week === weekProgress.currentWeek) || null;
  const weekParam = String(query.week || '');
  const requestedWeek = Number.parseInt(weekParam, 10);
  const requestedWeekExists = allWeekOptions.some(row => row.week === requestedWeek);
  const requestedWeekAccessible = weekOptions.some(row => row.week === requestedWeek);
  const selectedWeek = weekParam === 'all' || !weekParam ? null
    : (requestedWeekAccessible ? requestedWeek : weekProgress.defaultWeek);
  const lockedWeek = requestedWeekExists && !requestedWeekAccessible ? requestedWeek : null;

  const conditions = ['lesson.scheme_id = $1', 'lesson.term = $2'];
  const params = [selectedScheme.id, selectedTerm, req.session.user.id];
  if (selectedWeek !== null) {
    params.push(selectedWeek);
    conditions.push(`lesson.week = $${params.length}`);
  } else if (weekOptions.length) {
    params.push(weekOptions[weekOptions.length - 1].week);
    conditions.push(`lesson.week <= $${params.length}`);
  }
  if (selectedType !== 'all') {
    params.push(selectedType);
    conditions.push(`lesson.lesson_type = $${params.length}`);
  }
  if (search.length >= 2) {
    params.push(search);
    conditions.push(`lesson.search_vector @@ plainto_tsquery('english', $${params.length})`);
  }
  const requestedLesson = String(query.lesson || '');
  const requestedLessonParam = params.length + 1;
  const lessonRowsPromise = queryAll(
    `SELECT lesson.lesson_id, lesson.term, lesson.year, lesson.week, lesson.lesson_no,
            lesson.lesson_type, lesson.sub_strand,
            CASE WHEN completion.delivery_status = 'completed' THEN completion.completed_at END AS completed_at,
            completion.delivery_status, completion.taught_on, completion.rescheduled_to,
            completion.actual_work, completion.reflection, completion.remarks
     FROM curriculum_lessons lesson
     LEFT JOIN curriculum_lesson_completions completion
       ON completion.scheme_id = lesson.scheme_id
      AND completion.lesson_id = lesson.lesson_id
      AND completion.user_id = $3
     WHERE ${conditions.join(' AND ')}
     ORDER BY lesson.week, lesson.lesson_no, lesson.lesson_id`,
    params
  );
  const selectedLessonPromise = queryOne(
    `SELECT lesson.lesson_id, lesson.term, lesson.year, lesson.week, lesson.lesson_no,
            lesson.lesson_type, lesson.strand, lesson.sub_strand, lesson.outcomes,
            lesson.key_questions, lesson.competencies, lesson.values_text,
            lesson.learning_experiences, lesson.resources, lesson.assessment,
            lesson.source_text,
            CASE WHEN completion.delivery_status = 'completed' THEN completion.completed_at END AS completed_at,
            completion.delivery_status, completion.taught_on, completion.rescheduled_to,
            completion.actual_work, completion.reflection, completion.remarks
     FROM curriculum_lessons lesson
     LEFT JOIN curriculum_lesson_completions completion
       ON completion.scheme_id = lesson.scheme_id
      AND completion.lesson_id = lesson.lesson_id
      AND completion.user_id = $3
     WHERE ${conditions.join(' AND ')}
     ORDER BY CASE WHEN lesson.lesson_id = $${requestedLessonParam} THEN 0 ELSE 1 END,
              lesson.week, lesson.lesson_no, lesson.lesson_id
     LIMIT 1`,
    [...params, requestedLesson]
  );
  const [lessonRows, selectedLessonRow] = await Promise.all([lessonRowsPromise, selectedLessonPromise]);
  const requestedLessonIndex = lessonRows.findIndex(lesson => lesson.lesson_id === selectedLessonRow?.lesson_id);
  const selectedLessonIndex = requestedLessonIndex < 0 ? 0 : requestedLessonIndex;
  const lessons = lessonRows;
  const selectedContent = selectedLessonRow
    ? questionAndExperiencePoints(selectedLessonRow.key_questions, selectedLessonRow.learning_experiences)
    : null;
  const selectedLesson = selectedLessonRow ? {
    ...selectedLessonRow,
    outcome_points: outcomePoints(selectedLessonRow.outcomes),
    question_points: selectedContent.questions,
    experience_points: selectedContent.experiences,
    competency_points: competencyPoints(selectedLessonRow.competencies)
  } : null;
  const lessonHref = (lesson) => {
    if (!lesson) return null;
    const searchParams = new URLSearchParams({
      scheme: selectedScheme.id,
      term: String(selectedTerm),
      week: selectedWeek === null ? 'all' : String(selectedWeek),
      type: selectedType
    });
    if (search) searchParams.set('q', search);
    searchParams.set('lesson', lesson.lesson_id);
    return `/curriculum/assistant?${searchParams.toString()}`;
  };
  const weekGroups = weekOverview
    .filter(week => selectedWeek === null || Number(week.week) === selectedWeek)
    .map(week => ({
      ...week,
      lessons: lessons.filter(lesson => Number(lesson.week) === Number(week.week))
    }))
    .filter(week => week.locked || week.lessons.length > 0);
  const sourceCsvPath = source ? fullPdfPath(source) : '';
  const sourceCsvAvailable = CSV_UPLOAD_ROLES.includes(role)
    && source?.source_type === 'school_scheme'
    && Boolean(source.file_name)
    && /^\/?uploads\/curriculum\/[^/]+\.csv$/i.test(String(source.pdf_path || '').replace(/\\/g, '/'))
    && Boolean(sourceCsvPath);
  const normalizedPath = String(source?.pdf_path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const sourceUrl = role === 'developer' && normalizedPath.startsWith('uploads/curriculum/')
    ? `/${normalizedPath}`
    : '';
  const unlockedMessageWeek = Number.parseInt(query.unlockedWeek, 10);
  const answer = search.length >= 2
    ? (lessons.length
      ? `Found ${lessons.length} matching lesson${lessons.length === 1 ? '' : 's'}; one is shown at a time.`
      : 'No lessons matching the current filters use those words. Try a strand, outcome, activity, resource, or assessment term.')
    : lessons.length
      ? `${lessons.length} lesson${lessons.length === 1 ? '' : 's'} shown across ${weekGroups.filter(week => !week.locked).length} available week${weekGroups.filter(week => !week.locked).length === 1 ? '' : 's'}.`
      : `No lessons are available for Term ${selectedTerm}${selectedWeek === null ? '' : `, Week ${selectedWeek}`}.`;

  return {
    title: 'Curriculum Assistant',
    schemes,
    subjectOptions,
    grades: [...new Set(schemes.map(scheme => String(scheme.grade)))],
    selectedScheme,
    selectedGrade: String(selectedScheme.grade),
    selectedSubject: selectedScheme.subject,
    termCount: availableTerms.length,
    schemeStats,
    termOptions,
    weekOptions,
    weekOverview,
    selectedTerm,
    lockedTerm,
    selectedWeek,
    stats,
    lessons,
    selectedLesson,
    lessonPosition: selectedLesson ? selectedLessonIndex + 1 : 0,
    previousLessonUrl: selectedLessonIndex > 0 ? lessonHref(lessons[selectedLessonIndex - 1]) : null,
    nextLessonUrl: selectedLessonIndex + 1 < lessons.length ? lessonHref(lessons[selectedLessonIndex + 1]) : null,
    nextLessonId: lessons[selectedLessonIndex + 1] ? lessons[selectedLessonIndex + 1].lesson_id : null,
    lessonUrl: lessonHref,
    weekGroups,
    isProgressTracked,
    todayNairobiDate: todayInNairobi(),
    weekProgress,
    currentWeekData,
    lockedWeek,
    progressMessage: query.deliverySaved
      ? (Number.isInteger(unlockedMessageWeek)
        ? `Lesson status saved. Week ${unlockedMessageWeek} is now open.`
        : `Lesson delivery saved as ${String(query.deliverySaved).replace(/_/g, ' ')}.`)
      : (query.completed === '1' ? 'Lesson marked complete.' : null),
    collapseDelivery: Boolean(query.deliverySaved || query.completed === '1'),
    search,
    selectedType,
    answer,
    imported: Number.isInteger(imported) ? imported : null,
    sourceUrl,
    sourceCsvAvailable,
    canUpload: role === 'developer',
    canEditLesson: LESSON_EDIT_ROLES.includes(role),
    canUploadCsv: CSV_UPLOAD_VISIBLE_ROLES.includes(role),
    canDownloadCsv: CSV_UPLOAD_ROLES.includes(role),
    canManageApproval,
    canReviewPending,
    subjectApproval,
    flash_success: query.approved
      ? 'Curriculum items approved successfully.'
      : query.withdrawn
        ? 'Curriculum approval withdrawn successfully.'
        : query.updated === '1'
          ? 'Lesson changes saved. Download the grade CSV to get the updated content.'
          : null
  };
}

/**
 * GET /curriculum/assistant — browse approved schemes and reviewable pending schemes.
 * The imported scheme is available to teaching roles without requiring a
 * class or subject assignment; upload remains Developer-only.
 */
router.get('/assistant/options', requireAuth, requireRole(...PROGRESS_ROLES), transactionHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store, private');
    const grade = Number(req.query.grade);
    if (!Number.isInteger(grade) || grade < 0 || grade > 9) {
      return res.status(400).json({ error: 'Choose a valid class or grade.' });
    }
    const role = req.session.user.role;
    const isTeachingRole = TEACHING_ROLES.includes(role);
    if (!canAccessCurriculumGrade(req.session.user, grade)) return denyCurriculumGrade(res, true);
    const schemes = await queryAll(
      `SELECT id, source_id, grade, subject, year, status
       FROM curriculum_schemes
       WHERE grade = $1
         AND (status = 'active' OR ($2::boolean AND status = 'pending_approval'))
       ORDER BY subject, year DESC, created_at DESC`,
      [grade, REVIEW_ROLES.includes(role)]
    );
    const subjects = [...new Set(schemes.map(scheme => scheme.subject))];
    const requestedSubject = String(req.query.subject || '').slice(0, 120);
    const scheme = schemes.find(item => item.subject === requestedSubject) || schemes[0];
    if (!scheme) {
      const lessonHtml = await new Promise((resolve, reject) => {
        res.render('curriculum/_assistant-lesson-fragment.njk', {
          selectedScheme: null, selectedLesson: null, lessons: [], lessonPosition: 0
        }, (error, html) => error ? reject(error) : resolve(html));
      });
      return res.json({ grade, subjects, scheme: null, terms: [], weeks: [], lessons: [], lessonHtml });
    }

    const rollup = await queryAll(
      `SELECT lesson.term, lesson.week, COUNT(*)::int AS lesson_count,
              COUNT(*) FILTER (WHERE lesson.lesson_type = 'assessment')::int AS assessment_count,
              COUNT(completion.lesson_id) FILTER (WHERE completion.delivery_status = 'completed')::int AS completed_count
       FROM curriculum_lessons lesson
       LEFT JOIN curriculum_lesson_completions completion
         ON completion.scheme_id = lesson.scheme_id
        AND completion.lesson_id = lesson.lesson_id
        AND completion.user_id = $2
       WHERE lesson.scheme_id = $1
       GROUP BY lesson.term, lesson.week
       ORDER BY lesson.term, lesson.week`,
      [scheme.id, req.session.user.id]
    );
    const terms = [...new Set(rollup.map(item => Number(item.term)))].map(term => {
      const rows = rollup.filter(item => Number(item.term) === term);
      return {
        term,
        lesson_count: rows.reduce((total, item) => total + Number(item.lesson_count), 0),
        assessment_count: rows.reduce((total, item) => total + Number(item.assessment_count), 0),
        completed_count: rows.reduce((total, item) => total + Number(item.completed_count), 0)
      };
    });
    const requestedTerm = Number.parseInt(req.query.term, 10);
    const selectedTerm = isTeachingRole
      ? (terms[0]?.term ?? null)
      : (terms.find(term => term.term === requestedTerm)?.term ?? terms[0]?.term ?? null);
    const weekRows = rollup.filter(item => Number(item.term) === Number(selectedTerm));
    const progress = resolveWeekProgress(weekRows, isTeachingRole);
    const accessibleWeeks = new Set(progress.weeks.map(item => Number(item.week)));
    const requestedWeek = String(req.query.week || 'all');
    const weekNumber = Number.parseInt(requestedWeek, 10);
    const selectedWeek = requestedWeek === 'all' ? null
      : (accessibleWeeks.has(weekNumber) ? weekNumber : progress.defaultWeek);
    const selectedType = ['teaching', 'assessment'].includes(req.query.type) ? req.query.type : 'all';
    const visibleWeekLimit = progress.weeks.length
      ? Number(progress.weeks[progress.weeks.length - 1].week)
      : 0;
    const lessons = selectedTerm === null ? [] : await queryAll(
      `SELECT lesson.lesson_id, lesson.week, lesson.lesson_no, lesson.lesson_type, lesson.sub_strand
       FROM curriculum_lessons lesson
       WHERE lesson.scheme_id = $1 AND lesson.term = $2
         AND lesson.week <= $3
         AND ($4::int IS NULL OR lesson.week = $4)
         AND ($5::text = 'all' OR lesson.lesson_type = $5)
       ORDER BY lesson.week, lesson.lesson_no, lesson.lesson_id`,
      [scheme.id, selectedTerm, visibleWeekLimit, selectedWeek, selectedType]
    );
    const requestedLesson = String(req.query.lesson || '');
    const selectedLesson = lessons.find(item => item.lesson_id === requestedLesson)?.lesson_id
      || lessons[0]?.lesson_id || '';

    const selectedLessonPromise = selectedLesson ? queryOne(
      `SELECT lesson.lesson_id, lesson.term, lesson.year, lesson.week, lesson.lesson_no,
              lesson.lesson_type, lesson.strand, lesson.sub_strand, lesson.outcomes,
              lesson.key_questions, lesson.competencies, lesson.values_text,
              lesson.learning_experiences, lesson.resources, lesson.assessment,
              lesson.source_text,
              CASE WHEN completion.delivery_status = 'completed' THEN completion.completed_at END AS completed_at,
              completion.delivery_status, completion.taught_on, completion.rescheduled_to,
              completion.actual_work, completion.reflection, completion.remarks
       FROM curriculum_lessons lesson
       LEFT JOIN curriculum_lesson_completions completion
         ON completion.scheme_id = lesson.scheme_id
        AND completion.lesson_id = lesson.lesson_id
        AND completion.user_id = $3
       WHERE lesson.scheme_id = $1 AND lesson.lesson_id = $2`,
      [scheme.id, selectedLesson, req.session.user.id]
    ) : Promise.resolve(null);
    const sourcePromise = queryOne(
      `SELECT source.pdf_path, source.source_type, scheme.file_name
       FROM curriculum_schemes scheme
       JOIN curriculum_sources source ON source.id = scheme.source_id
       WHERE scheme.id = $1`,
      [scheme.id]
    );
    const canManageApproval = ['developer', 'head_teacher'].includes(role);
    const approvalPromise = canManageApproval && scheme.status === 'active'
      ? queryOne(
        `SELECT id FROM curriculum_approvals
         WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND withdrawn_at IS NULL
         ORDER BY approved_at DESC LIMIT 1`,
        [scheme.grade, scheme.subject]
      )
      : Promise.resolve(null);
    const [selectedLessonRow, source, subjectApproval] = await Promise.all([
      selectedLessonPromise, sourcePromise, approvalPromise
    ]);
    const lessonIndex = lessons.findIndex(item => item.lesson_id === selectedLesson);
    const selectedContent = selectedLessonRow
      ? questionAndExperiencePoints(selectedLessonRow.key_questions, selectedLessonRow.learning_experiences)
      : null;
    const lessonForView = selectedLessonRow ? {
      ...selectedLessonRow,
      outcome_points: outcomePoints(selectedLessonRow.outcomes),
      question_points: selectedContent.questions,
      experience_points: selectedContent.experiences,
      competency_points: competencyPoints(selectedLessonRow.competencies)
    } : null;
    const selectedWeekValue = selectedWeek === null ? 'all' : String(selectedWeek);
    const lessonHref = (item) => {
      if (!item) return null;
      const params = new URLSearchParams({
        scheme: scheme.id, term: String(selectedTerm), week: selectedWeekValue,
        type: selectedType, lesson: item.lesson_id
      });
      return `/curriculum/assistant?${params.toString()}`;
    };
    const normalizedSourcePath = String(source?.pdf_path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const sourceUrl = role === 'developer' && normalizedSourcePath.startsWith('uploads/curriculum/')
      ? `/${normalizedSourcePath}` : '';
    const lessonHtml = await new Promise((resolve, reject) => {
      res.render('curriculum/_assistant-lesson-fragment.njk', {
        selectedScheme: scheme,
        selectedLesson: lessonForView,
        lessons,
        lessonPosition: lessonIndex >= 0 ? lessonIndex + 1 : 0,
        previousLessonUrl: lessonIndex > 0 ? lessonHref(lessons[lessonIndex - 1]) : null,
        nextLessonUrl: lessonIndex >= 0 && lessonIndex + 1 < lessons.length ? lessonHref(lessons[lessonIndex + 1]) : null,
        nextLessonId: lessonIndex >= 0 ? lessons[lessonIndex + 1]?.lesson_id || null : null,
        canEditLesson: LESSON_EDIT_ROLES.includes(role),
        isProgressTracked: isTeachingRole,
        todayNairobiDate: todayInNairobi(),
        sourceUrl
      }, (error, html) => error ? reject(error) : resolve(html));
    });

    return res.json({
      grade,
      subjects,
      scheme: {
        id: scheme.id, source_id: scheme.source_id, grade: scheme.grade, subject: scheme.subject, year: scheme.year,
        lesson_count: terms.reduce((total, term) => total + term.lesson_count, 0),
        term_count: terms.length, status: scheme.status,
        source_csv_available: source?.source_type === 'school_scheme' && Boolean(source.file_name)
      },
      terms,
      selectedTerm,
      weeks: weekRows.map(item => ({
        week: Number(item.week),
        lesson_count: Number(item.lesson_count),
        completed_count: Number(item.completed_count),
        locked: isTeachingRole && !accessibleWeeks.has(Number(item.week))
      })),
      selectedWeek: selectedWeekValue,
      lessons,
      selectedLesson,
      lessonHtml,
      subjectApproved: Boolean(subjectApproval),
      approvalActionLabel: 'Approve curriculum'
    });
}));

router.get('/assistant', requireAuth, requireRole(...PROGRESS_ROLES), transactionHandler(async (req, res) => {
  await req.loadShellState?.();
  res.render('curriculum/assistant.njk', await getCurriculumAssistantView(req));
}));

router.post('/assistant/:schemeId/lessons/:lessonId/edit', requireAuth, requireRole(...LESSON_EDIT_ROLES), async (req, res, next) => {
  const fields = [
    ['strand', 500, true], ['sub_strand', 500, true], ['outcomes', 12000, true],
    ['key_questions', 6000, false], ['competencies', 6000, false], ['values_text', 4000, false],
    ['learning_experiences', 12000, true], ['resources', 4000, false], ['assessment', 8000, true]
  ];
  const values = {};
  for (const [field, maxLength, required] of fields) {
    values[field] = String(req.body[field] || '').trim();
    if (values[field].length > maxLength) {
      return res.status(400).render('error.njk', {
        title: 'Lesson content is too long', code: 400,
        message: `The ${field.replace(/_/g, ' ')} field must be ${maxLength} characters or fewer.`
      });
    }
    if (required && !values[field]) {
      return res.status(400).render('error.njk', {
        title: 'Required lesson content is missing', code: 400,
        message: `Enter ${field.replace(/_/g, ' ')} before saving this lesson.`
      });
    }
  }

  try {
    const saved = await transaction(async client => {
      const existing = await client.query(
        `SELECT lesson.*, scheme.status AS scheme_status, scheme.grade AS scheme_grade,
                scheme.subject AS scheme_subject
         FROM curriculum_lessons lesson
         JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
         WHERE lesson.scheme_id = $1 AND lesson.lesson_id = $2
         FOR UPDATE OF lesson`,
        [req.params.schemeId, req.params.lessonId]
      );
      if (!existing.rows.length) return null;
      const before = existing.rows[0];
      if (!canAccessCurriculumGrade(req.session.user, before.scheme_grade)) {
        const error = new Error('This curriculum grade is outside your school section.');
        error.status = 403;
        throw error;
      }
      if (before.scheme_status === 'archived') {
        const error = new Error('Archived curriculum versions cannot be edited.');
        error.status = 409;
        throw error;
      }
      const sourceText = [
        `Lesson ${before.lesson_id}`, `Term ${before.term}, week ${before.week}, lesson ${before.lesson_no}`,
        `Type: ${before.lesson_type}`, `Strand: ${values.strand}`, `Sub-strand: ${values.sub_strand}`,
        `Learning outcomes: ${values.outcomes}`, `Key questions: ${values.key_questions}`,
        `Competencies: ${values.competencies}`, `Values: ${values.values_text}`,
        `Learning experiences: ${values.learning_experiences}`, `Resources: ${values.resources}`,
        `Assessment: ${values.assessment}`
      ].filter(line => !line.endsWith(': ')).join('\n');
      const result = await client.query(
        `UPDATE curriculum_lessons
         SET strand = $1, sub_strand = $2, outcomes = $3, key_questions = $4,
             competencies = $5, values_text = $6, learning_experiences = $7,
             resources = $8, assessment = $9, source_text = $10
         WHERE scheme_id = $11 AND lesson_id = $12
         RETURNING lesson_id, term`,
        [values.strand, values.sub_strand, values.outcomes, values.key_questions,
          values.competencies, values.values_text, values.learning_experiences,
          values.resources, values.assessment, sourceText, req.params.schemeId, req.params.lessonId]
      );
      return { before, after: result.rows[0] };
    });
    if (!saved) return res.status(404).render('error.njk', {
      title: 'Lesson not found', code: 404, message: 'This curriculum lesson could not be found.'
    });
    try {
      await logAudit(req.session.user.id, 'edit_curriculum_lesson', 'curriculum_lessons', null,
        {
          scheme_id: req.params.schemeId, lesson_id: req.params.lessonId,
          ...Object.fromEntries(fields.map(([field]) => [field, saved.before[field]]))
        },
        { scheme_id: req.params.schemeId, lesson_id: req.params.lessonId, ...values });
    } catch (auditError) {
      console.error('Curriculum lesson edit audit failed', req.params.lessonId, auditError);
    }
    try {
      await notifyRoles(PROGRESS_ROLES, 'curriculum',
        `Curriculum lesson updated: ${gradeLabel(saved.before.scheme_grade)} ${saved.before.scheme_subject}, ${saved.before.lesson_id}.`,
        req.session.user.id);
    } catch (notificationError) {
      console.error('Curriculum lesson saved, but update notification failed', req.params.lessonId, notificationError);
    }
    const search = new URLSearchParams({ scheme: req.params.schemeId, term: String(saved.after.term), week: 'all', lesson: req.params.lessonId, updated: '1' });
    return res.redirect(`/curriculum/assistant?${search.toString()}`);
  } catch (err) {
    if (err.status === 403) return denyCurriculumGrade(res);
    if (err.status === 409) return res.status(409).render('error.njk', {
      title: 'Archived curriculum', code: 409, message: err.message
    });
    return next(err);
  }
});

router.post('/assistant/:schemeId/lessons/:lessonId/complete', requireAuth, requireRole(...DELIVERY_ROLES), async (req, res, next) => {
  try {
    const schemeId = req.params.schemeId;
    const lessonId = req.params.lessonId;
    const userId = req.session.user.id;
    const status = String(req.body.delivery_status || 'completed');
    const allowedStatuses = new Set(['completed', 'partially_covered', 'not_covered', 'rescheduled']);
    if (!allowedStatuses.has(status)) {
      return res.status(400).render('error.njk', {
        title: 'Invalid lesson status', code: 400,
        message: 'Choose Completed, Partially Covered, Not Covered or Rescheduled.'
      });
    }
    const lesson = await queryOne(
      `SELECT lesson.lesson_id, lesson.term, lesson.week, lesson.outcomes,
              scheme.grade AS scheme_grade,
              scheme.status AS scheme_status
       FROM curriculum_lessons lesson
       JOIN curriculum_schemes scheme ON scheme.id = lesson.scheme_id
       WHERE lesson.scheme_id = $1 AND lesson.lesson_id = $2`,
      [schemeId, lessonId]
    );
    if (!lesson || lesson.scheme_status !== 'active') {
      return res.status(404).render('error.njk', {
        title: 'Lesson not found', code: 404,
        message: 'This lesson is not available in the active curriculum.'
      });
    }
    if (!canAccessCurriculumGrade(req.session.user, lesson.scheme_grade)) return denyCurriculumGrade(res);
    if (lesson.term !== 1) {
      return res.status(403).render('error.njk', {
        title: 'Term not open', code: 403,
        message: 'Only Term 1 is open for completion right now.'
      });
    }

    const firstIncomplete = await queryOne(
      `SELECT lesson.week
       FROM curriculum_lessons lesson
       WHERE lesson.scheme_id = $1 AND lesson.term = $2
         AND NOT EXISTS (
           SELECT 1 FROM curriculum_lesson_completions completion
           WHERE completion.user_id = $3
             AND completion.scheme_id = lesson.scheme_id
             AND completion.lesson_id = lesson.lesson_id
             AND completion.delivery_status = 'completed'
         )
       ORDER BY lesson.week, lesson.lesson_no
       LIMIT 1`,
      [schemeId, lesson.term, userId]
    );
    if (!isWeekUnlocked(lesson.week, firstIncomplete?.week ?? null)) {
      return res.status(403).render('error.njk', {
        title: 'Week is locked', code: 403,
        message: `Complete all lessons in Week ${firstIncomplete.week} before completing lessons in a later week.`
      });
    }

    const dateValue = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null;
    const nairobiDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
    const taughtOn = ['completed', 'partially_covered'].includes(status)
      ? (dateValue(req.body.taught_on) || nairobiDate) : null;
    const rescheduledTo = status === 'rescheduled' ? dateValue(req.body.rescheduled_to) : null;
    if (status === 'rescheduled' && !rescheduledTo) {
      return res.status(400).render('error.njk', {
        title: 'Choose a new lesson date', code: 400,
        message: 'Enter the date this lesson has been rescheduled to.'
      });
    }
    const actualWork = String(req.body.actual_work || lesson.outcomes || '').trim().slice(0, 12000);
    const reflection = String(req.body.reflection || '').trim().slice(0, 6000);
    const remarks = String(req.body.remarks || '').trim().slice(0, 4000);
    await query(
      `INSERT INTO curriculum_lesson_completions
         (user_id, scheme_id, lesson_id, delivery_status, taught_on, rescheduled_to,
          actual_work, reflection, remarks, completed_at, updated_at, recorded_by)
       VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8, $9, NOW(), NOW(), $10)
       ON CONFLICT (user_id, scheme_id, lesson_id) DO UPDATE SET
         delivery_status = EXCLUDED.delivery_status,
         taught_on = EXCLUDED.taught_on,
         rescheduled_to = EXCLUDED.rescheduled_to,
         actual_work = EXCLUDED.actual_work,
         reflection = EXCLUDED.reflection,
         remarks = EXCLUDED.remarks,
         recorded_by = EXCLUDED.recorded_by,
         completed_at = CASE WHEN EXCLUDED.delivery_status = 'completed'
           THEN NOW() ELSE curriculum_lesson_completions.completed_at END,
         updated_at = NOW()`,
      [userId, schemeId, lessonId, status, taughtOn, rescheduledTo,
        actualWork, reflection, remarks, req.session.user.id]
    );

    await logAudit(userId, 'UPDATE_LESSON_DELIVERY', 'curriculum_lesson_completions', null, null, {
      scheme_id: schemeId, lesson_id: lessonId, delivery_status: status, taught_on: taughtOn,
      rescheduled_to: rescheduledTo, actual_work: actualWork, reflection, remarks
    });

    const nextIncomplete = await queryOne(
      `SELECT lesson.lesson_id, lesson.week
       FROM curriculum_lessons lesson
       WHERE lesson.scheme_id = $1 AND lesson.term = $2
         AND NOT EXISTS (
           SELECT 1 FROM curriculum_lesson_completions completion
           WHERE completion.user_id = $3
             AND completion.scheme_id = lesson.scheme_id
             AND completion.lesson_id = lesson.lesson_id
             AND completion.delivery_status = 'completed'
         )
       ORDER BY lesson.week, lesson.lesson_no
       LIMIT 1`,
      [schemeId, lesson.term, userId]
    );
    const unlockedParam = nextIncomplete && nextIncomplete.week > lesson.week
      ? `&unlockedWeek=${nextIncomplete.week}`
      : '';
    const nextLessonParam = nextIncomplete
      ? `&lesson=${encodeURIComponent(nextIncomplete.lesson_id)}`
      : `&lesson=${encodeURIComponent(lessonId)}`;
    const focusLessonId = nextIncomplete ? nextIncomplete.lesson_id : lessonId;
    res.redirect(
      `/curriculum/assistant?scheme=${encodeURIComponent(schemeId)}&term=1` +
      `&week=all&deliverySaved=${encodeURIComponent(status)}${unlockedParam}${nextLessonParam}` +
      `#lesson-${encodeURIComponent(focusLessonId)}`
    );
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/chunks/search — KICD-only full-text retrieval.
 * Chunks are visible only after a Head Teacher approves the grade/subject (RLS).
 */
router.get('/chunks/search', requireAuth, requireRole(...PROGRESS_ROLES), async (req, res, next) => {
  try {
    if (TEACHING_ROLES.includes(req.session.user.role)) {
      return res.status(403).render('error.njk', {
        title: 'Use the curriculum assistant', code: 403,
        message: 'Search lessons in the Curriculum Assistant. It only includes weeks you have unlocked.'
      });
    }
    const grade = parseInt(req.query.grade, 10);
    const subject = String(req.query.subject || '').trim();
    const q = String(req.query.q || '').trim();
    if (!Number.isInteger(grade) || !subject || q.length < 3) {
      return res.status(400).render('error.njk', {
        title: 'Search terms missing', code: 400,
        message: 'Provide a grade, subject and at least 3 characters to search KICD documents.'
      });
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)) {
      const scope = await teacherScope(req.session.user.id);
      const allowed = scope.some(row => Number(row.grade) === grade
        && String(row.subject || '').toLowerCase() === subject.toLowerCase());
      if (!allowed) return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'You can search only curriculum for your assigned grades and subjects.'
      });
    }
    const chunks = await queryAll(
      `SELECT cc.grade, cc.subject, cc.page_no, cc.source_text
       FROM curriculum_chunks cc
       JOIN curriculum_sources cs ON cs.id = cc.source_id
       WHERE cc.grade = $1 AND LOWER(cc.subject) = LOWER($2)
         AND cs.status = 'approved' AND cs.verified_at IS NOT NULL
         AND COALESCE(cs.archived, FALSE) = FALSE
         AND cc.search_vector @@ plainto_tsquery('english', $3)
       ORDER BY page_no ASC
       LIMIT 10`,
      [grade, subject, q]
    );
    res.render('curriculum/chunk-results.njk', {
      title: 'KICD source search',
      query: q, grade, subject, chunks
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/:sourceId/review
 * Review screen: candidates shown with source text side by side.
 * Accept/edit/reject each.
 */
router.get('/:sourceId/review', requireAuth, requireRole(...REVIEW_ROLES), async (req, res, next) => {
  try {
    const sourceId = req.params.sourceId;
    const source = await queryOne(
      `SELECT cs.*, p.full_name as uploader_name
       FROM curriculum_sources cs
       LEFT JOIN profiles p ON cs.uploaded_by = p.id
       WHERE cs.id = $1`,
      [sourceId]
    );

    if (!source) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Curriculum source not found.' });
    }
    if (TEACHING_ROLES.includes(req.session.user.role)
        && !canAccessCurriculumGrade(req.session.user, source.grade)) {
      return res.status(404).render('error.njk', {
        title: 'Design not found', code: 404, message: 'This curriculum design is not available.'
      });
    }
    if (isPdfOnlyDesign(source)) {
      const query = req.query.success ? `?success=${encodeURIComponent(req.query.success)}` : '';
      return res.redirect(`/curriculum/${source.id}/document${query}`);
    }

    const scheme = source.source_type === 'school_scheme'
      ? await queryOne(
        `SELECT id, title, status, file_name, year
         FROM curriculum_schemes WHERE source_id = $1`,
        [sourceId]
      )
      : null;
    if (source.source_type === 'school_scheme' && !scheme) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', code: 404, message: 'Imported curriculum scheme not found.'
      });
    }
    const schemeLessons = scheme
      ? await queryAll(
        `SELECT lesson_id, term, week, lesson_no, lesson_type, strand, sub_strand,
                outcomes, key_questions, competencies, values_text, learning_experiences,
                resources, assessment
         FROM curriculum_lessons
         WHERE scheme_id = $1
         ORDER BY term, week, lesson_no, lesson_id`,
        [scheme.id]
      )
      : [];
    const nextBatchSource = source.source_type === 'school_scheme'
      && source.status === 'approved'
      && VERIFY_ROLES.includes(req.session.user.role)
      ? await queryOne(
        `SELECT next_source.id, next_source.grade, next_source.subject
         FROM curriculum_sources next_source
         JOIN curriculum_schemes next_scheme ON next_scheme.source_id = next_source.id
         WHERE next_source.grade = $1
           AND next_source.year = $2
           AND next_source.pdf_path = $3
           AND next_source.subject > $4
           AND next_source.source_type = 'school_scheme'
           AND next_source.status IN ('pending', 'approved')
           AND next_scheme.status IN ('pending_approval', 'active')
         ORDER BY next_source.subject
         LIMIT 1`,
        [source.grade, source.year, source.pdf_path, source.subject]
      )
      : null;

    // Filters: status and type. Paginated at 25 rows.
    const statusFilter = ['pending', 'accepted', 'rejected'].includes(req.query.status) ? req.query.status : '';
    const typeFilter = ['strand', 'sub_strand', 'outcome', 'suggested_assessment'].includes(req.query.type) ? req.query.type : '';
    const sourceLink = source.source_type === 'school_scheme'
      ? (REVIEW_ROLES.includes(req.session.user.role) ? `/curriculum/${sourceId}/file` : '')
      : (REVIEW_ROLES.includes(req.session.user.role)
        ? `/curriculum/${sourceId}/pdf`
        : (TEACHING_ROLES.includes(req.session.user.role)
          ? ''
          : `/uploads/${String(source.pdf_path || '').replace(/^\//, '')}`));

    const clauses = ['cc.source_id = $1'];
    const params = [sourceId];
    if (statusFilter) { params.push(statusFilter); clauses.push(`cc.status = $${params.length}`); }
    if (typeFilter) { params.push(typeFilter); clauses.push(`cc.proposed_type = $${params.length}`); }

    // Counts for the summary strip (unfiltered, so the reviewer sees totals)
    const counts = await queryOne(
      `SELECT COUNT(*) FILTER (WHERE status = 'pending') AS pending,
              COUNT(*) FILTER (WHERE status = 'accepted') AS accepted,
              COUNT(*) FILTER (WHERE status = 'rejected') AS rejected,
              COUNT(*) AS total
       FROM curriculum_candidates WHERE source_id = $1`,
      [sourceId]
    );

    const totalRow = await queryOne(
      `SELECT COUNT(*)::int AS total FROM curriculum_candidates cc WHERE ${clauses.join(' AND ')}`,
      params
    );

    // The whole tree is shown on one screen so reviewers can see hierarchy and
    // source text together; no pagination.
    const candidates = await queryAll(
      `SELECT cc.*, p.full_name as reviewer_name
       FROM curriculum_candidates cc
       LEFT JOIN profiles p ON cc.reviewed_by = p.id
       WHERE ${clauses.join(' AND ')}
       ORDER BY cc.page_no ASC,
                CASE cc.proposed_type WHEN 'strand' THEN 1 WHEN 'sub_strand' THEN 2 ELSE 3 END,
                cc.node_number NULLS LAST, cc.created_at ASC, cc.id ASC`,
      params
    );

    // Get current approved items for this grade + subject to show as potential parents
    const existingStrands = await queryAll(
      `SELECT id, item_text, item_type FROM curriculum_items
       WHERE grade = $1 AND subject = $2 AND item_type IN ('strand', 'sub_strand')
         AND superseded_at IS NULL
         AND (
           source_id IS NULL
           OR EXISTS (
             SELECT 1 FROM curriculum_sources source
             WHERE source.id = curriculum_items.source_id
               AND source.status = 'approved'
               AND COALESCE(source.archived, FALSE) = FALSE
           )
         )
       ORDER BY item_type DESC, item_text ASC`,
      [source.grade, source.subject]
    );

    res.render('curriculum/review.njk', {
      title: `Review Curriculum - ${gradeLabel(source.grade)} ${source.subject}`,
      source,
      scheme,
      schemeLessons,
      nextBatchSource,
      candidates,
      counts,
      existingStrands,
      statusFilter,
      typeFilter,
      totalCandidates: totalRow?.total || 0,
      sourceLink,
      canReview: APPROVE_ROLES.includes(req.session.user.role),
      canApproveSource: canApproveCurriculumSource(source, req.session.user),
      flash_success: req.query.extracted ? `Extracted ${req.query.extracted} candidates.` : req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/:sourceId/approve-source
 * The designated academic reviewer releases a source to teachers. The
 * approver and time are recorded; no script may approve a source.
 */
router.post('/:sourceId/approve-source', requireAuth, requireRole(...VERIFY_ROLES), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const existing = await queryOne(`SELECT id, uploaded_by, uploaded_by_role, grade, subject, year, status, source_type FROM curriculum_sources WHERE id = $1`,
      [req.params.sourceId]);
    if (!existing) {
      return res.status(404).render('error.njk', { title: 'Not Found', code: 404,
        message: 'Pending curriculum source not found.' });
    }
    if (TEACHING_ROLES.includes(req.session.user.role)
        && !canAccessCurriculumGrade(req.session.user, existing.grade)) {
      return res.status(404).render('error.njk', {
        title: 'Design not found', code: 404, message: 'This curriculum design is not available.'
      });
    }
    if (!canApproveCurriculumSource(existing, req.session.user)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'This curriculum upload must be approved by the designated reviewer for the uploader’s role.'
      });
    }
    const source = await transaction(async client => {
      const updated = await client.query(
        `UPDATE curriculum_sources
         SET status = 'approved', approved_by = $2, approved_at = NOW(),
             verified_by = $2, verified_at = NOW(), updated_at = NOW(), approval_origin = $3
         WHERE id = $1 AND status = 'pending'
         RETURNING id, grade, subject, year, status, source_type, approval_origin`,
        [req.params.sourceId, req.session.user.id, approvalOriginFor(req.session.user)]
      );
      if (!updated.rows.length) return null;
      const approvedSource = updated.rows[0];
      if (approvedSource.source_type === 'school_scheme') {
        const approvedScheme = await approveImportedCurriculumScheme(
          client, approvedSource.id, req.session.user.id, approvalOriginFor(req.session.user)
        );
        if (!approvedScheme) throw new Error('The pending curriculum scheme could not be activated.');
      }
      if (approvedSource.source_type === 'school_design') {
        await client.query(
          `UPDATE curriculum_sources
           SET archived = TRUE, archived_at = NOW(),
               archived_reason = 'Replaced by an approved curriculum design',
               file_purge_after = NOW() + INTERVAL '30 days', updated_at = NOW()
           WHERE source_type = 'school_design' AND grade = $1
             AND LOWER(subject) = LOWER($2) AND year = $3
             AND id <> $4 AND status = 'approved'
             AND COALESCE(archived, FALSE) = FALSE AND pdf_path IS NOT NULL`,
          [approvedSource.grade, approvedSource.subject, approvedSource.year, approvedSource.id]
        );
      }
      return approvedSource;
    });
    if (!source) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', code: 404,
        message: 'Pending curriculum source not found. It may already have been approved.'
      });
    }
    await logAudit(req.session.user.id, 'VERIFY_CURRICULUM_SOURCE', 'curriculum_sources', source.id,
      { status: 'pending' }, { status: 'approved', grade: source.grade, subject: source.subject });
    const message = source.source_type === 'school_scheme'
      ? `${gradeLabel(source.grade)} ${source.subject} curriculum approved and released to teaching staff.`
      : `${gradeLabel(source.grade)} ${source.subject} curriculum design verified and released to teachers.`;
    await notifyRoles(PROGRESS_ROLES, 'curriculum', message);
    outcome = 'success';
    if (req.get('X-MRS-Async') === 'curriculum-approve') {
      const refreshUrl = req.body?.from === 'list'
        ? '/curriculum?flash=approved'
        : `/curriculum/${source.id}/review?success=${encodeURIComponent(message)}`;
      return res.json({ ok: true, message, refreshUrl });
    }
    if (req.body?.from === 'list') {
      return res.redirect('/curriculum?flash=approved');
    }
    return res.redirect(`/curriculum/${source.id}/review?success=` + encodeURIComponent(message));
  } catch (err) {
    next(err);
  } finally {
    metric('curriculum.source_approvals', 1, {
      outcome,
      role: req.session.user.role
    });
    metric('curriculum.source_approval.duration_ms', performance.now() - startedAt, {
      outcome,
      role: req.session.user.role
    });
  }
});

/**
 * POST /curriculum/:sourceId/reject-source
 * Reject a pending design from the list. Mirrors approve-source governance:
 * the uploader can never decide on their own design.
 */
router.post('/:sourceId/reject-source', requireAuth, requireRole(...VERIFY_ROLES), async (req, res, next) => {
  try {
    const existing = await queryOne(
      `SELECT id, uploaded_by, uploaded_by_role, grade, subject, status, source_type FROM curriculum_sources WHERE id = $1`,
      [req.params.sourceId]
    );
    if (!existing) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', code: 404, message: 'Pending curriculum source not found.'
      });
    }
    if (TEACHING_ROLES.includes(req.session.user.role)
        && !canAccessCurriculumGrade(req.session.user, existing.grade)) {
      return res.status(404).render('error.njk', {
        title: 'Design not found', code: 404, message: 'This curriculum design is not available.'
      });
    }
    if (!canApproveCurriculumSource(existing, req.session.user)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'This curriculum upload must be reviewed by the designated reviewer for the uploader’s role.'
      });
    }
    const source = await queryOne(
      `UPDATE curriculum_sources
       SET status = 'rejected', verified_by = $2, verified_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND status = 'pending'
       RETURNING id, grade, subject`,
      [req.params.sourceId, req.session.user.id]
    );
    if (!source) {
      return res.status(409).render('error.njk', {
        title: 'Decision already made', code: 409,
        message: 'This design is no longer pending approval.'
      });
    }
    await logAudit(req.session.user.id, 'REJECT_CURRICULUM_SOURCE', 'curriculum_sources', source.id,
      { status: 'pending' }, { status: 'rejected', grade: source.grade, subject: source.subject });
    await createNotification(existing.uploaded_by, 'curriculum',
      `${gradeLabel(source.grade)} ${source.subject} curriculum design was returned for changes.`);
    res.redirect('/curriculum?flash=rejected');
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/candidates/bulk
 * Bulk accept or reject selected pending candidates, in one transaction.
 */
router.post('/candidates/bulk', requireAuth, requireRole('developer', 'head_teacher'), async (req, res, next) => {
  try {
    const action = req.body.action;
    const ids = [].concat(req.body.candidate_ids || []).filter(Boolean);
    const sourceId = req.body.source_id;

    if (!['accept', 'reject'].includes(action) || ids.length === 0) {
      return res.redirect(`/curriculum/${sourceId}/review?error=` + encodeURIComponent('Select at least one candidate and a bulk action.'));
    }
    // Explicit acknowledgement of the exact number being accepted.
    if (req.body.confirm !== 'yes' || parseInt(req.body.confirm_count, 10) !== ids.length) {
      return res.redirect(`/curriculum/${sourceId}/review?error=` + encodeURIComponent(
        `Confirm the exact count (${ids.length}) before applying a bulk action.`));
    }

    const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
    const rows = await queryAll(
      `SELECT cc.*, cs.grade, cs.subject
       FROM curriculum_candidates cc
       JOIN curriculum_sources cs ON cc.source_id = cs.id
       WHERE cc.id IN (${placeholders}) AND cc.status = 'pending'
       ORDER BY cc.page_no ASC,
                CASE cc.proposed_type WHEN 'strand' THEN 1 WHEN 'sub_strand' THEN 2 ELSE 3 END,
                cc.created_at ASC, cc.id ASC`,
      ids
    );

    let changed = 0;
    await transaction(async (client) => {
      let activeStrandId = null;
      let activeSubStrandId = null;
      for (const candidate of rows) {
        if (action === 'reject') {
          await client.query(
            `UPDATE curriculum_candidates
             SET status = 'rejected', reviewed_by = $1, reviewed_at = NOW(), updated_at = NOW()
             WHERE id = $2`,
            [req.session.user.id, candidate.id]
          );
        } else {
          let parentId = null;
          if (candidate.proposed_type === 'sub_strand') {
            parentId = activeStrandId || await resolveParentId(client, candidate);
          } else if (candidate.proposed_type === 'outcome' || candidate.proposed_type === 'suggested_assessment') {
            parentId = activeSubStrandId || await resolveParentId(client, candidate);
          }
          const inserted = await client.query(
            `INSERT INTO curriculum_items
             (source_id, grade, subject, item_type, parent_id, item_text, source_page,
              source_text, key_inquiry_questions, suggested_assessment, learning_resources,
              extra_field_pages, page_range, extraction_version)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
            [candidate.source_id, candidate.grade, candidate.subject, candidate.proposed_type, parentId, candidate.proposed_text,
              candidate.page_no, candidate.source_text, serializeLines(candidate.key_inquiry_questions),
              serializeLines(candidate.suggested_assessment), serializeLines(candidate.learning_resources),
              serializePageMap(candidate.extra_field_pages), candidate.page_range, 'dec061']
          );
          if (candidate.proposed_type === 'strand') activeStrandId = inserted.rows[0].id;
          if (candidate.proposed_type === 'sub_strand') activeSubStrandId = inserted.rows[0].id;
          await client.query(
            `UPDATE curriculum_candidates
             SET status = 'accepted', reviewed_by = $1, reviewed_at = NOW(), updated_at = NOW()
             WHERE id = $2`,
            [req.session.user.id, candidate.id]
          );
        }
        changed += 1;
      }
    });

    await logAudit(req.session.user.id, `bulk_${action}`, 'curriculum_candidates', null, null, {
      source_id: sourceId, count: changed
    });

    res.redirect(`/curriculum/${sourceId}/review?success=` + encodeURIComponent(`${changed} candidate(s) ${action === 'accept' ? 'accepted' : 'rejected'}.`));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/candidates/:id/accept
 * Accept candidate into curriculum_items. Accepts edited proposed_text or parent_id.
 */
router.post('/candidates/:id/accept', requireAuth, requireRole('developer', 'head_teacher'), async (req, res, next) => {
  try {
    const candidateId = req.params.id;
    const candidate = await queryOne(
      `SELECT cc.*, cs.grade, cs.subject
       FROM curriculum_candidates cc
       JOIN curriculum_sources cs ON cc.source_id = cs.id
       WHERE cc.id = $1`,
      [candidateId]
    );

    if (!candidate) {
      return res.status(404).json({ error: 'Candidate not found.' });
    }

    const itemText = (req.body.item_text || candidate.proposed_text || '').trim();
    const itemType = (req.body.item_type || candidate.proposed_type).trim();
    const parentId = req.body.parent_id || null;
    const expectedParentType = itemType === 'sub_strand' ? 'strand' :
      (itemType === 'outcome' || itemType === 'suggested_assessment' ? 'sub_strand' : null);

    if (!['strand', 'sub_strand', 'outcome', 'suggested_assessment'].includes(itemType)) {
      return res.status(400).json({ error: 'Invalid curriculum item type.' });
    }
    if (parentId) {
      const validParent = expectedParentType && await queryOne(
        `SELECT id FROM curriculum_items
         WHERE id = $1 AND grade = $2 AND LOWER(subject) = LOWER($3) AND item_type = $4 AND superseded_at IS NULL`,
        [parentId, candidate.grade, candidate.subject, expectedParentType]);
      if (!validParent) return res.status(400).json({ error: 'Choose a parent from the same grade and subject hierarchy.' });
    }

    if (!itemText) {
      return res.status(400).json({ error: 'Item text cannot be empty.' });
    }

    await transaction(async (client) => {
      // Acceptance adds the item to the reviewable curriculum registry.
      // Subject approval is a separate Head Teacher/Developer action.
      const linkedParentId = parentId || await resolveParentId(client, candidate);
      const itemRes = await client.query(
        `INSERT INTO curriculum_items
         (source_id, grade, subject, item_type, parent_id, item_text, source_page,
          source_text, key_inquiry_questions, suggested_assessment, learning_resources,
          extra_field_pages, page_range, extraction_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING id`,
        [candidate.source_id, candidate.grade, candidate.subject, itemType, linkedParentId, itemText, candidate.page_no,
          candidate.source_text, serializeLines(candidate.key_inquiry_questions),
          serializeLines(candidate.suggested_assessment), serializeLines(candidate.learning_resources),
          serializePageMap(candidate.extra_field_pages), candidate.page_range, 'dec061']
      );

      // Update candidate status
      await client.query(
        `UPDATE curriculum_candidates
         SET status = 'accepted', proposed_text = $1, reviewed_by = $2, reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $3`,
        [itemText, req.session.user.id, candidateId]
      );
    });

    await logAudit(req.session.user.id, 'accept', 'curriculum_candidates', candidateId, candidate, {
      status: 'accepted',
      item_text: itemText
    });

    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.json({ success: true, message: 'Candidate accepted into curriculum.' });
    }
    res.redirect(`/curriculum/${candidate.source_id}/review?success=` + encodeURIComponent('Item accepted.'));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/candidates/:id/reject
 * Reject candidate.
 */
router.post('/candidates/:id/reject', requireAuth, requireRole('developer', 'head_teacher'), async (req, res, next) => {
  try {
    const candidateId = req.params.id;
    const candidate = await queryOne(`SELECT * FROM curriculum_candidates WHERE id = $1`, [candidateId]);
    if (!candidate) {
      return res.status(404).json({ error: 'Candidate not found.' });
    }

    await query(
      `UPDATE curriculum_candidates
       SET status = 'rejected', reviewed_by = $1, reviewed_at = NOW(), updated_at = NOW()
       WHERE id = $2`,
      [req.session.user.id, candidateId]
    );

    await logAudit(req.session.user.id, 'reject', 'curriculum_candidates', candidateId, candidate, {
      status: 'rejected'
    });

    if (req.headers.accept && req.headers.accept.includes('application/json')) {
      return res.json({ success: true, message: 'Candidate rejected.' });
    }
    res.redirect(`/curriculum/${candidate.source_id}/review?success=` + encodeURIComponent('Candidate rejected.'));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/:grade/:subject/approve
 * Approve all pending items for grade+subject. Developer, HT. Record who and when.
 */
router.post('/:grade/:subject/approve', requireAuth, requireExactRole('developer', 'head_teacher'), async (req, res, next) => {
  try {
    const grade = parseInt(req.params.grade, 10);
    const subject = req.params.subject;

    const result = await transaction(async client => {
      const updated = await client.query(
        `UPDATE curriculum_items
         SET approved_by = $1, approved_at = NOW(), approval_origin = $4, updated_at = NOW()
         WHERE grade = $2 AND LOWER(subject) = LOWER($3) AND superseded_at IS NULL
         RETURNING id`,
        [req.session.user.id, grade, subject, approvalOriginFor(req.session.user)]);
      if (!updated.rowCount) return updated;
      await client.query(
        `INSERT INTO curriculum_approvals (grade, subject, approved_by, approved_at, withdrawn_at, updated_at)
         VALUES ($1, $2, $3, NOW(), NULL, NOW())
         ON CONFLICT (grade, subject) DO UPDATE
         SET approved_by = EXCLUDED.approved_by, approved_at = EXCLUDED.approved_at,
             withdrawn_at = NULL, updated_at = NOW()`,
        [grade, subject, req.session.user.id]);
      return updated;
    });

    await logAudit(req.session.user.id, 'approve_curriculum_subject', 'curriculum_items', null, null, {
      grade,
      subject,
      approved_count: result.rowCount
    });

    res.redirect(`/curriculum/items?grade=${grade}&subject=${encodeURIComponent(subject)}&approved=1`);
  } catch (err) {
    next(err);
  }
});

router.post('/:grade/:subject/withdraw-approval', requireAuth, requireExactRole('developer', 'head_teacher'), async (req, res, next) => {
  try {
    const grade = parseInt(req.params.grade, 10);
    const subject = req.params.subject;
    await transaction(async (client) => {
      await client.query(
        `UPDATE curriculum_items
         SET approved_by = NULL, approved_at = NULL, updated_at = NOW()
         WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND superseded_at IS NULL`, [grade, subject]);
      await client.query(
        `UPDATE curriculum_approvals SET withdrawn_at = NOW(), updated_at = NOW()
         WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND withdrawn_at IS NULL`, [grade, subject]);
    });
    await logAudit(req.session.user.id, 'withdraw_curriculum_approval', 'curriculum_approvals', null, null, { grade, subject });
    res.redirect(`/curriculum/items?grade=${grade}&subject=${encodeURIComponent(subject)}&withdrawn=1`);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/items
 * Show the active week-by-week lesson view; retain the approved-items list as a fallback.
 */
router.get('/items', requireAuth, async (req, res, next) => {
  try {
    const role = req.session.user.role;
    if (['secretary', 'accountant', 'learner', 'parent'].includes(role)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You do not have Phase 2 academic access.', code: 403 });
    }
    const grade = req.query.grade ? parseInt(req.query.grade, 10) : null;
    const subject = req.query.subject ? req.query.subject.trim() : null;
    if (PROGRESS_ROLES.includes(role)) {
      const activeScheme = await queryOne(
        `SELECT id FROM curriculum_schemes
         WHERE status = 'active'
           AND ($1::int IS NULL OR grade = $1)
           AND ($2::text IS NULL OR LOWER(subject) = LOWER($2))
         ORDER BY grade, subject, year DESC
         LIMIT 1`,
        [Number.isInteger(grade) && grade > 0 ? grade : null, subject || null]
      );
      if (activeScheme) {
        const assistantQuery = {
          ...req.query,
          scheme: activeScheme.id,
          term: req.query.term || '1'
        };
        return res.render('curriculum/assistant.njk', await getCurriculumAssistantView(req, assistantQuery));
      }
    }

    let sql = `
      SELECT ci.*, p.full_name as approver_name, parent.item_text as parent_text
      FROM curriculum_items ci
      LEFT JOIN profiles p ON ci.approved_by = p.id
      LEFT JOIN curriculum_items parent ON ci.parent_id = parent.id
      WHERE ci.archived = FALSE
    `;
    const params = [];

    if (grade) {
      params.push(grade);
      sql += ` AND ci.grade = $${params.length}`;
    }
    if (subject) {
      params.push(subject);
      sql += ` AND LOWER(ci.subject) = LOWER($${params.length})`;
    }

    if (!['developer', 'head_teacher'].includes(req.session.user.role)) {
      sql += ' AND ci.approved_at IS NOT NULL AND ci.superseded_at IS NULL';
    }

    sql += ` ORDER BY ci.grade ASC, ci.subject ASC, 
             CASE ci.item_type WHEN 'strand' THEN 1 WHEN 'sub_strand' THEN 2 WHEN 'outcome' THEN 3 ELSE 4 END, 
             ci.item_text ASC`;

    const items = await queryAll(sql, params);
    const subjects = await queryAll(`SELECT DISTINCT subject FROM curriculum_items ORDER BY subject ASC`);
    const grades = await queryAll(`SELECT DISTINCT grade FROM curriculum_items ORDER BY grade ASC`);
    const subjectApproval = grade && subject
      ? await queryOne(`SELECT * FROM curriculum_approvals WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND withdrawn_at IS NULL ORDER BY approved_at DESC LIMIT 1`, [grade, subject])
      : null;

    res.render('curriculum/items.njk', {
      title: 'Approved Curriculum Items',
      items,
      subjects: subjects.map(s => s.subject),
      grades: grades.map(g => g.grade),
      selectedGrade: grade,
      selectedSubject: subject,
      subjectApproval,
      flash_success: req.query.approved ? 'Curriculum items approved successfully.' : req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/ratings/:classId/:subjectId
 * Rate learners per sub-strand. Teacher, Head Teacher, Developer.
 */
router.get('/ratings/:classId/:subjectId', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const { classId, subjectId } = req.params;
    const term = parseInt(req.query.term, 10) || 1;
    const year = parseInt(req.query.year, 10) || getCurrentSchoolYear();

    const targetClass = await queryOne(`SELECT * FROM classes WHERE id = $1`, [classId]);
    const targetSubject = await queryOne(`SELECT * FROM subjects WHERE id = $1`, [subjectId]);

    if (!targetClass || !targetSubject) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Class or Subject not found.' });
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && !await hasTeachingAssignment(req.session.user.id, classId, subjectId)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can rate only your assigned class and subject.', code: 403 });
    }

    // Get sub-strands for this grade and subject
    const subStrands = await queryAll(
      `SELECT * FROM curriculum_items
       WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND item_type = 'sub_strand' AND approved_at IS NOT NULL AND superseded_at IS NULL
       ORDER BY item_text ASC`,
      [targetClass.grade, targetSubject.name]
    );

    // Get learners in class
    const learners = await queryAll(
      `SELECT id, admission_no, full_name
       FROM learners
       WHERE class_id = $1 AND status = 'active'
       ORDER BY admission_no ASC`,
      [classId]
    );

    // Get existing ratings for this class, subject, term, year
    const existingRatings = await queryAll(
      `SELECT learner_id, sub_strand_id, rating
       FROM ratings
       WHERE class_id = $1 AND term = $2 AND year = $3`,
      [classId, term, year]
    );

    // Map: learner_id + '_' + sub_strand_id -> rating
    const ratingMap = {};
    existingRatings.forEach(r => {
      ratingMap[`${r.learner_id}_${r.sub_strand_id}`] = r.rating;
    });

    res.render('curriculum/ratings.njk', {
      title: `Sub-strand Ratings: ${targetClass.name} - ${targetSubject.name}`,
      targetClass,
      targetSubject,
      term,
      year,
      learners,
      subStrands,
      ratingMap,
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/ratings
 * Save ratings (whole class at once). Exceeds/Meets/Approaching/Not yet.
 */
router.post('/ratings', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const { class_id, subject_id } = req.body;
    const term = parseInt(req.body.term, 10) || 1;
    const year = parseInt(req.body.year, 10) || getCurrentSchoolYear();

    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && !await hasTeachingAssignment(req.session.user.id, class_id, subject_id)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can rate only your assigned class and subject.', code: 403 });
    }

    // Body keys: rating_{learnerId}_{subStrandId}
    const ratingsToSave = [];
    for (const [key, val] of Object.entries(req.body)) {
      if (key.startsWith('rating_') && val && ['exceeds', 'meets', 'approaching', 'not_yet'].includes(val)) {
        const parts = key.replace('rating_', '').split('_');
        if (parts.length === 2) {
          const [learnerId, subStrandId] = parts;
          ratingsToSave.push({ learnerId, subStrandId, rating: val });
        }
      }
    }

    if (ratingsToSave.length) {
      const learnerIds = ratingsToSave.map(item => item.learnerId);
      const subStrandIds = ratingsToSave.map(item => item.subStrandId);
      const validRows = await queryAll(
        `SELECT input.learner_id, input.sub_strand_id
         FROM unnest($1::uuid[], $2::uuid[]) AS input(learner_id, sub_strand_id)
         JOIN learners l ON l.id = input.learner_id AND l.class_id = $3 AND l.status = 'active'
         JOIN classes c ON c.id = $3
         JOIN subjects s ON s.id = $4
         JOIN curriculum_items ci ON ci.id = input.sub_strand_id AND ci.grade = c.grade
          AND LOWER(ci.subject) = LOWER(s.name) AND ci.item_type = 'sub_strand' AND ci.approved_at IS NOT NULL AND ci.superseded_at IS NULL`,
        [learnerIds, subStrandIds, class_id, subject_id]
      );
      if (validRows.length !== ratingsToSave.length) {
        return res.status(400).render('error.njk', { title: 'Invalid Rating', message: 'Ratings must match active learners and approved sub-strands for the selected class and subject.', code: 400 });
      }
    }

    if (ratingsToSave.length > 0) {
      await transaction(async (client) => {
        for (const item of ratingsToSave) {
          await client.query(
            `INSERT INTO ratings (learner_id, sub_strand_id, class_id, term, year, rating, rated_by, rated_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
             ON CONFLICT (learner_id, sub_strand_id, term, year)
             DO UPDATE SET rating = EXCLUDED.rating, rated_by = EXCLUDED.rated_by, rated_at = NOW(), updated_at = NOW()`,
            [item.learnerId, item.subStrandId, class_id, term, year, item.rating, req.session.user.id]
          );
        }
      });

      await logAudit(req.session.user.id, 'save_ratings', 'ratings', class_id, null, {
        count: ratingsToSave.length,
        class_id,
        term,
        year
      });
    }

    res.redirect(`/curriculum/ratings/${class_id}/${subject_id}?term=${term}&year=${year}&success=` + encodeURIComponent('Ratings updated successfully.'));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/coverage/:classId
 * Coverage per subject. Teacher marks sub-strands covered.
 */
router.get('/coverage/:classId', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer', 'deputy', 'director'), async (req, res, next) => {
  try {
    const { classId } = req.params;
    const targetClass = await queryOne(`SELECT * FROM classes WHERE id = $1`, [classId]);
    if (!targetClass) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Class not found.' });
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)
        && !await canAccessClass(req.session.user.id, classId)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'You can view coverage only for classes you teach or lead.'
      });
    }

    // Get subjects taught in this class
    const subjects = await queryAll(
      `SELECT DISTINCT s.id, s.name, s.code
       FROM subjects s
       JOIN class_subjects cs ON cs.subject_id = s.id
       WHERE cs.class_id = $1 AND ($2::uuid IS NULL OR cs.teacher_id = $2)
       ORDER BY s.name ASC`,
      [classId, ['teacher', 'senior_teacher'].includes(req.session.user.role) ? req.session.user.id : null]
    );

    const selectedSubjectId = req.query.subject_id || (subjects[0] ? subjects[0].id : null);
    let selectedSubject = null;
    let subStrands = [];
    let coverageEntries = [];

    if (selectedSubjectId) {
      selectedSubject = subjects.find(s => s.id === selectedSubjectId) || null;
      if (selectedSubject) {
        subStrands = await queryAll(
          `SELECT ci.*, parent.item_text as strand_text
           FROM curriculum_items ci
           LEFT JOIN curriculum_items parent ON ci.parent_id = parent.id
           WHERE ci.grade = $1 AND LOWER(ci.subject) = LOWER($2) AND ci.item_type = 'sub_strand' AND ci.approved_at IS NOT NULL AND ci.superseded_at IS NULL
           ORDER BY ci.item_text ASC`,
          [targetClass.grade, selectedSubject.name]
        );

        coverageEntries = await queryAll(
          `SELECT ce.*, p.full_name as teacher_name
           FROM coverage_entries ce
           LEFT JOIN profiles p ON ce.teacher_id = p.id
           WHERE ce.class_id = $1 AND EXISTS (
             SELECT 1 FROM curriculum_items ci WHERE ci.id = ce.sub_strand_id AND LOWER(ci.subject) = LOWER($2) AND ci.approved_at IS NOT NULL AND ci.superseded_at IS NULL
           )`,
          [classId, selectedSubject.name]
        );
      }
    }

    const coverageMap = {};
    coverageEntries.forEach(c => {
      coverageMap[c.sub_strand_id] = c;
    });

    res.render('curriculum/coverage.njk', {
      title: `Curriculum Coverage: ${targetClass.name}`,
      targetClass,
      subjects,
      selectedSubject,
      selectedSubjectId,
      subStrands,
      coverageMap,
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /curriculum/coverage
 * Record coverage with date.
 */
router.post('/coverage', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const { class_id, subject_id, sub_strand_id, covered_on } = req.body;
    const dateVal = covered_on || new Date().toISOString().split('T')[0];

    if (!class_id || !sub_strand_id) {
      return res.redirect(`/curriculum/coverage/${class_id}?error=` + encodeURIComponent('Missing required fields.'));
    }

    const target = await queryOne(
      `SELECT c.grade, s.id AS subject_id, ci.subject
       FROM classes c
       JOIN curriculum_items ci ON ci.id = $2
       JOIN subjects s ON LOWER(s.name) = LOWER(ci.subject)
       WHERE c.id = $1 AND c.grade = ci.grade AND ci.item_type = 'sub_strand' AND ci.approved_at IS NOT NULL AND ci.superseded_at IS NULL`,
      [class_id, sub_strand_id]
    );
    if (!target || String(target.subject_id) !== String(subject_id) ||
        (['teacher', 'senior_teacher'].includes(req.session.user.role) && !await hasTeachingAssignment(req.session.user.id, class_id, subject_id))) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'Coverage can be recorded only for an assigned class and approved subject curriculum.', code: 403 });
    }

    await query(
      `INSERT INTO coverage_entries (class_id, sub_strand_id, teacher_id, covered_on)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (class_id, sub_strand_id, teacher_id)
       DO UPDATE SET covered_on = EXCLUDED.covered_on`,
      [class_id, sub_strand_id, req.session.user.id, dateVal]
    );

    await logAudit(req.session.user.id, 'record_coverage', 'coverage_entries', sub_strand_id, null, {
      class_id,
      sub_strand_id,
      covered_on: dateVal
    });

    res.redirect(`/curriculum/coverage/${class_id}?subject_id=${subject_id}&success=` + encodeURIComponent('Coverage saved.'));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /curriculum/dashboard
 * Head Teacher dashboard. Coverage is derived from actual curriculum progress:
 * confirmed scheme weeks and completed lessons, per class and subject. Where a
 * design or scheme has not been released the row shows "Awaiting approval"
 * instead of a fabricated percentage. Teacher and behind-schedule sections
 * use the same real sources.
 */
router.get('/dashboard', requireAuth, requireRole('head_teacher', 'developer', 'director', 'deputy', 'senior_teacher'), async (req, res, next) => {
  try {
    // Approved curriculum catalogue (kept as the reference baseline).
    const totals = await queryOne(
      `SELECT
        COUNT(*) AS total_items,
        COUNT(CASE WHEN item_type = 'strand' THEN 1 END) AS total_strands,
        COUNT(CASE WHEN item_type = 'sub_strand' THEN 1 END) AS total_sub_strands,
        COUNT(CASE WHEN item_type = 'outcome' THEN 1 END) AS total_outcomes
       FROM curriculum_items WHERE superseded_at IS NULL AND approved_at IS NOT NULL`
    );

    // Confirmed scheme weeks per grade/subject, from approved schemes of work.
    const classSubjects = await queryAll(
      `SELECT
         c.id AS class_id,
         c.name AS class_name,
         c.grade,
         s.id AS subject_id,
         s.name AS subject_name,
         COUNT(DISTINCT sw.id)::int AS total_weeks,
         COUNT(DISTINCT sw.id) FILTER (WHERE sw.taught_confirmed_at IS NOT NULL)::int AS confirmed_weeks,
         MAX(sw.taught_confirmed_at) AS last_week_confirmed_at
       FROM classes c
       JOIN class_subjects cs ON cs.class_id = c.id
       JOIN subjects s ON s.id = cs.subject_id
       LEFT JOIN schemes sch
         ON sch.grade = c.grade AND sch.subject_id = s.id
          AND sch.status = 'approved' AND COALESCE(sch.archived, FALSE) = FALSE
       LEFT JOIN scheme_weeks sw ON sw.scheme_id = sch.id AND COALESCE(sw.archived, FALSE) = FALSE
       GROUP BY c.id, c.name, c.grade, s.id, s.name
       ORDER BY c.grade ASC, c.name ASC, s.name ASC`
    );

    // Lesson completions are user-scoped by RLS. The dashboard needs only
    // school-wide counts, so read the aggregate with the raw pool — no learner
    // or teacher identifiers from the completion rows are exposed.
    const { authQuery } = require('../db/connection');
    const assistantLessonRows = (await authQuery(
      `SELECT csc.id AS scheme_id, csc.grade AS scheme_grade,
              csc.subject AS scheme_subject, csc.year AS scheme_year,
              csc.status AS scheme_status, cl.lesson_id, cl.lesson_type,
              cl.strand, cl.sub_strand, cl.outcomes,
              COUNT(DISTINCT cmp.user_id)::int AS completion_count,
              MAX(cmp.completed_at) AS completed_at
       FROM curriculum_schemes csc
       JOIN curriculum_lessons cl ON cl.scheme_id = csc.id
       LEFT JOIN curriculum_lesson_completions cmp
         ON cmp.scheme_id = cl.scheme_id AND cmp.lesson_id = cl.lesson_id
        AND cmp.delivery_status = 'completed'
       WHERE csc.status = 'active'
       GROUP BY csc.id, csc.grade, csc.subject, csc.year, csc.status,
                cl.lesson_id, cl.lesson_type, cl.strand, cl.sub_strand, cl.outcomes`
    )).rows;
    const coverageStats = buildCoverageStats(classSubjects, assistantLessonRows);
    const coverageGroups = groupCoverageByGrade(coverageStats);

    const behindSchedule = coverageStats.filter(st => !st.awaiting_approval && st.percentage < 40);
    const awaitingApprovalCount = coverageStats.filter(st => st.awaiting_approval).length;
    Object.assign(totals, {
      weeks_confirmed: coverageStats.reduce((sum, st) => sum + st.confirmed_weeks, 0),
      weeks_total: coverageStats.reduce((sum, st) => sum + st.total_weeks, 0),
      lessons_completed: coverageStats.reduce((sum, st) => sum + st.completed_lessons, 0),
      lessons_total: coverageStats.reduce((sum, st) => sum + st.total_lessons, 0),
      awaiting_approval: awaitingApprovalCount,
      class_subjects: coverageStats.length
    });

    // Teacher progress: real coverage entries, schemes and completed lessons.
    const teacherRows = await queryAll(
      `SELECT
         p.id AS teacher_id,
         p.full_name AS teacher_name,
         COUNT(DISTINCT ce.id) AS sub_strands_covered,
         MAX(ce.covered_on) AS last_covered_date,
         COUNT(DISTINCT sch.id) AS schemes_created,
         COUNT(DISTINCT lp.id) AS lesson_plans_created
       FROM profiles p
       LEFT JOIN coverage_entries ce ON ce.teacher_id = p.id AND COALESCE(ce.archived, FALSE) = FALSE
       LEFT JOIN schemes sch ON sch.teacher_id = p.id
       LEFT JOIN lesson_plans lp ON lp.teacher_id = p.id
       WHERE p.role = 'teacher' AND p.status = 'active'
       GROUP BY p.id, p.full_name
       ORDER BY sub_strands_covered DESC, p.full_name ASC`
    );
    const teacherWeeks = await queryAll(
      `SELECT sch.teacher_id,
              COUNT(DISTINCT sw.id)::int AS weeks_confirmed,
              MAX(sw.taught_confirmed_at) AS last_confirmed_at
       FROM schemes sch
       JOIN scheme_weeks sw ON sw.scheme_id = sch.id AND COALESCE(sw.archived, FALSE) = FALSE
       WHERE sw.taught_confirmed_at IS NOT NULL
       GROUP BY sch.teacher_id`
    );
    const teacherLessons = (await authQuery(
      `SELECT cmp.user_id AS teacher_id,
              COUNT(DISTINCT (cmp.scheme_id, cmp.lesson_id))::int AS lessons_completed,
              MAX(cmp.completed_at) AS last_completed_at
       FROM curriculum_lesson_completions cmp
       JOIN curriculum_schemes csc ON csc.id = cmp.scheme_id AND csc.status = 'active'
       JOIN curriculum_lessons cl
         ON cl.scheme_id = cmp.scheme_id AND cl.lesson_id = cmp.lesson_id
       WHERE cmp.delivery_status = 'completed'
         AND cl.lesson_type = 'teaching' AND COALESCE(BTRIM(cl.outcomes), '') <> ''
       GROUP BY cmp.user_id`
    )).rows;
    const weeksByTeacher = new Map(teacherWeeks.map(row => [String(row.teacher_id), row]));
    const lessonsByTeacher = new Map(teacherLessons.map(row => [String(row.teacher_id), row]));
    const teacherProgress = teacherRows.map(row => {
      const weeks = weeksByTeacher.get(String(row.teacher_id)) || {};
      const lessons = lessonsByTeacher.get(String(row.teacher_id)) || {};
      const dates = [row.last_covered_date, weeks.last_confirmed_at, lessons.last_completed_at]
        .filter(Boolean).sort((a, b) => new Date(b) - new Date(a));
      return {
        ...row,
        weeks_confirmed: Number(weeks.weeks_confirmed) || 0,
        lessons_completed: Number(lessons.lessons_completed) || 0,
        last_activity: dates[0] || null
      };
    });

    res.render('curriculum/dashboard.njk', {
      title: 'Academic & Curriculum Coverage Dashboard',
      totals,
      coverageStats,
      coverageGroups,
      behindSchedule,
      teacherProgress
    });
  } catch (err) {
    next(err);
  }
});

/** DEC-058: Director audit view of archived curriculum records. */
router.get('/archive', requireAuth, requireRole('director'), async (req, res, next) => {
  try {
    const tables = ['curriculum_sources', 'curriculum_items', 'schemes', 'scheme_weeks', 'lesson_plans', 'coverage_entries'];
    const counts = {};
    for (const table of tables) {
      const row = await queryOne(
        `SELECT COUNT(*) FILTER (WHERE archived)::int AS archived, COUNT(*)::int AS total FROM ${table}`
      );
      counts[table] = { archived: Number(row.archived), total: Number(row.total) };
    }
    const schemeCounts = await queryOne(
      `SELECT COUNT(*) FILTER (WHERE status = 'archived')::int AS archived,
              COUNT(*)::int AS total
       FROM curriculum_schemes`
    );
    counts.curriculum_schemes = {
      archived: Number(schemeCounts.archived),
      total: Number(schemeCounts.total)
    };
    const lessonCounts = await queryOne(
      `SELECT COUNT(*) FILTER (WHERE cs.status = 'archived')::int AS archived,
              COUNT(cl.id)::int AS total
       FROM curriculum_lessons cl
       JOIN curriculum_schemes cs ON cs.id = cl.scheme_id`
    );
    counts.curriculum_lessons = {
      archived: Number(lessonCounts.archived),
      total: Number(lessonCounts.total)
    };
    const recent = await queryAll(
      `SELECT 'schemes' AS table_name, id, archived_at, archived_reason FROM schemes WHERE archived=TRUE
       UNION ALL
       SELECT 'curriculum_sources', id, archived_at, archived_reason FROM curriculum_sources WHERE archived=TRUE
       UNION ALL
       SELECT 'curriculum_schemes', id, archived_at, archived_reason FROM curriculum_schemes WHERE status='archived'
       ORDER BY archived_at DESC LIMIT 50`
    );
    res.render('curriculum/archive.njk', { title: 'Archived Curriculum', counts, recent });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
