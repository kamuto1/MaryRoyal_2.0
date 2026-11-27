#!/usr/bin/env node
/**
 * Load every KICD PDF in docs/kicd/ into the searchable knowledge base.
 * Only the text actually present in the PDF is stored. Visibility is controlled
 * by curriculum_approvals (Head Teacher), never by this script.
 */
require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { PDFParse } = require('pdf-parse');
const { authQuery, authQueryOne } = require('../src/db/connection');

const KICD_DIR = path.join(__dirname, '..', 'docs', 'kicd');

function metadata(filename) {
  // Normalise dots/underscores so names like GRADE.7.CRE_.pdf are recognised.
  const stem = filename
    .replace(/\.pdf$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const gradeMatch = stem.match(/\bGRADE[\s._-]*(\d+)\b/i) || stem.match(/\bGD[\s._-]*(\d+)\b/i);
  // PP1 and undated reference volumes have no numeric grade; store them as 0
  // (pre-primary / general reference) so no KICD PDF is silently skipped.
  const grade = gradeMatch ? Number(gradeMatch[1]) : 0;

  let subject = stem
    .replace(/\bGRADE[\s._-]*\d+\b/gi, '')
    .replace(/\bGD[\s._-]*\d+\b/gi, '')
    .replace(/\bTERM\s*\d+\b/gi, '')
    .replace(/\bCLASS\b/gi, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!subject) subject = 'General curriculum design';
  subject = subject.replace(/\b\w/g, c => c.toUpperCase());
  return { grade, subject };
}

function chunkPage(text, size = 1200) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length < 40) return [];
  const chunks = [];
  for (let i = 0; i < clean.length; i += size) chunks.push(clean.slice(i, i + size));
  return chunks;
}

async function main() {
  if (!fs.existsSync(KICD_DIR)) throw new Error(`Missing KICD folder: ${KICD_DIR}`);
  const owner = await authQueryOne(`SELECT id FROM profiles WHERE role='head_teacher' ORDER BY username LIMIT 1`);
  if (!owner) throw new Error('A Head Teacher account is required to own curriculum sources.');

  const files = fs.readdirSync(KICD_DIR).filter(f => f.toLowerCase().endsWith('.pdf')).sort();
  let inserted = 0;
  for (const filename of files) {
    const { grade, subject } = metadata(filename);
    const pdfPath = `/docs/kicd/${filename}`;
    let source = await authQueryOne(`SELECT id FROM curriculum_sources WHERE pdf_path=$1`, [pdfPath]);
    if (!source) {
      source = await authQueryOne(
        `INSERT INTO curriculum_sources (grade, subject, pdf_path, uploaded_by, status)
         VALUES ($1,$2,$3,$4,'pending') RETURNING id`,
        [grade, subject, pdfPath, owner.id]
      );
    }

    const parser = new PDFParse({ data: fs.readFileSync(path.join(KICD_DIR, filename)) });
    let parsed;
    try { parsed = await parser.getText(); }
    catch (err) { console.log(`  skip (unreadable PDF): ${filename} — ${err.message}`); continue; }
    finally { await parser.destroy(); }

    await authQuery(`DELETE FROM curriculum_chunks WHERE source_id=$1`, [source.id]);
    for (const [index, page] of (parsed.pages || []).entries()) {
      for (const text of chunkPage(page.text || page.textContent || '')) {
        await authQuery(
          `INSERT INTO curriculum_chunks (source_id, grade, subject, page_no, source_text)
           VALUES ($1,$2,$3,$4,$5)`,
          [source.id, grade, subject, page.num || index + 1, text]
        );
        inserted++;
      }
    }
    console.log(`  ${filename}: grade ${grade}, ${subject}, ${(parsed.pages || []).length} pages`);
  }
  console.log(` ingested ${inserted} chunks from ${files.length} PDF(s).`);
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
