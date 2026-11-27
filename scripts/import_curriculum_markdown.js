#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: '.env.local' });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { HEADERS, parseCurriculumCsv } = require('../src/lib/curriculum-csv');
const { importCurriculumScheme } = require('../src/lib/curriculum-import');
const { parseCurriculumMarkdown } = require('../src/lib/curriculum-markdown');

const apply = process.argv.includes('--apply');
const inputPaths = process.argv.slice(2).filter(argument => argument !== '--apply');
if (inputPaths.length !== 2) {
  console.error('Usage: node scripts/import_curriculum_markdown.js <grade-1.md> <grade-2.md> [--apply]');
  process.exit(1);
}

function csvCell(value) {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

function toCsv(group) {
  const rows = [HEADERS.join(',')];
  for (const lesson of group.lessons) {
    const values = {
      lesson_id: lesson.lesson_id,
      subject: group.subject,
      term: lesson.term,
      year: lesson.year,
      week: lesson.week,
      lesson_no: lesson.lesson_no,
      type: lesson.type,
      strand: lesson.strand,
      sub_strand: lesson.sub_strand,
      outcomes: lesson.outcomes,
      key_questions: lesson.key_questions,
      competencies: lesson.competencies,
      values: lesson.values,
      learning_experiences: lesson.learning_experiences,
      resources: lesson.resources,
      assessment: lesson.assessment,
      source: lesson.source
    };
    rows.push(HEADERS.map(header => csvCell(values[header])).join(','));
  }
  return rows.join('\r\n');
}

async function main() {
  const curriculum = inputPaths.map((filePath, index) => {
    const expectedGrade = index + 1;
    const parsed = parseCurriculumMarkdown(fs.readFileSync(filePath, 'utf8'), expectedGrade);
    return { ...parsed, filePath };
  });
  const allGroups = curriculum.flatMap(item => item.groups.map(group => ({
    ...group,
    grade: item.grade,
    sourcePath: item.filePath
  })));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const existing = await pool.query(
      `SELECT grade, subject, year, status
       FROM curriculum_schemes
       WHERE status IN ('active', 'pending_approval')`
    );
    const existingKeys = new Set(existing.rows.map(row =>
      `${row.grade}|${row.subject.trim().toLowerCase()}|${row.year}`
    ));
    const pending = allGroups.filter(group => {
      const subject = group.grade === 1 && group.subjectCode === 'CHRI'
        ? 'Christian Religious Education'
        : group.subject;
      group.targetSubject = subject;
      const key = `${group.grade}|${subject.trim().toLowerCase()}|${group.year}`;
      if (existingKeys.has(key)) {
        console.log(`Skip Grade ${group.grade} ${subject}: a current scheme already exists.`);
        return false;
      }
      return true;
    });

    for (const group of pending) {
      const csv = toCsv(group);
      const parsed = parseCurriculumCsv(csv, group.grade);
      if (parsed.groups.length !== 1 || parsed.groups[0].subjectCode !== group.subjectCode
          || parsed.lessons.length !== group.lessons.length) {
        throw new Error(`CSV validation failed for Grade ${group.grade} ${group.subject}.`);
      }
      console.log(`Grade ${group.grade} ${group.subject} (${group.subjectCode}): ${group.lessons.length} lessons`);
    }
    if (!apply) {
      console.log(`Dry run complete; ${pending.length} subject schemes are ready to import.`);
      return;
    }

    const uploader = await pool.query(
      `SELECT id FROM profiles WHERE role='developer' AND status='active' ORDER BY username LIMIT 1`
    );
    if (!uploader.rows.length) throw new Error('An active Developer account is required to import curriculum.');
    const outputDirectory = path.resolve(__dirname, '..', 'uploads', 'curriculum');
    fs.mkdirSync(outputDirectory, { recursive: true });

    for (const group of pending) {
      const csv = toCsv(group);
      const fileHash = crypto.createHash('sha256').update(csv).digest('hex');
      const fileName = `grade-${group.grade}-${group.subjectCode.toLowerCase()}-${group.year}-${fileHash.slice(0, 12)}.csv`;
      const absolutePath = path.join(outputDirectory, fileName);
      let createdFile = false;
      if (fs.existsSync(absolutePath)) {
        if (fs.readFileSync(absolutePath, 'utf8') !== csv) {
          throw new Error(`The stored source file ${fileName} does not match the curriculum data.`);
        }
      } else {
        fs.writeFileSync(absolutePath, csv, 'utf8');
        createdFile = true;
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await importCurriculumScheme(client, {
          grade: group.grade,
          subject: group.targetSubject,
          year: group.year,
          title: `Grade ${group.grade} ${group.targetSubject} - ${group.year} curriculum`,
          fileName,
          filePath: `/uploads/curriculum/${fileName}`,
          fileHash,
          uploadedBy: uploader.rows[0].id,
          lessons: group.lessons
        });
        await client.query('COMMIT');
        console.log(`Imported Grade ${group.grade} ${group.targetSubject}: ${result.lessonCount} lessons (pending approval).`);
      } catch (error) {
        await client.query('ROLLBACK');
        if (createdFile) fs.rmSync(absolutePath, { force: true });
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
