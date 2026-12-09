import { authenticateTestUser } from './auth-helper.js';
/** Signed curriculum uploads, approval, role access, provenance and duplicates. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { authQuery, authQueryOne } from '../../src/db/connection';

const require = createRequire(import.meta.url);
const fileStorage = require('../../src/lib/file-storage.js');
const PDF = require('node:fs').readFileSync('docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf');
const GRADE = 4;
const SUBJECT = `Pipeline Test ${Date.now()}`;
const FILE_HASH = createHash('sha256').update(PDF).digest('hex');
const FILE_NAME = 'grade4-agriculture.pdf';
const createdSourceIds = [];
const storedFiles = new Map();

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

async function uploadPayload(agent, subject = SUBJECT, extra = {}) {
  const metadata = {
    grade: String(GRADE),
    subject,
    year: '2026',
    fileName: FILE_NAME,
    fileSize: String(PDF.length),
    fileHash: FILE_HASH
  };
  const signed = await agent.post('/curriculum/upload/sign').type('form').send(metadata);
  if (signed.status !== 200) return signed;
  const filePath = signed.body.filePath;
  storedFiles.set(fileStorage.keyFromUploadPath(filePath), { buffer: PDF, contentType: 'application/pdf' });
  return agent.post('/curriculum/upload/complete').type('form').send({
    ...metadata,
    ...extra,
    filePath,
    proof: signed.body.proof
  });
}

function remember(res) {
  const destination = res.body?.redirect || res.headers.location || '';
  const match = destination.match(/\/curriculum\/([0-9a-f-]+)\/(?:review|progress)/);
  if (match) createdSourceIds.push(match[1]);
  return match ? match[1] : null;
}

beforeAll(async () => {
  vi.spyOn(fileStorage, 'createSignedUploadUrl')
    .mockResolvedValue({ signedUrl: 'https://storage.example.test/signed-upload' });
  vi.spyOn(fileStorage, 'objectInfo').mockImplementation(async filePath => {
    const stored = storedFiles.get(fileStorage.keyFromUploadPath(filePath));
    return stored ? { size: stored.buffer.length, contentType: stored.contentType } : null;
  });
  vi.spyOn(fileStorage, 'download').mockImplementation(async key => storedFiles.get(key) || null);
  vi.spyOn(fileStorage, 'remove').mockImplementation(async key => { storedFiles.delete(key); });
  // Nothing in this fixture may approve existing curriculum.
  expect(await authQueryOne(`SELECT id FROM curriculum_items WHERE approved_at IS NOT NULL AND approval_origin='script' LIMIT 1`))
    .toBeNull();
});

afterAll(async () => {
  for (const id of createdSourceIds) {
    // Generated schemes keep a design_id FK to the source (DEC-056).
    await authQuery(`DELETE FROM scheme_weeks WHERE scheme_id IN (SELECT id FROM schemes WHERE design_id=$1)`, [id]);
    await authQuery(`DELETE FROM schemes WHERE design_id=$1`, [id]);
    await authQuery(`DELETE FROM curriculum_items WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM curriculum_candidates WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM kicd_processing_log WHERE source_id=$1`, [id]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [id]);
  }
  await authQuery(`DELETE FROM curriculum_items WHERE grade=$1 AND LOWER(subject)=LOWER($2)`, [GRADE, SUBJECT]);
  await authQuery(`DELETE FROM curriculum_approvals WHERE grade=$1 AND LOWER(subject)=LOWER($2)`, [GRADE, SUBJECT]);
  await authQuery(`DELETE FROM user_notifications WHERE message LIKE 'Pipeline fixture%'`);
  storedFiles.clear();
  vi.restoreAllMocks();
});

describe('Permission matrix', () => {
  it('DEC-055: Developer, Head Teacher, Deputy and Senior Teacher may upload', async () => {
    const developer = await loginAs('dev');
    expect((await developer.get('/curriculum/upload')).status).toBe(200);
    const uploaded = await uploadPayload(developer, `${SUBJECT}-developer`);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.success).toBe(true);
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

  it('DEC-049: reviewers and Director can inspect a PDF design; only its designated reviewer may approve it', async () => {
    const sourceId = createdSourceIds[0];
    for (const username of ['dev', 'headteacher', 'deputy', 'seniorteacher', 'director']) {
      const agent = await loginAs(username);
      const review = await agent.get(`/curriculum/${sourceId}/review`);
      expect(review.status).toBe(302);
      expect(review.headers.location).toBe(`/curriculum/${sourceId}/document`);
    }
    for (const username of ['teacher', 'secretary', 'accountant', 'learner', 'parent']) {
      const agent = await loginAs(username);
      expect((await agent.get(`/curriculum/${sourceId}/review`)).status).toBe(403);
      expect((await agent.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(403);
      expect((await agent.post(`/curriculum/${GRADE}/${encodeURIComponent(SUBJECT)}/approve`)).status).toBe(403);
    }
    expect((await (await loginAs('director')).post(`/curriculum/${sourceId}/approve-source`)).status).toBe(403);
    expect((await (await loginAs('director')).post(`/curriculum/${GRADE}/${encodeURIComponent(SUBJECT)}/approve`)).status).toBe(403);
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
    expect(first.status).toBe(200);
    remember(first);

    const second = await uploadPayload(agent, subject);
    expect(second.status).toBe(409);
    expect(second.text).toMatch(/duplicate/i);

    const confirmed = await uploadPayload(agent, subject, { confirm_duplicate: '1' });
    expect(confirmed.status).toBe(200);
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

describe('Signed curriculum design upload and approval', () => {
  it('keeps a PDF private while pending and makes it visible after academic approval', async () => {
    const dev = await loginAs('dev');
    const upload = await uploadPayload(dev);
    expect(upload.status).toBe(200);
    expect(upload.body.success).toBe(true);
    const sourceId = remember(upload);
    expect(sourceId).toBeTruthy();

    const progress = await dev.get(`/curriculum/${sourceId}/progress`);
    expect(progress.status).toBe(302);
    expect(progress.headers.location).toBe(`/curriculum/${sourceId}/document`);
    const source = await authQueryOne(`SELECT * FROM curriculum_sources WHERE id=$1`, [sourceId]);
    expect(source.status).toBe('pending');
    expect(source.source_type).toBe('school_design');
    expect(source.processing_status).toBe('completed');
    expect(source.processing_progress).toBe(100);
    expect(source.processing_error).toBeNull();
    expect(source.uploaded_by).toBeTruthy();
    expect(source.file_hash).toMatch(/^[a-f0-9]{64}$/);
    const review = await dev.get(`/curriculum/${sourceId}/review`);
    expect(review.status).toBe(302);
    expect(review.headers.location).toBe(`/curriculum/${sourceId}/document`);
    expect((await dev.get(review.headers.location)).status).toBe(200);

    const teacher = await loginAs('teacher');
    const pendingList = await teacher.get('/curriculum');
    expect(pendingList.status).toBe(200);
    expect(pendingList.text).not.toContain(SUBJECT);
    expect((await teacher.get(`/curriculum/${sourceId}/document`)).status).toBe(404);
    expect((await teacher.get(`/curriculum/${sourceId}/pdf`)).status).toBe(404);

    const head = await loginAs('headteacher');
    const designApproval = await head.post(`/curriculum/${sourceId}/approve-source`);
    expect(designApproval.status).toBe(302);
    const approvedSource = await authQueryOne(`SELECT * FROM curriculum_sources WHERE id=$1`, [sourceId]);
    expect(approvedSource.status).toBe('approved');
    expect(approvedSource.approved_by).toBeTruthy();
    expect(approvedSource.approved_at).toBeTruthy();
    const approvedList = await teacher.get(`/curriculum?q=${encodeURIComponent(SUBJECT)}`);
    expect(approvedList.text).toContain(SUBJECT);
    const pdf = await teacher.get(`/curriculum/${sourceId}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
    expect(pdf.body.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect((await teacher.get(`/curriculum/${sourceId}/file`)).status).toBe(404);
  });
});

describe('DEC-040 upload visibility and self-approval', () => {
  it('lists a Developer upload as available to teachers', async () => {
    const subject = `${SUBJECT}-visible-developer`;
    const agent = await loginAs('dev');
    const upload = await uploadPayload(agent, subject);
    expect(upload.status).toBe(200);
    remember(upload);
    const list = await agent.get('/curriculum?status=pending');
    expect(list.status).toBe(200);
    expect(list.text).toContain(subject);
    expect(list.text).toContain('Pending approval');
  });

  it('hides the upload control from every blocked role', async () => {
    for (const username of ['director', 'secretary', 'accountant', 'staff', 'learner', 'parent', 'teacher']) {
      const agent = await loginAs(username);
      const dash = await agent.get('/dashboard');
      const nav = dash.status === 302 ? await agent.get(dash.headers.location) : dash;
      expect(nav.status).toBe(200);
      expect(nav.text, `${username} dashboard upload link`).not.toContain('href="/curriculum/upload"');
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
    expect(upload.status).toBe(200);
    const deputySourceId = remember(upload);
    if (deputySourceId) {
      expect((await deputy.post(`/curriculum/${deputySourceId}/approve-source`)).status).toBe(403);
      expect((await (await loginAs('headteacher')).post(`/curriculum/${deputySourceId}/approve-source`)).status).toBe(302);
    }

    const developer = await loginAs('dev');
    const published = await uploadPayload(developer, `${subject}-dev`);
    expect(published.status).toBe(200);
    const sourceId = remember(published);
    expect((await deputy.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(302);
  });
});

describe('DEC-049 verification governance', () => {
  it('records a verifier and time for a Developer-uploaded design', async () => {
    const dev = await loginAs('dev');
    const subject = `${SUBJECT}-verify-own`;
    const upload = await uploadPayload(dev, subject);
    expect(upload.status).toBe(200);
    const sourceId = remember(upload)
      || (await authQueryOne(`SELECT id FROM curriculum_sources WHERE subject=$1 ORDER BY created_at DESC LIMIT 1`, [subject])).id;

    expect((await dev.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(403);
    const head = await loginAs('headteacher');
    expect((await head.post(`/curriculum/${sourceId}/approve-source`)).status).toBe(302);

    const verified = await authQueryOne(
      `SELECT status, verified_by, verified_at, approved_by, source_type FROM curriculum_sources WHERE id=$1`,
      [sourceId]
    );
    expect(verified.status).toBe('approved');
    expect(verified.verified_by).toBe((await authQueryOne(`SELECT id FROM profiles WHERE username='headteacher'`)).id);
    expect(verified.verified_at).toBeTruthy();
    expect(verified.source_type).toBe('school_design');
  });

  it('blocks a Teacher from uploading a curriculum PDF', async () => {
    const teacher = await loginAs('teacher');
    const subject = `${SUBJECT}-teacher-upload`;
    expect((await teacher.post('/curriculum/upload/sign').type('form').send({
      grade: String(GRADE), subject, year: '2026'
    })).status).toBe(403);
    expect(await authQueryOne(`SELECT id FROM curriculum_sources WHERE subject=$1`, [subject])).toBeNull();
  });
});

describe('PDF-only curriculum design review', () => {
  it('does not process a curriculum PDF into extracted candidate items', async () => {
    const dev = await loginAs('dev');
    const subject = `${SUBJECT}-extra-lines`;
    const upload = await uploadPayload(dev, subject);
    expect(upload.status).toBe(200);
    const sourceId = remember(upload);
    const extracted = await dev.post(`/curriculum/${sourceId}/extract`);
    expect(extracted.status).toBe(409);
    expect(await authQueryOne(`SELECT processing_status FROM curriculum_sources WHERE id=$1`, [sourceId])).toMatchObject({ processing_status: 'completed' });
    const review = await dev.get(`/curriculum/${sourceId}/review`);
    expect(review.status).toBe(302);
    expect(review.headers.location).toBe(`/curriculum/${sourceId}/document`);
    expect(await authQuery(`SELECT id FROM curriculum_candidates WHERE source_id=$1`, [sourceId])).toMatchObject({ rowCount: 0 });
  });
});
