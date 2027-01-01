const express = require('express');
const router = express.Router();
const path = require('path');
const crypto = require('crypto');
const fs = require('node:fs');
const PDFDocument = require('pdfkit');
const JSZip = require('jszip');
const multer = require('multer');
const sharp = require('sharp');
const fileStorage = require('../lib/file-storage');
const { query, queryOne, queryAll, transaction } = require('../db/connection');
const { requireAuth, requireRole, paginate, logAudit, canEditLearner, canAccessClass, canViewFinance, validateRequired } = require('../middleware/auth');
const { metric } = require('@vercel/functions');
const { generateAdmissionFormPdf } = require('../lib/admission-form-pdf');
const { getSchoolCrestFilePath } = require('../lib/school-identity');
const kenyaCounties = require('../../public/data/kenya-locations.json').counties;

// Multer storage in memory so we can compress photos with sharp before writing to disk
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

const ALL_STAFF_ROLES = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'secretary', 'accountant', 'teacher'];
const ADMISSION_ROLES = ['secretary', 'deputy', 'senior_teacher', 'head_teacher', 'director'];
const PARENT_DIRECTORY_ROLES = ['developer', 'director'];

// ---------------------------------------------------------------------------
// GET /learners - List (search by name/admission_no, paginated 25/page, sortable by class)
// Roles: all staff
// ---------------------------------------------------------------------------
router.get('/', requireAuth, requireRole(...ALL_STAFF_ROLES), async (req, res, next) => {
  try {
    const { page, limit, offset } = paginate(req);
    const search = (req.query.search || '').trim();
    const classId = (req.query.class_id || '').trim();
    const status = (req.query.status || 'active').trim();
    const sortBy = req.query.sort || 'name'; // 'name', 'admission_no', 'class'
    const sortDir = req.query.dir === 'desc' ? 'DESC' : 'ASC';

    let countQuery = `
      SELECT COUNT(*) AS total
      FROM learners l
      LEFT JOIN classes c ON l.class_id = c.id
      WHERE 1=1
    `;
    let dataQuery = `
      SELECT l.id, l.admission_no, l.full_name, l.gender, l.status, l.photo_path,
             c.id AS class_id, c.name AS class_name, c.grade
      FROM learners l
      LEFT JOIN classes c ON l.class_id = c.id
      WHERE 1=1
    `;

    const params = [];
    let pIdx = 1;

    if (search) {
      const p = `%${search}%`;
      countQuery += ` AND (l.full_name ILIKE $${pIdx} OR l.admission_no ILIKE $${pIdx})`;
      dataQuery += ` AND (l.full_name ILIKE $${pIdx} OR l.admission_no ILIKE $${pIdx})`;
      params.push(p);
      pIdx++;
    }

    if (classId) {
      countQuery += ` AND l.class_id = $${pIdx}`;
      dataQuery += ` AND l.class_id = $${pIdx}`;
      params.push(classId);
      pIdx++;
    }

    if (status && status !== 'all') {
      countQuery += ` AND l.status = $${pIdx}`;
      dataQuery += ` AND l.status = $${pIdx}`;
      params.push(status);
      pIdx++;
    }

    // Teachers see only learners in classes they lead or teach.
    if (['teacher', 'senior_teacher'].includes(req.session.user.role)) {
      const scope = ` AND l.class_id IN (
        SELECT c.id FROM classes c
        LEFT JOIN class_subjects cs ON cs.class_id = c.id
        WHERE c.class_teacher_id = $${pIdx} OR cs.teacher_id = $${pIdx})`;
      countQuery += scope;
      dataQuery += scope;
      params.push(req.session.user.id);
      pIdx++;
    }

    // Sorting
    let orderByClause = ' ORDER BY l.full_name ASC';
    if (sortBy === 'admission_no') {
      orderByClause = ` ORDER BY l.admission_no ${sortDir}`;
    } else if (sortBy === 'class') {
      orderByClause = ` ORDER BY c.grade ${sortDir} NULLS LAST, c.name ${sortDir}, l.full_name ASC`;
    } else {
      orderByClause = ` ORDER BY l.full_name ${sortDir}`;
    }

    const totalRes = await queryOne(countQuery, params);
    const total = parseInt(totalRes?.total || 0, 10);
    const totalPages = Math.ceil(total / limit) || 1;

    dataQuery += orderByClause + ` LIMIT $${pIdx} OFFSET $${pIdx + 1}`;
    const learners = await queryAll(dataQuery, [...params, limit, offset]);

    const isTeacher = ['teacher', 'senior_teacher'].includes(req.session.user.role);
    const classes = isTeacher
      ? await queryAll(
          `SELECT DISTINCT c.id, c.name, c.grade FROM classes c
           LEFT JOIN class_subjects cs ON cs.class_id = c.id
           WHERE c.class_teacher_id = $1 OR cs.teacher_id = $1
           ORDER BY c.grade ASC, c.name ASC`, [req.session.user.id])
      : await queryAll('SELECT id, name, grade FROM classes ORDER BY grade ASC, name ASC');

    res.render('learners/list.njk', {
      title: 'Learners',
      learners,
      classes,
      search,
      classId,
      status,
      sortBy,
      sortDir,
      page,
      totalPages,
      total,
      baseUrl: '/learners'
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /learners/parents - Director directory of guardians and parent accounts.
// ---------------------------------------------------------------------------
router.get('/parents', requireAuth, requireRole(...PARENT_DIRECTORY_ROLES), async (req, res, next) => {
  const startedAt = performance.now();
  let outcome = 'error';
  try {
    const { page, limit, offset } = paginate(req, 10);
    const search = String(req.query.search || '').trim();
    const directoryCte = `
      WITH directory AS (
        SELECT 'guardian:' || g.id::text AS record_id, g.id AS guardian_id,
               g.user_id AS profile_id, g.full_name, g.phone, g.email,
               g.relationship, g.created_at
        FROM guardians g
        UNION ALL
        SELECT 'profile:' || p.id::text AS record_id, NULL::uuid AS guardian_id,
               p.id AS profile_id, p.full_name, p.phone, p.email,
               NULL::text AS relationship, p.created_at
        FROM profiles p
        WHERE p.role = 'parent'
          AND NOT EXISTS (SELECT 1 FROM guardians g WHERE g.user_id = p.id)
      )
    `;
    const searchClause = search
      ? `WHERE (d.full_name ILIKE $1 OR COALESCE(d.phone, '') ILIKE $1
               OR COALESCE(d.email, '') ILIKE $1 OR COALESCE(p.username, '') ILIKE $1)`
      : '';
    const searchParams = search ? [`%${search}%`] : [];

    const totalRow = await queryOne(
      `${directoryCte}
       SELECT COUNT(*) AS total
       FROM directory d
       LEFT JOIN profiles p ON p.id = d.profile_id
       ${searchClause}`,
      searchParams
    );
    const total = Number(totalRow?.total || 0);
    const parents = await queryAll(
      `${directoryCte}
       SELECT d.record_id, d.full_name, d.phone, d.email, d.relationship, d.created_at,
              d.guardian_id, d.profile_id,
              p.username, COALESCE(p.status, 'No account') AS account_status,
              COUNT(DISTINCT l.id)::int AS learner_count,
              STRING_AGG(DISTINCT l.full_name, ', ' ORDER BY l.full_name) AS learner_names
       FROM directory d
       LEFT JOIN profiles p ON p.id = d.profile_id
       LEFT JOIN learner_guardians lg ON lg.guardian_id = d.guardian_id
       LEFT JOIN learners l ON l.id = lg.learner_id
       ${searchClause}
       GROUP BY d.record_id, d.full_name, d.phone, d.email, d.relationship,
                d.created_at, d.guardian_id, d.profile_id, p.username, p.status
       ORDER BY d.full_name ASC, d.record_id ASC
       LIMIT $${searchParams.length + 1} OFFSET $${searchParams.length + 2}`,
      [...searchParams, limit, offset]
    );

    outcome = 'success';
    res.render('learners/parents.njk', {
      title: 'Parents & Guardians',
      parents,
      search,
      page,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      baseUrl: search
        ? `/learners/parents?search=${encodeURIComponent(search)}`
        : '/learners/parents'
    });
  } catch (err) {
    next(err);
  } finally {
    metric('director.parent_directory.loaded', 1, { outcome });
    metric('director.parent_directory.duration_ms', performance.now() - startedAt, { outcome });
  }
});

router.get('/parents/:recordType/:id', requireAuth, requireRole(...PARENT_DIRECTORY_ROLES), async (req, res, next) => {
  try {
    const { recordType, id } = req.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
        || !['guardian', 'account'].includes(recordType)) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', message: 'Parent or guardian profile not found.', code: 404
      });
    }

    const parent = recordType === 'guardian'
      ? await queryOne(
          `SELECT g.id AS guardian_id, g.full_name, g.phone, g.email, g.relationship,
                  g.id_number, g.occupation, p.id AS profile_id, p.username,
                  COALESCE(p.status, 'No account') AS account_status
           FROM guardians g
           LEFT JOIN profiles p ON p.id = g.user_id
           WHERE g.id = $1`,
          [id]
        )
      : await queryOne(
          `SELECT NULL::uuid AS guardian_id, p.id AS profile_id, p.full_name,
                  p.phone, p.email, NULL::text AS relationship, NULL::text AS id_number,
                  NULL::text AS occupation, p.username, p.status AS account_status
           FROM profiles p
           WHERE p.id = $1 AND p.role = 'parent'
             AND NOT EXISTS (SELECT 1 FROM guardians g WHERE g.user_id = p.id)`,
          [id]
        );

    if (!parent) {
      return res.status(404).render('error.njk', {
        title: 'Not Found', message: 'Parent or guardian profile not found.', code: 404
      });
    }

    const learners = parent.guardian_id
      ? await queryAll(
          `SELECT l.id, l.full_name, l.admission_no, c.name AS class_name, c.grade
           FROM learner_guardians lg
           JOIN learners l ON l.id = lg.learner_id
           LEFT JOIN classes c ON c.id = l.class_id
           WHERE lg.guardian_id = $1
           ORDER BY l.full_name`,
          [parent.guardian_id]
        )
      : [];

    return res.render('learners/parent-profile.njk', {
      title: parent.full_name,
      parent,
      learners
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /learners/admit - Admission form (photo upload, birth cert, parent details, residence, medical)
// Roles: secretary, deputy, senior_teacher, head_teacher, director
// NOTE: Defined BEFORE /learners/:id to prevent parameter clash
// ---------------------------------------------------------------------------
router.get('/admit', requireAuth, requireRole(...ADMISSION_ROLES), async (req, res, next) => {
  try {
    const classes = await queryAll('SELECT id, name, grade FROM classes ORDER BY grade ASC, name ASC');
    res.render('learners/admit.njk', {
      title: 'New Admission Form',
      classes,
      counties: kenyaCounties,
      errors: [],
      data: {},
      poBox: req.app.locals.schoolIdentity.poBox
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /learners/admit - Save draft or submit admission
// Supports photo upload (compressed with sharp < 100KB) and birth cert upload
// ---------------------------------------------------------------------------
router.post(
  '/admit',
  requireAuth,
  requireRole(...ADMISSION_ROLES),
  upload.fields([
    { name: 'photo', maxCount: 1 },
    { name: 'birth_cert', maxCount: 1 }
  ]),
  async (req, res, next) => {
    const storedPaths = [];
    let admissionPersisted = false;
    try {
      const {
        action, // 'save_draft' or 'submit'
        draft_id,
        full_name,
        dob,
        gender,
        class_id,
        nationality,
        county,
        sub_county,
        birth_cert_no,
        nemis_upi,
        previous_school,
        class_applied_for,
        residence,
        nearest_landmark,
        transport_mode,
        medical_notes,
        guardian_name,
        guardian_phone,
        guardian_email,
        guardian_relationship,
        guardian_id_number,
        guardian_occupation,
        parent1_residence,
        parent2_name,
        parent2_relationship,
        parent2_phone,
        parent2_email,
        parent2_occupation,
        parent2_residence,
        parent2_id_no,
        emergency_name,
        emergency_relationship,
        emergency_phone,
        blood_group,
        allergies,
        chronic_conditions,
        immunisation_status,
        special_needs,
        dietary_needs,
        doc_photo_submitted,
        doc_birth_cert_submitted,
        doc_parent_id_submitted
      } = req.body;

      const isKenyanPhone = (p) => {
        if (!p || !p.trim()) return true;
        const clean = p.trim().replace(/[\s\-()]/g, '');
        return /^(?:(?:\+?254)|0)?([17]\d{8})$/.test(clean);
      };

      const errors = [];
      const fieldErrors = {};
      const photoUpload = req.files?.photo?.[0];
      const birthCertUpload = req.files?.birth_cert?.[0];
      if (photoUpload && photoUpload.size > 2 * 1024 * 1024) {
        errors.push('Learner photo must be 2 MB or smaller.');
        fieldErrors.photo = 'Learner photo must be 2 MB or smaller.';
      }
      if (photoUpload && !/^image\/(?:jpeg|png|webp)$/i.test(photoUpload.mimetype || '')) {
        errors.push('Learner photo must be a JPG, PNG or WebP image.');
        fieldErrors.photo = 'Choose a JPG, PNG or WebP image.';
      }
      if (photoUpload && photoUpload.size <= 2 * 1024 * 1024 && /^image\/(?:jpeg|png|webp)$/i.test(photoUpload.mimetype || '')) {
        try {
          const metadata = await sharp(photoUpload.buffer).metadata();
          if (!metadata.width || !metadata.height) throw new Error('Image dimensions are missing.');
        } catch {
          errors.push('Learner photo could not be read. Choose a valid JPG, PNG or WebP image.');
          fieldErrors.photo = 'Choose a valid JPG, PNG or WebP image.';
        }
      }
      if (birthCertUpload && birthCertUpload.size > 5 * 1024 * 1024) {
        errors.push('Birth certificate must be 5 MB or smaller.');
        fieldErrors.birth_cert = 'Birth certificate must be 5 MB or smaller.';
      }
      if (birthCertUpload && !/^(?:application\/pdf|image\/(?:jpeg|png|webp))$/i.test(birthCertUpload.mimetype || '')) {
        errors.push('Birth certificate must be a PDF, JPG, PNG or WebP file.');
        fieldErrors.birth_cert = 'Choose a PDF, JPG, PNG or WebP file.';
      }
      if (action === 'submit') {
        if (!full_name || !full_name.trim()) errors.push('Learner full name is required.');
        if (!dob) errors.push('Date of birth is required.');
        if (!gender) errors.push('Gender is required.');
        if (!class_id && !class_applied_for) errors.push('Class assignment is required.');
        const p1Name = guardian_name || req.body.parent1_name;
        const p1Phone = guardian_phone || req.body.parent1_phone;
        if (!p1Name || !p1Name.trim()) errors.push('Primary guardian name is required.');
        if (!p1Phone || !p1Phone.trim()) {
          errors.push('Guardian phone number is required.');
        } else if (!isKenyanPhone(p1Phone)) {
          errors.push('Guardian phone number must be in valid Kenyan format (e.g. 0712345678 or +254712345678).');
        }
        if (parent2_phone && !isKenyanPhone(parent2_phone)) {
          errors.push('Parent 2 phone number must be in valid Kenyan format.');
        }
        if (emergency_phone && !isKenyanPhone(emergency_phone)) {
          errors.push('Emergency contact phone number must be in valid Kenyan format.');
        }
      }

      const classes = await queryAll('SELECT id, name, grade FROM classes ORDER BY grade ASC, name ASC');

      if (errors.length > 0) {
        for (const message of errors) {
          const field = /full name/i.test(message) ? 'full_name'
            : /date of birth/i.test(message) ? 'dob'
            : /gender/i.test(message) ? 'gender'
            : /class assignment/i.test(message) ? 'class_id'
            : /guardian.*name/i.test(message) ? 'guardian_name'
            : /guardian.*phone/i.test(message) ? 'guardian_phone'
            : /parent 2 phone/i.test(message) ? 'parent2_phone'
            : /emergency.*phone/i.test(message) ? 'emergency_phone' : null;
          if (field) fieldErrors[field] = message;
        }
        return res.render('learners/admit.njk', {
          title: 'New Admission Form',
          classes,
          counties: kenyaCounties,
          errors,
          fieldErrors,
          data: req.body,
          poBox: req.app.locals.schoolIdentity.poBox
        });
      }

      let photoPath = null;
      let birthCertPath = null;

      // Handle photo upload + compression with sharp (< 100KB)
      if (req.files?.photo && req.files.photo[0]) {
        const pFile = req.files.photo[0];
        const filename = `photo-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.webp`;

        // Resize and compress to webp under 100KB before private storage.
        const photo = await sharp(pFile.buffer)
          .resize(400, 400, { fit: 'cover', position: 'center' })
          .webp({ quality: 80 })
          .toBuffer();

        photoPath = `/uploads/${filename}`;
        storedPaths.push(photoPath);
        await fileStorage.uploadPath(photoPath, photo, 'image/webp');
      }

      // Handle birth certificate upload
      if (req.files?.birth_cert && req.files.birth_cert[0]) {
        const bFile = req.files.birth_cert[0];
        const ext = (path.extname(bFile.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.pdf');
        const filename = `cert-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
        birthCertPath = `/uploads/${filename}`;
        storedPaths.push(birthCertPath);
        await fileStorage.uploadPath(birthCertPath, bFile.buffer, bFile.mimetype || 'application/octet-stream');
      }

      const assignedClassId = class_id || class_applied_for || null;
      const p1Name = guardian_name?.trim() || req.body.parent1_name?.trim() || null;
      const p1Phone = guardian_phone?.trim() || req.body.parent1_phone?.trim() || null;
      const p1Rel = guardian_relationship?.trim() || req.body.parent1_relationship?.trim() || 'Parent';
      const p1Email = guardian_email?.trim() || req.body.parent1_email?.trim() || null;
      const p1Id = guardian_id_number?.trim() || req.body.parent1_id_no?.trim() || null;
      const p1Occ = guardian_occupation?.trim() || req.body.parent1_occupation?.trim() || null;
      const p1Res = parent1_residence?.trim() || residence?.trim() || null;

      const learnerData = {
        full_name: full_name?.trim(),
        dob: dob || null,
        gender: gender || null,
        class_id: assignedClassId,
        nationality: nationality?.trim() || 'Kenyan',
        county: county?.trim() || null,
        sub_county: sub_county?.trim() || null,
        birth_cert_no: birth_cert_no?.trim() || null,
        nemis_upi: nemis_upi?.trim() || null,
        previous_school: previous_school?.trim() || null,
        class_applied_for: assignedClassId,
        residence: residence?.trim() || null,
        nearest_landmark: nearest_landmark?.trim() || null,
        transport_mode: transport_mode?.trim() || 'walking',
        parent1_name: p1Name,
        parent1_relationship: p1Rel,
        parent1_phone: p1Phone,
        parent1_email: p1Email,
        parent1_occupation: p1Occ,
        parent1_residence: p1Res,
        parent1_id_no: p1Id,
        parent2_name: parent2_name?.trim() || null,
        parent2_relationship: parent2_relationship?.trim() || null,
        parent2_phone: parent2_phone?.trim() || null,
        parent2_email: parent2_email?.trim() || null,
        parent2_occupation: parent2_occupation?.trim() || null,
        parent2_residence: parent2_residence?.trim() || null,
        parent2_id_no: parent2_id_no?.trim() || null,
        emergency_name: emergency_name?.trim() || null,
        emergency_relationship: emergency_relationship?.trim() || null,
        emergency_phone: emergency_phone?.trim() || null,
        blood_group: blood_group?.trim() || null,
        allergies: allergies?.trim() || null,
        chronic_conditions: chronic_conditions?.trim() || null,
        immunisation_status: immunisation_status?.trim() || 'Complete',
        special_needs: special_needs?.trim() || null,
        dietary_needs: dietary_needs?.trim() || null,
        doc_photo_submitted: Boolean(doc_photo_submitted || photoPath),
        doc_birth_cert_submitted: Boolean(doc_birth_cert_submitted || birthCertPath),
        doc_parent_id_submitted: Boolean(doc_parent_id_submitted),
        medical_notes: medical_notes?.trim() || null,
        guardian: {
          full_name: p1Name,
          phone: p1Phone,
          email: p1Email,
          relationship: p1Rel,
          id_number: p1Id,
          occupation: p1Occ
        }
      };

      if (action === 'submit') {
        // Direct submission: create learner + login + guardian + admission entry
        let createdLearnerId;
        let admissionNo;
        const temporaryPassword = crypto.randomBytes(12).toString('base64url');
        await transaction(async (client) => {
          // 1. Generate admission number (e.g., L0061)
          await client.query("SELECT pg_advisory_xact_lock(hashtext('mrs.admission-number'))");
          const countRes = await client.query(
            `SELECT COALESCE(MAX(SUBSTRING(admission_no FROM 2)::INTEGER), 0) + 1 AS next_number
             FROM learners WHERE admission_no ~ '^L[0-9]+$'`
          );
          const nextCount = parseInt(countRes.rows[0].next_number, 10);
          admissionNo = `L${String(nextCount).padStart(4, '0')}`;

          // New learner credentials are random and must be changed on first sign-in.
          const hashRes = await client.query("SELECT crypt($1, gen_salt('bf')) AS hash", [temporaryPassword]);
          const defaultHash = hashRes.rows[0].hash;
          const username = admissionNo.toLowerCase();

          const profileRes = await client.query(
            `INSERT INTO profiles (role, full_name, username, password_hash, email, status, must_change_password)
             VALUES ('learner', $1, $2, $3, $4, 'active', TRUE) RETURNING id`,
            [learnerData.full_name, username, defaultHash, `${username}@mrs.ac.ke`]
          );
          const userProfileId = profileRes.rows[0].id;

          // 3. Create learner record with all CBE / Ministry fields
          const learnerRes = await client.query(
            `INSERT INTO learners (
              admission_no, full_name, class_id, dob, gender, photo_path, residence, medical_notes, status, user_id,
              nationality, county, sub_county, birth_cert_no, nemis_upi, previous_school, class_applied_for,
              nearest_landmark, transport_mode,
              parent1_name, parent1_relationship, parent1_phone, parent1_email, parent1_occupation, parent1_residence, parent1_id_no,
              parent2_name, parent2_relationship, parent2_phone, parent2_email, parent2_occupation, parent2_residence, parent2_id_no,
              emergency_name, emergency_relationship, emergency_phone,
              blood_group, allergies, chronic_conditions, immunisation_status, special_needs, dietary_needs,
              doc_photo_submitted, doc_birth_cert_submitted, doc_parent_id_submitted
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, 'active', $9,
              $10, $11, $12, $13, $14, $15, $16,
              $17, $18,
              $19, $20, $21, $22, $23, $24, $25,
              $26, $27, $28, $29, $30, $31, $32,
              $33, $34, $35,
              $36, $37, $38, $39, $40, $41,
              $42, $43, $44
            ) RETURNING id`,
            [
              admissionNo,
              learnerData.full_name,
              learnerData.class_id,
              learnerData.dob,
              learnerData.gender,
              photoPath,
              learnerData.residence,
              learnerData.medical_notes,
              userProfileId,
              learnerData.nationality,
              learnerData.county,
              learnerData.sub_county,
              learnerData.birth_cert_no,
              learnerData.nemis_upi,
              learnerData.previous_school,
              learnerData.class_applied_for,
              learnerData.nearest_landmark,
              learnerData.transport_mode,
              learnerData.parent1_name,
              learnerData.parent1_relationship,
              learnerData.parent1_phone,
              learnerData.parent1_email,
              learnerData.parent1_occupation,
              learnerData.parent1_residence,
              learnerData.parent1_id_no,
              learnerData.parent2_name,
              learnerData.parent2_relationship,
              learnerData.parent2_phone,
              learnerData.parent2_email,
              learnerData.parent2_occupation,
              learnerData.parent2_residence,
              learnerData.parent2_id_no,
              learnerData.emergency_name,
              learnerData.emergency_relationship,
              learnerData.emergency_phone,
              learnerData.blood_group,
              learnerData.allergies,
              learnerData.chronic_conditions,
              learnerData.immunisation_status,
              learnerData.special_needs,
              learnerData.dietary_needs,
              learnerData.doc_photo_submitted,
              learnerData.doc_birth_cert_submitted,
              learnerData.doc_parent_id_submitted
            ]
          );
          createdLearnerId = learnerRes.rows[0].id;

          // 4. Create primary guardian
          if (learnerData.guardian?.full_name) {
            const g = learnerData.guardian;
            const guardianRes = await client.query(
              `INSERT INTO guardians (full_name, phone, email, relationship, id_number, occupation)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [g.full_name, g.phone, g.email, g.relationship, g.id_number, g.occupation]
            );
            const guardianId = guardianRes.rows[0].id;

            await client.query(
              `INSERT INTO learner_guardians (learner_id, guardian_id, is_primary) VALUES ($1, $2, TRUE)`,
              [createdLearnerId, guardianId]
            );
          }

          // 4b. Create parent 2 guardian if provided
          if (learnerData.parent2_name) {
            const g2Res = await client.query(
              `INSERT INTO guardians (full_name, phone, email, relationship, id_number, occupation)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [
                learnerData.parent2_name,
                learnerData.parent2_phone,
                learnerData.parent2_email,
                learnerData.parent2_relationship || 'Parent',
                learnerData.parent2_id_no,
                learnerData.parent2_occupation
              ]
            );
            const guardian2Id = g2Res.rows[0].id;
            await client.query(
              `INSERT INTO learner_guardians (learner_id, guardian_id, is_primary) VALUES ($1, $2, FALSE)`,
              [createdLearnerId, guardian2Id]
            );
          }

          // 5. Record admission record as approved
          if (draft_id) {
            const updatedDraft = await client.query(
              `UPDATE admissions SET learner_data = $1, status = 'approved', learner_id = $2,
                     photo_path = COALESCE($3, photo_path), birth_cert_path = COALESCE($4, birth_cert_path), updated_at = NOW()
               WHERE id = $5 AND status = 'draft' RETURNING id`,
              [JSON.stringify(learnerData), createdLearnerId, photoPath, birthCertPath, draft_id]
            );
            if (!updatedDraft.rowCount) throw new Error('This admission draft was already submitted or removed. Reopen pending admissions and try again.');
          } else {
            await client.query(
              `INSERT INTO admissions (learner_data, status, submitted_by, learner_id, photo_path, birth_cert_path)
               VALUES ($1, 'approved', $2, $3, $4, $5)`,
              [JSON.stringify(learnerData), req.session.user.id, createdLearnerId, photoPath, birthCertPath]
            );
          }

          await logAudit(req.session.user.id, 'ADMIT_LEARNER', 'learners', createdLearnerId, null, {
            admission_no: admissionNo,
            full_name: learnerData.full_name
          });
        });
        admissionPersisted = true;

        return res.render('auth/password-reset-result.njk', {
          title: 'Learner account created',
          heading: 'Learner account created',
          targetName: learnerData.full_name,
          accountUsername: admissionNo.toLowerCase(),
          temporaryPassword,
          continueUrl: `/learners/${createdLearnerId}`,
          flash_success: `Learner ${learnerData.full_name} admitted.`
        });
      } else {
        // Save as draft
        const admRes = draft_id
          ? await query(
            `UPDATE admissions SET learner_data = $1, photo_path = COALESCE($2, photo_path),
                   birth_cert_path = COALESCE($3, birth_cert_path), updated_at = NOW()
             WHERE id = $4 AND status = 'draft' AND submitted_by = $5 RETURNING id`,
            [JSON.stringify(learnerData), photoPath, birthCertPath, draft_id, req.session.user.id]
          )
          : await query(
            `INSERT INTO admissions (learner_data, status, submitted_by, photo_path, birth_cert_path)
             VALUES ($1, 'draft', $2, $3, $4) RETURNING id`,
            [JSON.stringify(learnerData), req.session.user.id, photoPath, birthCertPath]
          );
        if (!admRes.rows.length) return res.status(409).render('error.njk', { title: 'Draft changed', message: 'This draft is no longer available. Return to Pending Admissions and reopen it.', code: 409 });
        admissionPersisted = true;

        if (req.accepts('json')) {
          return res.json({ ok: true, draft_id: admRes.rows[0].id });
        }
        await logAudit(req.session.user.id, 'SAVE_ADMISSION_DRAFT', 'admissions', admRes.rows[0].id, null, learnerData);
        return res.redirect('/learners/admissions');
      }
    } catch (err) {
      if (!admissionPersisted) {
        await Promise.all(storedPaths.map(storedPath =>
          fileStorage.remove(fileStorage.keyFromUploadPath(storedPath)).catch(() => {})
        ));
      }
      next(err);
    }
  }
);

// ---------------------------------------------------------------------------
// GET /learners/admissions - List drafts/submitted
// Roles: secretary, head_teacher, developer
// ---------------------------------------------------------------------------
router.get('/admissions', requireAuth, requireRole(...ADMISSION_ROLES), async (req, res, next) => {
  try {
    const [admissions, admissionCounts] = await Promise.all([queryAll(
      `SELECT a.id, a.learner_data, a.status, a.photo_path, a.birth_cert_path, a.created_at, a.learner_id,
              p.full_name AS submitted_by_name,
              l.admission_no
       FROM admissions a
       LEFT JOIN profiles p ON a.submitted_by = p.id
       LEFT JOIN learners l ON a.learner_id = l.id
       ORDER BY COALESCE(a.updated_at, a.created_at) DESC`
    ), queryOne(
      `SELECT
         (SELECT COUNT(*)::int FROM admissions WHERE status='approved') AS admitted,
         (SELECT COUNT(*)::int FROM admissions WHERE status='draft') AS drafts,
         (SELECT COUNT(*)::int FROM admissions WHERE status='draft'
           AND (COALESCE(learner_data->>'full_name','')=''
             OR COALESCE(learner_data->>'dob','')=''
             OR COALESCE(learner_data #>> '{guardian,full_name}','')=''
             OR COALESCE(learner_data #>> '{guardian,phone}','')='')) AS incomplete`
    )]);

    res.render('learners/admissions.njk', {
      title: 'Admissions List',
      admissions,
      admissionCounts: admissionCounts || { admitted: 0, drafts: 0, incomplete: 0 }
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /learners/admissions/:id/edit - Edit draft admission
// ---------------------------------------------------------------------------
router.get('/admissions/:id/edit', requireAuth, requireRole(...ADMISSION_ROLES), async (req, res, next) => {
  try {
    const admission = await queryOne('SELECT * FROM admissions WHERE id = $1', [req.params.id]);
    if (!admission) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Admission record not found.', code: 404 });
    }

    if (admission.status !== 'draft') {
      return res.redirect(`/learners/admissions`);
    }

    const classes = await queryAll('SELECT id, name, grade FROM classes ORDER BY grade ASC, name ASC');

    res.render('learners/admit.njk', {
      title: 'Edit Admission Draft',
      classes,
      counties: kenyaCounties,
      errors: [],
      poBox: req.app.locals.schoolIdentity.poBox,
      data: {
        ...admission.learner_data,
        id: admission.id,
        full_name: admission.learner_data?.full_name,
        dob: admission.learner_data?.dob,
        gender: admission.learner_data?.gender,
        class_id: admission.learner_data?.class_id,
        residence: admission.learner_data?.residence,
        medical_notes: admission.learner_data?.medical_notes,
        guardian_name: admission.learner_data?.guardian?.full_name || admission.learner_data?.parent1_name,
        guardian_phone: admission.learner_data?.guardian?.phone || admission.learner_data?.parent1_phone,
        guardian_email: admission.learner_data?.guardian?.email || admission.learner_data?.parent1_email,
        guardian_relationship: admission.learner_data?.guardian?.relationship || admission.learner_data?.parent1_relationship,
        guardian_id_number: admission.learner_data?.guardian?.id_number || admission.learner_data?.parent1_id_no,
        guardian_occupation: admission.learner_data?.guardian?.occupation || admission.learner_data?.parent1_occupation,
        photo_path: admission.photo_path,
        birth_cert_path: admission.birth_cert_path,
        isDraft: true
      }
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /learners/admissions/:id/delete - Delete draft
// ---------------------------------------------------------------------------
router.post('/admissions/:id/delete', requireAuth, requireRole(...ADMISSION_ROLES), async (req, res, next) => {
  try {
    const draft = await queryOne('SELECT * FROM admissions WHERE id = $1', [req.params.id]);
    if (draft && draft.status === 'draft') {
      await query('DELETE FROM admissions WHERE id = $1', [req.params.id]);
      await logAudit(req.session.user.id, 'DELETE_ADMISSION_DRAFT', 'admissions', req.params.id, draft, null);
    }
    res.redirect('/learners/admissions');
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /learners/admissions/:id/submit - Submit draft to create learner + login
// ---------------------------------------------------------------------------
router.post('/admissions/:id/submit', requireAuth, requireRole(...ADMISSION_ROLES), async (req, res, next) => {
  try {
    const admission = await queryOne('SELECT * FROM admissions WHERE id = $1', [req.params.id]);
    if (!admission || admission.status !== 'draft') {
      return res.redirect('/learners/admissions');
    }

    const data = admission.learner_data;
    let createdLearnerId;
    let admissionNo;
    const temporaryPassword = crypto.randomBytes(12).toString('base64url');

    await transaction(async (client) => {
      // 1. Next admission number
      const countRes = await client.query('SELECT COUNT(*) AS count FROM learners');
      const nextCount = parseInt(countRes.rows[0].count, 10) + 1;
      admissionNo = `L${String(nextCount).padStart(4, '0')}`;

      // Learner accounts start with a random one-time password and forced change.
      const hashRes = await client.query("SELECT crypt($1, gen_salt('bf')) AS hash", [temporaryPassword]);
      const defaultHash = hashRes.rows[0].hash;
      const username = admissionNo.toLowerCase();

      const profileRes = await client.query(
        `INSERT INTO profiles (role, full_name, username, password_hash, email, status, must_change_password)
         VALUES ('learner', $1, $2, $3, $4, 'active', TRUE) RETURNING id`,
        [data.full_name, username, defaultHash, `${username}@mrs.ac.ke`]
      );
      const userProfileId = profileRes.rows[0].id;

      // 3. Learner
      const learnerRes = await client.query(
        `INSERT INTO learners (admission_no, full_name, class_id, dob, gender, photo_path, residence, medical_notes, status, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9) RETURNING id`,
        [
          admissionNo,
          data.full_name,
          data.class_id,
          data.dob,
          data.gender,
          admission.photo_path,
          data.residence,
          data.medical_notes,
          userProfileId
        ]
      );
      createdLearnerId = learnerRes.rows[0].id;

      // 4. Guardian
      if (data.guardian?.full_name) {
        const g = data.guardian;
        const guardianRes = await client.query(
          `INSERT INTO guardians (full_name, phone, email, relationship, id_number, occupation)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [g.full_name, g.phone, g.email, g.relationship, g.id_number, g.occupation]
        );
        const guardianId = guardianRes.rows[0].id;

        await client.query(
          `INSERT INTO learner_guardians (learner_id, guardian_id, is_primary) VALUES ($1, $2, TRUE)`,
          [createdLearnerId, guardianId]
        );
      }

      // 5. Update admission
      await client.query(
        `UPDATE admissions SET status = 'approved', learner_id = $1, updated_at = NOW() WHERE id = $2`,
        [createdLearnerId, admission.id]
      );

      await logAudit(req.session.user.id, 'APPROVE_ADMISSION', 'admissions', admission.id, admission, {
        learner_id: createdLearnerId,
        admission_no: admissionNo
      });
    });

    res.render('auth/password-reset-result.njk', {
      title: 'Learner account created',
      heading: 'Learner account created',
      targetName: data.full_name,
      accountUsername: admissionNo.toLowerCase(),
      temporaryPassword,
      continueUrl: `/learners/${createdLearnerId}`,
      flash_success: `Learner ${data.full_name} admitted.`
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /learners/profile - Redirect a learner to their own profile.
// ---------------------------------------------------------------------------
router.get('/profile', requireAuth, requireRole('learner'), async (req, res, next) => {
  try {
    const learner = await queryOne(`SELECT id FROM learners WHERE user_id=$1 AND status='active'`, [req.session.user.id]);
    if (!learner) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner profile not found.', code: 404 });
    return res.redirect(`/learners/${learner.id}`);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /learners/:id/print-slip - Printable admission slip
// ---------------------------------------------------------------------------
router.get('/:id/print-slip', requireAuth, async (req, res, next) => {
  try {
    const learner = await queryOne(
      `SELECT l.*, c.name AS class_name, c.grade,
              p.username, p.created_at AS enrolled_at
       FROM learners l
       LEFT JOIN classes c ON l.class_id = c.id
       LEFT JOIN profiles p ON l.user_id = p.id
       WHERE l.id = $1`,
      [req.params.id]
    );

    if (!learner) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner not found.', code: 404 });
    }

    const guardians = await queryAll(
      `SELECT g.*, lg.is_primary
       FROM guardians g
       JOIN learner_guardians lg ON g.id = lg.guardian_id
       WHERE lg.learner_id = $1
       ORDER BY lg.is_primary DESC`,
      [req.params.id]
    );

    res.render('learners/print-slip.njk', {
      title: `Admission Slip - ${learner.full_name} (${learner.admission_no})`,
      learner,
      primaryGuardian: guardians[0] || null,
      poBox: req.app.locals.schoolIdentity.poBox
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /learners/:id/print-form - Printable admission form
// ---------------------------------------------------------------------------
router.get('/:id/print-form', requireAuth, requireRole(...ADMISSION_ROLES), async (req, res, next) => {
  try {
    const learner = await queryOne(
      `SELECT l.*, c.name AS class_name, c.grade
       FROM learners l
       LEFT JOIN classes c ON l.class_id = c.id
       WHERE l.id = $1`,
      [req.params.id]
    );

    if (!learner) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner not found.', code: 404 });
    }

    const guardians = await queryAll(
      `SELECT g.*, lg.is_primary
       FROM guardians g
       JOIN learner_guardians lg ON g.id = lg.guardian_id
       WHERE lg.learner_id = $1
       ORDER BY lg.is_primary DESC`,
      [req.params.id]
    );

    const recordedGuardians = guardians.length ? guardians : [
      learner.parent1_name && {
        full_name: learner.parent1_name,
        phone: learner.parent1_phone,
        email: learner.parent1_email,
        relationship: learner.parent1_relationship,
        id_number: learner.parent1_id_no,
        occupation: learner.parent1_occupation,
        is_primary: true
      },
      learner.parent2_name && {
        full_name: learner.parent2_name,
        phone: learner.parent2_phone,
        email: learner.parent2_email,
        relationship: learner.parent2_relationship,
        id_number: learner.parent2_id_no,
        occupation: learner.parent2_occupation,
        is_primary: false
      }
    ].filter(Boolean);

    res.render('learners/print-slip.njk', {
      title: `Admission Record - ${learner.full_name}`,
      learner,
      primaryGuardian: recordedGuardians[0] || null,
      guardians: recordedGuardians,
      poBox: req.app.locals.schoolIdentity.poBox,
      isFullForm: true
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/print-form.pdf', requireAuth, async (req, res, next) => {
  try {
    const learner = await queryOne(`SELECT l.*, c.name AS class_name, c.grade
      FROM learners l LEFT JOIN classes c ON c.id=l.class_id WHERE l.id=$1`, [req.params.id]);
    if (!learner) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner not found.', code: 404 });
    if (!ADMISSION_ROLES.includes(req.session.user.role)) {
      const linked = req.session.user.role === 'parent'
        ? await queryOne('SELECT 1 FROM learner_guardians lg JOIN guardians g ON g.id=lg.guardian_id WHERE g.user_id=$1 AND lg.learner_id=$2 LIMIT 1', [req.session.user.id, learner.id])
        : req.session.user.role === 'learner' && learner.user_id === req.session.user.id;
      if (!linked) return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can download only a linked learner’s admission form.', code: 403 });
    }
    const guardians = await queryAll(`SELECT g.*, lg.is_primary FROM guardians g
      JOIN learner_guardians lg ON g.id=lg.guardian_id WHERE lg.learner_id=$1 ORDER BY lg.is_primary DESC`, [learner.id]);
    const legacyGuardians = guardians.length ? guardians : [
      learner.parent1_name && { full_name: learner.parent1_name, phone: learner.parent1_phone, email: learner.parent1_email, relationship: learner.parent1_relationship, id_number: learner.parent1_id_no, occupation: learner.parent1_occupation, is_primary: true },
      learner.parent2_name && { full_name: learner.parent2_name, phone: learner.parent2_phone, email: learner.parent2_email, relationship: learner.parent2_relationship, id_number: learner.parent2_id_no, occupation: learner.parent2_occupation, is_primary: false }
    ].filter(Boolean);
    const logoPath = getSchoolCrestFilePath(req.app.locals.schoolIdentity);
    const pdf = await generateAdmissionFormPdf({ learner, guardians: legacyGuardians, schoolName: req.app.locals.schoolName, schoolAddress: req.app.locals.schoolAddress, logoPath });
    const safeName = String(learner.full_name || learner.admission_no || learner.id).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      .attachment(`${safeName}-admission-form.pdf`).send(pdf);
  } catch (error) { next(error); }
});

router.get('/admission-forms.zip', requireAuth, requireRole(...ADMISSION_ROLES), async (req, res, next) => {
  try {
    const learners = await queryAll(
      `SELECT l.*, c.name AS class_name, c.grade FROM learners l
       LEFT JOIN classes c ON c.id=l.class_id ORDER BY l.full_name`
    );
    if (!learners.length) return res.redirect('/learners?error=No+learner+forms+are+available');
    const archive = new JSZip();
    const logoPath = getSchoolCrestFilePath(req.app.locals.schoolIdentity);
    for (const learner of learners) {
      const guardians = await queryAll(`SELECT g.*,lg.is_primary FROM learner_guardians lg
        JOIN guardians g ON g.id=lg.guardian_id WHERE lg.learner_id=$1 ORDER BY lg.is_primary DESC`, [learner.id]);
      const complete = await generateAdmissionFormPdf({ learner, guardians, schoolName: req.app.locals.schoolName, schoolAddress: req.app.locals.schoolAddress, logoPath });
      const filename = String(learner.admission_no || learner.id).replace(/[^A-Za-z0-9_-]/g, '_');
      archive.file(`${filename}-admission-form.pdf`, complete);
    }
    const buffer = await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const archiveName = `${req.app.locals.schoolIdentity.abbreviation.toLowerCase()}-admission-forms.zip`;
    res.set({ 'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).attachment(archiveName).send(buffer);
  } catch (err) { next(err); }
});

router.get('/:id/payments.pdf', requireAuth, canViewFinance, async (req, res, next) => {
  try {
    const learner = await queryOne('SELECT l.id,l.full_name,l.admission_no,c.name AS class_name FROM learners l LEFT JOIN classes c ON c.id=l.class_id WHERE l.id=$1', [req.params.id]);
    if (!learner) return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner not found.', code: 404 });
    if (req.session.user.role === 'parent') {
      const linked = await queryOne('SELECT 1 FROM learner_guardians lg JOIN guardians g ON g.id=lg.guardian_id WHERE g.user_id=$1 AND lg.learner_id=$2 LIMIT 1', [req.session.user.id, learner.id]);
      if (!linked) return res.status(403).render('error.njk', { title: 'Access Denied', message: 'This learner is not linked to your account.', code: 403 });
    }
    const payments = await queryAll(
      `SELECT p.payment_date,p.amount,p.method,p.reference,p.fee_section,r.receipt_no,receiver.full_name AS received_by
       FROM payments p LEFT JOIN receipts r ON r.payment_id=p.id LEFT JOIN profiles receiver ON receiver.id=p.received_by
       WHERE p.learner_id=$1 ORDER BY p.payment_date,p.created_at`, [learner.id]
    );
    const identity = req.app.locals.schoolIdentity;
    const doc = new PDFDocument({ size: 'A4', margin: 44, info: { Title: `Fee transaction history ${learner.full_name}`, Author: identity.name } });
    const chunks = []; doc.on('data', chunk => chunks.push(chunk));
    const complete = new Promise((resolve, reject) => { doc.once('end', () => resolve(Buffer.concat(chunks))); doc.once('error', reject); });
    const logo = getSchoolCrestFilePath(identity);
    if (logo && fs.existsSync(logo)) doc.image(logo, 44, 34, { fit: [48, 48] });
    doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(17).text(identity.name.toUpperCase(), logo ? 102 : 44, 37);
    doc.fillColor('#596B85').font('Helvetica').fontSize(8).text(identity.address, logo ? 102 : 44, 60);
    doc.fillColor('#172033').fontSize(13).text('Fee transaction history', 44, 101);
    doc.fillColor('#5D6B82').font('Helvetica').fontSize(9).text(`${learner.full_name} · ${learner.admission_no} · ${learner.class_name || 'Class not assigned'}`, 44, 123);
    let y = 157; const cols = [44, 128, 224, 322, 408, 506];
    doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(8);
    ['Date','Receipt','Category','Method / reference','Received by','Amount'].forEach((value,i)=>doc.text(value,cols[i],y,{width:i===3?80:76})); y += 18;
    doc.moveTo(44,y).lineTo(550,y).strokeColor('#DCE3EF').stroke();
    let total = 0;
    for (const payment of payments) {
      if (y > 740) { doc.addPage(); y = 48; }
      total += Number(payment.amount || 0); doc.fillColor('#172033').font('Helvetica').fontSize(7.5);
      const vals = [new Date(payment.payment_date).toLocaleDateString('en-KE',{timeZone:'Africa/Nairobi'}),payment.receipt_no||'—',String(payment.fee_section||'tuition').replace(/_/g,' '),`${payment.method||'—'}${payment.reference?` / ${payment.reference}`:''}`,payment.received_by||'Accounts Office',`KES ${Number(payment.amount||0).toLocaleString('en-KE')}`];
      vals.forEach((value,i)=>doc.text(String(value),cols[i],y,{width:i===3?80:76,ellipsis:true})); y += 18;
    }
    doc.moveTo(44,y+4).lineTo(550,y+4).strokeColor('#DCE3EF').stroke(); doc.fillColor('#123B91').font('Helvetica-Bold').fontSize(10).text(`Total paid: KES ${total.toLocaleString('en-KE')}`,44,y+14);
    doc.end(); const pdf = await complete;
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' }).attachment(`${String(learner.admission_no||learner.id).replace(/[^A-Za-z0-9_-]/g,'_')}-fee-history.pdf`).send(pdf);
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// Legacy learner reset URL — passwords are now reset through the audited
// account-reset flow with a one-time temporary password.
// ---------------------------------------------------------------------------
router.post('/:id/reset-password', requireAuth, async (req, res, next) => {
  try {
    const learner = await queryOne('SELECT user_id FROM learners WHERE id = $1', [req.params.id]);
    const target = learner?.user_id
      ? `/learners/${req.params.id}`
      : '/learners';
    res.redirect(target + '?error=' + encodeURIComponent(
      'Use the Reset Password button on the account page. A temporary password will be shown once.'
    ));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /learners/:id - Profile page (bio, class, parent contacts, attendance summary, results summary, fee balance)
// Accessible by staff, or by the learner himself, or parent of the learner
// ---------------------------------------------------------------------------
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const learnerId = req.params.id;

    // Authorization check: Staff, or learner themselves, or parent of learner
    const userRole = req.session.user.role;
    if (userRole === 'learner') {
      const myLearner = await queryOne('SELECT id FROM learners WHERE user_id = $1', [req.session.user.id]);
      if (!myLearner || myLearner.id !== learnerId) {
        return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can only view your own profile.', code: 403 });
      }
    } else if (userRole === 'parent') {
      const parentGuardian = await queryOne('SELECT id FROM guardians WHERE user_id = $1', [req.session.user.id]);
      if (!parentGuardian) {
        return res.status(403).render('error.njk', { title: 'Access Denied', message: 'No guardian profile found.', code: 403 });
      }
      const link = await queryOne('SELECT id FROM learner_guardians WHERE learner_id = $1 AND guardian_id = $2', [
        learnerId,
        parentGuardian.id
      ]);
      if (!link) {
        return res.status(403).render('error.njk', { title: 'Access Denied', message: 'You can only view your own children.', code: 403 });
      }
    }

    // 1. Learner details
    const learner = await queryOne(
      `SELECT l.*, c.name AS class_name, c.grade,
              p.username, p.email, p.status AS account_status,
              ct.full_name AS class_teacher_name
       FROM learners l
       LEFT JOIN classes c ON l.class_id = c.id
       LEFT JOIN profiles ct ON c.class_teacher_id = ct.id
       LEFT JOIN profiles p ON l.user_id = p.id
       WHERE l.id = $1`,
      [learnerId]
    );

    if (!learner) {
      return res.status(404).render('error.njk', { title: 'Not Found', message: 'Learner not found.', code: 404 });
    }

    // 2. Guardians
    const guardians = await queryAll(
      `SELECT g.*, lg.is_primary
       FROM guardians g
       JOIN learner_guardians lg ON g.id = lg.guardian_id
       WHERE lg.learner_id = $1
       ORDER BY lg.is_primary DESC`,
      [learnerId]
    );

    // 3. Attendance Summary (Total sessions, present, absent, rate)
    const attSummary = await queryOne(
      `SELECT 
         COUNT(*) AS total_days,
         COUNT(CASE WHEN status = 'present' THEN 1 END) AS present_days,
         COUNT(CASE WHEN status = 'absent' THEN 1 END) AS absent_days
       FROM attendance_records
       WHERE learner_id = $1`,
      [learnerId]
    );

    const totalDays = parseInt(attSummary?.total_days || 0, 10);
    const presentDays = parseInt(attSummary?.present_days || 0, 10);
    const attendanceRate = totalDays > 0 ? Math.round((presentDays / totalDays) * 100) : 100;

    // Recent 10 attendance records
    const recentAttendance = await queryAll(
      `SELECT ar.status, reg.date
       FROM attendance_records ar
       JOIN attendance_registers reg ON ar.register_id = reg.id
       WHERE ar.learner_id = $1
       ORDER BY reg.date DESC
       LIMIT 10`,
      [learnerId]
    );

    // 4. Results summary (recent exam marks)
    const reportCards = await queryAll(
      `SELECT e.id AS exam_id, e.name AS exam_name, e.term, e.year,
              COUNT(DISTINCT m.subject_id) FILTER (WHERE m.score IS NOT NULL) AS learning_area_count,
              ROUND(AVG(m.score) * 100.0 / NULLIF(e.max_marks, 0), 1) AS average_percentage
       FROM exams e
       JOIN marks m ON m.exam_id = e.id
       WHERE m.learner_id = $1
       GROUP BY e.id, e.name, e.term, e.year, e.max_marks, e.created_at
       ORDER BY e.year DESC, e.term DESC, e.created_at DESC`,
      [learnerId]
    );

    const [learningResults, learningCompetencies, learningCourseHistory] = await Promise.all([
      queryAll(
        `SELECT DISTINCT ON (result.submission_id) assignment.title, assignment.assignment_type,
                subject.name AS subject_name, result.academic_year, result.term, result.score,
                result.max_marks, result.percentage, result.feedback, result.marking_method,
                result.released_at, item.item_text AS outcome_text
         FROM learning_assignment_results result
         JOIN learning_assignments assignment ON assignment.id = result.assignment_id
         JOIN subjects subject ON subject.id = result.subject_id
         LEFT JOIN curriculum_items item ON item.id = result.curriculum_item_id
         WHERE result.learner_id = $1
         ORDER BY result.submission_id, result.version DESC`, [learnerId]
      ),
      queryAll(
        `WITH evidence AS (
           SELECT curriculum_item_id, percentage FROM learning_assignment_results WHERE learner_id = $1 AND curriculum_item_id IS NOT NULL
           UNION ALL
           SELECT course.curriculum_item_id, attempt.percentage FROM learning_exercise_attempts attempt
           JOIN learning_course_lessons lesson ON lesson.id = attempt.lesson_id
           JOIN learning_courses course ON course.id = lesson.course_id
           WHERE attempt.learner_id = $1 AND course.curriculum_item_id IS NOT NULL
         )
         SELECT item.item_text, item.subject, ROUND(AVG(evidence.percentage), 1) AS average_percentage,
                COUNT(*)::int AS assessment_count
         FROM evidence JOIN curriculum_items item ON item.id = evidence.curriculum_item_id
         GROUP BY item.id, item.item_text, item.subject
         ORDER BY item.subject, item.item_text`, [learnerId]
      ),
      queryAll(
        `SELECT course.title, course.category, enrollment.status, enrollment.completed_at,
                certificate.certificate_code
         FROM learning_course_enrollments enrollment
         JOIN learning_courses course ON course.id = enrollment.course_id
         LEFT JOIN learning_course_certificates certificate ON certificate.enrollment_id = enrollment.id
         WHERE enrollment.learner_id = $1 AND enrollment.status <> 'withdrawn'
         ORDER BY enrollment.enrolled_at DESC LIMIT 20`, [learnerId]
      )
    ]);

    // 5. Fee balance
    // Calculate total fees expected for learner's class vs total payments made
    const feeStructures = await queryAll(
      `SELECT fs.term, fs.year, fs.amount, fs.description
       FROM fee_structures fs
       WHERE fs.class_id = $1
       ORDER BY fs.year DESC, fs.term DESC`,
      [learner.class_id]
    );

    const totalFeesExpected = feeStructures.reduce((acc, f) => acc + Number(f.amount || 0), 0);

    const paymentsRes = await queryAll(
      `SELECT p.id, p.amount, p.method, p.reference, p.payment_date, p.created_at,
              p.fee_section, r.receipt_no
       FROM payments p
       LEFT JOIN receipts r ON r.payment_id = p.id
       WHERE p.learner_id = $1
       ORDER BY p.payment_date DESC, p.created_at DESC`,
      [learnerId]
    );

    const totalPaid = paymentsRes.reduce((acc, p) => acc + Number(p.amount || 0), 0);
    const feeBalance = totalFeesExpected - totalPaid;

    const canEdit = ['developer', 'secretary', 'head_teacher', 'director'].includes(req.session.user.role);
    const canViewFinance = ['developer', 'director', 'head_teacher', 'accountant', 'secretary', 'parent'].includes(req.session.user.role);
    const reportCardRoles = ['developer', 'director', 'head_teacher', 'deputy', 'senior_teacher', 'teacher', 'learner', 'parent'];
    const canViewReportCards = reportCardRoles.includes(req.session.user.role)
      && (req.session.user.role !== 'teacher' || await canAccessClass(req.session.user.id, learner.class_id));
    const isClassTeacher = Boolean(learner.class_teacher_id && learner.class_teacher_id === req.session.user.id);
    const canViewHealth = ['secretary', 'head_teacher', 'director', 'developer'].includes(req.session.user.role) || isClassTeacher;

    if (!canViewHealth) {
      learner.blood_group = null;
      learner.allergies = null;
      learner.chronic_conditions = null;
      learner.immunisation_status = null;
      learner.special_needs = null;
      learner.dietary_needs = null;
      learner.medical_notes = null;
    }

    res.render('learners/profile.njk', {
      title: `${learner.full_name} - Profile`,
      learner,
      guardians,
      canViewHealth,
      attSummary: {
        totalDays,
        presentDays,
        absentDays: totalDays - presentDays,
        attendanceRate
      },
      recentAttendance,
      reportCards,
      learningResults,
      learningCompetencies,
      learningCourseHistory,
      feeSummary: {
        totalFeesExpected,
        totalPaid,
        feeBalance
      },
      payments: paymentsRes,
      canEdit,
      canViewFinance,
      canViewReportCards,
      flash_success: req.query.admitted ? 'Learner successfully admitted!' : null
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
