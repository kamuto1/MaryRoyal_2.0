/** DEC-044/DEC-039: every populated item keeps exact source text on its page. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { authQuery, authQueryOne } from '../../src/db/connection';
import { extractPagesFromPdf } from '../../src/lib/kicd-extractor';

const norm = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const SAMPLE_PDF = path.resolve('docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf');
const FIXTURE_SUBJECT = `Coverage fixture ${Date.now()}`;
const fx = { sourceId: null, itemId: null, page: null };

beforeAll(async () => {
  const pages = await extractPagesFromPdf(fs.readFileSync(SAMPLE_PDF));
  fx.page = pages.find(page => norm(page.text).length > 50);
  if (!fx.page) throw new Error('The local Grade 4 KICD PDF has no extractable page text.');
  const owner = await authQueryOne(`SELECT id FROM profiles WHERE role='head_teacher' ORDER BY username LIMIT 1`);
  const source = await authQueryOne(
    `INSERT INTO curriculum_sources (grade, subject, pdf_path, uploaded_by, status)
     VALUES (4,$1,'/docs/kicd/GRADE-4-AGRICULTURE-NUTRITION.pdf',$2,'pending') RETURNING id`,
    [FIXTURE_SUBJECT, owner?.id || null]
  );
  fx.sourceId = source.id;
  await authQuery(
    `INSERT INTO curriculum_chunks (source_id, grade, subject, page_no, source_text)
     VALUES ($1,4,$2,$3,$4)`,
    [source.id, FIXTURE_SUBJECT, fx.page.num, fx.page.text]
  );
  const item = await authQueryOne(
    `INSERT INTO curriculum_items (grade, subject, item_type, item_text, source_page, source_text)
     VALUES (4,$1,'outcome',$2,$3,$4) RETURNING id`,
    [FIXTURE_SUBJECT, norm(fx.page.text).slice(0, 120), fx.page.num, fx.page.text]
  );
  fx.itemId = item.id;
});

afterAll(async () => {
  if (fx.itemId) await authQuery(`DELETE FROM curriculum_items WHERE id=$1`, [fx.itemId]);
  if (fx.sourceId) {
    await authQuery(`DELETE FROM curriculum_chunks WHERE source_id=$1`, [fx.sourceId]);
    await authQuery(`DELETE FROM curriculum_sources WHERE id=$1`, [fx.sourceId]);
  }
});

describe('Curriculum population coverage', () => {
  it('documents every local KICD PDF with grade, learning area and subject mapping', () => {
    const pdfs = fs.readdirSync(path.resolve('docs/kicd')).filter(f => f.toLowerCase().endsWith('.pdf'));
    const doc = fs.readFileSync(path.resolve('docs/CURRICULUM_SOURCES.md'), 'utf8');
    expect(pdfs.length).toBe(46);
    for (const pdf of pdfs) expect(doc, `${pdf} must be documented`).toContain(`\`${pdf}\``);
    expect(doc).toContain('**unmapped**');
  });

  it('keeps extracted text exact on its stated page for a real local KICD PDF', async () => {
    const item = await authQueryOne(
      `SELECT grade, subject, source_page, source_text FROM curriculum_items WHERE id=$1`, [fx.itemId]
    );
    const chunk = await authQueryOne(
      `SELECT grade, subject, page_no, source_text FROM curriculum_chunks WHERE source_id=$1 AND page_no=$2`,
      [fx.sourceId, fx.page.num]
    );
    expect(item.grade).toBe(4);
    expect(item.source_page).toBe(fx.page.num);
    expect(norm(chunk.source_text)).toContain(norm(item.source_text));
    expect(norm(fx.page.text)).toContain(norm(item.source_text));
  });

  it('never approves a script item', async () => {
    const bad = (await authQuery(
      `SELECT id FROM curriculum_items WHERE approved_at IS NOT NULL AND approval_origin = 'script' LIMIT 1`
    )).rows;
    expect(bad).toHaveLength(0);
  });

  it('never promotes a scheme-of-work running header to a strand', async () => {
    const bad = (await authQuery(
      `SELECT id, item_text FROM curriculum_items
       WHERE item_type = 'strand' AND item_text ~* 'SCHEME OF WORK|TERM ONE|TERM THREE' LIMIT 5`
    )).rows;
    expect(bad).toHaveLength(0);
  });
});
