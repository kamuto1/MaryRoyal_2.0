'use strict';

function lessonSourceText(lesson) {
  return [
    `Lesson ${lesson.lesson_id}`,
    `Term ${lesson.term}, week ${lesson.week}, lesson ${lesson.lesson_no}`,
    `Type: ${lesson.type}`,
    `Strand: ${lesson.strand}`,
    `Sub-strand: ${lesson.sub_strand}`,
    `Learning outcomes: ${lesson.outcomes}`,
    `Key questions: ${lesson.key_questions}`,
    `Competencies: ${lesson.competencies}`,
    `Values: ${lesson.values}`,
    `Learning experiences: ${lesson.learning_experiences}`,
    `Resources: ${lesson.resources}`,
    `Assessment: ${lesson.assessment}`,
    `Source: ${lesson.source}`
  ].filter(line => !line.endsWith(': ')).join('\n');
}

async function importCurriculumScheme(client, options) {
  const {
    grade, subject, year, title, fileName, filePath, fileHash, uploadedBy,
    uploadedByRole = 'developer', lessons
  } = options;
  if (!Array.isArray(lessons) || lessons.length === 0) {
    throw new Error('A curriculum scheme must contain at least one lesson.');
  }

  const duplicate = await client.query(
    'SELECT id FROM curriculum_schemes WHERE file_hash = $1 LIMIT 1',
    [fileHash]
  );
  if (duplicate.rows.length) throw new Error('This exact CSV has already been imported.');

  const versions = await client.query(
    `SELECT COALESCE(MAX(version), 0)::int AS version
     FROM curriculum_schemes
     WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND year = $3`,
    [grade, subject, year]
  );
  const version = versions.rows[0].version + 1;

  const sourceResult = await client.query(
    `INSERT INTO curriculum_sources
       (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
        processing_status, processing_progress, source_type, uploaded_by_role, uploaded_at)
     VALUES ($1, $2, $3, $4, 'pending', $5, 1, $6, 'completed', 100, 'school_scheme', $7, NOW())
     RETURNING id`,
    [grade, subject, filePath, uploadedBy, fileHash, year, uploadedByRole]
  );
  const sourceId = sourceResult.rows[0].id;

  const schemeResult = await client.query(
    `INSERT INTO curriculum_schemes
       (source_id, grade, subject, year, title, file_name, file_hash, version, uploaded_by, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending_approval')
     RETURNING id`,
    [sourceId, grade, subject, year, title, fileName, fileHash, version, uploadedBy]
  );
  const schemeId = schemeResult.rows[0].id;
  const strandIds = new Map();
  const subStrandIds = new Map();

  for (const lesson of lessons) {
    const sourceText = lessonSourceText(lesson);
    await client.query(
      `INSERT INTO curriculum_lessons
       (scheme_id, lesson_id, term, year, week, lesson_no, lesson_type, strand, sub_strand,
        outcomes, key_questions, competencies, values_text, learning_experiences, resources,
        assessment, source_text)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        schemeId, lesson.lesson_id, lesson.term, lesson.year, lesson.week, lesson.lesson_no,
        lesson.type, lesson.strand, lesson.sub_strand, lesson.outcomes, lesson.key_questions,
        lesson.competencies, lesson.values, lesson.learning_experiences, lesson.resources,
        lesson.assessment, lesson.source
      ]
    );

    await client.query(
      `INSERT INTO curriculum_chunks (source_id, grade, subject, page_no, source_text)
       VALUES ($1, $2, $3, NULL, $4)`,
      [sourceId, grade, subject, sourceText]
    );

    let parentId = null;
    if (lesson.type === 'teaching') {
      const strandKey = lesson.strand.toLowerCase();
      if (!strandIds.has(strandKey)) {
        const result = await client.query(
          `INSERT INTO curriculum_items
           (grade, subject, item_type, item_text, source_id, source_text, approved_by, approved_at, approval_origin)
           VALUES ($1,$2,'strand',$3,$4,$5,NULL,NULL,'human') RETURNING id`,
          [grade, subject, lesson.strand, sourceId, sourceText]
        );
        strandIds.set(strandKey, result.rows[0].id);
      }
      const subStrandKey = `${strandKey}\u0000${lesson.sub_strand.toLowerCase()}`;
      if (!subStrandIds.has(subStrandKey)) {
        const result = await client.query(
          `INSERT INTO curriculum_items
           (grade, subject, item_type, item_text, parent_id, source_id, source_text, approved_by, approved_at, approval_origin)
           VALUES ($1,$2,'sub_strand',$3,$4,$5,$6,NULL,NULL,'human') RETURNING id`,
          [grade, subject, lesson.sub_strand, strandIds.get(strandKey), sourceId, sourceText]
        );
        subStrandIds.set(subStrandKey, result.rows[0].id);
      }
      parentId = subStrandIds.get(subStrandKey);
    }

    await client.query(
      `INSERT INTO curriculum_items
       (grade, subject, item_type, item_text, parent_id, source_id, source_text, approved_by, approved_at, approval_origin)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,NULL,'human')`,
      [
         grade, subject, lesson.type === 'assessment' ? 'suggested_assessment' : 'outcome',
        lesson.outcomes, parentId, sourceId, sourceText
      ]
    );
  }

  return { schemeId, sourceId, version, lessonCount: lessons.length, subject, year };
}

async function approveImportedCurriculumScheme(client, sourceId, approverId, approvalOrigin = 'human') {
  const pending = await client.query(
    `SELECT id, grade, subject, year, uploaded_by
     FROM curriculum_schemes
     WHERE source_id = $1 AND status = 'pending_approval'
     FOR UPDATE`,
    [sourceId]
  );
  if (!pending.rows.length) return null;

  const scheme = pending.rows[0];
  if (scheme.uploaded_by === approverId) {
    throw new Error('You cannot approve your own curriculum CSV upload.');
  }

  await client.query(
    `UPDATE curriculum_items
     SET approved_by = $2, approved_at = NOW(), approval_origin = $3, updated_at = NOW()
     WHERE source_id = $1 AND superseded_at IS NULL`,
    [sourceId, approverId, approvalOrigin]
  );

  const oldSchemes = await client.query(
    `SELECT id, source_id FROM curriculum_schemes
     WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND year = $3
       AND status = 'active' AND id <> $4
     FOR UPDATE`,
    [scheme.grade, scheme.subject, scheme.year, scheme.id]
  );
  if (oldSchemes.rows.length) {
    const oldIds = oldSchemes.rows.map(row => row.id);
    const oldSourceIds = oldSchemes.rows.map(row => row.source_id);
    await client.query(
      `UPDATE curriculum_schemes
       SET status = 'archived', archived_at = NOW(),
           archived_reason = 'Replaced by an approved curriculum scheme',
           updated_at = NOW()
       WHERE id = ANY($1::uuid[])`,
      [oldIds]
    );
    await client.query(
      `UPDATE curriculum_sources
       SET archived = TRUE, archived_at = NOW(),
           archived_reason = 'Replaced by an approved curriculum scheme',
           file_purge_after = NOW() + INTERVAL '30 days',
           updated_at = NOW()
       WHERE id = ANY($1::uuid[])`,
      [oldSourceIds]
    );
    await client.query(
      `UPDATE curriculum_items
       SET superseded_at = NOW(), archived = TRUE, archived_at = NOW(),
           archived_reason = 'Replaced by an approved curriculum scheme',
           updated_at = NOW()
       WHERE source_id = ANY($1::uuid[]) AND superseded_at IS NULL`,
      [oldSourceIds]
    );
    await client.query(
      `UPDATE curriculum_approvals
       SET withdrawn_at = NOW(), updated_at = NOW()
       WHERE grade = $1 AND LOWER(subject) = LOWER($2) AND withdrawn_at IS NULL`,
      [scheme.grade, scheme.subject]
    );
  }

  const activated = await client.query(
    `UPDATE curriculum_schemes SET status = 'active', updated_at = NOW()
     WHERE id = $1 AND status = 'pending_approval'
     RETURNING id`,
    [scheme.id]
  );
  if (!activated.rows.length) return null;

  await client.query(
    `INSERT INTO curriculum_approvals (grade, subject, approved_by, approved_at, withdrawn_at)
     VALUES ($1, $2, $3, NOW(), NULL)
     ON CONFLICT (grade, subject) DO UPDATE
       SET approved_by = EXCLUDED.approved_by, approved_at = NOW(),
           withdrawn_at = NULL, updated_at = NOW()`,
    [scheme.grade, scheme.subject, approverId]
  );
  return scheme;
}

module.exports = { importCurriculumScheme, approveImportedCurriculumScheme, lessonSourceText };
