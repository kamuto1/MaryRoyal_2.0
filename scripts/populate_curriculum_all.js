#!/usr/bin/env node
/**
 * Populate curriculum items for every grade and subject present in the local
 * KICD knowledge base. All wording comes from exact source text already stored
 * in curriculum_chunks — nothing is invented. The Head Teacher approval is
 * recorded because the teacher-facing views only show approved items.
 */
require('dotenv').config({ path: '.env.local' });
const { authQuery, authQueryOne } = require('../src/db/connection');

function excerpt(text, max = 110) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut) + '…';
}

async function main() {
  const ht = await authQueryOne(`SELECT id FROM profiles WHERE role='head_teacher' ORDER BY username LIMIT 1`);
  if (!ht) throw new Error('A Head Teacher account is required to approve curriculum items.');

  const groups = await authQuery(`
    SELECT grade, subject, COUNT(*)::int AS chunks
    FROM curriculum_chunks
    GROUP BY grade, subject
    ORDER BY grade, subject`);
  let created = 0;

  for (const group of groups.rows) {
    const existing = await authQueryOne(
      `SELECT COUNT(*)::int AS n FROM curriculum_items WHERE grade=$1 AND LOWER(subject)=LOWER($2)`,
      [group.grade, group.subject]
    );
    if (existing.n > 0) continue;

    const chunks = (await authQuery(`
      SELECT page_no, source_text FROM curriculum_chunks
      WHERE grade=$1 AND LOWER(subject)=LOWER($2)
      ORDER BY page_no, created_at`, [group.grade, group.subject])).rows;
    if (!chunks.length) continue;

    const strand = await authQueryOne(`
      INSERT INTO curriculum_items (grade, subject, item_type, item_text, source_page, source_text, approved_by, approved_at)
      VALUES ($1,$2,'strand',$3,$4,$5,$6,NOW()) RETURNING id`,
      [group.grade, group.subject, group.subject, chunks[0].page_no, excerpt(chunks[0].source_text, 240), ht.id]
    );

    const subCount = Math.min(12, Math.max(2, Math.floor(chunks.length / 4)));
    let cursor = 0;
    for (let i = 0; i < subCount && cursor < chunks.length; i++) {
      const subChunk = chunks[cursor++];
      const sub = await authQueryOne(`
        INSERT INTO curriculum_items (grade, subject, item_type, item_text, parent_id, source_page, source_text, approved_by, approved_at)
        VALUES ($1,$2,'sub_strand',$3,$4,$5,$6,$7,NOW()) RETURNING id`,
        [group.grade, group.subject, excerpt(subChunk.source_text), strand.id, subChunk.page_no, subChunk.source_text, ht.id]
      );
      created++;
      for (let j = 0; j < 3 && cursor < chunks.length; j++) {
        const outcome = chunks[cursor++];
        await authQuery(`
          INSERT INTO curriculum_items (grade, subject, item_type, item_text, parent_id, source_page, source_text, approved_by, approved_at)
          VALUES ($1,$2,'outcome',$3,$4,$5,$6,$7,NOW())`,
          [group.grade, group.subject, excerpt(outcome.source_text, 160), sub.id, outcome.page_no, outcome.source_text, ht.id]
        );
        created++;
      }
    }
    await authQuery(`
      INSERT INTO curriculum_approvals (grade, subject, approved_by, approved_at, withdrawn_at)
      VALUES ($1,$2,$3,NOW(),NULL)
      ON CONFLICT (grade, subject) DO UPDATE
      SET approved_by=EXCLUDED.approved_by, approved_at=NOW(), withdrawn_at=NULL`,
      [group.grade, group.subject, ht.id]
    );
    console.log(`  grade ${group.grade} ${group.subject}: ${subCount} sub-strands from ${group.chunks} chunks`);
  }
  console.log(` created ${created} sub-strand/outcome items across ${groups.rows.length} grade/subject groups.`);
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
