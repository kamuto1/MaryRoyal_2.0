import { authenticateTestUser } from './auth-helper.js';
/** DEC-008: placeholder pilot items are visibly labelled; real imported items are not. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

const LABEL = "Placeholder: not the school's words. Replace with the official feedback file.";
let insertedId = null;

beforeAll(async () => {
  await authQuery(`UPDATE pilot_feedback_items SET is_placeholder = TRUE WHERE source_document = 'feedback_from_MRS.pdf'`);
  const existing = await authQueryOne(`SELECT id FROM pilot_feedback_items WHERE is_placeholder=TRUE LIMIT 1`);
  if (!existing) {
    const seeded = await authQueryOne(
      `INSERT INTO pilot_feedback_items (item_number, verbatim_text, source_document, status, is_placeholder)
       VALUES (9998, 'Demo placeholder feedback. Replace with an approved source document.', 'feedback_from_MRS.pdf', 'built', TRUE)
       RETURNING id`
    );
    insertedId = seeded.id;
  }
});

afterAll(async () => {
  if (insertedId) await authQuery(`DELETE FROM pilot_feedback_items WHERE id=$1`, [insertedId]);
});

async function loginAs(username, password = 'password') {
  return authenticateTestUser(username, password);
}

describe('Pilot placeholder labels', () => {
  it('shows the label beside every seeded placeholder item', async () => {
    const director = await loginAs('director');
    const page = await director.get('/pilot');
    expect(page.status).toBe(200);
    const seeded = (await authQuery(`SELECT COUNT(*)::int AS n FROM pilot_feedback_items WHERE is_placeholder = TRUE`)).rows[0].n;
    expect(seeded).toBeGreaterThan(0);
    const labels = page.text.split(LABEL).length - 1;
    expect(labels).toBe(seeded);
  });

  it('does not label an item imported from the real file', async () => {
    const marker = `Official pilot feedback fixture ${Date.now()}`;
    const row = await authQueryOne(
      `INSERT INTO pilot_feedback_items (item_number, verbatim_text, source_document, status, is_placeholder)
       VALUES (9999, $1, 'feedback_from_MRS.pdf', 'built', FALSE) RETURNING id`, [marker]
    );
    insertedId = row.id;
    const director = await loginAs('director');
    const page = await director.get('/pilot');
    expect(page.status).toBe(200);
    const rowHtml = page.text.split('</tr>').find(segment => segment.includes(marker));
    expect(rowHtml).toBeDefined();
    expect(rowHtml).not.toContain(LABEL);
  });
});
