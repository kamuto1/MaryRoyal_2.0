'use strict';

require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { PDFParse } = require('pdf-parse');
const { query, queryOne, transaction, pool, authQueryOne, runWithSecurityContext } = require('../src/db/connection');
const { extractKicdCandidates } = require('../src/lib/kicd-extractor');

async function runExtraction() {
  const pdfPath = path.join(__dirname, '..', 'docs', 'kicd', 'GRADE-4-AGRICULTURE-NUTRITION.pdf');
  if (!fs.existsSync(pdfPath)) throw new Error(`KICD PDF not found: ${pdfPath}`);

  const parser = new PDFParse({ data: fs.readFileSync(pdfPath) });
  let parsed;
  try {
    parsed = await parser.getText();
  } finally {
    await parser.destroy();
  }
  if (!parsed.text || !parsed.text.trim()) {
    throw new Error('This PDF has no readable text. Run OCR or use a text-based copy.');
  }

  const candidates = extractKicdCandidates(parsed.pages);
  if (!candidates.length) throw new Error('No curriculum candidates were found in the readable PDF text.');

  const pdfPathForDb = '/docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf';
  const developer = await authQueryOne(`SELECT id FROM profiles WHERE role = 'developer' ORDER BY created_at LIMIT 1`);
  if (!developer) throw new Error('No Developer account is available to run this maintenance import.');

  await runWithSecurityContext({ id: developer.id, role: 'developer' }, async () => {
  let source = await queryOne(
    `SELECT id FROM curriculum_sources WHERE grade = $1 AND subject = $2 AND pdf_path = $3 ORDER BY created_at LIMIT 1`,
    [4, 'Agriculture and Nutrition', pdfPathForDb]
  );
  if (!source) {
    const uploader = await queryOne(`SELECT id FROM profiles WHERE role = 'developer' ORDER BY created_at LIMIT 1`);
    source = await queryOne(
      `INSERT INTO curriculum_sources (grade, subject, pdf_path, uploaded_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [4, 'Agriculture and Nutrition', pdfPathForDb, uploader?.id || null]
    );
  }

  await transaction(async client => {
    await client.query(`DELETE FROM curriculum_candidates WHERE source_id = $1 AND status = 'pending'`, [source.id]);
    for (const candidate of candidates) {
      await client.query(
        `INSERT INTO curriculum_candidates (source_id, page_no, source_text, proposed_type, proposed_text, proposed_parent_text, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending')`,
        [source.id, candidate.page_no, candidate.source_text, candidate.proposed_type, candidate.proposed_text, candidate.proposed_parent_text]
      );
    }
  });

  console.log(`Stored ${candidates.length} pending candidates for Grade 4 Agriculture and Nutrition.`);
  console.log('| # | Type | Candidate text | PDF page |');
  console.log('|---:|---|---|---:|');
  candidates.forEach((candidate, index) => {
    const text = candidate.proposed_text.replace(/\|/g, '\\|');
    console.log(`| ${index + 1} | ${candidate.proposed_type} | ${text} | ${candidate.page_no} |`);
  });
  });
}

runExtraction()
  .catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
