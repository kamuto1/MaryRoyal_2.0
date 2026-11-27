import { authenticateTestUser } from './auth-helper.js';
/** KICD pipeline: permission matrix, provenance, duplicates and click-through. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { extractPagesFromPdf } from '../../src/lib/kicd-extractor';

const PDF = path.resolve('docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf');
const GRADE = 4;
const SUBJECT = `Pipeline Test ${Date.now()}`;
const createdSourceIds = [];

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

function uploadPayload(agent, subject = SUBJECT, extra = {}) {
  let call = agent.post('/curriculum/upload')
    .field('grade', String(GRADE))
    .field('subject', subject)
    .field('term', '1')
    .field('year', '2026');
  for (const [key, value] of Object.entries(extra)) call = call.field(key, value);
  return call.attach('curriculum_pdf', fs.readFileSync(PDF), {
    filename: 'grade4-agriculture.pdf', contentType: 'application/pdf'
  });
}

function remember(res) {
  const match = (res.headers.location || '').match(/\/curriculum\/([0-9a-f-]+)\/progress/);
  if (match) createdSourceIds.push(match[1]);
  return match ? match[1] : null;
}

beforeAll(async () => {
  // Nothing in this fixture may approve existing curriculum.
  expect(await authQueryOne(`SELECT id FROM curriculum_items WHERE approved_at IS NOT NULL AND approval_origin='script' LIMIT 1`))
    .toBeNull();
});

afterAll(async () => {
  for (const id of createdSourceIds) {
    const files = await authQuery(`SELECT pdf_path FROM curriculum_sources WHERE id=$1`, [id]);
    for (const row of files.rows) {
      if (row.pdf_path) {
        const absolute = path.resolve(String(row.pdf_path).replace(/^\//, ''));
        if (fs.existsSync(absolute)) fs.unlinkSync(absolute);
      }
    }
    // Generated schemes keep a design_id FK to the source (DEC-056).
    await authQuery(`DELETE FROM scheme_weeks WHERE scheme_id IN (SELECT id FROM schemes WHERE design_id=$1)`, [id]);
    await authQuery(`DELETE FROM schemes WHERE design_id=$1`, [id]);
    await authQuery(`DELETE FROM curriculum_items WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [id]);
  }
  await authQuery(`DELETE FROM curriculum_items WHERE grade=$1 AND LOWER(subject)=LOWER($2)`, [GRADE, SUBJECT]);
  await authQuery(`DELETE FROM curriculum_approvals WHERE grade=$1 AND LOWER(subject)=LOWER($2)`, [GRADE, SUBJECT]);
  await authQuery(`DELETE FROM user_notifications WHERE message LIKE 'Pipeline fixture%'`);
});

describe('Permission matrix', () => {
  it('DEC-055: Developer, Head Teacher, Deputy and Senior Teacher may upload', async () => {
    const developer = await loginAs('dev');
    expect((await developer.get('/curriculum/upload')).status).toBe(200);
    const uploaded = await uploadPayload(developer, `${SUBJECT}-developer`);
    expect([302, 409]).toContain(uploaded.status);
    remember(uploaded);

    for (const username of ['headteacher', 'deputy', 'seniorteacher']) {
      const agent = await loginAs(username);
      expect((await agent.get('/curriculum/upload')).status).toBe(200);
    }
    for (const username of ['director', 'secretary', 'accountant', 'staff', 'learner', 'parent', 'teacher']) {
      const agent = await loginAs(username);
      expect((await agent.get('/curriculum/upload')).status).toBe(403);
    }
  });

  it('DEC-049: HT, ST and Deputy review and verify; item approval stays HT/Developer', async () => {
    const sourceId = createdSourceIds[0];
    for (const username of ['dev', 'headteacher', 'deputy', 'seniorteacher']) {
      const agent = await loginAs(username);
      expect((await agent.get(`/curriculum/${sourceId}/review`)).status).toBe(200);
    }
    for (const username of ['director', 'teacher', 'secretary', 'accountant', 'learner', 'parent']) {
      const agent = await loginAs(username);
      expect((await agent.get(`/curriculum/${sourceId}/review`)).status).toBe(403);
      expect((await agent.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(403);
      expect((await agent.post(`/curriculum/${GRADE}/${encodeURIComponent(SUBJECT)}/approve`)).status).toBe(403);
    }
    // Developer uploads official KICD but never verifies a design.
    expect((await (await loginAs('dev')).post(`/curriculum/${sourceId}/approve-source`)).status).toBe(403);
  });

  it('progress is scoped by role', async () => {
    for (const username of ['dev', 'headteacher', 'deputy', 'director', 'teacher', 'seniorteacher']) {
      const agent = await loginAs(username);
      const res = await agent.get('/curriculum/progress');
      expect(res.status).toBe(200);
      if (username === 'director') expect(res.text).toContain('Whole-school summary');
    }
    for (const username of ['secretary', 'accountant', 'staff', 'learner', 'parent']) {
      const agent = await loginAs(username);
      expect((await agent.get('/curriculum/progress')).status).toBe(403);
      expect((await agent.get(`/curriculum/${createdSourceIds[0]}/progress`)).status).toBe(403);
    }
  });
});

describe('Duplicate uploads and provenance', () => {
  it('refuses the same hash for the same grade and subject without confirmation', async () => {
    const agent = await loginAs('dev');
    const subject = `${SUBJECT}-duplicate`;
    const first = await uploadPayload(agent, subject);
    expect(first.status).toBe(302);
    remember(first);

    const second = await uploadPayload(agent, subject);
    expect(second.status).toBe(409);
    expect(second.text).toMatch(/duplicate/i);

    const confirmed = await uploadPayload(agent, subject, { confirm_duplicate: '1' });
    expect(confirmed.status).toBe(302);
    remember(confirmed);

    const rows = await authQuery(`SELECT file_hash FROM curriculum_sources WHERE subject=$1`, [subject]);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0].file_hash).toBe(rows.rows[1].file_hash);
    expect(rows.rows[0].file_hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('never leaves an approved item with script origin', async () => {
    const bad = await authQueryOne(
      `SELECT id, item_text FROM curriculum_items
       WHERE approved_at IS NOT NULL AND approval_origin = 'script' LIMIT 1`
    );
    expect(bad, `script-approved item ${bad && bad.id} must not remain approved`).toBeNull();
  });

  it('never shows an unapproved item to a teacher', async () => {
    const marker = `Pipeline fixture unapproved ${Date.now()}`;
    const inserted = await authQueryOne(
      `INSERT INTO curriculum_items (grade, subject, item_type, item_text, source_text, approved_at, approved_by, approval_origin)
       VALUES ($1,$2,'outcome',$3,$3,NULL,NULL,'human') RETURNING id`,
      [GRADE, SUBJECT, marker]
    );
    try {
      const teacher = await loginAs('teacher');
      const res = await teacher.get(`/curriculum/items?grade=${GRADE}&subject=${encodeURIComponent(SUBJECT)}`);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain(marker);
    } finally {
      await authQuery(`DELETE FROM curriculum_items WHERE id=$1`, [inserted.id]);
    }
  });
});

describe('Upload → process → review → accept → approve → withdraw', () => {
  it('completes the full human-controlled lifecycle', async () => {
    const dev = await loginAs('dev');
    const upload = await uploadPayload(dev);
    expect(upload.status).toBe(302);
    const sourceId = remember(upload);
    expect(sourceId).toBeTruthy();

    const progress = await dev.get(`/curriculum/${sourceId}/progress`);
    expect(progress.status).toBe(200);
    const source = await authQueryOne(`SELECT * FROM curriculum_sources WHERE id=$1`, [sourceId]);
    expect(source.processing_status).toBe('completed');
    expect(source.processing_progress).toBe(100);
    expect(source.processing_error).toBeNull();
    expect(source.uploaded_by).toBeTruthy();
    expect(source.file_hash).toMatch(/^[a-f0-9]{64}$/);

    const log = await authQuery(`SELECT step FROM kicd_processing_log WHERE source_id=$1`, [sourceId]);
    expect(log.rows.map(row => row.step)).toContain('tree_built');
    expect(log.rows.map(row => row.step)).toContain('candidates_saved');

    const review = await dev.get(`/curriculum/${sourceId}/review`);
    expect(review.status).toBe(200);
    expect(review.text).toContain('candidate-card');
    expect(review.text).toContain('Page 10');
    expect(review.text).toContain('source-text');

    const candidates = await authQuery(
      `SELECT id, proposed_type, status FROM curriculum_candidates
       WHERE source_id=$1 ORDER BY page_no, created_at, id`, [sourceId]
    );
    expect(candidates.rows.length).toBeGreaterThan(50);
    expect(candidates.rows.some(row => row.proposed_type === 'strand')).toBe(true);

    // Bulk accept needs an explicit count matching the selection.
    const [first, second] = candidates.rows;
    const wrongCount = await dev.post('/curriculum/candidates/bulk').type('form').send({
      source_id: sourceId, action: 'accept', candidate_ids: [first.id, second.id],
      confirm: 'yes', confirm_count: 1
    });
    expect(wrongCount.status).toBe(302);
    expect(wrongCount.headers.location).toContain('Confirm%20the%20exact%20count');

    const accepted = await dev.post('/curriculum/candidates/bulk').type('form').send({
      source_id: sourceId, action: 'accept', candidate_ids: [first.id, second.id],
      confirm: 'yes', confirm_count: 2
    });
    expect(accepted.status).toBe(302);
    const acceptedRows = await authQuery(
      `SELECT status FROM curriculum_candidates WHERE id = ANY($1::uuid[])`, [[first.id, second.id]]
    );
    expect(acceptedRows.rows.every(row => row.status === 'accepted')).toBe(true);

    // Design approval by the Head Teacher, recorded with actor and time.
    const head = await loginAs('headteacher');
    const designApproval = await head.post(`/curriculum/${sourceId}/approve-source`);
    expect(designApproval.status).toBe(302);
    const approvedSource = await authQueryOne(`SELECT * FROM curriculum_sources WHERE id=$1`, [sourceId]);
    expect(approvedSource.status).toBe('approved');
    expect(approvedSource.approved_by).toBeTruthy();
    expect(approvedSource.approved_at).toBeTruthy();

    const itemApproval = await head.post(`/curriculum/${GRADE}/${encodeURIComponent(SUBJECT)}/approve`);
    expect(itemApproval.status).toBe(302);
    const approvedItems = await authQuery(
      `SELECT approved_by, approved_at, approval_origin FROM curriculum_items
       WHERE grade=$1 AND LOWER(subject)=LOWER($2) AND approved_at IS NOT NULL`, [GRADE, SUBJECT]
    );
    expect(approvedItems.rows.length).toBeGreaterThan(0);
    expect(approvedItems.rows.every(row => row.approval_origin === 'human' && row.approved_by && row.approved_at)).toBe(true);

    const withdraw = await head.post(`/curriculum/${GRADE}/${encodeURIComponent(SUBJECT)}/withdraw-approval`);
    expect(withdraw.status).toBe(302);
    const afterWithdraw = await authQueryOne(
      `SELECT COUNT(*)::int AS approved FROM curriculum_items
       WHERE grade=$1 AND LOWER(subject)=LOWER($2) AND approved_at IS NOT NULL`, [GRADE, SUBJECT]
    );
    expect(Number(afterWithdraw.approved)).toBe(0);
    const audit = await authQueryOne(
      `SELECT id FROM audit_log WHERE action='withdraw_curriculum_approval'
       AND after_data::text LIKE $1 ORDER BY created_at DESC LIMIT 1`, [`%${SUBJECT}%`]
    );
    expect(audit).toBeTruthy();
  });
});

describe('DEC-040 upload visibility and self-approval', () => {
  it('lists a Developer upload as available to teachers', async () => {
    const subject = `${SUBJECT}-visible-developer`;
    const agent = await loginAs('dev');
    const upload = await uploadPayload(agent, subject);
    expect([302, 409]).toContain(upload.status);
    remember(upload);
    const list = await agent.get('/curriculum?status=pending');
    expect(list.status).toBe(200);
    expect(list.text).toContain(subject);
    expect(list.text).toContain('Available to teachers');
  });

  it('hides the upload control from every blocked role', async () => {
    for (const username of ['director', 'secretary', 'accountant', 'staff', 'learner', 'parent', 'teacher']) {
      const agent = await loginAs(username);
      const dash = await agent.get('/dashboard');
      const nav = dash.status === 302 ? await agent.get(dash.headers.location) : dash;
      expect(nav.status).toBe(200);
      expect(nav.text).not.toContain('/curriculum/upload');
      expect(nav.text).not.toContain('Upload design');
      const curriculum = await agent.get('/curriculum');
      if (curriculum.status === 200) expect(curriculum.text).not.toContain('Upload KICD PDF');
    }
    for (const username of ['dev']) {
      const agent = await loginAs(username);
      const dash = await agent.get('/dashboard');
      const nav = dash.status === 302 ? await agent.get(dash.headers.location) : dash;
      expect(nav.text).toContain('/curriculum/upload');
    }
  });

  it('allows Deputy uploads but still blocks self-verification', async () => {
    const deputy = await loginAs('deputy');
    const subject = `${SUBJECT}-deputy-self`;
    const upload = await uploadPayload(deputy, subject);
    expect([302, 409]).toContain(upload.status);
    const deputySourceId = remember(upload);
    if (deputySourceId) {
      expect((await deputy.post(`/curriculum/${deputySourceId}/approve-source`)).status).toBe(403);
    }

    const developer = await loginAs('dev');
    const published = await uploadPayload(developer, `${subject}-dev`);
    expect([302, 409]).toContain(published.status);
    const sourceId = remember(published);
    expect((await deputy.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(302);
  });
});

describe('DEC-049 verification governance', () => {
  it('records a verifier and time for a Developer-uploaded design', async () => {
    const dev = await loginAs('dev');
    const subject = `${SUBJECT}-verify-own`;
    const upload = await uploadPayload(dev, subject);
    expect([302, 409]).toContain(upload.status);
    const sourceId = remember(upload)
      || (await authQueryOne(`SELECT id FROM curriculum_sources WHERE subject=$1 ORDER BY created_at DESC LIMIT 1`, [subject])).id;

    expect((await dev.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(403);
    const senior = await loginAs('seniorteacher');
    expect((await senior.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(302);

    const verified = await authQueryOne(
      `SELECT status, verified_by, verified_at, approved_by, source_type FROM curriculum_sources WHERE id=$1`,
      [sourceId]
    );
    expect(verified.status).toBe('approved');
    expect(verified.verified_by).toBe((await authQueryOne(`SELECT id FROM profiles WHERE username='seniorteacher'`)).id);
    expect(verified.verified_at).toBeTruthy();
    expect(verified.source_type).toBe('official_kicd');
  });

  it('blocks a Teacher from uploading a curriculum PDF', async () => {
    const teacher = await loginAs('teacher');
    const subject = `${SUBJECT}-teacher-upload`;
    expect((await teacher.post('/curriculum/upload')
      .field('grade', String(GRADE)).field('subject', subject)).status).toBe(403);
    expect(await authQueryOne(`SELECT id FROM curriculum_sources WHERE subject=$1`, [subject])).toBeNull();
  });
});

describe('DEC-044 extra-field lines', () => {
  it('stores exact source lines with their page and renders them with line breaks', async () => {
    const dev = await loginAs('dev');
    const subject = `${SUBJECT}-extra-lines`;
    const upload = await uploadPayload(dev, subject);
    expect([302, 409]).toContain(upload.status);
    const sourceId = remember(upload)
      || (await authQueryOne(`SELECT id FROM curriculum_sources WHERE subject=$1 ORDER BY created_at DESC LIMIT 1`, [subject])).id;
    const extracted = await dev.post(`/curriculum/${sourceId}/extract`);
    expect(extracted.status).toBe(302);
    expect(await authQueryOne(`SELECT processing_status FROM curriculum_sources WHERE id=$1`, [sourceId])).toMatchObject({ processing_status: 'completed' });
    const rows = await authQuery(
      `SELECT key_inquiry_questions, suggested_assessment, learning_resources, extra_field_pages
       FROM curriculum_candidates
       WHERE source_id=$1 AND (key_inquiry_questions IS NOT NULL
         OR suggested_assessment IS NOT NULL OR learning_resources IS NOT NULL)`, [sourceId]
    );
    expect(rows.rows.length).toBeGreaterThan(0);

    const pages = await extractPagesFromPdf(fs.readFileSync(PDF));
    const fields = ['key_inquiry_questions', 'suggested_assessment', 'learning_resources'];
    let checked = 0;
    for (const row of rows.rows) {
      const pagesByField = typeof row.extra_field_pages === 'string'
        ? JSON.parse(row.extra_field_pages) : (row.extra_field_pages || {});
      for (const field of fields) {
        if (!row[field]) continue;
        const lines = JSON.parse(row[field]);
        expect(Array.isArray(lines)).toBe(true);
        expect(lines.length).toBeGreaterThan(0);
        const source = pages[pagesByField[field] - 1].text;
        for (const line of lines) {
          expect(source, `${field} line "${line}" must exist on page ${pagesByField[field]}`).toContain(line);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);

    const review = await dev.get(`/curriculum/${sourceId}/review`);
    expect(review.status).toBe(200);
    expect(review.text).toContain('source-line');
    const first = JSON.parse(rows.rows[0].key_inquiry_questions || rows.rows[0].suggested_assessment);
    expect(first.length).toBeGreaterThan(1);
    // The old parser joined these with '; '; the new display never does.
    expect(review.text).not.toContain(`${first[0]}; ${first[1]}`);
  });
});
