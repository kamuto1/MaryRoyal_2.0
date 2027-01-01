const express = require('express');
const router = express.Router();
const path = require('path');
const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const { getSchoolIdentity, getSchoolCrestFilePath } = require('../lib/school-identity');
const multer = require('multer');
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole, requireExactRole, logAudit, hasTeachingAssignment } = require('../middleware/auth');
const { createNotification, notifyRoles } = require('../lib/notifications');
const { storedPdfPath, renderPdfPage } = require('../lib/pdf-page-renderer');
const { getCurrentSchoolYear } = require('../lib/school-year');
const fileStorage = require('../lib/file-storage');
const { gradeLabel } = require('../lib/grade-label');

const DOCUMENT_ROLES = ['teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'];
const DOCUMENT_UPLOAD_ROLES = ['developer', 'head_teacher', 'deputy', 'senior_teacher', 'director'];
const DOCUMENT_REVIEW_ROLES = ['deputy', 'senior_teacher', 'head_teacher'];
const schemePdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.originalname.toLowerCase().endsWith('.pdf')) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF scheme documents are permitted.'));
    }
  }
});

const SCHEME_PDF_MAX_BYTES = 30 * 1024 * 1024;

function normalizeSchemePdfMetadata(body = {}) {
  const grade = Number(body.grade);
  const term = Number(body.term);
  const year = Number(body.year);
  const subject = String(body.subject || '').trim();
  const fileName = path.basename(String(body.fileName || ''));
  const fileSize = Number(body.fileSize);
  const fileHash = String(body.fileHash || '').toLowerCase();
  if (!Number.isInteger(grade) || grade < 0 || grade > 9
      || !Number.isInteger(term) || term < 1 || term > 3
      || !Number.isInteger(year) || year < 2000 || year > 2100
      || !subject || subject.length > 120
      || !fileName || !/\.pdf$/i.test(fileName)
      || !Number.isSafeInteger(fileSize) || fileSize < 5 || fileSize > SCHEME_PDF_MAX_BYTES
      || !/^[a-f0-9]{64}$/.test(fileHash)) return null;
  return { grade, term, year, subject, fileName, fileSize, fileHash };
}

function schemePdfUploadProof(userId, filePath, metadata) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('Session signing is not configured.');
  const payload = JSON.stringify([userId, filePath, metadata.grade, metadata.subject,
    metadata.term, metadata.year, metadata.fileName, metadata.fileSize, metadata.fileHash]);
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function matchesProof(actual, expected) {
  if (!/^[a-f0-9]{64}$/i.test(String(actual || ''))) return false;
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

async function saveCurrentSchemePdf(metadata, filePath, userId) {
  const title = `${gradeLabel(metadata.grade)} ${metadata.subject} · Term ${metadata.term} · ${metadata.year}`;
  return transaction(async (client) => {
    const duplicate = await client.query(
      `SELECT id FROM curriculum_scheme_documents
       WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND term = $3 AND year = $4
         AND file_hash = $5 AND superseded_at IS NULL
       LIMIT 1`,
      [metadata.grade, metadata.subject, metadata.term, metadata.year, metadata.fileHash]
    );
    if (duplicate.rows[0]) {
      const error = new Error('This exact scheme PDF is already available for that grade, subject, term and year.');
      error.code = 'DUPLICATE_SCHEME_PDF';
      throw error;
    }
    await client.query(
      `UPDATE curriculum_scheme_documents
       SET superseded_at = NOW(), purge_after = NOW() + INTERVAL '30 days', updated_at = NOW()
       WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND term = $3 AND year = $4
         AND superseded_at IS NULL`,
      [metadata.grade, metadata.subject, metadata.term, metadata.year]
    );
    const inserted = await client.query(
      `INSERT INTO curriculum_scheme_documents
       (grade, subject, term, year, title, file_name, file_path, file_hash, file_size, uploaded_by, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending')
       RETURNING id`,
      [metadata.grade, metadata.subject, metadata.term, metadata.year, title, metadata.fileName,
        filePath, metadata.fileHash, metadata.fileSize, userId]
    );
    return inserted.rows[0];
  });
}

/**
 * GET /schemes
 * List teacher's schemes of work. Teacher, Head Teacher, Developer.
 */
router.get('/', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer', 'deputy', 'director'), async (req, res, next) => {
  try {
    const role = req.session.user.role;
    const isTeacher = role === 'teacher';
    const gradeValue = Number.parseInt(req.query.grade, 10);
    const termValue = Number.parseInt(req.query.term, 10);
    const yearValue = Number.parseInt(req.query.year, 10);
    const documentFilters = {
      grade: Number.isInteger(gradeValue) && gradeValue >= 0 && gradeValue <= 9 ? gradeValue : null,
      term: Number.isInteger(termValue) && termValue >= 1 && termValue <= 3 ? termValue : null,
      year: Number.isInteger(yearValue) && yearValue >= 2000 && yearValue <= 2100 ? yearValue : null,
      subject: String(req.query.subject || '').trim().slice(0, 120)
    };
    let sql = `
      SELECT s.*, sub.name AS subject_name, c.name AS class_name, p.full_name AS teacher_name,
        (SELECT COUNT(*) FROM scheme_weeks sw WHERE sw.scheme_id = s.id) AS week_count
      FROM schemes s
      JOIN subjects sub ON s.subject_id = sub.id
      JOIN classes c ON s.class_id = c.id
      JOIN profiles p ON s.teacher_id = p.id
      WHERE s.archived = FALSE
    `;
    const params = [];

    if (isTeacher) {
      params.push(req.session.user.id);
      sql += ` AND s.teacher_id = $1`;
    } else if (role === 'senior_teacher') {
      params.push(req.session.user.id);
      sql += ` AND (s.teacher_id = $1 OR s.status IN ('submitted', 'pending_approval'))`;
    }

    sql += ` ORDER BY (s.status IN ('submitted', 'pending_approval')) DESC,
      s.year DESC, s.term DESC, s.created_at DESC`;
    const schemes = await queryAll(sql, params);

    const documentClauses = [];
    const documentParams = [];
    if (role === 'teacher') {
      documentParams.push(req.session.user.id);
      documentClauses.push(`(status = 'approved' OR uploaded_by = $1)`);
    }
    for (const [field, column] of [['grade', 'grade'], ['term', 'term'], ['year', 'year']]) {
      if (documentFilters[field] !== null) {
        documentParams.push(documentFilters[field]);
        documentClauses.push(`${column} = $${documentParams.length}`);
      }
    }
    if (documentFilters.subject) {
      documentParams.push(`%${documentFilters.subject}%`);
      documentClauses.push(`LOWER(subject) LIKE LOWER($${documentParams.length})`);
    }
    const schemeDocuments = await queryAll(
      `SELECT id, grade, subject, term, year, title, file_name, file_size, created_at,
              status, uploaded_by
       FROM curriculum_scheme_documents
       WHERE superseded_at IS NULL
       ${documentClauses.length ? `AND ${documentClauses.join(' AND ')}` : ''}
       ORDER BY grade, subject, year DESC, term, created_at DESC`,
      documentParams
    );

    res.render('schemes/list.njk', {
      title: 'Schemes of Work',
      schemes,
      schemeDocuments,
      documentFilters,
      canUploadSchemePdf: DOCUMENT_UPLOAD_ROLES.includes(role),
      canReviewDocuments: DOCUMENT_REVIEW_ROLES.includes(role),
      pendingDocumentCount: schemeDocuments.filter(document => document.status === 'pending').length,
      pendingCount: schemes.filter(scheme => ['submitted', 'pending_approval'].includes(scheme.status)).length,
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

// A bare /schemes/documents is a library index, not a scheme id.
router.get('/documents', requireAuth, requireRole(...DOCUMENT_ROLES), (req, res) => res.redirect('/schemes'));

router.get('/documents/upload', requireAuth, requireExactRole(...DOCUMENT_UPLOAD_ROLES), (req, res) => {
  res.render('schemes/upload-document.njk', {
    title: 'Upload Scheme of Work PDF',
    currentYear: getCurrentSchoolYear(),
    values: {},
    flash_error: req.query.error,
    flash_success: req.query.success
  });
});

// Create a short-lived signed storage URL so large PDFs bypass the Vercel
// Function request body limit and upload directly into the private bucket.
router.post('/documents/upload/sign', requireAuth, requireExactRole(...DOCUMENT_UPLOAD_ROLES), async (req, res) => {
  const metadata = normalizeSchemePdfMetadata(req.body);
  if (!metadata) return res.status(400).json({ error: 'Check the grade, subject, term, year and PDF. Files must be valid PDFs under 30 MB.' });
  try {
    const safeName = metadata.fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'scheme.pdf';
    const filePath = `/uploads/scheme-work/${Date.now()}-${crypto.randomBytes(12).toString('hex')}-${safeName}`;
    const signedUpload = await fileStorage.createSignedUploadUrl(filePath);
    return res.json({ signedUrl: signedUpload.signedUrl, filePath,
      proof: schemePdfUploadProof(req.session.user.id, filePath, metadata) });
  } catch (err) {
    const reference = 'MRS-PDF-' + Date.now().toString(36).toUpperCase();
    console.error(reference, 'Could not create signed scheme PDF upload URL', err);
    return res.status(503).json({ error: `PDF storage is unavailable. Please try again later. Quote ${reference} if this continues.` });
  }
});

router.post('/documents/upload/complete', requireAuth, requireExactRole(...DOCUMENT_UPLOAD_ROLES), async (req, res) => {
  const metadata = normalizeSchemePdfMetadata(req.body);
  const filePath = String(req.body.filePath || '').replace(/\\/g, '/');
  const proof = String(req.body.proof || '');
  if (!metadata || !/^\/uploads\/scheme-work\/[A-Za-z0-9._-]+\.pdf$/i.test(filePath)) {
    return res.status(400).json({ error: 'The upload details are incomplete. Please choose the PDF and try again.' });
  }
  let expectedProof;
  try {
    expectedProof = schemePdfUploadProof(req.session.user.id, filePath, metadata);
  } catch (err) {
    return res.status(503).json({ error: 'PDF upload verification is not configured. Contact the system developer.' });
  }
  if (!matchesProof(proof, expectedProof)) return res.status(403).json({ error: 'This upload session expired. Please start the upload again.' });

  let savedDocument = false;
  try {
    const stored = await fileStorage.objectInfo(filePath);
    if (!stored || stored.size !== metadata.fileSize
        || (stored.contentType && stored.contentType !== 'application/pdf')) {
      return res.status(400).json({ error: 'The PDF did not finish uploading. Please try again.' });
    }
    const document = await saveCurrentSchemePdf(metadata, filePath, req.session.user.id);
    savedDocument = true;
    try {
      await logAudit(req.session.user.id, 'upload_scheme_pdf', 'curriculum_scheme_documents', document.id, null, {
        grade: metadata.grade, subject: metadata.subject, term: metadata.term, year: metadata.year,
        file_name: metadata.fileName, file_hash: metadata.fileHash
      });
    } catch (auditError) {
      console.error('Scheme PDF upload audit failed', document.id, auditError);
    }
    try {
      await notifyRoles(DOCUMENT_REVIEW_ROLES, 'schemes',
        `A ${gradeLabel(metadata.grade)} ${metadata.subject} Term ${metadata.term} scheme PDF was uploaded by ${req.session.user.full_name} and is awaiting approval.`,
        req.session.user.id);
    } catch (notificationError) {
      console.error('Scheme PDF upload notification failed', document.id, notificationError);
    }
    return res.json({ success: true, redirect: `/schemes?success=${encodeURIComponent('Scheme PDF uploaded and sent for academic approval.')}` });
  } catch (err) {
    if (!savedDocument) await fileStorage.remove(fileStorage.keyFromUploadPath(filePath)).catch(() => {});
    const reference = 'MRS-PDF-' + Date.now().toString(36).toUpperCase();
    console.error(reference, 'Could not register uploaded scheme PDF', err);
    if (err.code === '23505' || err.code === 'DUPLICATE_SCHEME_PDF') return res.status(409).json({ error: 'This exact scheme PDF is already available for that grade, subject, term and year.' });
    return res.status(500).json({ error: `The PDF reached storage but could not be added to the scheme library. Quote ${reference} if this continues.` });
  }
});

router.post('/documents/upload', requireAuth, requireExactRole(...DOCUMENT_UPLOAD_ROLES), (req, res, next) => {
  schemePdfUpload.single('scheme_pdf')(req, res, err => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? 'The PDF is larger than the 30 MB limit.'
      : err.message;
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).render('schemes/upload-document.njk', {
      title: 'Upload Scheme of Work PDF',
      currentYear: getCurrentSchoolYear(),
      values: req.body,
      flash_error: message,
      flash_success: null
    });
  });
}, async (req, res, next) => {
  let storedPath = null;
  let storedInDatabase = false;
  const renderError = (status, message) => {
    return res.status(status).render('schemes/upload-document.njk', {
      title: 'Upload Scheme of Work PDF',
      currentYear: getCurrentSchoolYear(),
      values: req.body,
      flash_error: message,
      flash_success: null
    });
  };

  if (!req.file) return renderError(400, 'Choose a scheme PDF to upload.');

  const grade = Number(req.body.grade);
  const term = Number(req.body.term);
  const year = Number(req.body.year);
  const subject = String(req.body.subject || '').trim();
  if (String(req.body.grade ?? '').trim() === '' || String(req.body.term ?? '').trim() === ''
    || String(req.body.year ?? '').trim() === ''
    || !Number.isInteger(grade) || grade < 0 || grade > 9
      || !Number.isInteger(term) || term < 1 || term > 3
      || !Number.isInteger(year) || year < 2000 || year > 2100
      || !subject || subject.length > 120) {
    return renderError(400, 'Choose a valid grade, subject, term and year.');
  }

  try {
    const bytes = req.file.buffer;
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return renderError(400, 'The selected file is not a valid PDF document.');
    }
    const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
    const safeName = path.basename(req.file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'scheme.pdf';
    const filePath = `/uploads/scheme-work/${Date.now()}-${crypto.randomBytes(8).toString('hex')}-${safeName}`;
    storedPath = filePath;
    await fileStorage.uploadPath(filePath, bytes, 'application/pdf');
    const metadata = { grade, subject, term, year, fileName: req.file.originalname,
      fileSize: req.file.size, fileHash };
    const document = await saveCurrentSchemePdf(metadata, filePath, req.session.user.id);
    storedInDatabase = true;
    // The PDF and its database record are committed at this point. Keep
    // secondary audit/notification failures from making a successful upload
    // look as though it failed (and prompting a duplicate retry).
    try {
      await logAudit(req.session.user.id, 'upload_scheme_pdf', 'curriculum_scheme_documents', document.id, null, {
        grade, subject, term, year, file_name: req.file.originalname, file_hash: fileHash
      });
    } catch (auditError) {
      console.error('Scheme PDF upload audit failed', document.id, auditError);
    }
    try {
      await notifyRoles(DOCUMENT_REVIEW_ROLES, 'schemes',
        `A ${gradeLabel(grade)} ${subject} Term ${term} scheme PDF was uploaded by ${req.session.user.full_name} and is awaiting approval.`,
        req.session.user.id);
    } catch (notificationError) {
      console.error('Scheme PDF upload notification failed', document.id, notificationError);
    }
    res.redirect(`/schemes?success=${encodeURIComponent('Scheme PDF uploaded and sent for academic approval.')}`);
  } catch (err) {
    if (storedPath && !storedInDatabase) {
      await fileStorage.remove(fileStorage.keyFromUploadPath(storedPath)).catch(() => {});
    }
    if (err.code === '23505' || err.code === 'DUPLICATE_SCHEME_PDF') {
      return res.status(409).render('schemes/upload-document.njk', {
        title: 'Upload Scheme of Work PDF',
        currentYear: getCurrentSchoolYear(),
        values: req.body,
        flash_error: 'This exact scheme PDF is already available for that grade, subject, term and year.',
        flash_success: null
      });
    }
    const reference = 'MRS-PDF-' + Date.now().toString(36).toUpperCase();
    console.error(reference, 'Scheme PDF upload failed', err);
    let message = 'The PDF could not be saved. Please try again.';
    const detail = String(err.message || '').toLowerCase();
    if (detail.includes('storage is not configured') || detail.includes('bucket not found')) {
      message = 'PDF storage is not available right now. Contact the system developer and quote ' + reference + '.';
    } else if (err.statusCode === '413' || err.status === 413 || detail.includes('file size') || detail.includes('payload too large')) {
      message = 'This PDF is larger than the storage limit. Reduce its size and try again. Quote ' + reference + ' if it continues.';
    } else {
      message += ' Quote ' + reference + ' if the problem continues.';
    }
    return renderError(500, message);
  }
});

router.get('/documents/:documentId/preview-url', requireAuth, requireRole(...DOCUMENT_ROLES), async (req, res, next) => {
  try {
    const document = await queryOne(
      `SELECT file_path FROM curriculum_scheme_documents
       WHERE id = $1 AND superseded_at IS NULL
         AND ($2::text <> 'teacher' OR status = 'approved' OR uploaded_by = $3)`,
      [req.params.documentId, req.session.user.role, req.session.user.id]
    );
    const filePath = storedPdfPath(document);
    if (!filePath) return res.sendStatus(404);
    const url = await fileStorage.createSignedDownloadUrl(filePath, 3600);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.json({ url });
  } catch (err) {
    next(err);
  }
});

router.get('/documents/:documentId/file', requireAuth, requireRole(...DOCUMENT_ROLES), async (req, res, next) => {
  try {
    const document = await queryOne(
      `SELECT file_path, file_name FROM curriculum_scheme_documents
       WHERE id = $1 AND superseded_at IS NULL
         AND ($2::text <> 'teacher' OR status = 'approved' OR uploaded_by = $3)`,
      [req.params.documentId, req.session.user.role, req.session.user.id]
    );
    const storedPath = String(document?.file_path || '').replace(/\\/g, '/');
    if (!document || !/^\/?uploads\/scheme-work\/[A-Za-z0-9._-]+\.pdf$/i.test(storedPath)) {
      return res.sendStatus(404);
    }
    const fileKey = fileStorage.keyFromUploadPath(storedPath);
    if (!fileKey || !fileKey.startsWith('uploads/scheme-work/')) return res.sendStatus(404);
    res.setHeader('Cache-Control', 'private, no-store');
    const downloadName = path.basename(document.file_name).replace(/[\r\n"\\]/g, '_');
    const url = await fileStorage.createSignedDownloadUrl(fileKey, 3600, {
      download: req.query.download === '1' ? downloadName : false
    });
    return res.redirect(302, url);
  } catch (err) {
    next(err);
  }
});

/** A PDF page rendered as an image — works in every mobile browser. */
router.get('/documents/:documentId/page/:page', requireAuth, requireRole(...DOCUMENT_ROLES), async (req, res, next) => {
  try {
    const document = await queryOne(
      `SELECT file_path FROM curriculum_scheme_documents
       WHERE id = $1 AND superseded_at IS NULL
         AND ($2::text <> 'teacher' OR status = 'approved' OR uploaded_by = $3)`,
      [req.params.documentId, req.session.user.role, req.session.user.id]
    );
    const filePath = storedPdfPath(document);
    if (!filePath) return res.sendStatus(404);
    const png = await renderPdfPage(filePath, req.params.page, 1.25);
    res.type('png').setHeader('Cache-Control', 'private, max-age=3600').send(png);
  } catch (err) {
    next(err);
  }
});

router.get('/documents/:documentId', requireAuth, requireRole(...DOCUMENT_ROLES), async (req, res, next) => {
  try {
    const document = await queryOne(
      `SELECT d.id, d.grade, d.subject, d.term, d.year, d.title, d.file_name, d.file_size, d.file_path,
              d.created_at, d.status, d.uploaded_by, d.approved_by, d.approved_at, d.approval_comment,
              uploader.full_name AS uploader_name, approver.full_name AS approver_name
       FROM curriculum_scheme_documents d
       JOIN profiles uploader ON uploader.id = d.uploaded_by
       LEFT JOIN profiles approver ON approver.id = d.approved_by
       WHERE d.id = $1
         AND d.superseded_at IS NULL
         AND ($2::text <> 'teacher' OR d.status = 'approved' OR d.uploaded_by = $3)`,
      [req.params.documentId, req.session.user.role, req.session.user.id]
    );
    if (!document) {
      return res.status(404).render('error.njk', {
        title: 'Scheme PDF not found', code: 404,
        message: 'This scheme PDF is not available.'
      });
    }
    res.render('schemes/document.njk', {
      title: document.title,
      document,
      canReviewDocument: DOCUMENT_REVIEW_ROLES.includes(req.session.user.role)
        && document.status === 'pending'
        && document.uploaded_by !== req.session.user.id,
      flash: req.query.flash || '',
      flash_success: req.query.success
    });
  } catch (err) {
    next(err);
  }
});

router.post('/documents/:documentId/approve', requireAuth, requireRole(...DOCUMENT_REVIEW_ROLES), async (req, res, next) => {
  try {
    const document = await queryOne(
      `UPDATE curriculum_scheme_documents
       SET status = 'approved', approved_by = $2, approved_at = NOW(),
           approval_comment = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'pending' AND superseded_at IS NULL AND uploaded_by <> $2
       RETURNING id, uploaded_by, title`,
      [req.params.documentId, req.session.user.id]
    );
    if (!document) {
      return res.status(409).render('error.njk', {
        title: 'Scheme PDF not awaiting review', code: 409,
        message: 'This scheme PDF cannot be approved by its uploader or is no longer pending.'
      });
    }
    await logAudit(req.session.user.id, 'approve', 'curriculum_scheme_documents', document.id, { status: 'pending' }, { status: 'approved' });
    await createNotification(document.uploaded_by, 'schemes', `Scheme PDF approved: ${document.title}`);
    res.redirect(`/schemes/documents/${document.id}?flash=approved`);
  } catch (err) {
    next(err);
  }
});

router.post('/documents/:documentId/return', requireAuth, requireRole(...DOCUMENT_REVIEW_ROLES), async (req, res, next) => {
  try {
    const comment = String(req.body.comment || '').trim().slice(0, 1000);
    if (!comment) {
      return res.status(400).render('error.njk', {
        title: 'Feedback required', code: 400,
        message: 'Add a reason when returning a scheme PDF for changes.'
      });
    }
    const document = await queryOne(
      `UPDATE curriculum_scheme_documents
       SET status = 'returned', approved_by = $2, approved_at = NOW(),
           approval_comment = $3, updated_at = NOW()
       WHERE id = $1 AND status = 'pending' AND superseded_at IS NULL AND uploaded_by <> $2
       RETURNING id, uploaded_by, title`,
      [req.params.documentId, req.session.user.id, comment]
    );
    if (!document) {
      return res.status(409).render('error.njk', {
        title: 'Scheme PDF not awaiting review', code: 409,
        message: 'This scheme PDF cannot be returned by its uploader or is no longer pending.'
      });
    }
    await logAudit(req.session.user.id, 'return', 'curriculum_scheme_documents', document.id, { status: 'pending' }, { status: 'returned', comment });
    await createNotification(document.uploaded_by, 'schemes', `Scheme PDF returned: ${document.title} — ${comment}`);
    res.redirect(`/schemes/documents/${document.id}?success=${encodeURIComponent('Scheme PDF returned with feedback.')}`);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /schemes/create
 * Form to select subject, grade, term, class. Teacher.
 */
router.get('/create', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const classes = ['teacher', 'senior_teacher'].includes(req.session.user.role)
      ? await queryAll(`SELECT DISTINCT c.* FROM classes c JOIN class_subjects cs ON cs.class_id = c.id WHERE cs.teacher_id = $1 ORDER BY c.grade,c.name`, [req.session.user.id])
      : await queryAll(`SELECT * FROM classes ORDER BY grade ASC, name ASC`);
    const subjects = ['teacher', 'senior_teacher'].includes(req.session.user.role)
      ? await queryAll(`SELECT DISTINCT s.* FROM subjects s JOIN class_subjects cs ON cs.subject_id = s.id WHERE cs.teacher_id = $1 ORDER BY s.name`, [req.session.user.id])
      : await queryAll(`SELECT * FROM subjects ORDER BY name ASC`);

    res.render('schemes/create.njk', {
      title: 'Create Scheme of Work',
      classes,
      subjects,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /schemes/create
 * Build scheme from approved curriculum (weeks, sub-strands, outcomes, resources).
 * Planning text is generated from approved curriculum and deterministic templates.
 */
router.post('/create', requireAuth, requireRole('teacher', 'senior_teacher', 'deputy', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const { class_id, subject_id, term, year, num_weeks } = req.body;
    const termNum = Number.parseInt(term, 10);
    const yearNum = Number.parseInt(year, 10);
    const weeksCount = Number.parseInt(num_weeks, 10);
    const lessonsPerWeek = Number.parseInt(req.body.lessons_per_week, 10);

    const targetClass = await queryOne(`SELECT * FROM classes WHERE id = $1`, [class_id]);
    const targetSubject = await queryOne(`SELECT * FROM subjects WHERE id = $1`, [subject_id]);

    if (!targetClass || !targetSubject) {
      return res.redirect('/schemes/create?error=' + encodeURIComponent('Class and Subject must be selected.'));
    }
    if (!Number.isInteger(termNum) || termNum < 1 || termNum > 3
        || !Number.isInteger(yearNum) || yearNum < 2000 || yearNum > 2200
        || !Number.isInteger(weeksCount) || weeksCount < 1
        || !Number.isInteger(lessonsPerWeek) || lessonsPerWeek < 1) {
      return res.redirect('/schemes/create?error=' + encodeURIComponent('Enter the verified teaching weeks for this term and the weekly lesson allocation.'));
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && !await hasTeachingAssignment(req.session.user.id, class_id, subject_id)) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'Schemes can be created only for your assigned class and subject.', code: 403 });
    }

    // Get approved curriculum items for this grade and subject
    const subStrands = await queryAll(
      `SELECT ci.*, parent.item_text AS strand_text
       FROM curriculum_items ci
       LEFT JOIN curriculum_items parent ON parent.id = ci.parent_id
       WHERE ci.grade = $1 AND LOWER(ci.subject) = LOWER($2) AND ci.item_type = 'sub_strand' AND ci.approved_at IS NOT NULL AND ci.superseded_at IS NULL
       ORDER BY parent.node_number NULLS LAST, parent.item_text ASC,
                ci.node_number NULLS LAST, ci.source_page ASC, ci.item_text ASC`,
      [targetClass.grade, targetSubject.name]
    );

    // Get learning outcomes for each sub-strand
    const allOutcomes = await queryAll(
      `SELECT * FROM curriculum_items
       WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND item_type = 'outcome' AND approved_at IS NOT NULL AND superseded_at IS NULL`,
      [targetClass.grade, targetSubject.name]
    );

    if (!subStrands.length) {
      return res.redirect('/schemes/create?error=' + encodeURIComponent('No approved curriculum is available for this class and subject.'));
    }
    const subStrandIdsWithOutcomes = new Set(allOutcomes.map(outcome => outcome.parent_id));
    const planableSubStrands = subStrands.filter(subStrand => subStrandIdsWithOutcomes.has(subStrand.id));
    if (!planableSubStrands.length) {
      return res.redirect('/schemes/create?error=' + encodeURIComponent('The approved sub-strands have no approved learning outcomes yet.'));
    }
    const unapprovedOutcomes = await queryAll(
      `SELECT item_text FROM curriculum_items
       WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND item_type = 'outcome' AND approved_at IS NULL AND superseded_at IS NULL`,
      [targetClass.grade, targetSubject.name]
    );

    // Create scheme in a transaction
    let newSchemeId = null;
    let depthError = null;
    try {
      await transaction(async (client) => {
        const schemeRes = await client.query(
          `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'draft')
           RETURNING id`,
          [req.session.user.id, subject_id, class_id, targetClass.grade, termNum, yearNum]
        );
      newSchemeId = schemeRes.rows[0].id;

      // Populate weeks from sub-strands
      for (let w = 1; w <= weeksCount; w++) {
        const subStrand = planableSubStrands[(w - 1) % planableSubStrands.length];
        let outcomesText = 'By the end of the week, the learner should be able to demonstrate understanding of key concepts.';
        const resources = ['KICD Curriculum Designs for this grade and subject', 'Standard course textbook', 'Charts, flashcards and classroom realia'];
        const activities = ['Teacher-guided exploration of the approved outcomes', 'Group discussion and question-and-answer', 'Practical learner tasks using local materials'];
        const questions = ['What do you observe?', 'Why does this happen?', 'How can you apply this at home?'];
        const assessments = ['Answer the week’s key inquiry questions orally', 'Complete the practical task from the approved outcomes', 'Explain one example to a peer'];
        let thinNotice = '';
        let aiDrafted = false;

        if (subStrand) {
          // Find outcomes belonging to this sub-strand (approved only).
          const matchedOutcomes = allOutcomes.filter(o => o.parent_id === subStrand.id);
          if (matchedOutcomes.length > 0) {
            outcomesText = matchedOutcomes.map((o, idx) => `${idx + 1}. ${o.item_text}`).join('\n');
            if (matchedOutcomes.length < 3) {
              thinNotice = `Notice: only ${matchedOutcomes.length} approved outcome(s) exist for ${subStrand.item_text}. Showing those that exist.`;
            }
          }

        }

        const sections = [outcomesText, activities.join('\n'), resources.join('\n'), questions.join('\n'), assessments.join('\n')];
        if (sections.some(section => section.split('\n').filter(l => l.trim()).length < 3)) {
          throw new Error(`Week ${w} has fewer than 3 items in a required section after regeneration; saving is blocked.`);
        }

        await client.query(
          `INSERT INTO scheme_weeks (scheme_id, week_number, sub_strand_id, learning_outcomes, suggested_resources, activities, assessment, key_inquiry_questions, ai_drafted)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [newSchemeId, w, subStrand ? subStrand.id : null,
           outcomesText + (thinNotice ? '\n' + thinNotice : ''),
           resources.join('\n'), activities.join('\n'), assessments.join('\n'), questions.join('\n'), aiDrafted]
        );
      }
    });
    } catch (err) {
      if (/fewer than 3 items/.test(err.message)) depthError = err.message;
      else throw err;
    }
    if (depthError) {
      return res.redirect('/schemes/create?error=' + encodeURIComponent(depthError + ' No draft was saved. Review the approved curriculum and try again.'));
    }

    await logAudit(req.session.user.id, 'create', 'schemes', newSchemeId, null, {
      class_id,
      subject_id,
      term: termNum,
      year: yearNum,
      weeks: weeksCount,
      lessons_per_week: lessonsPerWeek
    });

    res.redirect(`/schemes/${newSchemeId}?success=` + encodeURIComponent('Scheme of Work draft created successfully.'));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /schemes/:id
 * View scheme with weeks.
 */
router.get('/:id', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer', 'deputy'), async (req, res, next) => {
  try {
    const schemeId = req.params.id;
    const scheme = await queryOne(
      `SELECT s.*, sub.name AS subject_name, c.name AS class_name, p.full_name AS teacher_name
       FROM schemes s
       JOIN subjects sub ON s.subject_id = sub.id
       JOIN classes c ON s.class_id = c.id
       JOIN profiles p ON s.teacher_id = p.id
       WHERE s.id = $1`,
      [schemeId]
    );

    if (!scheme) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Scheme of Work not found.' });
    }
    if (req.session.user.role === 'teacher' && scheme.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can view only your own schemes.', code: 403 });
    }
    if (req.session.user.role === 'senior_teacher'
      && scheme.teacher_id !== req.session.user.id
      && !['submitted', 'pending_approval'].includes(scheme.status)) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'You can review submitted schemes and view your own work.'
      });
    }

    const weeks = await queryAll(
      `SELECT sw.*, ci.item_text AS sub_strand_name, parent.item_text AS strand_name
       FROM scheme_weeks sw
       LEFT JOIN curriculum_items ci ON sw.sub_strand_id = ci.id
       LEFT JOIN curriculum_items parent ON ci.parent_id = parent.id
       WHERE sw.scheme_id = $1
       ORDER BY sw.week_number ASC`,
      [schemeId]
    );

    res.render('schemes/view.njk', {
      title: `Scheme of Work: ${scheme.subject_name} - Grade ${scheme.grade}`,
      scheme,
      weeks,
      isOwner: req.session.user.id === scheme.teacher_id,
      canReview: ['deputy', 'senior_teacher', 'head_teacher', 'developer'].includes(req.session.user.role),
      hasShortfalls: weeks.some(w => {
        try {
          const data = typeof w.columns_json === 'string' ? JSON.parse(w.columns_json) : (w.columns_json || {});
          return (data.shortfalls || []).length > 0;
        } catch (_) { return false; }
      }),
      flash_success: req.query.success,
      flash_error: req.query.error
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /schemes/:id/save
 * Save scheme (Draft -> Saved). Printable when Saved.
 */
router.post('/:id/save', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const schemeId = req.params.id;
    const scheme = await queryOne(`SELECT * FROM schemes WHERE id = $1`, [schemeId]);

    if (!scheme) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Scheme not found.' });
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && (scheme.teacher_id !== req.session.user.id ||
        !await hasTeachingAssignment(req.session.user.id, scheme.class_id, scheme.subject_id))) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can save only your own schemes for assigned classes and subjects.', code: 403 });
    }
    if (!['draft', 'saved', 'returned'].includes(scheme.status)) {
      return res.status(403).render('error.njk', {
        title: 'Document locked', code: 403,
        message: 'Only draft, saved, or returned schemes can be edited. Submitted schemes must be reviewed or returned.'
      });
    }

    // Process editable fields for each week
    await transaction(async (client) => {
      // Week-scoped fields share an ID suffix, so each lesson is saved together.
      for (const [key, val] of Object.entries(req.body)) {
        if (key.startsWith('outcomes_')) {
          const weekId = key.replace('outcomes_', '');
          const outcomes = val;
          const activities = req.body[`activities_${weekId}`] || '';
          const resources = req.body[`resources_${weekId}`] || '';
          const questions = Object.prototype.hasOwnProperty.call(req.body, `questions_${weekId}`)
            ? req.body[`questions_${weekId}`]
            : null;
          const assessment = Object.prototype.hasOwnProperty.call(req.body, `assessment_${weekId}`)
            ? req.body[`assessment_${weekId}`]
            : null;

          await client.query(
            `UPDATE scheme_weeks
             SET learning_outcomes = $1, activities = $2, suggested_resources = $3,
                 key_inquiry_questions = COALESCE($4, key_inquiry_questions),
                 assessment = COALESCE($5, assessment), updated_at = NOW()
             WHERE id = $6 AND scheme_id = $7`,
            [outcomes, activities, resources, questions, assessment, weekId, schemeId]
          );
        }
      }

      // Mark scheme as saved
      await client.query(
        `UPDATE schemes SET status = 'saved', updated_at = NOW() WHERE id = $1`,
        [schemeId]
      );
    });

    await logAudit(req.session.user.id, 'save', 'schemes', schemeId, scheme, { status: 'saved' });

    res.redirect(`/schemes/${schemeId}?success=` + encodeURIComponent('Scheme of Work marked as Saved and is now ready to print.'));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /schemes/:id/submit
 * Teacher submits scheme for Deputy/Head Teacher approval.
 */
router.post('/:id/submit', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'deputy', 'director', 'developer'), async (req, res, next) => {
  try {
    const schemeId = req.params.id;
    const scheme = await queryOne(`SELECT * FROM schemes WHERE id = $1`, [schemeId]);
    if (!scheme) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Scheme not found.' });
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && scheme.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can submit only your own schemes.', code: 403 });
    }

    await query(`UPDATE schemes SET status = 'submitted', updated_at = NOW() WHERE id = $1`, [schemeId]);
    await notifyRoles(['deputy', 'senior_teacher', 'head_teacher'], 'schemes',
      `Scheme of work submitted for approval by ${req.session.user.full_name}.`,
      req.session.user.id);
    await logAudit(req.session.user.id, 'submit', 'schemes', schemeId, scheme, { status: 'submitted' });

    res.redirect(`/schemes/${schemeId}?success=` + encodeURIComponent('Scheme of Work submitted for Deputy, Senior Teacher or Head Teacher approval.'));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /schemes/:id/approve
 * A verifier (Deputy, Senior Teacher, Head Teacher, Developer) approves a scheme.
 * The author/uploader can never approve their own work (DEC-057).
 */
router.post('/:id/approve', requireAuth, requireRole('deputy', 'senior_teacher', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const schemeId = req.params.id;
    const scheme = await queryOne(
      `SELECT s.*, p.full_name AS teacher_name
       FROM schemes s
       JOIN profiles p ON s.teacher_id = p.id
       WHERE s.id = $1`,
      [schemeId]
    );

    if (!scheme) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Scheme not found.' });
    }
    const mayApprove = await queryOne(
      `SELECT app_can_approve_scheme($1, $2) AS ok`, [schemeId, req.session.user.id]
    );
    if (!mayApprove?.ok) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'You cannot approve this scheme: the uploader or author must be approved by someone else.',
        code: 403
      });
    }
    if (!['submitted', 'pending_approval'].includes(scheme.status)) {
      return res.status(409).render('error.njk', {
        title: 'Scheme not awaiting review',
        message: 'Only schemes submitted for approval can be approved.',
        code: 409
      });
    }

    await query(
      `UPDATE schemes SET status='approved', approved_by=$1, approved_at=NOW(),
        approval_origin='human', updated_at=NOW() WHERE id=$2`,
      [req.session.user.id, schemeId]
    );

    await logAudit(req.session.user.id, 'approve', 'schemes', schemeId, scheme, { status: 'approved' });
    const subjectName = scheme.subject_name || 'the subject';
    const message = `Scheme approved for ${gradeLabel(scheme.grade)} ${subjectName}, Term ${scheme.term} by ${req.session.user.full_name}`;
    await createNotification(scheme.teacher_id, 'schemes', message);

    res.redirect(`/schemes/${schemeId}?success=` + encodeURIComponent(message));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /schemes/:id/return
 * A verifier returns a scheme with a comment. Self-return is blocked.
 */
router.post('/:id/return', requireAuth, requireRole('deputy', 'senior_teacher', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const schemeId = req.params.id;
    const comment = req.body.comment ? req.body.comment.trim() : '';
    if (!comment) {
      return res.status(400).render('error.njk', {
        title: 'Feedback required',
        message: 'Add a clear reason so the teacher knows what to change.',
        code: 400
      });
    }

    const scheme = await queryOne(
      `SELECT s.*, p.full_name AS teacher_name
       FROM schemes s
       JOIN profiles p ON s.teacher_id = p.id
       WHERE s.id = $1`,
      [schemeId]
    );

    if (!scheme) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Scheme not found.' });
    }
    if (scheme.teacher_id === req.session.user.id) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied',
        message: 'Self-return is forbidden.',
        code: 403
      });
    }
    if (!['submitted', 'pending_approval'].includes(scheme.status)) {
      return res.status(409).render('error.njk', {
        title: 'Scheme not awaiting review',
        message: 'Only schemes submitted for approval can be returned.',
        code: 409
      });
    }

    await query(
      `UPDATE schemes SET status = 'returned', approval_comment = $1, updated_at = NOW() WHERE id = $2`,
      [comment, schemeId]
    );

    await logAudit(req.session.user.id, 'return', 'schemes', schemeId, scheme, { status: 'returned', comment });
    await createNotification(scheme.teacher_id, 'schemes', `Scheme of work returned: ${comment}`);

    res.redirect(`/schemes/${schemeId}?success=` + encodeURIComponent('Scheme of Work returned with comments.'));
  } catch (err) {
    next(err);
  }
});

/**
 * GET /schemes/:id/print
 * Printable scheme of work.
 */
router.get('/:id/print', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer', 'deputy', 'director'), async (req, res, next) => {
  try {
    const schemeId = req.params.id;
    const scheme = await queryOne(
      `SELECT s.*, sub.name AS subject_name, c.name AS class_name, p.full_name AS teacher_name
       FROM schemes s
       JOIN subjects sub ON s.subject_id = sub.id
       JOIN classes c ON s.class_id = c.id
       JOIN profiles p ON s.teacher_id = p.id
       WHERE s.id = $1`,
      [schemeId]
    );

    if (!scheme) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Scheme not found.' });
    }
    if (!['saved', 'approved'].includes(scheme.status)) {
      return res.status(403).render('error.njk', { title: 'Not Ready to Print', message: 'Save or approve the scheme before printing it.', code: 403 });
    }
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && scheme.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can print only your own schemes.', code: 403 });
    }

    const weeks = await queryAll(
      `SELECT sw.*, ci.item_text AS sub_strand_name, parent.item_text AS strand_name
       FROM scheme_weeks sw
       LEFT JOIN curriculum_items ci ON sw.sub_strand_id = ci.id
       LEFT JOIN curriculum_items parent ON ci.parent_id = parent.id
       WHERE sw.scheme_id = $1
       ORDER BY sw.week_number ASC`,
      [schemeId]
    );

    res.render('schemes/print.njk', {
      title: `Print Scheme: ${scheme.subject_name} Grade ${scheme.grade} Term ${scheme.term}`,
      scheme,
      weeks
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/download.pdf', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer', 'deputy', 'director'), async (req, res, next) => {
  try {
    const scheme = await queryOne(
      `SELECT s.*, sub.name AS subject_name, c.name AS class_name, p.full_name AS teacher_name
       FROM schemes s JOIN subjects sub ON s.subject_id = sub.id
       JOIN classes c ON s.class_id = c.id JOIN profiles p ON s.teacher_id = p.id WHERE s.id = $1`,
      [req.params.id]
    );
    if (!scheme) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Scheme not found.', code: 404 });
    if (!['saved', 'approved'].includes(scheme.status)) return res.status(409).render('error.njk', { title: 'Scheme not ready', message: 'Save or approve the scheme before downloading it.', code: 409 });
    if (['teacher', 'senior_teacher'].includes(req.session.user.role) && scheme.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can download only your own schemes.', code: 403 });
    }
    const weeks = await queryAll(
      `SELECT sw.*, ci.item_text AS sub_strand_name, parent.item_text AS strand_name
       FROM scheme_weeks sw LEFT JOIN curriculum_items ci ON sw.sub_strand_id = ci.id
       LEFT JOIN curriculum_items parent ON ci.parent_id = parent.id
       WHERE sw.scheme_id = $1 ORDER BY sw.week_number`, [scheme.id]
    );
    const school = getSchoolIdentity();
    const logo = getSchoolCrestFilePath(school);
    const doc = new PDFDocument({ size: 'A4', margin: 44, info: { Title: `Scheme of Work - ${scheme.subject_name}`, Author: school.name } });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    const completed = new Promise((resolve, reject) => { doc.once('end', () => resolve(Buffer.concat(chunks))); doc.once('error', reject); });
    const hasLogo = logo && require('fs').existsSync(logo);
    if (hasLogo) doc.image(logo, 44, 38, { fit: [44, 44] });
    const headingX = hasLogo ? 104 : 44;
    doc.fillColor('#1748C8').font('Helvetica-Bold').fontSize(17).text(school.name.toUpperCase(), headingX, 42);
    doc.fillColor('#596B85').font('Helvetica').fontSize(9).text(school.address, headingX, 65);
    doc.moveTo(44, 102).lineTo(551, 102).strokeColor('#1748C8').lineWidth(2).stroke();
    doc.fillColor('#18243A').font('Helvetica-Bold').fontSize(16).text('SCHEME OF WORK', 44, 120);
    doc.font('Helvetica').fontSize(10).fillColor('#596B85')
      .text(`${scheme.subject_name} · ${scheme.class_name} (${gradeLabel(scheme.grade)}) · Term ${scheme.term}, ${scheme.year}`, 44, 147, { width: 507 })
      .text(`Teacher: ${scheme.teacher_name}`, 44, 164);
    const blocks = [
      ['Strand', 'strand_name'], ['Sub-strand', 'sub_strand_name'],
      ['Specific learning outcomes', 'learning_outcomes'], ['Key inquiry questions', 'key_inquiry_questions'],
      ['Learning experiences', 'activities'], ['Assessment', 'assessment'], ['Suggested learning resources', 'suggested_resources']
    ];
    for (const week of weeks) {
      if (doc.y > 650) doc.addPage();
      doc.moveDown(1).fillColor('#1748C8').font('Helvetica-Bold').fontSize(12).text(`Week ${week.week_number}`);
      for (const [label, key] of blocks) {
        const value = week[key] || (key === 'strand_name' || key === 'sub_strand_name' ? 'Not assigned' : 'Not provided');
        if (doc.y > 700) doc.addPage();
        doc.moveDown(0.35).fillColor('#18243A').font('Helvetica-Bold').fontSize(9).text(label);
        doc.font('Helvetica').fontSize(9).fillColor('#34445D').text(String(value), { width: 507 });
      }
    }
    doc.end();
    const pdf = await completed;
    const safe = String(scheme.subject_name).replace(/[^A-Za-z0-9_-]+/g, '_');
    res.type('application/pdf').setHeader('Content-Disposition', `attachment; filename="MRS_${safe}_Grade-${scheme.grade}_Term-${scheme.term}_${scheme.year}_Scheme.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(pdf);
  } catch (err) { return next(err); }
});

// DEC-054: the teacher confirms a scheme week was taught.
router.post('/:id/weeks/:weekId/confirm', requireAuth, async (req, res, next) => {
  try {
    const week = await queryOne(
      `SELECT sw.id, s.teacher_id FROM scheme_weeks sw
       JOIN schemes s ON s.id = sw.scheme_id
       WHERE sw.id = $1 AND sw.scheme_id = $2`, [req.params.weekId, req.params.id]
    );
    if (!week) return res.status(404).render('error.njk', { title: 'Not Found', code: 404, message: 'Scheme week not found.' });
    if (week.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', {
        title: 'Access Denied', code: 403,
        message: 'Only the scheme owner can confirm a week was taught.'
      });
    }
    await query(`UPDATE scheme_weeks SET taught_confirmed_at = NOW() WHERE id = $1`, [week.id]);
    await logAudit(req.session.user.id, 'CONFIRM_TAUGHT_WEEK', 'scheme_weeks', week.id, null, {
      scheme_id: req.params.id
    });
    res.redirect(`/schemes/${req.params.id}?success=` + encodeURIComponent('Week confirmed as taught.'));
  } catch (err) {
    next(err);
  }
});

// DEC-057: changing an approved scheme creates a new pending version and
// archives the old one with a reason (DEC-058).
router.post('/:id/new-version', requireAuth, requireRole('teacher', 'senior_teacher', 'head_teacher', 'developer'), async (req, res, next) => {
  try {
    const old = await queryOne(`SELECT * FROM schemes WHERE id=$1`, [req.params.id]);
    if (!old) return res.status(404).render('error.njk', { title: 'Not Found', code: 404, message: 'Scheme not found.' });
    if (old.teacher_id !== req.session.user.id) {
      return res.status(403).render('error.njk', { title: 'Access Denied', code: 403, message: 'Only the author can start a new version.' });
    }
    const next = await queryOne(
      `INSERT INTO schemes (teacher_id, subject_id, class_id, grade, term, year, status, design_id, version)
       VALUES ($1,$2,$3,$4,$5,$6,'pending_approval',$7,$8) RETURNING id`,
      [old.teacher_id, old.subject_id, old.class_id, old.grade, old.term, old.year,
        old.design_id, Number(old.version || 1) + 1]
    );
    const weeks = await queryAll(`SELECT * FROM scheme_weeks WHERE scheme_id=$1 AND archived=FALSE ORDER BY week_number`, [old.id]);
    for (const w of weeks) {
      await query(
        `INSERT INTO scheme_weeks (scheme_id, week_number, lesson_number, learning_outcomes,
           suggested_resources, activities, assessment, key_inquiry_questions, columns_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [next.id, w.week_number, w.lesson_number, w.learning_outcomes, w.suggested_resources,
          w.activities, w.assessment, w.key_inquiry_questions, w.columns_json]
      );
    }
    await query(`UPDATE schemes SET archived=TRUE, archived_at=NOW(),
      archived_reason='Replaced by a new pending version' WHERE id=$1`, [old.id]);
    await logAudit(req.session.user.id, 'new_scheme_version', 'schemes', old.id, null, { new_id: next.id });
    res.redirect(`/schemes/${next.id}?success=` + encodeURIComponent('New pending version created; old version archived.'));
  } catch (err) { next(err); }
});

module.exports = router;
