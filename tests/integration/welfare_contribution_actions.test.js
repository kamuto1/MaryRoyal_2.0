import { authenticateTestUser } from './auth-helper.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../../src/server';
import { authQuery, authQueryOne } from '../../src/db/connection';

let director;
let teacher;
let memberId;
let contributionId;
let receiptNo;

async function loginAs(username) {
  return authenticateTestUser(username, 'password');
}

beforeAll(async () => {
  director = await authQueryOne(`SELECT id FROM profiles WHERE username='director'`);
  teacher = await authQueryOne(`SELECT id, full_name FROM profiles WHERE username='teacher'`);
  const directorAgent = await loginAs('director');
  await directorAgent.post(`/welfare/members/${teacher.id}/enrol`);
  const memberPage = await directorAgent.get('/welfare');
  const teacherPosition = memberPage.text.indexOf(teacher.full_name);
  const rowStart = memberPage.text.lastIndexOf('<tr', teacherPosition);
  const rowEnd = memberPage.text.indexOf('</tr>', teacherPosition);
  const memberLink = memberPage.text.slice(rowStart, rowEnd).match(/href="\/welfare\/record\?member_id=([^"]+)"/);
  if (!memberLink) throw new Error('Could not resolve the teacher welfare membership from the Director page.');
  memberId = memberLink[1];
  receiptNo = `WLF-2099-${Date.now()}`;
  const contribution = await authQueryOne(
    `INSERT INTO welfare_contributions (member_id, amount, month, recorded_by, receipt_no)
     VALUES ($1, 1250, '2099-03-01', $2, $3) RETURNING id`,
    [memberId, director.id, receiptNo]
  );
  contributionId = contribution.id;
});

afterAll(async () => {
  if (contributionId) {
    await authQuery(`DELETE FROM welfare_contributions WHERE id=$1`, [contributionId]);
    await authQuery(`DELETE FROM audit_log WHERE record_id=$1`, [contributionId]);
  }
});

describe('Director welfare contribution actions', () => {
  it('removes the Enrolled column and pre-fills the member, current month, and recording date', async () => {
    const directorAgent = await loginAs('director');
    const dashboard = await directorAgent.get('/welfare');
    expect(dashboard.status).toBe(200);
    expect(dashboard.text).not.toMatch(/<th[^>]*>\s*Enrolled\s*<\/th>/);
    expect(dashboard.text).toContain(`Receipt</th>`);
    expect(dashboard.text).toContain(receiptNo);
    expect(dashboard.text).toContain(`/welfare/record?member_id=${memberId}`);

    const recordPage = await directorAgent.get(`/welfare/record?member_id=${memberId}`);
    expect(recordPage.status).toBe(200);
    expect(recordPage.text).toContain(`value="${memberId}" selected`);
    expect(recordPage.text).toMatch(/type="month"[^>]*value="\d{4}-\d{2}"/);
    expect(recordPage.text).toContain('Recorded date:');
  });

  it('allows only the Director to delete a contribution and records the deletion', async () => {
    const teacherAgent = await loginAs('teacher');
    const denied = await teacherAgent.post(`/welfare/contributions/${contributionId}/delete`);
    expect(denied.status).toBe(403);
    expect(await authQueryOne(`SELECT id FROM welfare_contributions WHERE id=$1`, [contributionId])).not.toBeNull();

    const directorAgent = await loginAs('director');
    const removed = await directorAgent.post(`/welfare/contributions/${contributionId}/delete`);
    expect(removed.status).toBe(302);
    expect(await authQueryOne(`SELECT id FROM welfare_contributions WHERE id=$1`, [contributionId])).toBeNull();

    const audit = await authQueryOne(
      `SELECT actor_id, action FROM audit_log WHERE record_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [contributionId]
    );
    expect(audit.actor_id).toBe(director.id);
    expect(audit.action).toBe('DELETE');
  });
});
