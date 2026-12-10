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

  await client.query(
    'SELECT pg_advisory_xact_lock(hashtext($1))',
    [`curriculum-scheme:${grade}:${String(subject).trim().toLowerCase()}:${year}`]
  );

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
  const preparedLessons = lessons.map(lesson => ({
    lesson_id: lesson.lesson_id,
    term: lesson.term,
    year: lesson.year,
    week: lesson.week,
    lesson_no: lesson.lesson_no,
    lesson_type: lesson.type,
    strand: lesson.strand,
    sub_strand: lesson.sub_strand,
    outcomes: lesson.outcomes,
    key_questions: lesson.key_questions,
    competencies: lesson.competencies,
    values_text: lesson.values,
    learning_experiences: lesson.learning_experiences,
    resources: lesson.resources,
    assessment: lesson.assessment,
    source_text: lessonSourceText(lesson)
  }));

  // Insert the rows in sets. The old per-lesson insert loop made several
  // sequential database round trips for every CSV row and could exceed the
  // serverless request window on a full grade file.
  await client.query(
    `INSERT INTO curriculum_lessons
       (scheme_id, lesson_id, term, year, week, lesson_no, lesson_type, strand, sub_strand,
        outcomes, key_questions, competencies, values_text, learning_experiences, resources,
        assessment, source_text)
     SELECT $1, lesson.lesson_id, lesson.term, lesson.year, lesson.week, lesson.lesson_no,
            lesson.lesson_type, lesson.strand, lesson.sub_strand, lesson.outcomes,
            lesson.key_questions, lesson.competencies, lesson.values_text,
            lesson.learning_experiences, lesson.resources, lesson.assessment, lesson.source_text
     FROM jsonb_to_recordset($2::jsonb) AS lesson(
       lesson_id text, term integer, year integer, week integer, lesson_no integer,
       lesson_type text, strand text, sub_strand text, outcomes text, key_questions text,
       competencies text, values_text text, learning_experiences text, resources text,
       assessment text, source_text text
     )`,
    [schemeId, JSON.stringify(preparedLessons)]
  );

  await client.query(
    `INSERT INTO curriculum_chunks (source_id, grade, subject, page_no, source_text)
     SELECT $1, $2, $3, NULL, lesson.source_text
     FROM jsonb_to_recordset($4::jsonb) AS lesson(source_text text)`,
    [sourceId, grade, subject, JSON.stringify(preparedLessons)]
  );

  const strandRows = new Map();
  for (const lesson of preparedLessons) {
    if (lesson.lesson_type !== 'teaching') continue;
    const key = lesson.strand.toLowerCase();
    if (!strandRows.has(key)) {
      strandRows.set(key, { item_text: lesson.strand, source_text: lesson.source_text });
    }
  }
  const strandIds = new Map();
  if (strandRows.size) {
    const result = await client.query(
      `INSERT INTO curriculum_items
         (grade, subject, item_type, item_text, source_id, source_text, approved_by, approved_at, approval_origin)
       SELECT $2, $3, 'strand', item.item_text, $4, item.source_text, NULL, NULL, 'human'
       FROM jsonb_to_recordset($1::jsonb) AS item(item_text text, source_text text)
       RETURNING id, item_text`,
      [JSON.stringify([...strandRows.values()]), grade, subject, sourceId]
    );
    for (const row of result.rows) strandIds.set(row.item_text.toLowerCase(), row.id);
  }

  const subStrandRows = new Map();
  for (const lesson of preparedLessons) {
    if (lesson.lesson_type !== 'teaching') continue;
    const strandKey = lesson.strand.toLowerCase();
    const subStrandKey = `${strandKey}\u0000${lesson.sub_strand.toLowerCase()}`;
    if (!subStrandRows.has(subStrandKey)) {
      subStrandRows.set(subStrandKey, {
        item_text: lesson.sub_strand,
        parent_id: strandIds.get(strandKey),
        source_text: lesson.source_text
      });
    }
  }
  const subStrandIds = new Map();
  if (subStrandRows.size) {
    const result = await client.query(
      `INSERT INTO curriculum_items
         (grade, subject, item_type, item_text, parent_id, source_id, source_text, approved_by, approved_at, approval_origin)
       SELECT $2, $3, 'sub_strand', item.item_text, item.parent_id, $4, item.source_text, NULL, NULL, 'human'
       FROM jsonb_to_recordset($1::jsonb) AS item(item_text text, parent_id uuid, source_text text)
       RETURNING id, item_text, parent_id`,
      [JSON.stringify([...subStrandRows.values()]), grade, subject, sourceId]
    );
    for (const row of result.rows) {
      subStrandIds.set(`${row.parent_id}\u0000${row.item_text.toLowerCase()}`, row.id);
    }
  }

  const outcomeRows = preparedLessons.map(lesson => {
    let parentId = null;
    if (lesson.lesson_type === 'teaching') {
      const strandId = strandIds.get(lesson.strand.toLowerCase());
      parentId = subStrandIds.get(`${strandId}\u0000${lesson.sub_strand.toLowerCase()}`);
    }
    return {
      item_type: lesson.lesson_type === 'assessment' ? 'suggested_assessment' : 'outcome',
      item_text: lesson.outcomes,
      parent_id: parentId,
      source_text: lesson.source_text
    };
  });
  await client.query(
    `INSERT INTO curriculum_items
       (grade, subject, item_type, item_text, parent_id, source_id, source_text, approved_by, approved_at, approval_origin)
     SELECT $2, $3, item.item_type, item.item_text, item.parent_id, $4, item.source_text, NULL, NULL, 'human'
     FROM jsonb_to_recordset($1::jsonb) AS item(item_type text, item_text text, parent_id uuid, source_text text)`,
    [JSON.stringify(outcomeRows), grade, subject, sourceId]
  );

  return { schemeId, sourceId, version, lessonCount: lessons.length, subject, year };
}

async function archivePendingCurriculumSchemes(
  client,
  { grade, subject, year, uploaderRole = 'developer', replacementSchemeId }
) {
  const pending = await client.query(
    `SELECT scheme.id AS scheme_id, scheme.source_id
     FROM curriculum_schemes scheme
     JOIN curriculum_sources source ON source.id = scheme.source_id
     WHERE scheme.grade = $1
       AND LOWER(scheme.subject) = LOWER($2)
       AND scheme.year = $3
       AND scheme.status = 'pending_approval'
       AND scheme.id <> $5
       AND source.status = 'pending'
       AND source.source_type = 'school_scheme'
       AND source.uploaded_by_role = $4
       AND COALESCE(source.archived, FALSE) = FALSE
     FOR UPDATE OF scheme, source`,
    [grade, subject, year, uploaderRole, replacementSchemeId]
  );
  if (!pending.rows.length) return [];

  const schemeIds = pending.rows.map(row => row.scheme_id);
  const sourceIds = pending.rows.map(row => row.source_id);
  const archivedReason = 'Superseded by a newer pending curriculum CSV upload';

  await client.query(
    `UPDATE curriculum_schemes
     SET status = 'archived', archived_at = NOW(), archived_reason = $2, updated_at = NOW()
     WHERE id = ANY($1::uuid[])`,
    [schemeIds, archivedReason]
  );
  await client.query(
    `UPDATE curriculum_sources
     SET status = 'rejected', archived = TRUE, archived_at = NOW(),
         archived_reason = $2, file_purge_after = NOW() + INTERVAL '30 days',
         updated_at = NOW()
     WHERE id = ANY($1::uuid[]) AND status = 'pending'`,
    [sourceIds, archivedReason]
  );
  return pending.rows.map(row => ({ schemeId: row.scheme_id, sourceId: row.source_id }));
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

module.exports = {
  importCurriculumScheme,
  archivePendingCurriculumSchemes,
  approveImportedCurriculumScheme,
  lessonSourceText
};
