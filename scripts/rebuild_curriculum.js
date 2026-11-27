#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: '.env.local' });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { extractPagesFromPdf } = require('../src/lib/kicd-extractor');
const { flattenTree } = require('../src/lib/kicd-extractor');
const { extractLayoutTree } = require('../src/lib/layout-extractor');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/postgres'
});
const SOURCE_DIR = path.join(__dirname, '..', 'docs', 'kicd');
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'curriculum');

function normalizeStem(filename) {
  return filename
    .replace(/\.pdf$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function metadata(filename) {
  const stem = normalizeStem(filename);
  const upper = stem.toUpperCase();
  if (/\bSCHEMES?\b/.test(upper) || /\bART\s+GD\s+6\b/.test(upper) || /\bMAT\s+GD\s+6\b/.test(upper)) {
    return null;
  }

  const gradeMatch = stem.match(/\bGRADE[\s._-]*(\d+)\b/i) || stem.match(/\bGD[\s._-]*(\d+)\b/i) || stem.match(/\bFG(\d+)\b/i);
  const grade = gradeMatch ? Number(gradeMatch[1]) : (/^PP1\b/i.test(stem) ? 0 : null);
  if (grade === null) return null;

  let subject = stem
    .replace(/\bGRADE[\s._-]*\d+\b/gi, '')
    .replace(/\bGD[\s._-]*\d+\b/gi, '')
    .replace(/\bFG\d+\b/gi, '')
    .replace(/\bTERM\s*\d+\b/gi, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const subjectMap = [
    [/^CRE(?:\s|$)/i, 'Christian Religious Education'],
    [/^Kiswahili\b/i, 'Kiswahili'],
    [/^English\b/i, 'English'],
    [/^Mathematics\b/i, 'Mathematics'],
    [/^Integrated Science\b/i, 'Integrated Science'],
    [/^Social Studies\b/i, 'Social Studies'],
    [/Agriculture Nutrition/i, 'Agriculture and Nutrition'],
    [/Creative Arts Sports/i, 'Creative Arts and Sports'],
    [/Creative Arts/i, 'Creative Arts'],
    [/Pre Technical Studies/i, 'Pre-Technical Studies'],
    [/Environmental Activities/i, 'Environmental Activities'],
    [/Creative Activities/i, 'Creative Activities'],
    [/Curriculum Design PP1/i, 'Pre-Primary 1'],
    [/PP1 Creative Art/i, 'Creative Activities']
  ];
  for (const [pattern, name] of subjectMap) {
    if (pattern.test(subject) || pattern.test(stem)) subject = name;
  }
  if (!subject) subject = 'General Curriculum Design';

  const termMatch = stem.match(/\bTERM\s*(\d)\b/i);
  const term = termMatch ? Number(termMatch[1]) : null;
  const yearMatch = stem.match(/\b20\d{2}\b/);
  const year = yearMatch ? Number(yearMatch[0]) : (grade === 0 ? 2017 : new Date().getFullYear());
  return { grade, subject, term, year };
}

function chunkPage(text, size = 1200) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 40) return [];
  const chunks = [];
  for (let i = 0; i < clean.length; i += size) chunks.push(clean.slice(i, i + size));
  return chunks;
}

async function clearCurriculum(client) {
  await client.query('DELETE FROM ratings');
  await client.query('DELETE FROM coverage_entries');
  await client.query('DELETE FROM lesson_plans');
  await client.query('DELETE FROM scheme_weeks');
  await client.query('DELETE FROM schemes');
  await client.query('DELETE FROM curriculum_approvals');
  await client.query('DELETE FROM curriculum_candidates');
  await client.query('DELETE FROM curriculum_chunks');
  await client.query('DELETE FROM kicd_processing_log');

  await client.query('UPDATE curriculum_items SET parent_id = NULL');
  await client.query('DELETE FROM curriculum_items');
  await client.query('DELETE FROM curriculum_sources');
}

async function main() {
  if (!fs.existsSync(SOURCE_DIR)) throw new Error(`Missing source directory: ${SOURCE_DIR}`);
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const owner = await client.query(
      `SELECT id FROM profiles WHERE role='developer' AND status='active'
       UNION ALL
       SELECT id FROM profiles WHERE role='head_teacher' AND status='active'
       ORDER BY id LIMIT 1`
    );
    if (!owner.rows.length) throw new Error('A Developer or active Head Teacher account is required.');

    await clearCurriculum(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const files = fs.readdirSync(SOURCE_DIR)
    .filter(filename => /\.pdf$/i.test(filename))
    .sort();

  const importOwner = await pool.query(
    `SELECT id FROM profiles WHERE role='developer' AND status='active'
     UNION ALL
     SELECT id FROM profiles WHERE role='head_teacher' AND status='active'
     ORDER BY id LIMIT 1`
  );
  if (!importOwner.rows.length) throw new Error('A Developer or active Head Teacher account is required.');
  const ownerId = importOwner.rows[0].id;

  let sourceCount = 0;
  let chunkCount = 0;
  let candidateCount = 0;
  const report = [];

  for (const filename of files) {
    const meta = metadata(filename);
    if (!meta) continue;
    const sourcePath = path.join(SOURCE_DIR, filename);
    const bytes = fs.readFileSync(sourcePath);
    const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
    const storedName = `${Date.now()}-${filename.replace(/[^a-z0-9._-]/gi, '_')}`;
    fs.copyFileSync(sourcePath, path.join(UPLOAD_DIR, storedName));
    const pdfPath = `/uploads/curriculum/${storedName}`;

    const pages = await extractPagesFromPdf(bytes);
    const source = await pool.query(
      `INSERT INTO curriculum_sources
       (grade, subject, pdf_path, uploaded_by, status, file_hash, term, year,
        processing_status, processing_progress, uploaded_by_role, uploaded_at)
       VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,'pending',0,'developer',NOW())
       RETURNING id`,
      [meta.grade, meta.subject, pdfPath, ownerId, fileHash, meta.term, meta.year]
    );
    const sourceId = source.rows[0].id;

    for (const page of pages) {
      for (const chunk of chunkPage(page.text)) {
        await pool.query(
          `INSERT INTO curriculum_chunks (source_id, grade, subject, page_no, source_text)
           VALUES ($1,$2,$3,$4,$5)`,
          [sourceId, meta.grade, meta.subject, page.num, chunk]
        );
        chunkCount++;
      }
    }

    let candidates = [];
    try {
      const tree = await extractLayoutTree(pages, {
        grade: meta.grade,
        subject: meta.subject,
        log: () => {}
      });
      candidates = flattenTree(tree);
    } catch (error) {
      await pool.query(
        `UPDATE curriculum_sources
         SET processing_status='failed', processing_progress=0, processing_error=$2
         WHERE id=$1`,
        [sourceId, error.message]
      );
    }

    if (candidates.length) {
      await pool.query(
        `UPDATE curriculum_sources
         SET processing_status='completed', processing_progress=100, processing_error=NULL,
             needs_review=$2, structural_checks=$3
         WHERE id=$1`,
        [sourceId, false, JSON.stringify([])]
      );
      for (const item of candidates) {
        await pool.query(
          `INSERT INTO curriculum_candidates
           (source_id, page_no, source_text, proposed_type, proposed_text, proposed_parent_text,
            key_inquiry_questions, suggested_assessment, learning_resources, extraction_method,
            validation_status, page_range, parent_text, node_number, unplaced, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'pending')`,
          [
            sourceId, item.page_no, item.source_text, item.proposed_type, item.proposed_text,
            item.proposed_parent_text,
            item.key_inquiry_questions ? JSON.stringify(item.key_inquiry_questions) : null,
            item.suggested_assessment ? JSON.stringify(item.suggested_assessment) : null,
            item.learning_resources ? JSON.stringify(item.learning_resources) : null,
            item.extraction_method || 'rule', item.validation_status || 'valid',
            item.page_range || null, item.proposed_parent_text, item.node_number || null,
            Boolean(item.unplaced)
          ]
        );
        candidateCount++;
      }
      await pool.query(
        `INSERT INTO kicd_processing_log (source_id, step, detail, level)
         VALUES ($1,'completed',$2,'info')`,
        [sourceId, `${candidates.length} candidates extracted`]
      );
    } else {
      await pool.query(
        `UPDATE curriculum_sources
         SET processing_status='completed', processing_progress=100, processing_error=NULL
         WHERE id=$1`,
        [sourceId]
      );
    }

    sourceCount++;
    report.push(`${meta.grade}|${meta.subject}|${filename}|${candidates.length}`);
  }

  console.log(JSON.stringify({
    sources: sourceCount,
    chunks: chunkCount,
    candidates: candidateCount,
    files: report
  }, null, 2));
}

main()
  .catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
