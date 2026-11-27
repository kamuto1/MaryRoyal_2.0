#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: '.env.local' });

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool, runWithSecurityContext } = require('../src/db/connection');
const { parseCurriculumCsv } = require('../src/lib/curriculum-csv');
const { importCurriculumScheme } = require('../src/lib/curriculum-import');
const { notifyRoles } = require('../src/lib/notifications');

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) throw new Error('Usage: npm run db:import-curriculum -- <curriculum.csv>');

  const absoluteInput = path.resolve(inputPath);
  const bytes = fs.readFileSync(absoluteInput);
  const parsed = parseCurriculumCsv(bytes.toString('utf8'));
  const configuredYear = process.env.CURRICULUM_YEAR;
  const year = configuredYear === undefined ? parsed.year : Number(configuredYear);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error('CURRICULUM_YEAR must be a whole year between 2000 and 2100.');
  }
  const groups = parsed.groups.map(group => {
    const subject = parsed.groups.length === 1 && process.env.CURRICULUM_SUBJECT
      ? process.env.CURRICULUM_SUBJECT
      : group.subject || (group.subjectCode === 'CRE' ? 'Christian Religious Education' : '');
    if (!subject) throw new Error(`Set a subject name for subject code ${group.subjectCode}.`);
    const fileHash = parsed.groups.length === 1 && year === parsed.year
      ? crypto.createHash('sha256').update(bytes).digest('hex')
      : crypto.createHash('sha256').update(bytes).update(`:${group.subjectCode}:${year}`).digest('hex');
    return { ...group, subject, fileHash };
  });
  if (!groups.length) throw new Error('The curriculum CSV has no subject groups.');

  const developerResult = await pool.query(
    `SELECT id FROM profiles WHERE role = 'developer' ORDER BY created_at ASC LIMIT 1`
  );
  if (!developerResult.rows.length) throw new Error('No Developer account exists to own this curriculum upload.');
  const uploadedBy = developerResult.rows[0].id;

  const uploadDirectory = path.join(__dirname, '..', 'uploads', 'curriculum');
  fs.mkdirSync(uploadDirectory, { recursive: true });
  const fileHash = crypto.createHash('sha256').update(bytes).digest('hex');
  const safeBase = `grade${parsed.grade}-curriculum-${year}-${fileHash.slice(0, 12)}`;
  const storedName = `${safeBase}.csv`;
  const storedPath = path.join(uploadDirectory, storedName);
  const filePath = `/uploads/curriculum/${storedName}`;
  let copied = false;
  let committed = false;
  let client;

  try {
    for (const group of groups) {
      const duplicate = await pool.query(
        'SELECT id FROM curriculum_schemes WHERE file_hash = $1 LIMIT 1',
        [group.fileHash]
      );
      if (duplicate.rows.length) {
        throw new Error(`The ${group.subject} curriculum for ${year} has already been imported.`);
      }
    }

    fs.copyFileSync(absoluteInput, storedPath, fs.constants.COPYFILE_EXCL);
    copied = true;
    client = await pool.connect();
    await client.query('BEGIN');
    const imports = [];
    for (const group of groups) {
      const result = await importCurriculumScheme(client, {
        grade: parsed.grade,
        subject: group.subject,
        year,
        title: `Grade ${parsed.grade} ${group.subject} - ${year} curriculum`,
        fileName: path.basename(absoluteInput),
        filePath,
        fileHash: group.fileHash,
        uploadedBy,
        lessons: group.lessons.map(lesson => ({ ...lesson, year }))
      });
      imports.push({
        schemeId: result.schemeId,
        subject: result.subject,
        year: result.year,
        lessons: result.lessonCount,
        version: result.version
      });
    }
    await client.query('COMMIT');
    committed = true;
    try {
      await runWithSecurityContext({ id: uploadedBy, role: 'developer' }, () =>
        notifyRoles(['developer', 'deputy', 'senior_teacher', 'head_teacher'], 'curriculum',
          `Grade ${parsed.grade} curriculum CSV ${path.basename(absoluteInput)} uploaded: ${parsed.groups.length} learning areas and ${parsed.lessons.length} lessons are awaiting academic approval.`)
      );
    } catch (error) {
      throw new Error(`Curriculum import committed, but reviewer notifications failed: ${error.message}`);
    }
    console.log(JSON.stringify({
      grade: parsed.grade,
      year,
      imports,
      totalLessons: imports.reduce((sum, item) => sum + item.lessons, 0),
      approvalStatus: 'pending_approval',
      storedPath
    }, null, 2));
  } catch (err) {
    if (client && !committed) await client.query('ROLLBACK');
    if (copied && !committed && fs.existsSync(storedPath)) fs.unlinkSync(storedPath);
    throw err;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('Curriculum import failed:', err.message);
  process.exitCode = 1;
});
